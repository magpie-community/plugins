import { realpathSync } from "node:fs"
// The Gemini web app (gemini.google.com) as a model provider. Each request
// is one POST to the app's own StreamGenerate endpoint, read as it
// streams: no local server, no browser per request, no file upload. A
// Google account is signed in through a browser window of the plugin's
// own; without one the app still answers, with the model Google gives
// visitors. The client's tools are asked for as <tool_call> text blocks
// and given back as OpenAI tool_calls. See README.md.
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { BASE as AS_BASE, ID as AS_ID, KNOWN as AS_KNOWN, createAistudio, models as asModels } from "./aistudio.mjs"
import { browserCandidates, renew, profileRoot, signIn } from "./browser.mjs"
import { creditHooks } from "./credits.mjs"
import { GeminiError, KNOWN, MODELS, Session } from "./gemini.mjs"
import { completion, sse } from "./openai.mjs"
import { TOOL_LIMIT_CORRECTION, claimsToolLimit, flatten, parse, toolsOn } from "./prompt.mjs"

const ID = "gemini-web"
const BASE = "https://gemini-web.invalid/v1"
const ANONYMOUS = "anonymous"
const VISITOR = { "gemini-auto": MODELS["gemini-auto"] }

// a reply that says its tool calls are used up (claimsToolLimit) is held
// back while it is short: the first HOLD_SHORT characters are held until
// they are known to say no such thing, and a reply that says it, up to
// HOLD_LONG characters, is held to its end and asked for again, once
const HOLD_SHORT = 240
const HOLD_LONG = 1200

