import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"

export const APP = "https://gemini.google.com"
// Workspace accounts are redirected here from gemini.google.com/app.
export const ENTERPRISE = "https://enterprise.gemini.google.com"
const onEnterprise = (url) => { try { return new URL(url).hostname === "enterprise.gemini.google.com" } catch { return false } }
const GENERATE = APP + "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
const BATCH = APP + "/_/BardChatUi/data/batchexecute"
const ROTATE = "https://accounts.google.com/RotateCookies"

// Node's fetch (undici) rejects response headers over 16 KiB. gemini.google.com/app
// currently sends ~31 KiB of CSP headers, which fails hosts running on Node
// (OpenChamber's embedded OpenCode server). The server has already seen the
// request when this happens. Retrying a POST could create a second chat.
function isHeadersOverflow(error) {
  for (let cause = error, depth = 0; cause && depth < 6; cause = cause.cause, depth++) {
    if (cause.code === "UND_ERR_HEADERS_OVERFLOW" || cause.name === "HeadersOverflowError" || /Headers Overflow/i.test(cause.message ?? "")) return true
  }
  return false
}

function abortReason(signal) {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === "string" ? reason : "This operation was aborted")
  error.name = reason?.name || "AbortError"
  return error
}

// The pause between retries. It waits on the global setTimeout, not
// node:timers/promises': a test's fake clock drives the global one on every
// Bun, and Bun 1.5.0's no longer drives timers/promises (every retry test
// waited on a real 3s pause and failed). An abort rejects with the
// caller's reason, as this file's other waits do.
function pauseFor(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal))
    const onAbort = () => { clearTimeout(timer); reject(abortReason(signal)) }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve() }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function nodeRequestFetch(input, init = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    const headers = {}
    const source = init.headers
    if (source) {
      if (typeof source.forEach === "function" && typeof source.get === "function") source.forEach((value, name) => { headers[String(name).toLowerCase()] = String(value) })
      else if (Array.isArray(source)) for (const [name, value] of source) headers[String(name).toLowerCase()] = String(value)
      else for (const [name, value] of Object.entries(source)) if (value !== undefined) headers[name.toLowerCase()] = String(value)
    }
    const signal = init.signal
    if (signal?.aborted) return reject(abortReason(signal))
    let body = init.body
    if (body instanceof URLSearchParams) body = body.toString()
    if (typeof body === "string") body = Buffer.from(body, "utf8")
    else if (body instanceof Uint8Array && !Buffer.isBuffer(body)) body = Buffer.from(body)
    if (body !== undefined) {
      if (!Buffer.isBuffer(body)) return reject(new TypeError("Unsupported request body"))
      if (headers["content-length"] === undefined) headers["content-length"] = String(body.length)
    }
    let response
    let onAbort
    const send = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, { method: (init.method || "GET").toUpperCase(), headers, maxHeaderSize: 128 * 1024 }, (res) => {
      response = res
      res.on("error", () => {})
      const clear = () => signal?.removeEventListener?.("abort", onAbort)
      res.once("end", clear)
      res.once("close", clear)
      if (signal?.aborted) return onAbort()
      const values = new Map()
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase(), value = res.rawHeaders[i + 1]
        if (!values.has(name)) values.set(name, [])
        values.get(name).push(value)
      }
      const responseHeaders = {
        get(name) {
          const list = values.get(String(name).toLowerCase())
          return list ? list.join(", ") : null
        },
        getSetCookie() {
          return values.get("set-cookie") ? [...values.get("set-cookie")] : []
        },
      }
      let consumed = false
      const readAll = async () => {
        if (consumed) return Buffer.alloc(0)
        consumed = true
        const chunks = []
        for await (const chunk of res) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        return Buffer.concat(chunks)
      }
      resolve({
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? "",
        ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
        url: url.href,
        headers: responseHeaders,
        body: res,
        async text() { return (await readAll()).toString("utf8") },
        async json() { return JSON.parse((await readAll()).toString("utf8")) },
      })
    })
    if (signal) {
      onAbort = () => {
        const error = abortReason(signal)
        send.destroy(error)
        response?.destroy(error)
        reject(error)
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }
    send.on("error", (error) => {
      signal?.removeEventListener?.("abort", onAbort)
      reject(error)
    })
    if (body !== undefined) send.write(body)
    send.end()
  })
}

// Remember only the last oversized page per fetch implementation. /app asks
// for manual redirects, which is also how nodeRequestFetch handles them.
const largePage = new WeakMap()

