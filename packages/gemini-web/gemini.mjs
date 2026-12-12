// The Gemini web app's own endpoints, called the way gemini.google.com
// calls them: GET /app for the page's tokens, then one POST to
// StreamGenerate per request, read as it streams. No other process sits in
// between, and no file is uploaded: the whole prompt goes inline.

export const APP = "https://gemini.google.com"
const GENERATE = APP + "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
const BATCH = APP + "/_/BardChatUi/data/batchexecute"
const ROTATE = "https://accounts.google.com/RotateCookies"

// what Chrome sends; Google answers a bare client with the same page, but
// the request should look like the browser the cookies came from
const CHROME = "146.0.0.0"
export function userAgent(platform = process.platform) {
  const os =
    platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64"
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`
}

// The prompt is sent inline. Measured on 2026-11-19: 315K characters were
// answered in full, 900K came back but the reply ignored the request, and
// 1.8M was refused with error [3]. Past this the plugin says so itself.
export const MAX_PROMPT = 600_000

export class GeminiError extends Error {
  constructor(message, { code = "gemini_error", status = 502, signIn = false } = {}) {
    super(message)
    this.name = "GeminiError"
    this.code = code
    this.status = status
    this.signIn = signIn
  }
}

// The models Gemini's picker can name. hex is the id the picker sends in
// the x-goog-ext-525001261-jspb header, mode the slot beside it. auto
// sends no header: Google picks, as the app does for a new chat. The
// list an account really has comes from otAQ7b (parseModels); this is
// what's offered before it has been read.
export const MODELS = {
  "gemini-auto": { name: "Auto", hex: "" },
  "gemini-3.6-flash": { name: "3.6 Flash", hex: "fbb127bbb056c959", mode: 1 },
  "gemini-3.1-pro": { name: "3.1 Pro", hex: "9d8ca3786ebdfbea", mode: 3 },
}

// 4 Carbon (a paid plan's) is refused unless the request carries these
// slots too, as the app sends them for it
const CARBON = "95a4c0abcba24364"
const CARBON_SLOTS = { 6: [1], 30: [], 49: 40, 68: 2, 83: 1, 91: 1, 96: 1, 98: 1 }

// KNOWN adds the paid plans' models, under the id their picker entry gets
// (slug of otAQ7b's short name). It is used only when the account's own
// list couldn't be read: a failed read says nothing of what the account
// has, so a model the plugin knows goes to Google, which decides (#1968).
// Neon's hex and mode are the app's own, as github2lj's browser sent them
// for 4 Neon (header slots 4 and 14).
export const KNOWN = {
  ...MODELS,
  "gemini-neon": { name: "Neon", hex: "e6fa609c3fa255c0", mode: 3 },
  "gemini-carbon": { name: "Carbon", hex: CARBON, mode: 8 },
}

export const slug = (name) =>
  "gemini-" +
  String(name)
    .toLowerCase()
    .replace(/^gemini\s*/, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "")

const uuid = () => crypto.randomUUID().toUpperCase()

// innerRequest is the StreamGenerate request as the app builds it for a
// temporary chat (slot 45). Google still lists some of them in the
// account's history, so the chat is also deleted once its reply ends
// (Session.forget).
export function innerRequest(prompt, model = {}) {
  const inner = new Array(99).fill(null)
  inner[0] = [prompt, 0, null, null, null, null, 0]
  inner[1] = ["en"]
  inner[2] = ["", "", "", null, null, null, null, null, null, ""]
  inner[6] = [0]
  inner[7] = 1
  inner[10] = 1
  inner[11] = 0
  inner[17] = [[0]]
  inner[18] = 0
  inner[27] = 1
  inner[30] = [4]
  inner[41] = [1]
  inner[45] = 1
  inner[53] = 0
  inner[59] = uuid()
  inner[61] = []
  inner[68] = 1
  // the picked model's mode and thinking level, as the app sends them
  // beside the header's slots 14 and 15 (#1968)
  if (model.hex) {
    inner[79] = model.mode ?? 1
    inner[80] = 1
  }
  if (model.hex === CARBON) for (const [k, v] of Object.entries(CARBON_SLOTS)) inner[k] = v
  return inner
}

export function modelHeader(model = {}) {
  if (!model.hex) return null
  return JSON.stringify([1, null, null, null, model.hex, null, null, 0, [4, 5, 6, 8], null, null, 1, null, null, model.mode ?? 1, 1, uuid()])
}

// What Gemini writes as the reply when it failed to make one: the app shows
// it as an answer with a retry button, and it comes with HTTP 200 and no
// error frame. A reply that is one of these, whole, is a failure, not the
// model's text (#1968). The list is the one Gemini-Web2API keeps
// (Mag1cFall/Gemini-Web2API internal/gemini/failure_text.go).
export const FAILURE_TEXTS = [
  "Sorry, something went wrong. Please try your request again.",
  "Something went wrong. Please try again.",
  "Something went wrong.",
  "I encountered an error doing what you asked. Could you try again?",
  "I seem to be encountering an error. Can I try something else for you?",
  "I'm having a hard time fulfilling your request. Can I help you with something else instead?",
  "Normally I can help with things like this, but I don't seem to have access to that content. You can try again or ask me for something else.",
  "请恕我爱莫能助，我只是一个语言模型，不能理解或回复你的这个问题。",
  "身为一个语言模型，我没办法提供这方面的帮助。",
  "我只会生成文本，你提出的问题超出了我的程序逻辑范畴。",
  "我只是一个语言模型，理解不了这个问题，因此没法帮上忙。",
  "我是一个语言模型，这超出了我的设计用途。",
  "我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。",
  "我是一个文本 AI，这超出了我的能力范围。",
  "我无法提供这方面的帮助，因为我只是一个语言模型。",
  "我只是一个文本 AI，在这方面没法帮到你。",
  "由于程序代码的局限，我没法办到。",
  "我只是一个语言模型，无法提供这方面的帮助。",
  "我只是文字型 AI，這件事無法幫忙。",
  "我只是個語言模型，無法了解此內容，所以無法幫助你。",
  "我是語言模型，這件事恐怕幫不上忙。",
  "我幫不上忙，因為我只是個語言模型。",
  "我只是個語言模型，沒有必要的相關資訊或能力，所以幫不上忙。",
]
// a passing failure shows as a whole reply of an error card's link
const ERROR_CARD = "http://googleusercontent.com/card_content/"

export const failureText = (t) => {
  const s = String(t ?? "").trim()
  if (!s) return false
  if (s.startsWith(ERROR_CARD) && /^\d+$/.test(s.slice(ERROR_CARD.length))) return true
  return FAILURE_TEXTS.includes(s)
}

// mayBeFailure says whether a reply so far could still become one of
// them; its text is held back until it can't
export const mayBeFailure = (t) => {
  const s = String(t ?? "").trim()
  if (!s) return false
  if (ERROR_CARD.startsWith(s) || (s.startsWith(ERROR_CARD) && /^\d*$/.test(s.slice(ERROR_CARD.length)))) return true
  return FAILURE_TEXTS.some((x) => x.startsWith(s))
}

// errorCode reads the code of a BardErrorInfo in an entry's status slot:
// [8, "…", [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [CODE]]]]
export function errorCode(e) {
  const c = Array.isArray(e?.[5]) ? e[5]?.[2]?.[0]?.[1]?.[0] : undefined
  return Number.isInteger(c) ? c : null
}

// Replies drop code-run artifacts into the text (a fenced block naming
// code_reference or code_stdout); they are not what the model wrote.
const ARTIFACT = /```(?:python|javascript|text)\?code_(?:reference|stdout)&code_event_index=\d+\n[\s\S]*?```\n?/g
export const clean = (t) => t.replace(ARTIFACT, "")

// Frames reads StreamGenerate's reply as it arrives: `)]}'`, then lines of
// a length and a JSON array of ["wrb.fr", null, "<json>"] entries. Every
// content entry carries the reply so far, not what is new; the longest is
// kept. An entry with no payload and a code in slot 5 is a refusal.
export class Frames {
  constructor() {
    this.buf = ""
    this.text = ""
    this.reasoning = ""
    this.model = ""
    this.cid = ""
    this.frames = 0
    this.content = false
    this.refusal = null
    this.error = null
    this.done = false
  }

