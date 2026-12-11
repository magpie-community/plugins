// magpie / OpenCode provider plugin: WorkRally.
//
// WorkRally (workrally.qq.com), Tencent's desktop creation suite, has a set of
// built-in chat models – Hunyuan, DeepSeek, Doubao, GLM, MiniMax – served
// through the app's own LLM proxy. The proxy authenticates with the cookies a
// WorkRally sign-in sets on the site, so this plugin signs in through a real
// browser once and then forwards each chat request with those cookies
// (lib/login.mjs, lib/request.mjs).
//
// Hooks: config, auth (methods/loader/usage), provider.models, chat.headers.
// No auth.refresh and no auth.checkin: the session is a cookie set with no
// expiry the site advertises, and WorkRally has no daily-claim endpoint.

import {
  DEFAULT_MODEL_ID,
  MODELS_PATH,
  ORIGIN,
  PROVIDER_ID,
  PROVIDER_NAME,
  USER_PATH,
} from "./lib/config.mjs"
import { decodeAccount, encodeAccount, looksSignedIn } from "./lib/cookies.mjs"
import { browserSignIn } from "./lib/login.mjs"
import {
  cacheModels,
  cachedModels,
  clearModelCache,
  fallbackModelMap,
  fetchModelPayload,
  mapModelList,
  markFallback,
} from "./lib/models.mjs"
import {
  chatHeaders,
  decodeBody,
  isChatUrl,
  readJson,
  resolveReasoningEffort,
  venusWrapBody,
} from "./lib/request.mjs"
import { classifyFailure, openAiErrorBody, signInHeaderFor } from "./lib/errors.mjs"

const CLIENT_VERSION_FALLBACK = "0.9.25"

/** getAuth() → stored account, or null when signed out.
 *
 * The same cookie bundle may be stored either as an API key (`key`) or as an
 * OAuth sign-in (`refresh`/`access`), depending on how the host kept it, so
 * every shape is read. */
async function accountOf(getAuth) {
  let auth
  try {
    auth = await getAuth()
  } catch {
    return null
  }
  if (!auth) return null
  const decoded = decodeAccount({ key: auth.key ?? auth.refresh ?? auth.access })
  if (decoded) return decoded
  // Last resort: the stored value may already be the bare cookie header.
  const raw = String(auth.key ?? auth.refresh ?? auth.access ?? "").trim()
  if (raw.includes("=") && !raw.startsWith("{")) {
    return { cookie: raw, accountId: auth.accountId ?? "", ecell: "", userId: "", name: "" }
  }
  return null
}

/** GET /zenstudio/api/user with the account cookies. null when refused. */
async function fetchUser(account, { signal } = {}) {
  const res = await fetch(`${ORIGIN}${USER_PATH}`, {
    method: "GET",
    headers: { accept: "application/json", cookie: account.cookie, channel: "desktop" },
    signal,
  })
  if (res.status === 401 || res.status === 403) return { refused: true, status: res.status }
  if (!res.ok) return { failed: true, status: res.status }
  const json = await res.json().catch(() => null)
  const info = json?.userInfo ?? json?.data?.userInfo ?? null
  if (!info) return { failed: true, status: res.status }
  return {
    refused: false,
    userId: String(info?.corp?.self?.id ?? ""),
    name: String(info?.corp?.self?.name ?? ""),
    ecell: String(info?.profile?.ecell ?? ""),
    corpName: String(info?.corp?.name ?? ""),
  }
}

/** A log line, without cookies or message text. */
function log(client, service, message, extra) {
  try {
    client?.app?.log?.({ body: { service, level: extra?.level ?? "info", message } })
  } catch {
    /* logging must never break a request */
  }
}