export async function safeFetch(input, init = {}, nativeFetch = globalThis.fetch) {
  if (typeof nativeFetch !== "function") return nodeRequestFetch(input, init)
  const method = (init.method ?? input.method ?? "GET").toUpperCase()
  const page = method === "GET" && init.redirect === "manual" && typeof input === "string"
  if (page && largePage.get(nativeFetch) === input) return nodeRequestFetch(input, init)
  try {
    return await nativeFetch(input, init)
  } catch (error) {
    if ((method !== "GET" && method !== "HEAD") || !isHeadersOverflow(error)) throw error
    const response = await nodeRequestFetch(input, init)
    if (page) largePage.set(nativeFetch, input)
    return response
  }
}

export const userAgent = (platform = process.platform) => {
  const os = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64"
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36`
}

// Inline prompts past ~600K chars are ignored or refused with error [3] by Gemini web.
export const MAX_PROMPT = 600_000

export class GeminiError extends Error {
  constructor(message, { code = "gemini_error", status = 502, signIn = false } = {}) {
    super(message)
    Object.assign(this, { name: "GeminiError", code, status, signIn })
  }
}

export const MODELS = {
  "gemini-auto": { name: "Auto", hex: "" },
  "gemini-3.6-flash": { name: "3.6 Flash", hex: "fbb127bbb056c959", mode: 1 },
  "gemini-3.1-pro": { name: "3.1 Pro", hex: "9d8ca3786ebdfbea", mode: 3 },
}

const CARBON = "95a4c0abcba24364"
// Paid Carbon model is rejected unless these extra request slots are populated.
const CARBON_SLOTS = { 6: [1], 30: [], 49: 40, 68: 2, 83: 1, 91: 1, 96: 1, 98: 1 }
const BASE_SLOTS = { 1: ["en"], 2: ["", "", "", null, null, null, null, null, null, ""], 6: [0], 7: 1, 10: 1, 11: 0, 17: [[0]], 18: 0, 27: 1, 30: [4], 41: [1], 45: 1, 53: 0, 61: [], 68: 1 }

// Fallback catalog when otAQ7b cannot be read; lets Google decide eligibility (#1968).
export const KNOWN = { ...MODELS, "gemini-neon": { name: "Neon", hex: "e6fa609c3fa255c0", mode: 3 }, "gemini-carbon": { name: "Carbon", hex: CARBON, mode: 8 } }

export const slug = (name) => "gemini-" + String(name).toLowerCase().replace(/^gemini\s*/, "").replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "")
const uuid = () => crypto.randomUUID().toUpperCase()
const reqId = () => String(10000 + Math.floor(Math.random() * 90000))

export function innerRequest(prompt, model = {}, slot49 = false) {
  const inner = Object.assign(new Array(99).fill(null), BASE_SLOTS, { 0: [prompt, 0, null, null, null, null, 0], 59: uuid() })
  if (model.hex) { inner[79] = model.mode ?? 1; inner[80] = model.think ?? 1 }
  if (slot49) inner[49] = 40
  if (model.hex === CARBON) Object.assign(inner, CARBON_SLOTS)
  return inner
}

export const modelHeader = (model = {}) =>
  model.hex ? JSON.stringify([1, null, null, null, model.hex, null, null, 0, [4, 5, 6, 8], null, null, 1, null, null, model.mode ?? 1, model.think ?? 1, uuid()]) : null

// Canned failure replies Gemini returns with HTTP 200 and no error frame (#1968).
export const FAILURE_TEXTS = [
  "Sorry, something went wrong. Please try your request again.", "Something went wrong. Please try again.", "Something went wrong.",
  "I encountered an error doing what you asked. Could you try again?", "I seem to be encountering an error. Can I try something else for you?",
  "I'm having a hard time fulfilling your request. Can I help you with something else instead?",
  "Normally I can help with things like this, but I don't seem to have access to that content. You can try again or ask me for something else.",
  "请恕我爱莫能助，我只是一个语言模型，不能理解或回复你的这个问题。", "身为一个语言模型，我没办法提供这方面的帮助。",
  "我只会生成文本，你提出的问题超出了我的程序逻辑范畴。", "我只是一个语言模型，理解不了这个问题，因此没法帮上忙。",
  "我是一个语言模型，这超出了我的设计用途。", "我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。",
  "我是一个文本 AI，这超出了我的能力范围。", "我无法提供这方面的帮助，因为我只是一个语言模型。",
  "我只是一个文本 AI，在这方面没法帮到你。", "由于程序代码的局限，我没法办到。",
  "我只是一个语言模型，无法提供这方面的帮助。", "我只是文字型 AI，這件事無法幫忙。",
  "我只是個語言模型，無法了解此內容，所以無法幫助你。", "我是語言模型，這件事恐怕幫不上忙。",
  "我幫不上忙，因為我只是個語言模型。", "我只是個語言模型，沒有必要的相關資訊或能力，所以幫不上忙。",
]
const ERROR_CARD = "http://googleusercontent.com/card_content/"
export const failureText = (t) => { const s = String(t ?? "").trim(); return !!s && ((s.startsWith(ERROR_CARD) && /^\d+$/.test(s.slice(ERROR_CARD.length))) || FAILURE_TEXTS.includes(s)) }
export const mayBeFailure = (t) => { const s = String(t ?? "").trim(); return !!s && (ERROR_CARD.startsWith(s) || (s.startsWith(ERROR_CARD) && /^\d*$/.test(s.slice(ERROR_CARD.length))) || FAILURE_TEXTS.some((x) => x.startsWith(s))) }
export const errorCode = (e) => { const c = Array.isArray(e?.[5]) ? e[5]?.[2]?.[0]?.[1]?.[0] : undefined; return Number.isInteger(c) ? c : null }
export const clean = (t) => t.replace(/```(?:python|javascript|text)\?code_(?:reference|stdout)&code_event_index=\d+\n[\s\S]*?```\n?/g, "")

function* wrbEntries(raw, rpcId = null) {
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim()
    if (!line.startsWith("[")) continue
    let rows
    try { rows = JSON.parse(line) } catch { continue }
    for (const e of Array.isArray(rows) ? rows : []) {
      if (Array.isArray(e) && e[0] === "wrb.fr" && (!rpcId || e[1] === rpcId)) {
        let payload = null, badJson = false
        if (typeof e[2] === "string") try { payload = JSON.parse(e[2]) } catch { badJson = true }
        yield { e, payload, badJson }
      }
    }
  }
}

export class Frames {
  constructor() { Object.assign(this, { buf: "", text: "", reasoning: "", model: "", cid: "", frames: 0, content: false, refusal: null, error: null, done: false }) }
  push(chunk) {
    this.buf += chunk
    let i, changed = false
    while ((i = this.buf.indexOf("\n")) >= 0) { changed = this.line(this.buf.slice(0, i)) || changed; this.buf = this.buf.slice(i + 1) }
    return changed
  }
  end() { const changed = this.buf ? this.line(this.buf) : false; this.buf = ""; return changed }
  line(line) {
    let changed = false
    for (const { e, payload: b } of wrbEntries(line)) {
      this.frames++
      const code = errorCode(e)
      if (code != null) this.error = code
      if (typeof e[2] !== "string") { if (Array.isArray(e[5])) this.refusal = e[5][0] ?? "unknown"; continue }
      if (!b) continue
      if (typeof b[42] === "string" && b[42]) this.model = b[42]
      const cid = b[1]?.[0]
      if (!this.cid && typeof cid === "string" && /^c_[0-9A-Za-z_-]+$/.test(cid)) this.cid = cid
      if (b[2] && typeof b[2] === "object" && !Array.isArray(b[2]) && b[2]["46"]) this.done = true
      const c = b[4]?.[0]
      if (!Array.isArray(c)) continue
      if (typeof c[1]?.[0] === "string") {
        this.content = true
        const ct = clean(c[1][0])
        if (ct.length >= this.text.length && ct !== this.text) { this.text = ct; changed = true }
      }
      const th = c[37]?.[0]?.[0]
      if (typeof th === "string" && th.length > this.reasoning.length) { this.reasoning = th; changed = true }
    }
    return changed
  }
}

// The Enterprise page carries its own model list (modelConfigInfo.resolvedModels) in the HTML;
// read it there so listing models never needs a browser.
function pageModelTable(html) {
  try {
    const at = html.indexOf("resolvedModels")
    if (at < 0) return null
    const norm = html.replace(/\\"/g, '"')
    const start = norm.indexOf("[", norm.indexOf("resolvedModels"))
    let depth = 0, str = false, esc = false, end = -1
    for (let i = start; i < norm.length; i++) {
      const c = norm[i]
      if (str) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') str = false }
      else if (c === '"') str = true
      else if (c === "[") depth++
      else if (c === "]" && --depth === 0) { end = i; break }
    }
    if (end < 0) return null
    const raw = norm.slice(start, end + 1)
    let out = "", inStr = false, e = false
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i]
      if (inStr) { out += c; if (e) e = false; else if (c === "\\") e = true; else if (c === '"') inStr = false }
      else if (c === '"') { inStr = true; out += c }
      else if (c === "\\" && /[ntr]/.test(raw[i + 1] ?? "")) { out += " "; i++ }
      else out += c
    }
    const list = JSON.parse(out)
    const table = {}
    for (const m of list) {
      const id = m?.modelId
      const slug = id ? String(id) : /^auto$/i.test(m?.displayName ?? "") ? "gemini-auto" : ""
      if (!slug) continue
      table[slug] = { name: id ? String(m.displayName ?? m.label ?? id).replace(/^Gemini\s+/i, "") : "Auto" }
    }
    return Object.keys(table).length ? table : null
  } catch (e) { if (process.env.GEMINI_WEB_ENTERPRISE_DEBUG) console.error("[pageModelTable]", e.message); return null }
}

export const pageTokens = (html) => {
  const g = (k) => html.match(new RegExp(`"${k}":"([^"]*)"`))?.[1] ?? ""
  const project = html.match(/projectNumber\\?"\s*:\s*\\?"(\d+)/)?.[1] ?? ""
  const serverToken = html.match(/"iklPnb":"([^"]*)"/)?.[1] ?? ""
  return { at: g("SNlM0e"), bl: g("cfb2h"), sid: g("FdrFJe"), email: g("oPEP7c"), project, models: pageModelTable(html), serverToken }
}
export const cookieHeader = (cookies) => Object.entries(cookies ?? {}).map(([k, v]) => `${k}=${v}`).join("; ")