  push(chunk) {
    this.buf += chunk
    let i
    let changed = false
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i)
      this.buf = this.buf.slice(i + 1)
      changed = this.line(line) || changed
    }
    return changed
  }

  end() {
    const changed = this.buf ? this.line(this.buf) : false
    this.buf = ""
    return changed
  }

  line(line) {
    line = line.trim()
    if (!line.startsWith("[")) return false
    let rows
    try {
      rows = JSON.parse(line)
    } catch {
      return false
    }
    let changed = false
    for (const e of Array.isArray(rows) ? rows : []) {
      if (!Array.isArray(e) || e[0] !== "wrb.fr") continue
      this.frames++
      const code = errorCode(e)
      if (code != null) this.error = code
      if (typeof e[2] !== "string") {
        if (Array.isArray(e[5])) this.refusal = e[5][0] ?? "unknown"
        continue
      }
      let b
      try {
        b = JSON.parse(e[2])
      } catch {
        continue
      }
      if (typeof b?.[42] === "string" && b[42]) this.model = b[42]
      // the chat this request made: [cid, rid] in slot 1 of every entry
      const cid = b?.[1]?.[0]
      if (!this.cid && typeof cid === "string" && /^c_[0-9A-Za-z_-]+$/.test(cid)) this.cid = cid
      const r = b?.[2]
      if (r && typeof r === "object" && !Array.isArray(r) && r["46"]) this.done = true
      const c = b?.[4]?.[0]
      if (!Array.isArray(c)) continue
      const t = c[1]?.[0]
      if (typeof t === "string") {
        this.content = true
        const ct = clean(t)
        if (ct.length >= this.text.length && ct !== this.text) {
          this.text = ct
          changed = true
        }
      }
      const th = c[37]?.[0]?.[0]
      if (typeof th === "string" && th.length > this.reasoning.length) {
        this.reasoning = th
        changed = true
      }
    }
    return changed
  }
}

