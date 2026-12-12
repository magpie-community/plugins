import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { browserCandidates, browserName, browserSelectEntries, profileRoot, renew, signIn } from "./browser.mjs"
import { GeminiError, KNOWN, MODELS, Session } from "./gemini.mjs"
import { completion, sse } from "./openai.mjs"
import { TOOL_LIMIT_CORRECTION, claimsToolLimit, flatten, hasToolCall, parse, toolsOn } from "./prompt.mjs"

const ID = "gemini-web", BASE = "https://gemini-web.invalid/v1", ANONYMOUS = "anonymous"
const VISITOR = { "gemini-auto": MODELS["gemini-auto"] }
const HOLD_SHORT = 240, HOLD_LONG = 1200

const held = (text) => !hasToolCall(text) && text.length <= HOLD_LONG && (text.length < HOLD_SHORT || claimsToolLimit(text))

// Retry once when a tool-enabled reply falsely claims tool calls are exhausted instead of calling a tool.
async function askOnce(ask, prompt, { tools, onUpdate, signal } = {}) {
  if (!tools) return ask(prompt, { onUpdate, signal })
  let shown = false
  const hold = (r) => {
    if (!shown && held(r.text ?? "")) { if (r.reasoning) onUpdate?.({ text: "", reasoning: r.reasoning }); return }
    shown = true
    onUpdate?.(r)
  }
  const first = await ask(prompt, { onUpdate: hold, signal })
  const text = first.text ?? ""
  if (shown || text.length > HOLD_LONG || !claimsToolLimit(text) || parse(text).calls.length) return first
  return ask(prompt + "\n\n" + TOOL_LIMIT_CORRECTION, { onUpdate, signal })
}

const json = (status, message, type) => new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

// Expose text-only modalities so magpie does not look up similarly named Google API models on models.dev.
const models = (table) =>
  Object.fromEntries(Object.entries(table).map(([id, m]) => [id, { name: m.name, limit: { context: 128000, output: 32768 }, tool_call: true, reasoning: false, attachment: false, modalities: { input: ["text"], output: ["text"] } }]))

export function cookiesOf(auth) {
  if (!auth?.access || auth.access === ANONYMOUS) return null
  try { const v = JSON.parse(auth.access); return v?.cookies && typeof v.cookies === "object" ? v.cookies : null } catch { return null }
}

async function signedIn(cookies, fetchImpl) {
  const t = await new Session({ cookies, fetchImpl }).page(AbortSignal.timeout(20000))
  return t.at && t.bl ? t : null
}

const hostOf = (u) => { try { return new URL(u).hostname } catch { return "" } }

export function signInFailure(r, minutes = 5) {
  const why = r?.error ? `（${r.error}）` : ""
  if (r?.state === "away") {
    const at = hostOf(r.url)
    return `窗口没有打开 Gemini${at ? `，停在了 ${at}` : ""}${why}。请再试一次，登录后按提示继续，等 Gemini 打开后窗口会自己关闭。`
  }
  if (r?.state === "refused")
    return `窗口里已打开 Gemini，但 magpie 用这次登录读 Gemini 时没有被认作已登录${why}。如果浏览器和 magpie 走的网络或代理不同，请让它们走同一个出口后再试。`
  return r?.closed ? "窗口在登录 Google 账号前被关闭了，请再试一次。" : `${minutes} 分钟内没有在窗口里登录 Google 账号，请再试一次。`
}

export function loginTimeout(cdpURL, value = process.env.GEMINI_WEB_LOGIN_TIMEOUT_MIN) {
  const minutes = Number.parseInt(String(value ?? ""), 10)
  return (Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 ? minutes : cdpURL ? 15 : 5) * 60_000
}

