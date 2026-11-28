// The Gemini web app (gemini.google.com) as a model provider, with the
// account's live picker list kept apart from the small local fallback.
// Model names are checked locally before any web request; session and
// catalog failures are reported as such instead of silently becoming a
// stale static list. See README.md.
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { renew, profileRoot, signIn } from "./browser.mjs"
import { CARBON, GeminiError, MODELS, Session, THINKING_NAMES, carbonDowngrade, thinkFor } from "./gemini.mjs"
import { completion, sse } from "./openai.mjs"
import { flatten } from "./prompt.mjs"

const ID = "gemini-web-plus"
const BASE = "https://gemini-web-plus.invalid/v1"
const ANONYMOUS = "anonymous"
const VISITOR = { "gemini-auto": MODELS["gemini-auto"] }
const MODELS_TTL = 10 * 60_000
const MODELS_TIMEOUT = 6_000
// magpie may give a provider.models hook only about two seconds. A slow
// first Google read is therefore raced and allowed to finish in the
// background; this invocation still gets a clearly marked fallback.
const MODELS_HOOK_WAIT = 1_500
const FELL_BACK = Symbol.for("magpie.fellBack")

const json = (status, message, type) =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

function variantsOf(m) {
  const out = {}
  for (const level of Array.isArray(m.thinking) ? m.thinking : []) {
    const name = THINKING_NAMES[level]
    if (name && !out[name]) out[name] = { reasoningEffort: name }
  }
  return out
}

// models are offered as text-only, or magpie would ask models.dev about
// Google's API models of similar ids
function models(table) {
  const out = {}
  for (const [id, m] of Object.entries(table)) {
    if (m.locked) continue
    const variants = variantsOf(m)
    out[id] = {
      name: m.name,
      limit: { context: 128000, output: 32768 },
      tool_call: true,
      reasoning: Object.keys(variants).length > 0,
      attachment: false,
      modalities: { input: ["text"], output: ["text"] },
      ...(Object.keys(variants).length ? { variants } : {}),
    }
  }
  return out
}

// cookiesOf reads an account's stored sign-in; anonymous has none
export function cookiesOf(auth) {
  if (!auth?.access || auth.access === ANONYMOUS) return null
  try {
    const v = JSON.parse(auth.access)
    return v?.cookies && typeof v.cookies === "object" ? v.cookies : null
  } catch {
    return null
  }
}

const modelNameOf = (body) =>
  String(body.model ?? "gemini-auto")
    .replace(/^models\//, "")
    .replace(/^(?:gemini-web-plus|gemini-web)\//, "")

const effortOf = (body) =>
  body.reasoningEffort ?? body.reasoning_effort ?? body.reasoning?.effort ?? body.output_config?.effort ?? body.thinking?.effort ?? body.thinking?.level ?? body.effort

const TIER_RANK = { free: 1, plus: 2, pro: 3, ultra: 4 }
const TIER_LABEL = { free: "Free/无 Google AI 付费档", plus: "Google AI Plus", pro: "Google AI Pro", ultra: "Google AI Ultra", unknown: "未知套餐" }
const tierLabel = (tier) => TIER_LABEL[tier] ?? TIER_LABEL.unknown
const requiredTier = (m) => (m.hex === CARBON ? "ultra" : m.mode === 3 || /\bneon\b/i.test(m.name ?? "") ? "pro" : null)

// Google's current plan matrix is explicit: Neon starts at AI Pro and
// Carbon at AI Ultra. Rows can still be present in the picker data for a
// lower tier, so the usage tier is authoritative for locked entries.
function applyEntitlements(table, usage) {
  const rank = TIER_RANK[usage?.tier] ?? 0
  if (!rank) return table
  const out = {}
  for (const [id, m] of Object.entries(table)) {
    const required = requiredTier(m)
    const need = required ? TIER_RANK[required] : 0
    out[id] = required && rank < need ? { ...m, locked: true, requiredTier: required, accountTier: usage.tier } : m
  }
  return out
}

function usageWindows(usage) {
  const out = []
  const percent = (ratio) => Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10))
  if (usage?.windows?.current) out.push({ name: "5-hour window", used: percent(usage.windows.current.usedRatio), ...(usage.windows.current.resetsAt ? { resetsAt: usage.windows.current.resetsAt } : {}) })
  if (usage?.windows?.weekly) out.push({ name: "weekly window", used: percent(usage.windows.weekly.usedRatio), ...(usage.windows.weekly.resetsAt ? { resetsAt: usage.windows.weekly.resetsAt } : {}) })
  if (usage?.credits != null) out.push({ name: "AI credits", amount: usage.credits, unit: "credits" })
  return out
}