// tokens reads what a request needs from the /app page: SNlM0e (the XSRF
// token, only when signed in), cfb2h (the build) and FdrFJe (the session).
export function pageTokens(html) {
  const g = (k) => html.match(new RegExp(`"${k}":"([^"]*)"`))?.[1] ?? ""
  return { at: g("SNlM0e"), bl: g("cfb2h"), sid: g("FdrFJe"), email: g("oPEP7c") }
}

export const cookieHeader = (cookies) =>
  Object.entries(cookies ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("; ")

// mergeSetCookie takes the cookies a reply set (Google renews them on its
// replies) into the jar, and says whether anything changed
export function mergeSetCookie(cookies, setCookies = []) {
  let changed = false
  for (const sc of setCookies) {
    const first = String(sc).split(";")[0]
    const eq = first.indexOf("=")
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    const attrs = String(sc).toLowerCase()
    // only what the app's requests carry: google.com's own cookies
    if (/domain=/.test(attrs) && !/domain=\.?(gemini\.)?google\.com(;|$)/.test(attrs)) continue
    if (/max-age=0|expires=thu, 01 jan 1970/.test(attrs) || value === "EXPIRED") continue
    if (cookies[name] !== value) {
      cookies[name] = value
      changed = true
    }
  }
  return changed
}

const setCookiesOf = (res) => (typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [])

// the page's tokens are fresh for 15 minutes. Older ones are still sent,
// up to TOKENS_KEPT, while the page is read again in the background: a
// request after a pause no longer waits for /app (several seconds on its
// own), and a token Google has stopped taking gets its 400 and one more
// try with the page read again, as before.
const TOKENS_FOR = 15 * 60_000
const TOKENS_KEPT = 6 * 60 * 60_000
const PAGE_WAIT = 120_000
const ROTATE_AFTER = 10 * 60_000

// waitFor is p, given up on when signal aborts: a read several requests
// share isn't cancelled by one of them going away
const waitFor = (p, signal) => {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const off = () => reject(signal.reason)
    signal.addEventListener("abort", off, { once: true })
    p.then(
      (v) => (signal.removeEventListener("abort", off), resolve(v)),
      (e) => (signal.removeEventListener("abort", off), reject(e)),
    )
  })
}

