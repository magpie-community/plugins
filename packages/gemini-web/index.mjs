import { enterpriseModels, enterprisePage } from "./enterprise-page.mjs"
import { enterpriseChat } from "./enterprise-http.mjs"
import { neonPage } from "./neon-page.mjs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { AUTO_BROWSER, autoOption, browserCandidates, browserName, browserSelectEntries, cdpConfig, findBrowser, profileRoot, renew, signIn, validateBrowserExecutable } from "./browser.mjs"
import { GeminiError, KNOWN, MODELS, Session, safeFetch } from "./gemini.mjs"
import { checkCredits } from "./credits.mjs"
import { completion, sse } from "./openai.mjs"
import { TOOL_LIMIT_CORRECTION, flatten, toolsOn } from "./prompt.mjs"
import { brokenToolRetryMessage, claimsToolLimit, hasToolCall, heldFrom, parse } from "./tool-calls.mjs"

const ID = "gemini-web", BASE = "https://gemini-web.invalid/v1", ANONYMOUS = "anonymous"
const VISITOR = { "gemini-auto": MODELS["gemini-auto"] }, HOLD_SHORT = 240, HOLD_LONG = 1200
const held = (text) => !hasToolCall(text) && text.length <= HOLD_LONG && (text.length < HOLD_SHORT || claimsToolLimit(text))

// Retry once (unseen if nothing streamed yet) when a tool-enabled reply either
// falsely claims tool calls are exhausted or writes a tool call that cannot be read.
async function askOnce(ask, prompt, { tools, toolList, toolChoice, onUpdate, signal } = {}) {
  if (!tools) return ask(prompt, { onUpdate, signal })
  let shown = false
  const hold = (r) => {
    const t = r.text ?? ""
    if (!shown && (held(t) || heldFrom(t) === 0)) {
      if (r.reasoning) onUpdate?.({ text: "", reasoning: r.reasoning })
      return
    }
    shown = true; onUpdate?.(r)
  }
  const first = await ask(prompt, { onUpdate: hold, signal }), text = first.text ?? ""
  if (shown) return first
  const parsed = parse(text, undefined, { tools: toolList, toolChoice })
  if (parsed.calls.length) return first
  if (text.length <= HOLD_LONG && claimsToolLimit(text)) {
    return ask(prompt + "\n\n" + TOOL_LIMIT_CORRECTION, { onUpdate, signal })
  }
  if (parsed.broken) {
    return ask(prompt + "\n\n" + brokenToolRetryMessage(toolChoice, toolList), { onUpdate, signal })
  }
  return first
}

const json = (status, message, type) => new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })
// The Web app publishes no token limits, so these are measured here (see README): 1,520,000
// characters were read in full as 317,960 prompt tokens, and a 40,000-word answer reached 43,255
// completion tokens in 854 s. The published numbers keep headroom - about 80% of the context and
// an output that finishes well inside the 1200 s answer deadline - because the ceiling follows the
// content, not a character count (a dense Chinese prompt is refused at 600,000 characters).
export const WEB_LIMITS = { context: 262_144, output: 40_000 }
// Expose text-only modalities so magpie does not look up similarly named Google API models on models.dev.
const models = (table) => Object.fromEntries(Object.entries(table).map(([id, m]) => [id, { name: m.name, limit: { ...WEB_LIMITS }, tool_call: true, reasoning: false, attachment: false, modalities: { input: ["text"], output: ["text"] } }]))

const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "application/json": "json" }
const dataFile = (url, name, mime, index) => {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(url ?? ""))
  if (!m) return null
  const type = String(mime || m[1] || "application/octet-stream")
  let bytes
  try { bytes = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8") } catch { return null }
  if (!bytes.length) return null
  const ext = MIME_EXT[type] ?? (type.split("/")[1] || "bin")
  return { name: name || `file-${index}.${ext}`, mime: type, bytes }
}
// A data URL in an OpenAI-style message is a file for the task workspace; other URLs are left alone.
function filesOf(body) {
  const out = []
  for (const msg of Array.isArray(body?.messages) ? body.messages : []) {
    if (!Array.isArray(msg?.content)) continue
    for (const part of msg.content) {
      if (!part || typeof part !== "object") continue
      const push = (f) => { if (f) out.push(f) }
      if (part.type === "image_url") push(dataFile(part.image_url?.url ?? part.image_url, part.name, null, out.length + 1))
      else if (part.type === "input_image") push(dataFile(part.image_url ?? part.url, part.name, null, out.length + 1))
      else if (part.type === "file" || part.type === "input_file") push(dataFile(part.file?.file_data ?? part.file_data, part.file?.filename ?? part.name, part.file?.mime_type ?? part.mime_type, out.length + 1))
    }
  }
  return out
}