function cdpConfig(address) {
  if (!address) return { url: "", instructions: "将打开一个单独的浏览器窗口（独立的配置，不影响你平时的浏览器）。请在其中登录 Google 账号；途中的提示页照常继续，Gemini 打开并认出登录后窗口会自动关闭。" }
  const url = URL.canParse(address) ? new URL(address) : null
  if (!url || url.username || url.password || !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
    const error = "共享浏览器 CDP 地址（GEMINI_WEB_BROWSER_CDP / MAGPIE_BROWSER_CDP）需要使用 http(s):// 或 ws(s)://，且不能包含用户名或密码。"
    return { url: "", instructions: error, error }
  }
  return { url: url.href, instructions: "将在共享浏览器内核中打开 Google 登录页。请在共享浏览器中完成 Google 账号登录，进入 Gemini 后登录标签页会自动关闭。" }
}

export function createPlugin({
  client,
  fetchImpl = globalThis.fetch,
  newId,
  browser = { signIn, renew, profileRoot },
  browserList,
  cdpURL = (process.env.GEMINI_WEB_BROWSER_CDP || process.env.MAGPIE_BROWSER_CDP || "").trim(),
} = {}) {
  const sessions = new Map(), tables = new Map(), unread = new Map(), listing = new Map()
  const cdp = cdpConfig(cdpURL), timeout = loginTimeout(cdpURL)

  let browserOptions
  if (!cdpURL) {
    try {
      const list = browserList ? browserList() : browserCandidates()
      if (Array.isArray(list) && list.length) browserOptions = browserSelectEntries(list)
    } catch {}
  }
  // Prompt only when 2+ distinct local browsers exist; 0 or 1 lets the sign-in flow proceed or report missing browser.
  const browserPrompt = browserOptions?.length >= 2 ? [{ type: "select", key: "browser", message: "用哪个浏览器打开登录窗口？", options: browserOptions }] : []

  const sessionFor = (auth) => {
    const cookies = cookiesOf(auth)
    const key = auth?.accountId || (cookies ? auth.refresh : ANONYMOUS) || ANONYMOUS
    let s = sessions.get(key)
    if (s && s.storedAccess !== auth?.access && s.writtenAccess !== auth?.access) s = null
    if (!s) {
      s = new Session({
        cookies,
        fetchImpl,
        renew: cookies && (auth?.refresh || cdp.url) ? () => browser.renew(auth?.refresh ?? "", { before: s.cookies ?? {}, browser: auth?.metadata?.browser, cdpURL: cdp.url }) : null,
        onCookies: (c) => {
          const access = JSON.stringify({ cookies: c })
          s.writtenAccess = access
          // Preserve metadata.browser because auth.set replaces the stored entry wholesale.
          client?.auth?.set?.({ path: { id: ID }, body: { type: "oauth", access, refresh: auth?.refresh ?? "", expires: 0, accountId: auth?.accountId, ...(auth?.metadata ? { metadata: auth.metadata } : {}) } })?.catch?.(() => {})
        },
      })
      s.storedAccess = auth?.access
      sessions.set(key, s)
    }
    return { key, s }
  }

  const listFor = async (auth) => {
    const { key, s } = sessionFor(auth)
    if (!s.signedIn) return { table: VISITOR, read: true }
    if (!listing.has(key)) {
      listing.set(key, (async () => {
        try {
          const read = await s.models({ signal: AbortSignal.timeout(20000) })
          tables.set(key, read); unread.delete(key)
          return { table: read, read: true }
        } catch (e) { if (!tables.has(key)) unread.set(key, String(e?.message ?? e)) }
        return { table: tables.get(key) ?? MODELS, read: tables.has(key) }
      })().finally(() => listing.delete(key)))
    }
    return listing.get(key)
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
      methods: [
        {
          type: "oauth",
          label: cdpURL ? "在共享浏览器中登录 Google 账号" : "在单独的浏览器窗口登录 Google 账号",
          prompts: browserPrompt,
          authorize: async (inputs) => ({
            url: "",
            method: "auto",
            instructions: cdp.instructions,
            callback: async () => {
              if (cdp.error) return { type: "failed", error: cdp.error }
              const picked = typeof inputs?.browser === "string" && inputs.browser.trim() ? inputs.browser.trim() : undefined
              const profile = join(browser.profileRoot(), randomBytes(6).toString("hex"))
              let r
              try { r = await browser.signIn(profile, { timeout, ready: (cookies) => signedIn(cookies, fetchImpl), browser: picked, cdpURL: cdp.url }) }
              catch (e) { return { type: "failed", error: "打开浏览器失败：" + String(e?.message ?? e) } }
              if (!r?.cookies) return { type: "failed", error: signInFailure(r, timeout / 60_000) }
              const who = r.ready.email || "Google 账号"
              return { type: "success", access: JSON.stringify({ cookies: r.cookies }), refresh: profile, expires: 0, accountId: who, name: who, ...(picked ? { metadata: { browser: picked } } : {}) }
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
          try { body = JSON.parse(request ? await request.text() : typeof init.body === "string" ? init.body : await new Response(init.body).text()) }
          catch { return json(400, "请求不是 JSON。", "invalid_request_error") }
          const auth = await getAuth()
          const { key, s } = sessionFor(auth)
          const model = String(body.model ?? "gemini-auto").replace(/^gemini-web\//, "")
          let table = s.signedIn ? (tables.get(key) ?? MODELS) : VISITOR
          if (!table[model] && s.signedIn && !tables.has(key)) table = (await listFor(auth)).table
          const unknown = s.signedIn && !tables.has(key)
          const m = table[model] ?? (unknown ? KNOWN[model] : undefined)
          if (!m) {
            const why = unknown && unread.has(key) ? `没能读到这个账号的模型列表：${unread.get(key)}。插件知道的模型有` : "这个账号的 Gemini 网页版模型有"
            return json(404, `没有模型 ${model}。${why}：${Object.keys(unknown ? KNOWN : table).join("、")}。`, "model_not_found")
          }
          const prompt = flatten(body), id = "chatcmpl-" + Math.random().toString(36).slice(2)
          const promptTokens = () => Math.ceil(prompt.length / 3)
          const ask = (text, o) => s.ask(text, { ...o, model: s.signedIn ? m : {} })
          const tools = toolsOn(body)
          try {
            if (body.stream) return await sse({ id, model, signal, newId, promptTokens, ask: (onUpdate, sig) => askOnce(ask, prompt, { tools, onUpdate, signal: sig }) })
            const final = await askOnce(ask, prompt, { tools, signal })
            return Response.json(completion({ id, model, final, promptTokens: promptTokens(), newId }))
          } catch (e) { return failed(e) }
        },
      }),
    },
  }
}

const CREDITS_ACTION = {
  id: "ai-studio-credits",
  label: "AI Studio API credits",
  labels: { zh: "AI Studio API 抵扣金" },
  confirm: "Open Google’s AI Studio credit instructions in your default browser? Check the primary subscriber account and keep Auto-apply checked for future monthly credits.",
  confirms: { zh: "在默认浏览器中打开 AI Studio 抵扣金领取说明？请确认登录的是主订阅账号，首次领取时保留自动应用选项，后续抵扣金将按月入账。" },
}

export default async function GeminiWebProvider({ client, magpie } = {}) {
  const plugin = createPlugin({ client })
  if (!magpie?.cardActions) return plugin
  plugin.auth.usage = async (getAuth) => {
    const account = await getAuth()
    return { user: account?.accountId, signIn: "kept", windows: [], actions: cookiesOf(account) ? [CREDITS_ACTION] : [] }
  }
  plugin.auth.action = async (getAuth, _provider, { id }) => {
    if (id !== CREDITS_ACTION.id || !cookiesOf(await getAuth())) throw new Error("此账号无法打开 AI Studio 抵扣金领取说明。")
    return { url: "https://aistudio.google.com/docs/google-ai-plans", message: "In AI Studio, select Claim monthly credits and keep Auto-apply checked.", messages: { zh: "在 AI Studio 中选择「Claim monthly credits」，保留自动应用选项。" } }
  }
  return plugin
}

export const _internal = { createPlugin, loginTimeout, models, BASE, ID, GeminiError, browserName, askOnce }