// Session is one account (or no account: cookies null). It keeps the page
// tokens for a while instead of fetching /app before every request, keeps
// the cookies current from what Google sets, and when they stop working
// renews them: first the way the app's own page does (RotateCookies), then
// through renew(), which reopens the account's browser profile.
export class Session {
  constructor({ cookies = null, fetchImpl = globalThis.fetch, renew = null, onCookies = null, now = Date.now, platform = process.platform } = {}) {
    this.cookies = cookies ? { ...cookies } : null
    this.fetch = fetchImpl
    this.renewProfile = renew
    this.onCookies = onCookies
    this.now = now
    this.ua = userAgent(platform)
    this.tok = null
    this.tokAt = 0
    this.reading = null
    this.rotatedAt = now()
    this.renewing = null
    this.forgetting = new Set()
  }

  get signedIn() {
    return !!this.cookies
  }

  headers(extra = {}) {
    const h = { "user-agent": this.ua, "accept-language": "en-US,en;q=0.9", accept: "*/*", ...extra }
    if (this.cookies) h.cookie = cookieHeader(this.cookies)
    return h
  }

  took(res) {
    if (this.cookies && mergeSetCookie(this.cookies, setCookiesOf(res))) this.saved()
  }

  saved() {
    try {
      this.onCookies?.({ ...this.cookies })
    } catch {}
  }

  async page(signal) {
    const res = await this.fetch(APP + "/app", { headers: this.headers({ accept: "text/html" }), redirect: "manual", signal })
    this.took(res)
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location") ?? ""
      if (/\/sorry\//.test(to)) throw new GeminiError("Google 把这个网络出口当成了自动流量（/sorry）。换个网络或代理再试。", { code: "gemini_blocked", status: 503 })
      return { at: "", bl: "", sid: "", email: "", moved: to }
    }
    if (!res.ok) throw new GeminiError(`gemini.google.com/app 回复 HTTP ${res.status}`, { status: 502 })
    return pageTokens(await res.text())
  }

  // tokens answers the page's tokens: fresh ones at once, older ones
  // (up to TOKENS_KEPT) at once too while the page is read again in the
  // background, and else after reading the page. force (Google refused
  // refused, the ones sent) waits for a read: the one under way, or a new
  // one unless a read since has replaced them already.
  async tokens({ signal, force = false, refused = null } = {}) {
    if (force && this.reading) return waitFor(this.reading, signal)
    if (force && refused && this.tok && this.tok !== refused) return this.tok
    const age = this.now() - this.tokAt
    if (!force && this.tok && age < TOKENS_FOR) return this.tok
    if (!force && this.tok && age < TOKENS_KEPT) {
      this.readTokens().catch(() => {})
      return this.tok
    }
    return waitFor(this.readTokens(), signal)
  }

  // readTokens reads the page once for everyone asking: a request, the
  // model list and a background refresh that come while it is out wait on
  // the same read. Signed in, a page with no SNlM0e means the cookies were
  // taken as signed out, so they are renewed once.
  readTokens() {
    if (this.reading) return this.reading
    const signal = AbortSignal.timeout(PAGE_WAIT)
    this.reading = (async () => {
      let t = await this.page(signal)
      if (this.cookies && !t.at) {
        await this.renew(signal)
        t = await this.page(signal)
        if (!t.at) throw new GeminiError("Google 账号的登录已失效，请在 magpie 里重新登录 Gemini 网页版。", { code: "gemini_signed_out", status: 401, signIn: true })
      }
      if (!t.bl) throw new GeminiError("gemini.google.com/app 的页面里没有 cfb2h，Gemini 网页版可能改版了。", { code: "gemini_page_changed" })
      this.tok = t
      this.tokAt = this.now()
      return t
    })().finally(() => (this.reading = null))
    return this.reading
  }

  // rotate is the page's own keep-alive: a POST that renews
  // __Secure-1PSIDTS. It fails for a session Chrome bound to its device;
  // renew then takes fresh cookies from the profile itself.
  async rotate(signal) {
    if (!this.cookies?.["__Secure-1PSID"]) return false
    const pair = { "__Secure-1PSID": this.cookies["__Secure-1PSID"] }
    if (this.cookies["__Secure-1PSIDTS"]) pair["__Secure-1PSIDTS"] = this.cookies["__Secure-1PSIDTS"]
    try {
      const res = await this.fetch(ROTATE, {
        method: "POST",
        headers: { "user-agent": this.ua, "content-type": "application/json", origin: "https://accounts.google.com", cookie: cookieHeader(pair) },
        body: '[000,"-0000000000000000000"]',
        signal,
      })
      if (!res.ok) return false
      this.rotatedAt = this.now()
      this.took(res)
      return true
    } catch {
      return false
    }
  }