export function mergeSetCookie(cookies, setCookies = []) {
  let changed = false
  for (const sc of setCookies) {
    const first = String(sc).split(";")[0], eq = first.indexOf("=")
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim(), value = first.slice(eq + 1).trim(), attrs = String(sc).toLowerCase()
    if (/domain=/.test(attrs) && !/domain=\.?(gemini\.)?google\.com(;|$)/.test(attrs)) continue
    if (/max-age=0|expires=thu, 01 jan 1970/.test(attrs) || value === "EXPIRED") continue
    if (cookies[name] !== value) { cookies[name] = value; changed = true }
  }
  return changed
}

const TOKENS_FOR = 15 * 60_000, TOKENS_KEPT = 6 * 60 * 60_000, PAGE_WAIT = 120_000, ROTATE_AFTER = 10 * 60_000

// Detach per-caller abort from a shared in-flight promise so one cancelled request does not abort others.
export const waitFor = (p, signal) => {
  if (!signal) return p
  if (signal.aborted) { p.catch(() => {}); return Promise.reject(signal.reason) }
  return new Promise((resolve, reject) => {
    const off = () => reject(signal.reason)
    signal.addEventListener("abort", off, { once: true })
    p.then((v) => (signal.removeEventListener("abort", off), resolve(v)), (e) => (signal.removeEventListener("abort", off), reject(e)))
  })
}