// held says text can't be shown yet: it is short, and may say its tool
// calls are used up (or does), with no call in it
const held = (text) => !/<tool_call>|^\s*\{\s*"tool_calls"/m.test(text) && text.length <= HOLD_LONG && (text.length < HOLD_SHORT || claimsToolLimit(text))

// askOnce asks, and when the reply says its tool calls are used up instead
// of calling one, with nothing of it shown yet, asks once more with the
// correction after the prompt. What the second ask answers goes back as it
// is. Without tools nothing is held.
async function askOnce(ask, prompt, { tools, onUpdate, signal } = {}) {
  if (!tools) return ask(prompt, { onUpdate, signal })
  let shown = false
  const hold = (r) => {
    if (!shown && held(r.text ?? "")) {
      // thinking goes on as it comes; the text waits
      if (r.reasoning) onUpdate?.({ text: "", reasoning: r.reasoning })
      return
    }
    shown = true
    onUpdate?.(r)
  }
  const first = await ask(prompt, { onUpdate: hold, signal })
  const text = first.text ?? ""
  if (shown || text.length > HOLD_LONG || !claimsToolLimit(text) || parse(text).calls.length) return first
  return ask(prompt + "\n\n" + TOOL_LIMIT_CORRECTION, { onUpdate, signal })
}

const json = (status, message, type) =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

// models are offered as text-only, or magpie would ask models.dev about
// Google's API models of similar ids
function models(table) {
  const out = {}
  for (const [id, m] of Object.entries(table))
    out[id] = {
      name: m.name,
      limit: { context: 128000, output: 32768 },
      tool_call: true,
      reasoning: false,
      attachment: false,
      modalities: { input: ["text"], output: ["text"] },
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

// signedIn is the read that ends the sign-in window: Gemini's /app page
// with the window's cookies, which names an XSRF token only when Gemini
// takes them as signed in. It never rotates the cookies: the window's
// browser still holds the same session.
async function signedIn(cookies, fetchImpl) {
  const t = await new Session({ cookies, fetchImpl }).page(AbortSignal.timeout(20000))
  return t.at && t.bl ? t : null
}

const hostOf = (u) => {
  try {
    return new URL(u).hostname
  } catch {
    return ""
  }
}

// signInFailure says why a sign-in window ended without an account. None
// of these is an expired sign-in: the account was never taken.
export function signInFailure(r) {
  const why = r?.error ? `（${r.error}）` : ""
  switch (r?.state) {
    case "away": {
      const at = hostOf(r.url)
      return `窗口没有打开 Gemini${at ? `，停在了 ${at}` : ""}${why}。请再试一次，登录后按提示继续，等 Gemini 打开后窗口会自己关闭。`
    }
    case "refused":
      return `窗口里已打开 Gemini，但 magpie 用这次登录读 Gemini 时没有被认作已登录${why}。如果浏览器和 magpie 走的网络或代理不同，请让它们走同一个出口后再试。`
    default:
      return r?.closed ? "窗口在登录 Google 账号前被关闭了，请再试一次。" : "五分钟内没有在窗口里登录 Google 账号，请再试一次。"
  }
}

/** The browser's display name for a select prompt: Chrome/Edge/Chromium/Brave. */
function browserName(path) {
  const base = String(path ?? "").split(/[\\/]/).pop() ?? ""
  const stem = base.replace(/\.exe$/i, "")
  // macOS names the executable after the app ("Microsoft Edge"), Windows uses
  // msedge.exe: match both, and keep "knowledge" from reading as Edge.
  const lower = stem.toLowerCase()
  if (lower === "msedge" || /(^|[^a-z])edge([^a-z]|$)/.test(lower)) return "Edge"
  if (lower.includes("chromium")) return "Chromium"
  if (lower.includes("brave")) return "Brave"
  if (lower.includes("chrome")) return "Chrome"
  return stem
}

/** Select options: realpath-deduplicate, then label by browser name (suffix collisions). */
function browserSelectEntries(paths) {
  const seen = new Set()
  const installs = new Set()
  const entries = []
  for (const p of paths) {
    let real = p
    try { real = realpathSync(p) } catch {}
    const key = real || p
    if (seen.has(key)) continue
    seen.add(key)
    const label = browserName(p)
    // One install can have more than one entry point (Brave's /usr/bin
    // wrapper and its own binary in /opt/brave.com/brave): the same browser
    // in the same directory is one choice, not two same-named ones.
    const cut = Math.max(real.lastIndexOf("/"), real.lastIndexOf("\\"))
    const install = `${label}\u0000${cut >= 0 ? real.slice(0, cut) : real}`
    if (installs.has(install)) continue
    installs.add(install)
    entries.push({ value: p, hint: p, label })
  }
  const counts = new Map()
  for (const e of entries) counts.set(e.label, (counts.get(e.label) ?? 0) + 1)
  const used = new Map()
  for (const e of entries) {
    if ((counts.get(e.label) ?? 0) > 1) {
      const n = (used.get(e.label) ?? 0) + 1
      used.set(e.label, n)
      e.label = e.label + " " + n
    }
  }
  return entries
}

export function createPlugin({ client, fetchImpl = globalThis.fetch, newId, browser = { signIn, renew, profileRoot }, browserList, credits } = {}) {
  // one Session per account, kept across requests so the page's tokens
  // and the account's model list are read once, not per request
  const sessions = new Map()
  const tables = new Map()
  // why the account's list couldn't be read, while no read has worked
  const unread = new Map()

  /** 浏览器选择 prompt 的 options：本机真实存在的浏览器（Chrome 优先）。 */
  const browserSelectOptions = (() => {
    try {
      const list = browserList ? browserList() : browserCandidates()
      if (Array.isArray(list) && list.length) return browserSelectEntries(list)
    } catch {
      /* no candidate list -> no options; the sign-in error is the real message */
    }
    return undefined
  })()

  // One browser -> no prompt: the host draws a button per option and would
  // only offer the single choice again. Two or more -> the user picks which
  // one; none -> the host maps a select prompt's options list, and the
  // sign-in's own error is the message worth showing.
  const browserPrompt = Array.isArray(browserSelectOptions) && browserSelectOptions.length >= 2
    ? [{ type: "select", key: "browser", message: "用哪个浏览器打开登录窗口？", options: browserSelectOptions }]
    : []

  const sessionFor = (auth) => {
    const key = auth?.accountId || (cookiesOf(auth) ? auth.refresh : ANONYMOUS) || ANONYMOUS
    const cookies = cookiesOf(auth)
    let s = sessions.get(key)
    // a new sign-in of the same account replaces the one in memory
    if (s && s.storedAccess !== auth?.access && s.writtenAccess !== auth?.access) s = null
    if (!s) {
      s = new Session({
        cookies,
        fetchImpl,
        renew: cookies && auth?.refresh ? () => browser.renew(auth.refresh, { before: s.cookies ?? {}, browser: auth?.metadata?.browser }) : null,
        onCookies: (c) => {
          const access = JSON.stringify({ cookies: c })
          s.writtenAccess = access
          client?.auth
            ?.set?.({
              path: { id: ID },
              // the host replaces the entry wholesale: keep the browser the
              // sign-in picked, or the next renewal falls back to a default
              body: { type: "oauth", access, refresh: auth?.refresh ?? "", expires: 0, accountId: auth?.accountId, ...(auth?.metadata ? { metadata: auth.metadata } : {}) },
            })
            ?.catch?.(() => {})
        },
      })
      s.storedAccess = auth?.access
      sessions.set(key, s)
    }
    return { key, s }
  }

  const tableFor = (key, s) => (s.signedIn ? tables.get(key) ?? MODELS : VISITOR)

  // the account's list, read once for everyone asking: magpie's listing
  // and a request for a model not in the table yet share one read
  const listing = new Map()
  const listFor = async (auth) => {
    const { key, s } = sessionFor(auth)
    if (!s.signedIn) return { table: VISITOR, read: true }
    let p = listing.get(key)
    if (!p) {
      p = (async () => {
        try {
          const read = await s.models({ signal: AbortSignal.timeout(20000) })
          tables.set(key, read)
          unread.delete(key)
          return { table: read, read: true }
        } catch (e) {
          if (!tables.has(key)) unread.set(key, String(e?.message ?? e))
        }
        return { table: tables.get(key) ?? MODELS, read: tables.has(key) }
      })().finally(() => listing.delete(key))
      listing.set(key, p)
    }
    return p
  }

  const failed = (e) => {
    if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
    if (e?.signIn) throw Object.assign(new Error(e.message), { signIn: "expired" })
    return json(e?.status ?? 502, String(e?.message ?? e), e?.code ?? "gemini_error")
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= { name: "Gemini 网页版", npm: "@ai-sdk/openai-compatible", api: BASE }
      cfg.provider[ID].models = { ...models(MODELS), ...(cfg.provider[ID].models ?? {}) }
    },
    // each account is offered what its own model picker shows
    provider: {
      id: ID,
      async models(_given, { auth } = {}) {
        const { table, read } = await listFor(auth)
        const out = models(table)
        if (!read) out[Symbol.for("magpie.fellBack")] = true
        return out
      },
    },
    auth: {
      provider: ID,
      maxConcurrency: 2,
      // A Google AI plan's monthly API credits belong to the account signed
      // in here: magpie's daily check-in claims them through AI Studio's own
      // dialog, with a random 0-6 hours before the day's first look.
      checkin: async (getAuth) => {
        const auth = await getAuth()
        if (!cookiesOf(auth) || !auth?.refresh)
          return { outcome: "inactive", message: "领取抵扣金需要先用 Google 账号登录；访客没有可领取的订阅抵扣金。" }
        return await creditHooks(credits).checkin(auth)
      },
      methods: [
        {
          type: "oauth",
          label: "在单独的浏览器窗口登录 Google 账号",
          prompts: browserPrompt,
          authorize: async (inputs) => ({
            url: "",
            method: "auto",
            instructions: "将打开一个单独的浏览器窗口（独立的配置，不影响你平时的浏览器）。请在其中登录 Google 账号；途中的提示页照常继续，Gemini 打开并认出登录后窗口会自动关闭。",
            callback: async () => {
              const profile = join(browser.profileRoot(), randomBytes(6).toString("hex"))
              let r
              try {
                r = await browser.signIn(profile, { ready: (cookies) => signedIn(cookies, fetchImpl), browser: typeof inputs?.browser === "string" && inputs.browser.trim() ? inputs.browser.trim() : undefined })
              } catch (e) {
                return { type: "failed", error: "打开浏览器失败：" + String(e?.message ?? e) }
              }
              if (!r?.cookies) return { type: "failed", error: signInFailure(r) }
              const { cookies, ready: t } = r
              const who = t.email || "Google 账号"
              const picked = typeof inputs?.browser === "string" && inputs.browser.trim() ? inputs.browser.trim() : undefined
              return { type: "success", access: JSON.stringify({ cookies }), refresh: profile, expires: 0, accountId: who, name: who, ...(picked ? { metadata: { browser: picked } } : {}) }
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
        apiKey: "gemini-web",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          const method = request ? request.method : init.method ?? "GET"
          if (url.origin !== new URL(BASE).origin || !url.pathname.endsWith("/chat/completions") || method !== "POST")
            return json(404, "Gemini 网页版只提供 chat/completions。", "not_found")
          const signal = request ? request.signal : init.signal
          let body
          try {
            body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text())
          } catch {
            return json(400, "请求不是 JSON。", "invalid_request_error")
          }
          const auth = await getAuth()
          const { key, s } = sessionFor(auth)
          const model = String(body.model ?? "gemini-auto").replace(/^gemini-web\//, "")
          let table = tableFor(key, s)
          if (!table[model] && s.signedIn && !tables.has(key)) table = (await listFor(auth)).table
          // with no list read, the account's models are unknown, not the
          // built-in ones: a model the plugin knows goes to Google (#1968)
          const unknown = s.signedIn && !tables.has(key)
          const m = table[model] ?? (unknown ? KNOWN[model] : undefined)
          if (!m) {
            const why = unknown && unread.has(key) ? `没能读到这个账号的模型列表：${unread.get(key)}。插件知道的模型有` : "这个账号的 Gemini 网页版模型有"
            return json(404, `没有模型 ${model}。${why}：${Object.keys(unknown ? KNOWN : table).join("、")}。`, "model_not_found")
          }
          const prompt = flatten(body)
          const id = "chatcmpl-" + Math.random().toString(36).slice(2)
          const promptTokens = () => Math.ceil(prompt.length / 3)
          // a visitor is given what Google gives visitors: no picker header
          const pick = s.signedIn ? m : {}
          const ask = (text, o) => s.ask(text, { ...o, model: pick })
          const tools = toolsOn(body)
          try {
            if (body.stream)
              return await sse({ id, model, signal, newId, promptTokens, ask: (onUpdate, sig) => askOnce(ask, prompt, { tools, onUpdate, signal: sig }) })
            const final = await askOnce(ask, prompt, { tools, signal })
            return Response.json(completion({ id, model, final, promptTokens: promptTokens(), newId }))
          } catch (e) {
            return failed(e)
          }
        },
      }),
    },
  }
}

export default async function GeminiWebProvider({ client } = {}) {
  return createPlugin({ client })
}

export const _internal = { createPlugin, createAistudioPlugin, models, BASE, ID, GeminiError, browserName, askOnce }

// Google AI Studio: the Gemini API with the account's own API key, so the
// subscription's monthly credits can be spent from any client. Model listing
// and chat go straight to Google's OpenAI-compatible endpoint; the key is
// the account's, handed over by the host on every request.
export function createAistudioPlugin({ client, fetchImpl = globalThis.fetch, api } = {}) {
  const studio = createAistudio({ fetchImpl, api })
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[AS_ID] ??= { name: "Google AI Studio（API Key）", npm: "@ai-sdk/openai-compatible", api: AS_BASE }
      cfg.provider[AS_ID].models = { ...asModels(AS_KNOWN), ...(cfg.provider[AS_ID].models ?? {}) }
    },
    provider: {
      id: AS_ID,
      async models(_given, { auth } = {}) {
        const r = await studio.models(auth)
        const out = asModels(r.table)
        if (!r.read) out[Symbol.for("magpie.fellBack")] = true
        if (!r.read && r.why) out[Symbol.for("magpie.fellBackWhy")] = r.why
        return out
      },
    },
    auth: {
      provider: AS_ID,
      methods: [{ type: "api", label: "粘贴 Google AI Studio API Key", placeholder: "AIza..." }],
      loader: async (getAuth) => ({
        baseURL: AS_BASE,
        apiKey: "ai-studio",
        async fetch(input, init = {}) {
          const request = input instanceof Request ? new Request(input, init) : null
          const url = new URL(request ? request.url : String(input))
          const method = request ? request.method : init.method ?? "GET"
          if (url.origin !== new URL(AS_BASE).origin || !url.pathname.endsWith("/chat/completions") || method !== "POST")
            return json(404, "Google AI Studio 只提供 chat/completions。", "not_found")
          const signal = request ? request.signal : init.signal
          let parsed
          try {
            parsed = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text())
          } catch {
            return json(400, "请求不是 JSON。", "invalid_request_error")
          }
          parsed.model = String(parsed.model ?? "").replace(/^ai-studio\//, "")
          if (!parsed.model) return json(400, "请求没有指定模型。", "invalid_request_error")
          try {
            return await studio.chat(await getAuth(), JSON.stringify(parsed), signal)
          } catch (e) {
            if (e?.name === "AbortError" || e?.name === "TimeoutError") throw e
            return json(502, String(e?.message ?? e), "upstream_error")
          }
        },
      }),
    },
  }
}

export async function AistudioProvider(args) {
  return createAistudioPlugin(args)
}