  async renew(signal) {
    if (this.renewing) return this.renewing
    this.renewing = (async () => {
      if (await this.rotate(signal)) {
        const t = await this.page(signal).catch(() => null)
        if (t?.at) return
      }
      if (!this.renewProfile) return
      const fresh = await this.renewProfile()
      if (fresh && typeof fresh === "object") {
        this.cookies = { ...this.cookies, ...fresh }
        this.rotatedAt = this.now()
        this.saved()
      }
    })().finally(() => (this.renewing = null))
    return this.renewing
  }

  // keepAlive renews the short-lived cookie in the background once it is
  // ten minutes old, as the app's page does while it is open
  keepAlive() {
    if (this.cookies && !this.renewing && this.now() - this.rotatedAt > ROTATE_AFTER) {
      this.rotatedAt = this.now()
      this.rotate().catch(() => {})
    }
  }

  // ask sends prompt and calls onUpdate({text, reasoning}) as the reply
  // grows. It answers the whole reply once Gemini ends it.
  async ask(prompt, { model = {}, signal, onUpdate } = {}) {
    if (prompt.length > MAX_PROMPT)
      throw new GeminiError(
        `请求有 ${prompt.length} 个字符，超过 Gemini 网页版能可靠读完的 ${MAX_PROMPT}。请压缩上下文（如 /compact）后再试。`,
        { code: "context_length_exceeded", status: 413 },
      )
    this.keepAlive()
    let t = null
    for (let attempt = 0; ; attempt++) {
      t = await this.tokens({ signal, force: attempt > 0, refused: t })
      const res = await this.post(prompt, model, t, signal)
      if (res.ok) {
        const f = new Frames()
        try {
          return await this.read(res, onUpdate, f)
        } finally {
          // a reply that failed or was cut off may still have made the chat
          this.forget(f.cid, t)
        }
      }
      const body = await res.text().catch(() => "")
      // a stale XSRF token or session: fetch the page again, once
      if (attempt === 0 && (res.status === 400 || res.status === 401 || res.status === 403)) {
        if (this.cookies && res.status !== 400) await this.renew(signal)
        continue
      }
      if (res.status === 429)
        throw new GeminiError("Gemini 网页版说请求太多（HTTP 429），过一会儿再试。", { code: "rate_limited", status: 429 })
      throw new GeminiError(`StreamGenerate 回复 HTTP ${res.status}：${body.slice(0, 200)}`, { status: 502 })
    }
  }

  post(prompt, model, t, signal) {
    const q = new URLSearchParams({ bl: t.bl, "f.sid": t.sid, hl: "en", _reqid: String(10000 + Math.floor(Math.random() * 90000)), rt: "c" })
    const form = { "f.req": JSON.stringify([null, JSON.stringify(innerRequest(prompt, model))]) }
    if (t.at) form.at = t.at
    const h = this.headers({
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "x-same-domain": "1",
      origin: APP,
      referer: APP + "/",
      "x-goog-ext-525005358-jspb": JSON.stringify([uuid(), 1]),
    })
    const mh = modelHeader(model)
    if (mh) h["x-goog-ext-525001261-jspb"] = mh
    return this.fetch(GENERATE + "?" + q, { method: "POST", headers: h, body: new URLSearchParams(form), signal })
  }

  async read(res, onUpdate, f = new Frames()) {
    this.took(res)
    const dec = new TextDecoder()
    // text that may still be Gemini's failure text is held, so it is never
    // streamed as the model's answer; thinking goes on as it comes
    let shown = { text: "", reasoning: "" }
    const update = () => {
      const text = mayBeFailure(f.text) ? "" : f.text
      if (text === shown.text && f.reasoning === shown.reasoning) return
      shown = { text, reasoning: f.reasoning }
      onUpdate?.(shown)
    }
    for await (const chunk of res.body) if (f.push(dec.decode(chunk, { stream: true }))) update()
    const tail = f.push(dec.decode())
    if (f.end() || tail) update()
    return outcome(f)
  }