export class Session {
  constructor({ cookies = null, fetchImpl = safeFetch, renew = null, onCookies = null, now = Date.now, platform = process.platform } = {}) {
    Object.assign(this, { cookies: cookies ? { ...cookies } : null, fetch: fetchImpl, renewProfile: renew, onCookies, now, ua: userAgent(platform), tok: null, tokAt: 0, reading: null, rotatedAt: now(), renewing: null, forgetting: new Set(), ent: false })
  }
  get signedIn() { return !!this.cookies }
  headers(extra = {}) { return { "user-agent": this.ua, "accept-language": "en-US,en;q=0.9", accept: "*/*", ...(this.cookies ? { cookie: cookieHeader(this.cookies) } : {}), ...extra } }
  saveCookies() { try { this.onCookies?.({ ...this.cookies }) } catch {} }
  took(res) {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
    if (this.cookies && mergeSetCookie(this.cookies, list)) this.saveCookies()
  }
  rpc(url, t, query, fReq, extraHeaders, signal) {
    const q = new URLSearchParams({ ...query, bl: t.bl, "f.sid": t.sid, hl: "en", _reqid: reqId(), rt: "c" })
    const form = { "f.req": fReq, ...(t.at ? { at: t.at } : {}) }
    return this.fetch(url + "?" + q, {
      method: "POST", signal, body: new URLSearchParams(form),
      headers: this.headers({ "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-same-domain": "1", origin: APP, referer: APP + "/", ...extraHeaders }),
    })
  }
  async retryWithTokens(call, { signal, renewOnAuth = false } = {}) {
    let t = null
    for (let attempt = 0; ; attempt++) {
      t = await this.tokens({ signal, force: attempt > 0, refused: t })
      const res = await call(t)
      if (attempt === 0 && (res.status === 400 || res.status === 401 || res.status === 403)) {
        if (renewOnAuth && this.cookies && res.status !== 400) await this.renew(signal)
        continue
      }
      return { res, t }
    }
  }
  async page(signal) {
    const res = await this.fetch(APP + "/app", { headers: this.headers({ accept: "text/html" }), redirect: "manual", signal })
    this.took(res)
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location") ?? ""
      if (/\/sorry\//.test(to)) throw new GeminiError("Google 把这个网络出口当成了自动流量（/sorry）。换个网络或代理再试。", { code: "gemini_blocked", status: 503 })
      if (onEnterprise(to)) return this.enterprisePage(signal)
      return { at: "", bl: "", sid: "", email: "", moved: to }
    }
    if (!res.ok) throw new GeminiError(`gemini.google.com/app 回复 HTTP ${res.status}`, { status: 502 })
    return pageTokens(await res.text())
  }
  // Gemini sends Workspace accounts to enterprise.gemini.google.com instead of the consumer app.
  // That page carries the same SNlM0e/cfb2h/FdrFJe tokens; enterprise replies are read by enterprise-page.mjs.
  async enterprisePage(signal) {
    let url = ENTERPRISE + "/"
    for (let hop = 0; hop < 5; hop++) {
      const res = await this.fetch(url, { headers: this.headers({ accept: "text/html" }), redirect: "manual", signal })
      this.took(res)
      if (res.status >= 300 && res.status < 400) {
        const next = new URL(res.headers.get("location") ?? "", url).href
        if (/\/sorry\//.test(next)) throw new GeminiError("Google 把这个网络出口当成了自动流量（/sorry）。换个网络或代理再试。", { code: "gemini_blocked", status: 503 })
        // an expired Workspace session lands on accounts.google.com: return moved so readTokens() runs renew()
        if (!onEnterprise(next)) return { at: "", bl: "", sid: "", email: "", moved: next }
        url = next
        continue
      }
      if (!res.ok) throw new GeminiError(`enterprise.gemini.google.com 回复 HTTP ${res.status}`, { status: 502 })
      this.ent = true
      return pageTokens(await res.text())
    }
    throw new GeminiError("enterprise.gemini.google.com 重定向次数太多。", { code: "gemini_page_changed", status: 502 })
  }
  async tokens({ signal, force = false, refused = null } = {}) {
    if (force && this.reading) return waitFor(this.reading, signal)
    if (force && refused && this.tok && this.tok !== refused) return this.tok
    const age = this.now() - this.tokAt
    if (!force && this.tok && age < TOKENS_FOR) return this.tok
    if (!force && this.tok && age < TOKENS_KEPT) { this.readTokens().catch(() => {}); return this.tok }
    return waitFor(this.readTokens(), signal)
  }
  readTokens() {
    if (this.reading) return this.reading
    const signal = AbortSignal.timeout(PAGE_WAIT)
    return (this.reading = (async () => {
      let t = await this.page(signal)
      if (this.cookies && !t.at) {
        await this.renew(signal); t = await this.page(signal)
        if (!t.at) throw new GeminiError("Google 账号的登录已失效，请在 magpie 里重新登录 Gemini 网页版。", { code: "gemini_signed_out", status: 401, signIn: true })
      }
      if (!t.bl) throw new GeminiError("gemini.google.com/app 的页面里没有 cfb2h，Gemini 网页版可能改版了。", { code: "gemini_page_changed" })
      this.tok = t; this.tokAt = this.now()
      return t
    })().finally(() => (this.reading = null)))
  }
  // The consumer generate() kicks off periodic cookie rotation here; enterprise turns do not go
  // through generate(), so the loader calls this before an Enterprise request too.
  rotateIfDue() {
    if (this.cookies && !this.renewing && this.now() - this.rotatedAt > ROTATE_AFTER) { this.rotatedAt = this.now(); this.rotate().catch(() => {}) }
  }
  async rotate(signal) {
    if (!this.cookies?.["__Secure-1PSID"]) return false
    const pair = { "__Secure-1PSID": this.cookies["__Secure-1PSID"], ...(this.cookies["__Secure-1PSIDTS"] ? { "__Secure-1PSIDTS": this.cookies["__Secure-1PSIDTS"] } : {}) }
    try {
      const res = await this.fetch(ROTATE, { method: "POST", signal, headers: { "user-agent": this.ua, "content-type": "application/json", origin: "https://accounts.google.com", cookie: cookieHeader(pair) }, body: '[000,"-0000000000000000000"]' })
      if (!res.ok) return false
      this.rotatedAt = this.now(); this.took(res)
      return true
    } catch { return false }
  }
  async renew(signal) {
    if (this.renewing) return this.renewing
    // A dead session must not open Chrome on every list and chat (plugins#1903).
    if ((this.renewHoldUntil ?? 0) > this.now()) return
    return (this.renewing = (async () => {
      const back = () => {
        this.renewFails = (this.renewFails || 0) + 1
        const wait = Math.min(15 * 60_000 * 2 ** (this.renewFails - 1), 4 * 60 * 60_000)
        this.renewHoldUntil = this.now() + wait
      }
      if (await this.rotate(signal)) {
        const t = await this.page(signal).catch(() => null)
        if (t?.at) { this.renewFails = 0; this.renewHoldUntil = 0; return }
      }
      const fresh = await this.renewProfile?.()
      if (fresh && typeof fresh === "object") {
        this.cookies = { ...this.cookies, ...fresh }
        this.rotatedAt = this.now()
        this.saveCookies()
        const t = await this.page(signal).catch(() => null)
        if (t?.at) { this.renewFails = 0; this.renewHoldUntil = 0; return }
      }
      back()
    })().finally(() => (this.renewing = null)))
  }
  async ask(prompt, { model = {}, signal, onUpdate } = {}) {
    if (!["gemini-auto", "gemini-neon", "gemini-4-hydrogen"].includes(slug(model.name))) return this.generate(prompt, { model, signal, onUpdate })
    // An empty StreamGenerate acknowledgement can precede minutes of silence.
    // Unverified output stops the timer, but only published output prevents retries.
    let failure
    const deadline = performance.now() + 180_000
    for (let attempt = 0; attempt < 4; attempt++) {
      if (failure && failure.code !== "gemini_first_output_timeout") {
        const pause = 3_000 * 2 ** (attempt - 1)
        if (deadline - performance.now() < pause + 1_000) break
        await pauseFor(pause, signal)
      }
      const delay = Math.min(90_000, deadline - performance.now())
      if (failure && delay < 1_000) break
      signal?.throwIfAborted()
      const idle = new AbortController()
      const combined = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
      const timer = setTimeout(() => idle.abort(), delay)
      let published = false
      const progress = (r) => {
        if (combined.aborted) return
        if (r.text || r.reasoning) { published = true; clearTimeout(timer) }
        onUpdate?.(r)
      }
      try {
        return await waitFor(this.generate(prompt, { model, signal: combined, onUpdate: progress, onActivity: () => clearTimeout(timer) }), combined)
      } catch (e) {
        if (signal?.aborted || published) throw e
        if (idle.signal.aborted) failure = new GeminiError("Gemini Web produced no output in time.", { code: "gemini_first_output_timeout", status: 504 })
        else if (e?.code === "gemini_failed" || e?.code === "gemini_model_mismatch") failure = e
        else throw e
      } finally { clearTimeout(timer) }
    }
    throw new GeminiError(failure.message + " Gemini Web retry budget exhausted.", { status: failure.status, code: failure.code })
  }
  async generate(prompt, { model, signal, onUpdate, onActivity, refused49 = false }) {
    if (prompt.length > MAX_PROMPT)
      throw new GeminiError(`请求有 ${prompt.length} 个字符，超过 Gemini 网页版能可靠读完的 ${MAX_PROMPT}。请压缩上下文（如 /compact）后再试。`, { code: "context_length_exceeded", status: 413 })
    this.rotateIfDue()
    const mh = modelHeader(model), id = slug(model.name), auto = id === "gemini-auto"
    // On a paid account Google answers a Gemini 4 request without slot 49 with 3.5 Flash-Lite
    // (#1983). It refuses a visitor's request that has the slot (1061), and may refuse a free account's.
    const gemini4 = this.signedIn && !id.startsWith("gemini-3.")
    let slot49
    const { res, t } = await this.retryWithTokens((tok) => {
      slot49 = gemini4 && !(auto && (refused49 || tok.refused49))
      return this.rpc(GENERATE, tok, {}, JSON.stringify([null, JSON.stringify(innerRequest(prompt, model, slot49))]), { "x-goog-ext-525005358-jspb": JSON.stringify([uuid(), 1]), ...(mh ? { "x-goog-ext-525001261-jspb": mh } : {}) }, signal)
    }, { signal, renewOnAuth: true })
    if (res.ok) {
      const f = new Frames()
      try { return await this.read(res, onUpdate, f, id === "gemini-neon", onActivity) }
      catch (e) {
        // Only Auto leaves the model to Google; a picked model must not be answered by another.
        if (!auto || !slot49 || e?.code !== "gemini_model_unsupported" || f.content || f.reasoning) throw e
      } finally { this.forget(f.cid, t) }
      // Kept with the page's tokens, so an upgraded account is asked with the slot again.
      t.refused49 = true
      return this.generate(prompt, { model, signal, onUpdate, onActivity, refused49: true })
    }
    const body = await res.text().catch(() => "")
    if (res.status === 429) throw new GeminiError("Gemini 网页版说请求太多（HTTP 429），过一会儿再试。", { code: "rate_limited", status: 429 })
    throw new GeminiError(`StreamGenerate 回复 HTTP ${res.status}：${body.slice(0, 200)}`, { status: 502 })
  }
  async read(res, onUpdate, f = new Frames(), requireNeon = false, onActivity) {
    this.took(res)
    const dec = new TextDecoder()
    let shown = { text: "", reasoning: "" }
    // A Neon request can return a complete Hydrogen answer. Wait for the model
    // label before publishing any content, including reasoning.
    const confirmed = () => /\bNeon\b/i.test(f.model)
    const update = () => {
      onActivity?.()
      if (requireNeon && !confirmed()) return
      // Hold text that could still complete into a canned failure string; stream thinking immediately.
      const text = mayBeFailure(f.text) ? "" : f.text
      if (text === shown.text && f.reasoning === shown.reasoning) return
      shown = { text, reasoning: f.reasoning }; onUpdate?.(shown)
    }
    for await (const chunk of res.body) if (f.push(dec.decode(chunk, { stream: true }))) update()
    const tail = f.push(dec.decode())
    if (f.end() || tail) update()
    const result = outcome(f)
    if (requireNeon) {
      if (!confirmed()) throw new GeminiError("Requested Neon but Gemini reported " + (f.model || "no model") + ".", { code: "gemini_model_mismatch" })
      update()
    }
    return result
  }
  // Delete the temporary chat a request made: Google still lists some in history. Never fail the request.
  forget(cid, t) {
    if (!cid || !this.cookies || !t?.at) return
    const p = this.rpc(BATCH, t, { rpcids: "GzXR5e", "source-path": "/app" }, JSON.stringify([[["GzXR5e", JSON.stringify([cid]), null, "generic"]]]), {}, AbortSignal.timeout(20_000))
      .then((res) => { this.took(res); return res.text().catch(() => {}) }).catch(() => {})
    this.forgetting.add(p); p.finally(() => this.forgetting.delete(p))
  }
  forgotten() { return Promise.all([...this.forgetting]) }
  async isEnterprise({ signal } = {}) {
    await this.tokens({ signal })
    return this.ent
  }
  async models({ signal, previous } = {}) {
    const list = (tok) => this.rpc(BATCH, tok, { rpcids: "otAQ7b", "source-path": "/app" }, JSON.stringify([[["otAQ7b", "[]", null, "generic"]]]), {}, signal)
    let refreshing
    const { res, t } = await this.retryWithTokens(tok => {
      refreshing = this.reading // may finish (or fail) before the picker responds
      return list(tok)
    }, { signal })
    const out = await readPicker(res)
    // A stale token can get a successful visitor list while /app renews the account.
    // Only recheck a downgrade, and never start a page read or extend the list deadline.
    if (previous && out["gemini-auto"] && Object.keys(out).length === 1 &&
        Object.keys(previous).some((id) => id !== "gemini-auto")) {
      const fresh = refreshing ? await waitFor(refreshing, signal) : this.tok
      if (fresh && fresh !== t) return readPicker(await list(fresh))
    }
    return out
  }
}

async function readPicker(res) {
  if (!res.ok) throw new GeminiError(`otAQ7b 回复 HTTP ${res.status}`)
  const raw = await res.text(), out = parseModels(raw)
  if (Object.keys(out).length) return out
  throw new GeminiError(`otAQ7b 的回复里没有模型列表（${noModels(raw)}）`)
}

// Only 1037 mentions usage limits; other messages avoid quota words so magpie does not rest the whole account.
const ERRORS = {
  1013: [502, "gemini_temporary", "Gemini 网页版出了临时错误（1013），重试一般就好。"],
  1030: [503, "gemini_overloaded", "Gemini 服务器繁忙（1030），过一会儿再试。"],
  1031: [400, "gemini_storage_full", "这个 Google 账号的存储空间已满（1031），Gemini 存不下新对话。清理 Google 账号的存储后再试。"],
  1033: [503, "gemini_verify", "Google 要先确认这个账号或网络（1033）。在浏览器里打开 gemini.google.com，照提示完成验证后再试。"],
  1037: [429, "rate_limited", "这个账号在所选模型上的用量已到上限（1037），等额度恢复或换个模型。"],
  1050: [400, "gemini_model_inconsistent", "Gemini 网页版说所选模型和会话历史不一致（1050）。"],
  1052: [502, "gemini_model_unavailable", "Gemini 网页版说所选模型暂不可用，或请求的模型参数已过时（1052）。请先换个模型，并在插件仓库提 issue。"],
  1060: [503, "gemini_blocked", "Google 暂时限制了这个网络出口（1060）。换个网络或代理，或过一阵再试。"],
  1061: [403, "gemini_model_unsupported", "所选模型不支持这个账号（1061），换个模型再试。"],
  1095: [429, "rate_limited", "这个账号的请求太频繁（1095），过一两分钟再试。"],
  1100: [400, "gemini_bad_attachment", "Gemini 网页版读不了请求里的附件（1100）。"],
}

export function outcome(f) {
  if (f.error != null) {
    const [status, code, say] = ERRORS[f.error] ?? [502, "gemini_error", `Gemini 网页版回了错误 ${f.error}，多半是 Google 那边的临时故障，重试一般就好。`]
    throw new GeminiError(say, { code, status })
  }
  if (!f.content) {
    if (f.refusal != null) throw new GeminiError(`Gemini 网页版拒绝了这个请求（错误 ${JSON.stringify(f.refusal)}）。常见原因：上下文太长、账号的套餐没有所选模型，或请求太频繁。`, { code: "gemini_refused", status: 502 })
    throw new GeminiError(`Gemini 网页版的回复里没有内容（${f.frames} 帧）。`, { code: "no_content" })
  }
  if (failureText(f.text))
    throw new GeminiError(`Gemini 网页版没有给出回答，回的是它出错时的固定文字：“${f.text.trim()}”。这是 Google 那边没生成出来，重试一般就好；一直这样时换个模型或缩短上下文（如 /compact）再试。`, { code: "gemini_failed", status: 502 })
  return { text: f.text, reasoning: f.reasoning, model: f.model }
}

export function noModels(raw) {
  const said = [`${raw.length} 字节`]
  for (const { e, payload: b, badJson } of wrbEntries(raw, "otAQ7b")) {
    if (typeof e[2] !== "string") said.push(`没有内容，状态 ${JSON.stringify(e[5] ?? null)}`)
    else if (badJson) said.push("内容不是 JSON")
    else said.push(`账号状态 ${JSON.stringify(b?.[14] ?? null)}，第 15 位 ${Array.isArray(b?.[15]) ? `${b[15].length} 项` : JSON.stringify(b?.[15] ?? null)}`)
  }
  if (said.length === 1) said.push("没有 otAQ7b 条目")
  return said.join("，")
}

export function parseModels(raw) {
  const out = {}
  for (const { payload: b } of wrbEntries(raw, "otAQ7b")) {
    const levelsByName = new Map()
    for (const item of Array.isArray(b?.[24]?.[1]) ? b[24][1] : []) {
      const info = Array.isArray(item) ? item[0] : null
      const name = info?.[4]
      const opts = Array.isArray(item?.[1]) ? item[1] : null
      if (typeof name !== "string" || !name || !opts || !opts.length) continue
      const levels = {}
      for (const o of opts) {
        const code = Number(o?.[0]), label = typeof o?.[1] === "string" ? o[1] : ""
        if (Number.isInteger(code) && label) levels[code] = label
      }
      if (Object.keys(levels).length > 1) levelsByName.set(name, levels)
    }
    for (const m of Array.isArray(b?.[15]) ? b[15] : []) {
      const [hex, name] = Array.isArray(m) ? m : []
      if (!(typeof hex === "string" && /^[0-9a-f]{16}$/.test(hex) && typeof name === "string" && name)) continue
      const levels = levelsByName.get(name)
      const entry = { name, hex, mode: Number.isInteger(m[17]) ? m[17] : 1 }
      if (levels) entry.thinking = { levels }
      out[slug(name)] = entry
    }
  }
  return out
}