export const WorkRallyAuthPlugin = async ({ client } = {}) => {
  // magpie's account name for a sign-up: the mailbox/name WorkRally knows.
  async function identify(cookie, { signal } = {}) {
    const user = await fetchUser({ cookie }, { signal }).catch(
      (e) => ({ error: String(e?.message ?? e).slice(0, 200) }),
    )
    if (user?.refused) return { type: "failed", error: "WorkRally 拒绝了这次登录的 Cookie，请重新登录。" }
    if (user?.failed || user?.error || (!user?.userId && !user?.ecell && !user?.name)) {
      const why = user?.failed ? `HTTP ${user.status}` : user?.error ? user.error : "empty account info"
      return { type: "failed", error: `无法确认 WorkRally 账号（${why}），请重试一次登录。` }
    }
    return {
      type: "success",
      cookie,
      userId: user.userId,
      ecell: user.ecell,
      name: user.name,
    }
  }

  return {
    // ---------------------------------------------------------- provider
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: `${ORIGIN}/api/llmproxy`,
        models: fallbackModelMap(),
      }
      cfg.provider[PROVIDER_ID].models ??= fallbackModelMap()
    },

    // ------------------------------------------------------------- login
    auth: {
      provider: PROVIDER_ID,
      maxConcurrency: 4,
      methods: [
        {
          type: "oauth",
          label: "使用浏览器登录 WorkRally",
          // Two-step shape: `authorize` only says what to do, and `callback`
          // does the work and returns the credential.
          //
          // No `url` is returned on purpose: the host opens any `url` it is
          // given in the user's default browser (it cannot read that browser's
          // cookies), and the plugin starts its own temporary Edge/Chrome with
          // a debug port. Returning a url opens a second, useless window.
          async authorize() {
            return {
              instructions: "下一步会打开一个独立的浏览器窗口，请在那里完成 WorkRally 登录；登录后窗口自动关闭。",
              method: "auto",
              async callback(_code, { signal } = {}) {
                const started = await browserSignIn({
                  signal,
                  log: (m) => log(client, "workrally", m),
                })
                if (started.type !== "success") {
                  log(client, "workrally", `登录未完成：${started.error ?? "未知原因"}`)
                  return started
                }
                const who = await identify(started.cookie, { signal })
                if (who.type !== "success") {
                  log(client, "workrally", `登录校验未通过：${who.error ?? "未知原因"}`)
                  return who
                }
                // magpie names the account by accountId, else metadata.email —
                // never finish a sign-in without one.
                const accountId = who.ecell || who.userId || String(who.name || "").trim() || PROVIDER_NAME
                const key = encodeAccount({
                  cookie: started.cookie,
                  accountId,
                  ecell: who.ecell,
                  userId: who.userId,
                  name: who.name,
                })
                // A WorkRally sign-in is a cookie bundle with no refresh token.
                // It is stored the way the host stores an OAuth sign-in: the
                // secret goes in `refresh`/`access`, and `expires: 0` tells the
                // host never to renew it.
                return {
                  type: "success",
                  refresh: key,
                  access: key,
                  expires: 0,
                  accountId,
                  metadata: {
                    email: who.ecell || undefined,
                    uid: who.userId || undefined,
                    name: who.name || accountId,
                  },
                }
              },
            }
          },
        },
      ],

      /** Runs once per account; `fetch` carries its cookies. */
      async loader(getAuth) {
        const account = await accountOf(getAuth)
        if (!account) return {}
        log(client, "workrally", "signed in; forwarding through the WorkRally LLM proxy")
        return {
          baseURL: `${ORIGIN}/api/llmproxy`,
          async fetch(input, init = {}) {
            if (!isChatUrl(input)) {
              return new Response(
                openAiErrorBody(404, "WorkRally 只提供 /chat/completions", "workrally_path"),
                { status: 404, headers: { "content-type": "application/json" } },
              )
            }
            const { text, bytes } = decodeBody(init)
            const original = readJson(text)
            const streaming = original?.stream === true || String(init?.headers?.get?.("accept") ?? "").includes("event-stream")
            const body = original
              ? venusWrapBody(original, {
                  sessionId:
                    original.session_id ??
                    init?.headers?.get?.("x-workrally-session") ??
                    init?.headers?.get?.("x-magpie-session"),
                  reasoningEffort: resolveReasoningEffort(original.reasoning_effort, {
                    model: original.model,
                  }),
                })
              : null

            let payload = text
            if (body) payload = JSON.stringify(body)
            const headers = chatHeaders(init, account.cookie, { streaming, clientVersion: CLIENT_VERSION_FALLBACK })
            if (bytes && payload) payload = new TextEncoder().encode(payload)

            let res
            try {
              res = await fetch(input, { ...init, headers, body: payload ?? init.body })
            } catch (e) {
              log(client, "workrally", `request failed: ${String(e?.message ?? e).slice(0, 200)}`, { level: "warn" })
              return new Response(
                openAiErrorBody(502, `连不上 WorkRally：${String(e?.message ?? e).slice(0, 200)}`, "workrally_network"),
                { status: 502, headers: { "content-type": "application/json" } },
              )
            }

            if (res.ok) return res

            // Non-2xx is WorkRally's answer: say what it means for the account.
            const answer = await res.clone().text().catch(() => "")
            const verdict = classifyFailure(res.status, answer)
            const header = signInHeaderFor(verdict.verdict)
            log(
              client,
              "workrally",
              `WorkRally answered ${res.status}${verdict.verdict === "expired" ? " (sign-in needed)" : ""}`,
              { level: "warn" },
            )
            if (!header) return res
            return new Response(answer, {
              status: res.status,
              statusText: res.statusText,
              headers: (() => {
                const out = new Headers(res.headers)
                out.set("x-magpie-sign-in", header)
                return out
              })(),
            })
          },
        }
      },

      /** The account card: sign-in state and what this account can use. */
      async usage(getAuth) {
        const account = await accountOf(getAuth)
        if (!account) {
          return { error: "还没登录 WorkRally。在这个供应商上点登录。", windows: [] }
        }
        const user = await fetchUser(account).catch(() => ({ failed: true }))
        if (user.refused) {
          return {
            plan: "WorkRally",
            user: account.ecell || account.name || undefined,
            error: "WorkRally 登录已失效，请重新登录这个账号。",
            signIn: "expired",
            windows: [],
          }
        }
        let models = cachedModels(account.accountId)
        if (!models) {
          const payload = await fetchModelPayload(account.cookie).catch(() => null)
          if (payload?.ok) models = cacheModels(account.accountId, mapModelList(payload.json))
        }
        const count = models ? Object.keys(models).length : null
        return {
          plan: user?.corpName || "WorkRally",
          user: user?.ecell || account.ecell || user?.name || account.name || undefined,
          // WorkRally's desktop plan is metered in credits shown in the app;
          // no endpoint reports a window, so no window is invented. A single
          // display-only window tells the user what the account can reach.
          windows: [
            {
              name: "内置模型",
              display: count === null ? "读取失败，请在 WorkRally 桌面端查看额度" : `${count} 个可用`,
              aside: true,
            },
          ],
          ...(count === null ? { error: "读取 WorkRally 模型列表失败，额度信息请在 WorkRally 桌面端查看。" } : {}),
        }
      },
    },

    // ------------------------------------------------------------ models
    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        // A signed-out provider shows the catalogue `config` declared.
        const base = provider?.models ?? fallbackModelMap()
        const account = decodeAccount(auth)
        if (!account) return markFallback(base, "还没有登录 WorkRally 账号；请在这个供应商上点登录。")

        const cached = cachedModels(account.accountId)
        if (cached) return cached

        let payload
        try {
          payload = await fetchModelPayload(account.cookie)
        } catch (e) {
          return markFallback(
            base,
            `读不到 WorkRally 的模型列表（${String(e?.message ?? e).slice(0, 120)}），先用内置清单。`,
          )
        }
        const verdict = payload.ok ? null : classifyFailure(payload.status, JSON.stringify(payload.json ?? ""))
        if (verdict?.verdict === "expired") {
          throw Object.assign(new Error("WorkRally 登录已失效，请重新登录这个账号。"), { signIn: "expired" })
        }
        const live = payload.ok ? mapModelList(payload.json) : null
        if (!live) {
          return markFallback(
            base,
            `WorkRally 没有返回可用的模型列表（HTTP ${payload.status}），先用内置清单。`,
          )
        }
        clearModelCache(account.accountId)
        return cacheModels(account.accountId, live)
      },
    },

    // ---------------------------------------------------------- session id
    "chat.headers": async (input, output) => {
      if (input?.model?.providerID !== PROVIDER_ID) return
      if (input?.sessionID) output.headers["x-workrally-session"] = input.sessionID
    },
  }
}

export default { id: PROVIDER_ID, server: WorkRallyAuthPlugin }

// Tests and scripts reach for these; the entry module's only *plugin* export
// is WorkRallyAuthPlugin above, and this object is not a function.
export const _internal = {
  PROVIDER_ID,
  PROVIDER_NAME,
  DEFAULT_MODEL_ID,
  MODELS_PATH,
  USER_PATH,
  accountOf,
  fetchUser,
  looksSignedIn,
}