function assertUpstream(model, final) {
  if (carbonDowngrade(model, final?.model))
    throw new GeminiError(`4 Carbon 需要 Google AI 付费档/Ultra，且当前账号的网页版入口必须真正解锁它；Gemini 实际返回的是 ${final.model}，说明请求被静默降级了。请换用已解锁的账号，或选择其他模型。`, {
      code: "paid_plan_required",
      status: 403,
    })
  return final
}

export function createPlugin({ client, fetchImpl = globalThis.fetch, newId, browser = { signIn, renew, profileRoot } } = {}) {
  // one Session and one catalog per account, kept across requests so the
  // page's tokens and the account's model list are not read per request
  const sessions = new Map()
  const catalogs = new Map()

  const catalogState = (key) => {
    let c = catalogs.get(key)
    if (!c) {
      c = { table: null, at: 0, error: null, pending: null, usage: null, usageError: null }
      catalogs.set(key, c)
    }
    return c
  }

  const sessionFor = (auth) => {
    const key = auth?.accountId || (cookiesOf(auth) ? auth.refresh : ANONYMOUS) || ANONYMOUS
    const cookies = cookiesOf(auth)
    let s = sessions.get(key)
    // a new sign-in of the same account replaces the one in memory
    if (s && s.storedAccess !== auth?.access && s.writtenAccess !== auth?.access) s = null
    if (!s) {
      catalogs.delete(key)
      s = new Session({
        cookies,
        fetchImpl,
        renew: cookies && auth?.refresh ? () => browser.renew(auth.refresh, { before: s.cookies ?? {} }) : null,
        onCookies: (c) => {
          const access = JSON.stringify({ cookies: c })
          s.writtenAccess = access
          client?.auth
            ?.set?.({ path: { id: ID }, body: { type: "oauth", access, refresh: auth?.refresh ?? "", expires: 0, accountId: auth?.accountId } })
            ?.catch?.(() => {})
        },
      })
      s.storedAccess = auth?.access
      sessions.set(key, s)
    }
    return { key, s }
  }

  const localCatalog = (key, s) => {
    if (!s.signedIn) return { table: VISITOR, read: true, source: "visitor", error: null, at: 0 }
    const c = catalogs.get(key)
    if (c?.table) {
      const fresh = Date.now() - c.at < MODELS_TTL
      return { table: c.table, read: true, source: fresh ? "live" : "stale", error: c.error, at: c.at, usage: c.usage }
    }
    return { table: MODELS, read: false, source: "fallback", error: c?.error ?? null, at: 0, usage: c?.usage ?? null }
  }

  const refreshCatalog = (key, s, { timeout = MODELS_TIMEOUT, force = false } = {}) => {
    const c = catalogState(key)
    if (!force && c.table && Date.now() - c.at < MODELS_TTL) return Promise.resolve({ table: c.table, read: true, source: "live", error: null, at: c.at })
    if (c.pending) return c.pending
    const p = (async () => {
      const signal = AbortSignal.timeout(timeout)
      try {
        let inspection = await s.modelCatalog({ signal })
        if (!Object.keys(inspection.models).length) {
          await s.validate({ signal })
          inspection = await s.modelCatalog({ signal })
        }
        if (Object.keys(inspection.models).length) {
          let usage = null
          try {
            usage = await s.usage({ signal })
          } catch (e) {
            c.usageError = e
          }
          c.usage = usage
          c.table = applyEntitlements(inspection.models, usage)
          c.at = Date.now()
          c.error = null
          return { table: c.table, read: true, source: "live", error: null, at: c.at, usage }
        }
        const detail = !inspection.rpc
          ? "响应里没有 otAQ7b 模型清单 RPC"
          : inspection.rows
            ? `解析到 ${inspection.rows} 行，但没有可使用的模型`
            : "响应可解析，但没有模型行"
        throw new GeminiError(`Gemini 模型清单为空或无法解析（${detail}）。/app 会话仍可响应，这通常是登录会话部分失效或 Google 网页版改版；请重新登录 Gemini 网页版 Plus。`, {
          code: "gemini_catalog_empty",
          status: 502,
        })
      } catch (e) {
        c.error = e
        if (e?.signIn || e?.code === "gemini_catalog_empty") throw e
        if (c.table) return { table: c.table, read: true, source: "stale", error: e, at: c.at }
        return { table: MODELS, read: false, source: "fallback", error: e, at: 0 }
      } finally {
        if (c.pending === p) c.pending = null
      }
    })()
    c.pending = p
    return p
  }

  const availableNames = (table) => Object.entries(table).filter(([, m]) => !m.locked).map(([id]) => id)

  const modelNotFound = (model, cat) => {
    const have = availableNames(cat.table).join("、")
    if (cat.source === "live")
      return json(404, `没有模型 ${model}。这个账号当前确认的 Gemini 网页版模型有：${have}。该模型要么不存在，要么没有这个账号的使用权限。`, "model_not_found")
    if (cat.source === "stale")
      return json(404, `没有模型 ${model}。本地缓存的模型清单有：${have}。它可能真不存在，也可能是缓存过期；请先在 magpie 里刷新模型列表。`, "model_not_found")
    if (cat.error?.signIn)
      return json(404, `没有模型 ${model}。当前只能看到内置兜底清单（${have}），因为登录会话已失效；这不是“模型真不存在”的可靠结论。请重新登录 Gemini 网页版 Plus 后再刷新模型列表。`, "model_not_found")
    if (cat.error?.code === "gemini_catalog_empty")
      return json(404, `没有模型 ${model}。当前只能看到内置兜底清单（${have}），因为真实模型清单读取失败：${cat.error.message}`, "model_not_found")
    if (cat.error)
      return json(404, `没有模型 ${model}。真实模型清单暂时不可读（${String(cat.error?.message ?? cat.error)}），当前只接受内置兜底模型：${have}。`, "model_not_found")
    return json(404, `没有模型 ${model}。真实模型清单尚未读取，当前只接受内置兜底模型：${have}。请先刷新 magpie 的模型列表；不要把这个本地 404 当成 Google 已下线该模型的证据。`, "model_not_found")
  }

  const failed = (e) => {
    if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
    if (e?.signIn) throw Object.assign(new Error(e.message), { signIn: "expired" })
    return json(e?.status ?? 502, String(e?.message ?? e), e?.code ?? "gemini_error")
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= { name: "Gemini 网页版 Plus", npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(MODELS), ...(cfg.provider[ID].models ?? {}) }
    },
    // each account is offered what its own model picker shows; a fallback
    // is marked as such and never used to explain away a dead session
    provider: {
      id: ID,
      async models(_given, { auth } = {}) {
        const { key, s } = sessionFor(auth)
        if (!s.signedIn) return models(VISITOR)
        const pending = refreshCatalog(key, s)
        let cat = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve(null), MODELS_HOOK_WAIT))])
        if (!cat) {
          pending.catch(() => {})
          const c = catalogs.get(key)
          cat = c?.table
            ? { table: c.table, read: true, source: Date.now() - c.at < MODELS_TTL ? "live" : "stale", error: c.error, at: c.at }
            : { table: MODELS, read: false, source: "fallback", error: c?.error ?? null, at: 0 }
        }
        const out = models(cat.table)
        if (cat.source !== "live") out[FELL_BACK] = true
        return out
      },
    },
    auth: {
      provider: ID,
      maxConcurrency: 2,
      methods: [
        {
          type: "oauth",
          label: "在单独的浏览器窗口登录 Google 账号",
          authorize: async () => ({
            url: "",
            method: "auto",
            instructions: "将打开一个单独的 Chrome 窗口（独立的配置，不影响你平时的浏览器）。请在其中登录 Google 账号，打开 Gemini 后窗口会自动关闭。",
            callback: async () => {
              const profile = join(browser.profileRoot(), randomBytes(6).toString("hex"))
              let cookies
              try {
                cookies = await browser.signIn(profile)
              } catch (e) {
                return { type: "failed", error: "打开浏览器失败：" + String(e?.message ?? e) }
              }
              if (!cookies) return { type: "failed", error: "五分钟内没有在窗口里登录 Google 账号，请再试一次。" }
              let t
              try {
                t = await new Session({ cookies, fetchImpl }).tokens({ signal: AbortSignal.timeout(20000) })
              } catch (e) {
                return { type: "failed", error: "登录后打开 Gemini 失败：" + String(e?.message ?? e) }
              }
              if (!t?.at) return { type: "failed", error: "Gemini 没有把这个窗口当成已登录，请再试一次。" }
              const who = t.email || "Google 账号"
              return { type: "success", access: JSON.stringify({ cookies }), refresh: profile, expires: 0, accountId: who, name: who }
            },
          }),
        },
        {
          type: "oauth",
          label: "不登录使用",
          authorize: async () => ({
            url: "",
            method: "auto",
            instructions: "不登录时，Gemini 网页版只给访客的模型（目前是 3.5 Flash-Lite）。",
            callback: async () => ({ type: "success", access: ANONYMOUS, refresh: "", expires: 0, accountId: ANONYMOUS, name: "访客（未登录）" }),
          }),
        },
      ],
      loader: async (getAuth) => ({
        baseURL: BASE,
        apiKey: "gemini-web-plus",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          const method = request ? request.method : init.method ?? "GET"
          if (url.origin !== new URL(BASE).origin || !url.pathname.endsWith("/chat/completions") || method !== "POST")
            return json(404, "Gemini 网页版 Plus 只提供 chat/completions。", "not_found")
          const signal = request ? request.signal : init.signal
          let body
          try {
            body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text())
          } catch {
            return json(400, "请求不是 JSON。", "invalid_request_error")
          }
          const auth = await getAuth()
          const { key, s } = sessionFor(auth)
          const model = modelNameOf(body)
          const cat = localCatalog(key, s)
          const m = cat.table[model]
          if (!m) return modelNotFound(model, cat)
          if (m.locked) {
            const required = m.requiredTier ? tierLabel(m.requiredTier) : "相应 Google AI 付费档"
            const current = m.accountTier || cat.usage?.tier ? `当前账号识别为 ${tierLabel(m.accountTier ?? cat.usage?.tier)}。` : ""
            return json(403, `模型 ${model} 需要 ${required}。${current}请升级或换用有该权益的账号；插件不会把它静默降级成其他模型。`, "paid_plan_required")
          }
          if (cat.error?.signIn) throw Object.assign(new Error(cat.error.message), { signIn: "expired" })
          const think = s.signedIn && m.hex ? thinkFor(m, effortOf(body)) : null
          const prompt = flatten(body)
          const id = "chatcmpl-" + Math.random().toString(36).slice(2)
          const promptTokens = () => Math.ceil(prompt.length / 3)
          // a visitor is given what Google gives visitors: no picker header
          const pick = s.signedIn ? { ...m, ...(think ? { think } : {}) } : {}
          const generate = async (onUpdate, sig) => assertUpstream(pick, await s.ask(prompt, { model: pick, signal: sig, onUpdate }))
          try {
            if (body.stream)
              return await sse({ id, model, signal, newId, promptTokens, ask: (onUpdate, sig) => generate(onUpdate, sig) })
            const final = await generate(null, signal)
            return Response.json(completion({ id, model, final, promptTokens: promptTokens(), newId }))
          } catch (e) {
            return failed(e)
          }
        },
      }),
      // Gemini's web app exposes no supported quota API here; the account
      // card still verifies whether the stored sign-in is alive.
      usage: async (getAuth) => {
        const auth = await getAuth()
        if (!auth) return { error: "未配置 Gemini 网页版 Plus 登录。", signIn: "expired", windows: [] }
        const { s } = sessionFor(auth)
        if (!s.signedIn) return { plan: "Gemini 网页版（访客）", user: "访客（未登录）", windows: [], signIn: "kept" }
        try {
          const signal = AbortSignal.timeout(8000)
          const t = await s.validate({ signal })
          const user = t.email || auth.accountId || "Google 账号"
          try {
            const usage = await s.usage({ signal })
            return { plan: tierLabel(usage.tier), user, windows: usageWindows(usage), signIn: "kept" }
          } catch (e) {
            return { plan: "Gemini 网页版（套餐读取失败）", user, windows: [], signIn: "kept", error: `Gemini 套餐/用量读取失败：${String(e?.message ?? e)}` }
          }
        } catch (e) {
          if (e?.signIn) return { error: String(e.message ?? e), signIn: "expired", windows: [] }
          return { error: `Gemini 会话状态检查失败：${String(e?.message ?? e)}`, signIn: "kept", windows: [] }
        }
      },
    },
  }
}

export default async function GeminiWebPlusProvider({ client } = {}) {
  return createPlugin({ client })
}

export const _internal = { createPlugin, models, BASE, ID, GeminiError, modelNameOf, effortOf, assertUpstream }