  // forget deletes the chat a request made, with the app's own delete
  // (GzXR5e, as its list's Delete sends it). The request is a temporary
  // chat, but Google still lists some: one with slot 49 set (4 Carbon's
  // slots) shows up in the account's list, as a chat that won't open
  // (gemini-web2api-go measured 16 of 16 on 2026-11-30). Only the chat this
  // request's reply named is deleted, after the reply has ended, in the
  // background: a delete that fails never fails the request. A visitor's
  // chat isn't kept in any account, and there is no token to delete it with.
  forget(cid, t) {
    if (!cid || !this.cookies || !t?.at) return
    const q = new URLSearchParams({ rpcids: "GzXR5e", "source-path": "/app", bl: t.bl, "f.sid": t.sid, hl: "en", _reqid: String(10000 + Math.floor(Math.random() * 90000)), rt: "c" })
    const form = { "f.req": JSON.stringify([[["GzXR5e", JSON.stringify([cid]), null, "generic"]]]), at: t.at }
    const p = (async () => {
      try {
        const res = await this.fetch(BATCH + "?" + q, {
          method: "POST",
          headers: this.headers({ "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-same-domain": "1", origin: APP, referer: APP + "/" }),
          body: new URLSearchParams(form),
          signal: AbortSignal.timeout(20_000),
        })
        this.took(res)
        await res.text().catch(() => {})
      } catch {}
    })()
    this.forgetting.add(p)
    p.finally(() => this.forgetting.delete(p))
  }

  // forgotten waits for the deletes still out
  forgotten() {
    return Promise.all([...this.forgetting])
  }

  // models lists what the account's model picker shows (otAQ7b). A reply
  // with no list is an error that says what came back, never an empty list.
  async models({ signal } = {}) {
    let t = null
    for (let attempt = 0; ; attempt++) {
      t = await this.tokens({ signal, force: attempt > 0, refused: t })
      const form = { "f.req": JSON.stringify([[["otAQ7b", "[]", null, "generic"]]]) }
      if (t.at) form.at = t.at
      const q = new URLSearchParams({ rpcids: "otAQ7b", "source-path": "/app", bl: t.bl, "f.sid": t.sid, hl: "en", _reqid: String(10000 + Math.floor(Math.random() * 90000)), rt: "c" })
      const res = await this.fetch(BATCH + "?" + q, {
        method: "POST",
        headers: this.headers({ "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-same-domain": "1", origin: APP, referer: APP + "/" }),
        body: new URLSearchParams(form),
        signal,
      })
      // stale page tokens: read the page again, once, as ask does
      if (attempt === 0 && (res.status === 400 || res.status === 401 || res.status === 403)) continue
      if (!res.ok) throw new GeminiError(`otAQ7b 回复 HTTP ${res.status}`)
      const raw = await res.text()
      const out = parseModels(raw)
      if (Object.keys(out).length) return out
      throw new GeminiError(`otAQ7b 的回复里没有模型列表（${noModels(raw)}）`)
    }
  }
}

// errors names what Gemini's error codes (BardErrorInfo) mean, as the
// app and Gemini-API read them. Only 1037 says a usage limit; the others
// are worded so magpie doesn't read them as one (no 额度, 用量, 上限,
// quota): 1061 as the model not served to this account, so only the
// model rests, and 1030 as Google busy for everyone just now.
const ERRORS = {
  1013: { status: 502, code: "gemini_temporary", say: "Gemini 网页版出了临时错误（1013），重试一般就好。" },
  1030: { status: 503, code: "gemini_overloaded", say: "Gemini 服务器繁忙（1030），过一会儿再试。" },
  1031: { status: 400, code: "gemini_storage_full", say: "这个 Google 账号的存储空间已满（1031），Gemini 存不下新对话。清理 Google 账号的存储后再试。" },
  1033: { status: 503, code: "gemini_verify", say: "Google 要先确认这个账号或网络（1033）。在浏览器里打开 gemini.google.com，照提示完成验证后再试。" },
  1037: { status: 429, code: "rate_limited", say: "这个账号在所选模型上的用量已到上限（1037），等额度恢复或换个模型。" },
  1050: { status: 400, code: "gemini_model_inconsistent", say: "Gemini 网页版说所选模型和会话历史不一致（1050）。" },
  1052: { status: 502, code: "gemini_model_unavailable", say: "Gemini 网页版说所选模型暂不可用，或请求的模型参数已过时（1052）。请先换个模型，并在插件仓库提 issue。" },
  1060: { status: 503, code: "gemini_blocked", say: "Google 暂时限制了这个网络出口（1060）。换个网络或代理，或过一阵再试。" },
  1061: { status: 403, code: "gemini_model_unsupported", say: "所选模型不支持这个账号（1061），换个模型再试。" },
  1095: { status: 429, code: "rate_limited", say: "这个账号的请求太频繁（1095），过一两分钟再试。" },
  1100: { status: 400, code: "gemini_bad_attachment", say: "Gemini 网页版读不了请求里的附件（1100）。" },
}