export function cookiesOf(auth) {
  if (!auth?.access || auth.access === ANONYMOUS) return null
  try { const v = JSON.parse(auth.access); return v?.cookies && typeof v.cookies === "object" ? v.cookies : null } catch { return null }
}

const signedIn = async (cookies, fetchImpl, signal) => {
  const timeout = AbortSignal.timeout(20000)
  const t = await new Session({ cookies, fetchImpl }).page(signal ? AbortSignal.any([signal, timeout]) : timeout)
  return t.at && t.bl ? t : null
}
const hostOf = (u) => { try { return new URL(u).hostname } catch { return "" } }

export function signInFailure(r, minutes = 5) {
  const why = r?.error ? `（${r.error}）` : ""
  if (r?.state === "local_timeout") return `${minutes} 分钟内未完全退出专用浏览器。请重新登录，在进入 Gemini 后退出浏览器（macOS 按 Cmd+Q）。`
  if (r?.state === "local_canceled") return "已取消登录。"
  if (r?.state === "local_crash") return "专用浏览器意外退出，请重新登录。"
  if (r?.state === "local_no_session") return "专用浏览器退出后未找到已保存的 Google 登录会话。请重新登录，确认 Gemini 已识别你的账号后再退出浏览器。"
  if (r?.state === "local_refused") return `Gemini 未接受这次登录会话${why}。请重新登录，确认 Gemini 已识别你的账号后再退出浏览器。如果浏览器和 magpie 走的网络或代理不同，请让它们使用同一个出口。`
  if (r?.state === "away") { const at = hostOf(r.url); return `窗口没有打开 Gemini${at ? `，停在了 ${at}` : ""}${why}。请再试一次，登录后按提示继续，等 Gemini 打开后窗口会自己关闭。` }
  if (r?.state === "refused") return `窗口里已打开 Gemini，但 magpie 用这次登录读 Gemini 时没有被认作已登录${why}。如果浏览器和 magpie 走的网络或代理不同，请让它们走同一个出口后再试。`
  return r?.closed ? "窗口在登录 Google 账号前被关闭了，请再试一次。" : `${minutes} 分钟内没有在窗口里登录 Google 账号，请再试一次。`
}

// Sign-in waits 8 minutes, local or remote (local was 5 before #2769; remote
// was 20, which outlasts magpie's 10-minute wait, plugins#2771). The first
// argument stays so callers can still pass the CDP url.
export function loginTimeout(_cdpURL, value = process.env.GEMINI_WEB_LOGIN_TIMEOUT_MIN) {
  const minutes = Number.parseInt(String(value ?? ""), 10)
  return (Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 8) * 60_000
}