// outcome is what a finished reply says: its text, or why there is none
export function outcome(f) {
  if (f.error != null) {
    const e = ERRORS[f.error] ?? { status: 502, code: "gemini_error", say: `Gemini 网页版回了错误 ${f.error}，多半是 Google 那边的临时故障，重试一般就好。` }
    throw new GeminiError(e.say, { code: e.code, status: e.status })
  }
  if (!f.content) {
    if (f.refusal != null)
      throw new GeminiError(
        `Gemini 网页版拒绝了这个请求（错误 ${JSON.stringify(f.refusal)}）。常见原因：上下文太长、账号的套餐没有所选模型，或请求太频繁。`,
        { code: "gemini_refused", status: 502 },
      )
    throw new GeminiError(`Gemini 网页版的回复里没有内容（${f.frames} 帧）。`, { code: "no_content" })
  }
  if (failureText(f.text))
    throw new GeminiError(
      `Gemini 网页版没有给出回答，回的是它出错时的固定文字：“${f.text.trim()}”。这是 Google 那边没生成出来，重试一般就好；一直这样时换个模型或缩短上下文（如 /compact）再试。`,
      { code: "gemini_failed", status: 502 },
    )
  return { text: f.text, reasoning: f.reasoning, model: f.model }
}

// noModels says what an otAQ7b reply with no list held instead: its size,
// the entry's status when it has no payload, or the payload's slot 14 (the
// account's status, 1000 when it may use Gemini) and what slot 15 was.
// Nothing of the account's own data is quoted.
export function noModels(raw) {
  const said = [`${raw.length} 字节`]
  for (const line of raw.split("\n")) {
    if (!line.startsWith("[")) continue
    let rows
    try {
      rows = JSON.parse(line)
    } catch {
      continue
    }
    for (const e of Array.isArray(rows) ? rows : []) {
      if (!Array.isArray(e) || e[0] !== "wrb.fr" || e[1] !== "otAQ7b") continue
      if (typeof e[2] !== "string") {
        said.push(`没有内容，状态 ${JSON.stringify(e[5] ?? null)}`)
        continue
      }
      let b
      try {
        b = JSON.parse(e[2])
      } catch {
        said.push("内容不是 JSON")
        continue
      }
      const s15 = Array.isArray(b?.[15]) ? `${b[15].length} 项` : JSON.stringify(b?.[15] ?? null)
      said.push(`账号状态 ${JSON.stringify(b?.[14] ?? null)}，第 15 位 ${s15}`)
    }
  }
  if (said.length === 1) said.push("没有 otAQ7b 条目")
  return said.join("，")
}

// parseModels reads otAQ7b's reply: slot 15 of its payload lists the
// picker's entries as [hex, name, description, …, mode at 17].
export function parseModels(raw) {
  const out = {}
  for (const line of raw.split("\n")) {
    if (!line.startsWith("[")) continue
    let rows
    try {
      rows = JSON.parse(line)
    } catch {
      continue
    }
    for (const e of rows) {
      if (!Array.isArray(e) || e[0] !== "wrb.fr" || e[1] !== "otAQ7b" || typeof e[2] !== "string") continue
      let b
      try {
        b = JSON.parse(e[2])
      } catch {
        continue
      }
      for (const m of Array.isArray(b?.[15]) ? b[15] : []) {
        const [hex, name] = m ?? []
        if (typeof hex !== "string" || !/^[0-9a-f]{16}$/.test(hex) || typeof name !== "string" || !name) continue
        const mode = Number.isInteger(m[17]) ? m[17] : 1
        out[slug(name)] = { name, hex, mode }
      }
    }
  }
  return out
}