export function createPlugin({
  client, fetchImpl = safeFetch, newId, browser = { signIn, renew, profileRoot }, browserList,
  neonCdpURL = (process.env.GEMINI_WEB_NEON_CDP || "").trim(),
  cdpURL = (process.env.GEMINI_WEB_BROWSER_CDP || "").trim(),
  defaultBrowser, magpie, credits,
  workspace = { page: enterprisePage, models: enterpriseModels, chat: enterpriseChat },
} = {}) {
  const sessions = new Map(), tables = new Map(), unread = new Map(), listing = new Map()
  const remote = cdpConfig(cdpURL), timeout = loginTimeout(cdpURL)
  // Lazy and memoized: a host that reads prompts while loading must not start a synchronous default-browser probe.
  let prompt
  const prompts = () => prompt ??= (() => {
    if (cdpURL) return []
    let list = []
    try { list = browserList ? browserList() : browserCandidates(process.platform, process.env, { ...(defaultBrowser !== undefined ? { defaultBrowser } : {}) }) } catch {}
    const entries = Array.isArray(list) ? browserSelectEntries(list) : []
    // One browser needs no choice; 0 lets sign-in report the missing browser.
    return entries.length >= 2 ? [{ type: "select", key: "browser", message: "用哪个浏览器打开登录窗口？", options: [autoOption, ...entries] }] : []
  })()

  const sessionFor = (auth) => {
    const cookies = cookiesOf(auth), ctxId = auth?.metadata?.browserContextId || ""
    const key = auth?.accountId || (cookies ? (auth.refresh || ctxId) : ANONYMOUS) || ANONYMOUS
    let s = sessions.get(key)
    if (s && s.storedAccess !== auth?.access && s.writtenAccess !== auth?.access) s = null
    if (!s) {
      let metadata = auth?.metadata
      // auth.set replaces the whole entry, so the context and cookies must be saved together.
      const save = async (c, nextMetadata) => {
        const access = JSON.stringify({ cookies: c })
        if (s.writtenAccess === access && nextMetadata === metadata) return
        const body = { type: "oauth", access, refresh: auth?.refresh ?? "", expires: 0, accountId: auth?.accountId }
        if (nextMetadata) body.metadata = nextMetadata
        const result = await client?.auth?.set?.({ path: { id: ID }, body })
        if (result?.error) throw result.error
        s.writtenAccess = access
      }
      const renewCdp = () => browser.renew("", {
        before: s.cookies, cdpURL: remote.cdp, browserContextId: metadata.browserContextId,
        onRecovered: async (fresh, browserContextId) => {
          const page = await signedIn(fresh, fetchImpl)
          if (!page || (auth.accountId?.includes("@") && page.email.toLowerCase() !== auth.accountId.toLowerCase())) return false
          const next = { ...metadata, browserContextId }
          await save({ ...s.cookies, ...fresh }, next)
          if (!auth.accountId && !auth.refresh) {
            sessions.delete(metadata.browserContextId)
            sessions.set(browserContextId, s)
          }
          metadata = next
          return true
        },
      })
      // Keep CDP accounts bound to CDP and local accounts bound to local profiles so env changes never cross modes.
      const renewFn = !cookies ? null
        : ctxId ? (remote.cdp ? renewCdp : null)
        : (!remote.cdp && auth?.refresh ? async () => {
          const pinned = auth?.metadata?.browser
          // A pick that was uninstalled cannot silently fall back to another browser for this profile.
          if (pinned) {
            try { validateBrowserExecutable(pinned) }
            catch { throw new GeminiError(`续期浏览器不可用：${pinned}。请重新登录并选择一个本机可用的浏览器。`, { code: "gemini_signed_out", status: 401, signIn: true }) }
          }
          return browser.renew(auth.refresh, { before: s.cookies ?? {}, browser: pinned })
        } : null)
      s = new Session({
        cookies, fetchImpl, renew: renewFn,
        onCookies: (c) => save(c, metadata).catch(() => {}),
      })
      s.storedAccess = auth?.access; sessions.set(key, s)
    }
    return { key, s }
  }

  const enterpriseFor = (auth, signal) => ({ account: auth.accountId, profile: auth.refresh, browser: auth.metadata?.browser || defaultBrowser || findBrowser(), signal })
  const ENTERPRISE_FALLBACK = { "gemini-auto": MODELS["gemini-auto"] }

  const listFor = async (auth) => {
    const { key, s } = sessionFor(auth)
    if (!s.signedIn) return { table: VISITOR, read: true }
    if (!listing.has(key)) {
      listing.set(key, (async () => {
        let enterpriseAccount = false
        try {
          enterpriseAccount = await s.isEnterprise({ signal: AbortSignal.timeout(20000) })
          // Workspace accounts carry their model list in the Enterprise page HTML (resolvedModels);
          // the picker menu is the fallback. There is no otAQ7b list to read for them.
          let read
          if (enterpriseAccount) {
            const t = await s.tokens({ signal: AbortSignal.timeout(20000) }).catch(() => null)
            read = t?.models ?? await workspace.models(enterpriseFor(auth, AbortSignal.timeout(120_000)))
          } else read = await s.models({ signal: AbortSignal.timeout(20000) })
          tables.set(key, read); unread.delete(key); return { table: read, read: true }
        }
        catch (e) { if (!tables.has(key)) unread.set(key, String(e?.message ?? e)) }
        return { table: tables.get(key) ?? (enterpriseAccount ? ENTERPRISE_FALLBACK : MODELS), read: tables.has(key) }
      })().finally(() => listing.delete(key)))
    }
    return listing.get(key)
  }

  const checkin = async getAuth => {
    const account = await getAuth()
    return checkCredits(account, cookiesOf(account)?.["__Secure-1PSID"], magpie.checkinActionRequired === true, credits)
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}; cfg.provider[ID] ??= { name: "Gemini 网页版", npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(MODELS), ...(cfg.provider[ID].models ?? {}) }
    },
    provider: {
      id: ID,
      async models(_given, { auth } = {}) {
        const { table, read } = await listFor(auth), out = models(table)
        if (!read) out[Symbol.for("magpie.fellBack")] = true
        return out
      },
    },
    auth: {
      provider: ID, maxConcurrency: 2,
      ...(magpie ? { checkin } : {}),
      methods: [
        {
          type: "oauth", label: cdpURL ? "在共享浏览器中登录 Google 账号" : "在单独的浏览器窗口登录 Google 账号", get prompts() { return prompts() },
          authorize: async (inputs) => ({
            url: "", method: "auto", instructions: remote.instructions,
            callback: async (_code, { signal } = {}) => {
              if (remote.error) return { type: "failed", error: remote.error }
              const picked = typeof inputs?.browser === "string" ? inputs.browser.trim() : ""
              const explicit = picked && picked !== AUTO_BROWSER ? picked : undefined
              if (explicit && !remote.cdp) {
                try { validateBrowserExecutable(explicit) } catch (e) { return { type: "failed", error: e.message } }
              }
              const profile = remote.cdp ? "" : join(browser.profileRoot(), randomBytes(6).toString("hex"))
              let r
              try {
                r = await browser.signIn(profile, {
                  timeout, ready: (cookies, validationSignal) => signedIn(cookies, fetchImpl, validationSignal),
                  browser: explicit, cdpURL: remote.cdp, signal: remote.cdp ? undefined : signal,
                })
              }
              catch (e) { return { type: "failed", error: "打开浏览器失败：" + String(e?.message ?? e) } }
              if (!r?.cookies) return { type: "failed", error: signInFailure(r, timeout / 60_000) }
              const who = r.ready.email || "Google 账号"
              // Only an explicit pick is pinned: automatic discovery stays free to follow a changed default browser.
              const metadata = { ...(explicit ? { browser: explicit } : {}), ...(r.browserContextId ? { browserContextId: r.browserContextId } : {}) }
              return { type: "success", access: JSON.stringify({ cookies: r.cookies }), refresh: profile, expires: 0, accountId: who, name: who, ...(Object.keys(metadata).length ? { metadata } : {}) }
            },
          }),
        },
        {
          type: "oauth", label: "不登录使用",
          authorize: async () => ({ url: "", method: "auto", instructions: "不登录时，Gemini 网页版只给访客的模型（目前是 3.5 Flash-Lite）。", callback: async () => ({ type: "success", access: ANONYMOUS, refresh: "", expires: 0, accountId: ANONYMOUS, name: "访客（未登录）" }) }),
        },
      ],
      loader: async (getAuth) => ({
        baseURL: BASE, apiKey: "gemini-web",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input)), method = request ? request.method : init.method ?? "GET"
          if (url.origin !== new URL(BASE).origin || !url.pathname.endsWith("/chat/completions") || method !== "POST") return json(404, "Gemini 网页版只提供 chat/completions。", "not_found")
          const signal = request ? request.signal : init.signal
          let body
          try { body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text()) }
          catch { return json(400, "请求不是 JSON。", "invalid_request_error") }
          const auth = await getAuth(), { key, s } = sessionFor(auth), model = String(body.model ?? "gemini-auto").replace(/^gemini-web\//, "")
          // Workspace accounts are sent to enterprise.gemini.google.com; its replies come from the TaskService BidiStream over direct HTTP.
          let enterprise = false
          if (s.signedIn) {
            try { enterprise = await s.isEnterprise({ signal }) }
            catch (err) {
              if (err?.signIn) throw Object.assign(new Error(err.message), { signIn: "expired" })
              if (err?.name === "AbortError" || err?.name === "TimeoutError" || err?.code === "gemini_blocked") throw err
            }
          }
          if (enterprise && !tables.has(key)) await listFor(auth)
          let table = s.signedIn ? (tables.get(key) ?? (enterprise ? ENTERPRISE_FALLBACK : MODELS)) : VISITOR
          if (!table[model] && s.signedIn && !tables.has(key)) table = (await listFor(auth)).table
          const unknown = s.signedIn && !tables.has(key) && !enterprise, m = table[model] ?? (unknown ? KNOWN[model] : undefined)
          if (!m) {
            const why = unknown && unread.has(key) ? `没能读到这个账号的模型列表：${unread.get(key)}。插件知道的模型有` : "这个账号的 Gemini 网页版模型有"
            return json(404, `没有模型 ${model}。${why}：${Object.keys(unknown ? KNOWN : table).join("、")}。`, "model_not_found")
          }
          const files = filesOf(body)
          if (files.length && !enterprise) return json(400, "这个账号走消费版 Gemini 网页版，附件只能随 Workspace（Enterprise）账号提交。", "unsupported_attachment")
          const flat = flatten(body)
          const prompt = files.length ? flat.replace(/\[(?:image|file) omitted: only text reaches this model\]/g, "") : flat
          const id = "chatcmpl-" + Math.random().toString(36).slice(2), promptTokens = () => Math.ceil(prompt.length / 3)
          const tools = toolsOn(body)
          const ask = model === "gemini-neon" && s.signedIn && neonCdpURL
            ? (text, o) => neonPage(text, auth.accountId, { ...o, endpoint: neonCdpURL })
            : enterprise
              ? async (text, o) => {
                s.rotateIfDue?.()
                const call = () => workspace.chat(text, { cookies: s.cookies, project: s.tok?.project ?? "", serverToken: s.tok?.serverToken ?? "", model, files, signal: o.signal, onUpdate: o.onUpdate, fetchImpl })
                try { return await call() }
                catch (err) {
                  if (!err?.signIn || o.signal?.aborted) throw err
                  // Workspace cookies refresh like the consumer path: renew, re-read the page tokens, retry once.
                  await s.renew?.(o.signal).catch(() => {})
                  await s.tokens({ signal: o.signal, force: true }).catch(() => {})
                  return await call()
                }
              }
              : (text, o) => s.ask(text, { ...o, model: s.signedIn ? m : {} })
          const toolList = tools ? body.tools : undefined
          const toolChoice = tools ? body.tool_choice : undefined
          try {
            if (body.stream) return await sse({ id, model, signal, newId, promptTokens, tools: toolList, toolChoice, ask: (onUpdate, sig) => askOnce(ask, prompt, { tools, toolList, toolChoice, onUpdate, signal: sig }) })
            return Response.json(completion({ id, model, final: await askOnce(ask, prompt, { tools, toolList, toolChoice, signal }), promptTokens: promptTokens(), newId, tools: toolList, toolChoice }))
          } catch (e) {
            if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
            if (e?.signIn) throw Object.assign(new Error(e.message), { signIn: "expired" })
            return json(e?.status ?? 502, String(e?.message ?? e), e?.code ?? "gemini_error")
          }
        },
      }),
    },
  }
}
const CREDITS_ACTION = {
  id: "ai-studio-credits", label: "AI Studio API credits", labels: { zh: "AI Studio API 抵扣金" },
  confirm: "Open Google’s AI Studio credit instructions in your default browser? Check the primary subscriber account and keep Auto-apply checked for future monthly credits.",
  confirms: { zh: "在默认浏览器中打开 AI Studio 抵扣金领取说明？请确认登录的是主订阅账号，首次领取时保留自动应用选项，后续抵扣金将按月入账。" },
}
// OpenCode 2.x reads prompts synchronously while registering its transform, so its load must not probe the registry.
const readsPromptsAtSetup = (input) => Boolean(input) && "project" in input && input.project && typeof input.project === "object" &&
  input.project.id === undefined && input.serverUrl === undefined && !input.magpie

export default async function GeminiWebProvider(input = {}) {
  const { client, magpie } = input
  const plugin = createPlugin({ client, magpie, ...(readsPromptsAtSetup(input) ? { defaultBrowser: null } : {}) })
  if (!magpie?.cardActions) return plugin
  plugin.auth.usage = async (getAuth) => { const a = await getAuth(); return { user: a?.accountId, signIn: "kept", windows: [], actions: cookiesOf(a) ? [CREDITS_ACTION] : [] } }
  plugin.auth.action = async (getAuth, _provider, { id }) => {
    if (id !== CREDITS_ACTION.id || !cookiesOf(await getAuth())) throw new Error("此账号无法打开 AI Studio 抵扣金领取说明。")
    return { url: "https://aistudio.google.com/docs/google-ai-plans", message: "In AI Studio, select Claim monthly credits and keep Auto-apply checked.", messages: { zh: "在 AI Studio 中选择「Claim monthly credits」，保留自动应用选项。" } }
  }
  return plugin
}
export const _internal = { createPlugin, loginTimeout, models, BASE, ID, GeminiError, browserName, askOnce }
