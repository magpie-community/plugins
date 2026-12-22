// @magpie-community/opencode-catpaw-auth — the 妙手 (CatPaw, Meituan)
// provider plugin for OpenCode and magpie.
//
// Signs in with a browser web login or the CatPaw desktop client's saved
// credentials, then runs each chat completion through its conversation
// protocol: round → event(running) → turn(SSE). The SSE frames are
// cumulative, so each is diffed against the last to make OpenAI deltas.
// The request shapes are the desktop client's own, captured 2026-10-09
// (testdata/captured-*.json; the simplified chain was first verified in
// catpaw-proxy.mjs the same day); conversation reuse and tool continuation
// are phase 2.

const ID = "catpaw"
const NAME = "妙手 CatPaw"

const ORIGIN = "https://ai.catpaw.meituan.com"

// the credit balance endpoint. A different host *and* a different auth header
// from the conversation gateway: it takes `X-Auth-Token` and rejects
// `X-Passport-Token` / `Cookie` / `Authorization` with 401 code 4010 (see
// usage() — sending the cookie here marks the account signed out).
const balanceUrl = () => process.env.CATPAW_BALANCE_URL || "https://catx.nocode.cn/api/gateway/credit/balance"

// refreshAt reads the balance's `userPlan.nextRefreshTime`, when the plan's
// credits are next refreshed: a ms epoch, as a string ("1796054400000") or
// a number. Anything else — missing, empty, not all digits, or too small
// to be ms (a seconds value would land in 1970) — is not known: null.
function refreshAt(v) {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""
  if (!/^\d{13,}$/.test(s)) return null
  const t = new Date(Number(s))
  return Number.isNaN(t.getTime()) ? null : t
}

// creditWindow is the balance as magpie's window. The vendor gives what is
// left, not what was spent or the plan's size, so `used` stays 0 (a
// difference of balances would be made up). With the refresh time known it
// is the window's reset, and Smart routing spends the account whose credits
// refresh first (plugins#867); without it the window stays aside, as
// nothing about it can rank the account.
function creditWindow(credit, nextRefreshTime) {
  const w = { name: "可用积分", used: 0, display: `${credit} credit` }
  const at = refreshAt(nextRefreshTime)
  return at ? { ...w, resetsAt: at.toISOString() } : { ...w, aside: true }
}

// the passport domain the web sign-in runs on (login-config / poll-token /
// current-user, none of them authenticated; the vendor serves them from
// catx.nocode.cn while the conversation gateway is ai.catpaw.meituan.com)
const passportBase = () => process.env.CATPAW_PASSPORT_BASE || "https://catx.nocode.cn"

// how long a read of the desktop client's auth.json is trusted before being
// read again (the proxy's 5-minute cache)
const AUTH_TTL = 5 * 60_000

// ── the desktop client's model table (the proxy's MODEL_MAP, deduped) ──────

const MODELS = {
  "longcat-2.0": { name: "LongCat-2.0 (限时免费)", type: 77, image: true },
  "glm-5.3-flashx": { name: "GLM-5.3-FlashX", type: 98, image: true },
  "glm-5.3-flash": { name: "GLM-5.3-Flash", type: 91, image: true },
  "glm-5.3": { name: "GLM-5.3", type: 89, image: false },
  "deepseek-v4-flash": { name: "DeepSeek-V4-Flash", type: 63, image: false },
  "deepseek-v4-pro": { name: "DeepSeek-V4-Pro", type: 64, image: false },
  "minimax-m3": { name: "MiniMax-M3", type: 70, image: true },
  "kimi-k3": { name: "Kimi-K3", type: 83, image: true },
  auto: { name: "Auto (自动选择)", type: 0, image: false },
}
const DEFAULT_MODEL_TYPE = 77
const modelTypeOf = (id) => MODELS[id]?.type ?? DEFAULT_MODEL_TYPE

// The desktop client does not keep a model table of its own: it asks the
// gateway for one (POST /api/agent/maas/model-types with {tenant: "CatDesk",
// scene: "CATX_APP", env: "EXTERNAL"}, read from the 2026.1016 client's
// main process, 5 minutes cached) and sends a model's modelTypeId as the
// round and turn body's modelType. MODELS above is only what that list held
// when the plugin was written; a model the vendor adds later (LongCat 2.5,
// 2026-11-03) is in the list and not in the table. The list is read with the
// account's own token, and a failed read leaves the table.
const LIVE_TTL = 5 * 60_000
const liveLists = new Map() // token -> { at, models }

// a listed model's id: the table's id when the table has its type, else the
// vendor's modelTypeName as a lower-cased slug ("LongCat-2.5" -> "longcat-2.5")
function liveModels(rows) {
  const out = {}
  const byType = new Map(Object.entries(MODELS).map(([id, m]) => [m.type, id]))
  for (const r of Array.isArray(rows) ? rows : []) {
    const type = r?.modelTypeId
    // a negative id is the user's own custom model (it needs its own key and
    // base URL); the gateway does not serve it
    if (!Number.isInteger(type) || type < 0 || r.provider === "USER_CUSTOM") continue
    const name = typeof r.modelTypeName === "string" ? r.modelTypeName.trim() : ""
    const id = byType.get(type) ?? name.toLowerCase().replace(/\s+/g, "-")
    if (!id || id in out) continue
    const x = extendedOf(r)
    const label = (typeof r.description === "string" && r.description.trim()) || (typeof x.shortName === "string" && x.shortName.trim()) || name
    // the badges the client draws beside a model's name (extendedInfo.
    // marketingCopy, comma-separated: "限时免费"), written the way the table
    // writes LongCat-2.0's
    const copy = typeof x.marketingCopy === "string" ? x.marketingCopy.split(/[,，]/).map((c) => c.trim()).filter(Boolean) : []
    const rate = rateOf(x.rateMultiplier)
    const free = copy.some((c) => c.includes("免费")) || rate === 0
    out[id] = {
      name: MODELS[id]?.name ?? (copy.length ? `${label} (${copy.join("、")})` : label),
      type,
      image: r.supportImage === true,
      ...(rate !== undefined ? { rate } : {}),
      ...(free ? { free: true } : {}),
    }
  }
  return out
}

// extendedInfo as the client reads it: an object (a JSON string is parsed)
function extendedOf(r) {
  let x = r?.extendedInfo
  if (typeof x === "string") {
    try { x = JSON.parse(x) } catch { x = null }
  }
  return x && typeof x === "object" ? x : {}
}

// the multiplier the client prints as "<n>x" (extendedInfo.rateMultiplier);
// undefined when the vendor gives none, so nothing is shown rather than 0
function rateOf(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(?:\.\d+)?\s*[x×]?\s*$/i.test(v) ? Number.parseFloat(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

async function fetchLiveModels(token, signal) {
  const res = await fetch(ORIGIN + "/api/agent/maas/model-types", {
    method: "POST",
    headers: gatewayHeaders(token),
    body: JSON.stringify({ tenant: "CatDesk", scene: "CATX_APP", env: "EXTERNAL" }),
    signal: signal ?? AbortSignal.timeout(15_000),
  })
  if (res.status === 401) throw Object.assign(new Error("妙手登录态已过期，请在妙手桌面端重新登录"), { signIn: "expired" })
  const body = await res.json().catch(() => null)
  if (!res.ok || (body && typeof body.code === "number" && body.code !== 0 && body.code !== 200)) throw new Error(`妙手模型列表返回 HTTP ${res.status}`)
  const rows = Array.isArray(body) ? body : body?.data
  if (!Array.isArray(rows)) throw new Error("妙手模型列表无法解析")
  return liveModels(rows)
}

// the account's list, 5 minutes cached; null when it cannot be read (the
// table is then all there is)
async function liveListFor(token, signal) {
  const hit = liveLists.get(token)
  if (hit && Date.now() - hit.at < LIVE_TTL) return hit.models
  try {
    const models = await fetchLiveModels(token, signal)
    liveLists.set(token, { at: Date.now(), models })
    return models
  } catch {
    return hit?.models ?? null
  }
}

// a model by id: the table first (no request), then the account's list
async function specOf(token, id, signal) {
  if (MODELS[id]) return MODELS[id]
  return (await liveListFor(token, signal))?.[id] ?? null
}

// text in, text out, for every model, the client's image ones (m.image)
// too: the conversation prompt is text-only and an image is refused with a
// 400 (see the loader). Said, not left out: with no modalities the host
// takes models.dev's, which gives kimi-k3 and the others images, and
// magpie then sends this plugin images it refuses. No `limit` (the client
// publishes no per-model context or output window; an invented number
// would lie to the agent sizing its prompts)
const configModel = (id, m, includeImages = false) => ({
  name: m.name,
  modalities: { input: includeImages && m.image ? ["text", "image"] : ["text"], output: ["text"] },
  // magpie's own: the credit multiplier and the free mark, as the client shows them
  ...(m.rate !== undefined ? { rate: m.rate } : {}),
  ...(m.free ? { free: true } : {}),
})

// ── small helpers ──────────────────────────────────────────────────────────

const errorResponse = (status, message, fields = {}, headers = {}) =>
  new Response(JSON.stringify({ error: { message, ...fields } }), { status, headers: { "content-type": "application/json", ...headers } })

// turn 的最后一帧（message.finished=true）带 contextInfo.usage —— 真机抓包
// 实证 2026-11-28：prompt_tokens 36 / completion_tokens 63 /
// cache_read_tokens 19200。上游的 prompt_tokens 不含 cache_read 和
// cache_write，而 OpenAI 口径都含，所以这里把两者都折回 prompt_tokens；
// 否则网关会以为输入只有 36 token，Claude 写缓存的轮子还会漏算。
// CatPaw 同时发 snake_case 和 camelCase 两种字段名，两种都收。
// 旧的"会话协议不返回 token 数"注释是错的，别再照抄。
function usageFromFrame(frame) {
  const u = frame?.contextInfo?.usage ?? frame?.contextInfo
  if (!u || typeof u !== "object" || Array.isArray(u)) return null
  // 字段可能同时出现两种拼写，也可能一方是 0；取第一个正数，全为 0 才返回 0
  const pick = (...keys) => {
    const values = keys
      .map((key) => u[key])
      .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
      .map((v) => Math.floor(v))
    return values.find((v) => v > 0) ?? 0
  }
  const prompt = pick("prompt_tokens", "promptTokens")
  const completion = pick("completion_tokens", "completionTokens")
  const cached = pick("cache_read_tokens", "cacheReadTokens")
  const wrote = pick("cache_write_tokens", "cacheWriteTokens")
  const total = pick("total_tokens", "totalTokens")
  if (!prompt && !completion && !cached && !wrote && !total) return null
  const promptTokens = prompt + cached + wrote
  const completionTokens = completion
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    // 上游 total 已经是 prompt + read + write + completion，优先照抄
    total_tokens: total || promptTokens + completionTokens,
    // magpie 网关从顶层 cached_tokens 和 details 两处都能读到
    cached_tokens: cached,
    prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: wrote },
  }
}

// forced tool_choice 会再打一次上游，两次都烧 token；只记最后一次会少算
function addUsage(a, b) {
  if (!a) return b
  if (!b) return a
  const ad = a.prompt_tokens_details ?? {}
  const bd = b.prompt_tokens_details ?? {}
  const cached = (a.cached_tokens ?? ad.cached_tokens ?? 0) + (b.cached_tokens ?? bd.cached_tokens ?? 0)
  const wrote = (ad.cache_write_tokens ?? 0) + (bd.cache_write_tokens ?? 0)
  const prompt = a.prompt_tokens + b.prompt_tokens
  const completion = a.completion_tokens + b.completion_tokens
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens:
      (a.total_tokens ?? (a.prompt_tokens + a.completion_tokens)) +
      (b.total_tokens ?? (b.prompt_tokens + b.completion_tokens)),
    cached_tokens: cached,
    prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: wrote },
  }
}

// Refused is a failure with the status the agent should see: out of credit
// a 402 (magpie rests the account for credit, not as broken), a rate limit
// a 429 with its wait, a lost sign-in a 401 — each with a sentence to read
class Refused extends Error {
  constructor(status, message, fields = {}, headers = {}) {
    super(message)
    this.status = status
    this.fields = fields
    this.headers = headers
  }
}

// the credit gate (plugins#933): out of credits, the gateway answers the turn
// HTTP 200 with this sentence as the assistant's text, in frames that name no
// model (every model's frame carries model / modelDisplayName)
const QUOTA_GATE = "当前余额不足以完成本次操作"
const PLAN_URL = "https://credit.catpaw.meituan.com/#/plan"
const modelless = (msg) => msg.model == null && msg.modelDisplayName == null

// the gate's sentence as a 402: markdown links spelled out, since most
// agents print the message as plain text and "[去购买更多](…)" loses its link
function outOfCredit(said) {
  const upstream = String(said ?? "").trim()
  const message = upstream.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)") || "妙手余额不足"
  const help = upstream.match(/https?:\/\/[^)\s]+/)?.[0] ?? PLAN_URL
  return new Refused(402, message, { type: "insufficient_quota", code: "insufficient_credits", help_url: help, upstream_message: upstream })
}

// a step's HTTP refusal, readable: the gateway's 401 and 429 come bare
function stepRefused(step, status, text) {
  const said = String(text ?? "").trim().slice(0, 500)
  const head = `妙手 ${step} 失败：HTTP ${status}${said ? ` ${said}` : ""}`
  if (status === 401) return new Refused(401, `${head}。妙手登录态已过期，请在妙手桌面端重新登录`, { type: "authentication_error" })
  // the gateway's cool-down after about six conversations in a row was
  // seen at ~41s (plugins#933)
  if (status === 429)
    return new Refused(429, `${head}。妙手限流：请求过于频繁，请稍等约 45 秒再试`, { type: "rate_limit_error", code: "rate_limited" }, { "retry-after": "45" })
  if (status === 402 || said.includes("余额不足")) return outOfCredit(said || `妙手余额不足（${step} HTTP ${status}）`)
  return new Error(/^\s*</.test(said) ? head + NOT_JSON : head)
}

// the response for a failed conversation: a Refused as itself, anything
// else a 502 (a 401 when its words say so, as before)
function failResponse(e) {
  if (e instanceof Refused) return errorResponse(e.status, e.message, e.fields, e.headers)
  const message = friendlyUpstreamMessage(e)
  return errorResponse(message.includes("401") ? 401 : 502, message)
}

// primed waits for a conversation's first event, up to ms, before the agent
// is answered: a refusal there (the credit gate, a 429) goes out as its own
// status instead of an error inside a 200 stream. A turn slower than that
// streams as before, and a later failure is an error chunk.
const PRIME_MS = 10_000
async function primed(gen, ms = PRIME_MS) {
  const first = gen.next().then(
    (v) => ({ v }),
    (e) => ({ e }),
  )
  let timer
  const won = await Promise.race([first, new Promise((r) => (timer = setTimeout(() => r(null), ms)))])
  clearTimeout(timer)
  if (won?.e) throw won.e
  return (async function* () {
    const r = won ?? (await first)
    if (r.e) throw r.e
    if (r.v.done) return
    yield r.v.value
    yield* gen
  })()
}

async function bodyText(input, init) {
  const b = init.body ?? (input instanceof Request ? await input.clone().text() : undefined)
  return typeof b === "string" ? b : new TextDecoder().decode(b)
}

// ── credentials: the desktop client's file, read live ─────────────────────

const { createHash } = await import("node:crypto")
const fs = await import("node:fs")
const os = await import("node:os")
const path = await import("node:path")

function authPath() {
  return process.env.CATPAW_AUTH_PATH || path.join(os.homedir(), ".meituan-catpaw", "auth.json")
}

// readAuth reads the desktop client's auth.json — every time, so a re-login
// in 妙手 is picked up without restarting magpie. mtime-checked to skip
// re-reading an unchanged file.
let cachedAuth = null
let cachedAt = 0
function readAuth() {
  const p = authPath()
  let mtime = 0
  try {
    mtime = fs.statSync(p).mtimeMs
  } catch {
    throw new SignedOut(`未找到妙手登录态文件 ${p}：请安装并登录妙手桌面端，或改用"手动粘贴 token"登录`)
  }
  if (cachedAuth && cachedAt === mtime) return cachedAuth
  const file = JSON.parse(fs.readFileSync(p, "utf8"))
  const token = file?.auth?.accessToken
  if (!token) throw new SignedOut(`妙手登录态文件里没有 accessToken（${p}）：请在妙手桌面端重新登录`)
  cachedAuth = { token, uid: String(file?.account?.uid ?? "") }
  cachedAt = mtime
  return cachedAuth
}

class SignedOut extends Error {}

// NotHeld is a desktop account the client is no longer signed in to: the
// desktop file holds one account, and an account saved from it before the
// client was signed in to another would read, and spend, the other one's.
class NotHeld extends Error {}

// desktopAuth is readAuth for the saved desktop account a: NotHeld when the
// file is another account's now. A saved account or a file without a uid
// can't be told apart, and reads the file as before.
function desktopAuth(a) {
  const file = readAuth()
  const was = typeof a?.uid === "string" ? a.uid : a?.uid != null ? String(a.uid) : ""
  if (was && file.uid && file.uid !== was)
    throw new NotHeld(`妙手桌面端现在登录的是另一个账号，不是 ${a.accountId || a.name || was}：桌面端只保存一个账号。请在妙手桌面端换回这个账号，或用网页登录重新添加它`)
  return file
}
const expired = (message) => Object.assign(new Error(message), { signIn: "expired" })

// the auth.json account name, for the sign-in's display
function authAccount() {
  try {
    return JSON.parse(fs.readFileSync(authPath(), "utf8"))?.account?.name || "妙手桌面端账号"
  } catch {
    return "妙手桌面端账号"
  }
}

// ── the gateway ────────────────────────────────────────────────────────────

// gatewayHeaders is what every CatPaw request carries. Every value is what
// the official desktop client itself puts on the wire — captured 2026-10-09
// from the client talking to its own gateway (002…round.json / 004…turn.json
// in the capture set): the axios UA, m-debug: true, the m-appkey, the trace
// ids. The capture's m-host carried the client machine's LAN IP; that is not
// a value we can truthfully send from somewhere else, so the header is left
// off entirely rather than invented.
function gatewayHeaders(token, extra = {}) {
  const traceId = crypto.randomUUID().replace(/-/g, "")
  return {
    "Content-Type": "application/json",
    Cookie: `X-Passport-Token=${token}`,
    "User-Agent": "axios/1.19.0",
    "m-appkey": "com.sankuai.mcopilot.cli",
    "m-debug": "true",
    "m-traceid": traceId,
    "x-request-id": crypto.randomUUID(),
    "x-trace-id": traceId,
    "x-agent-version": "1.2.0-beta.6",
    ...extra,
  }
}

// BODY_IDENTITY is the source/mode the round and turn bodies carry. The
// 2026-10-09 capture (testdata/captured-*.json) had the CLI's CatPawCLI/CLI,
// but by 2026-11-01 the gateway answered that source with HTTP 200
// {code: 400, msg: "source 不存在或未启用: CatPawCLI"} on every round
// (plugins#605). CatX/CATX_APP is the desktop app's source; the reporter
// verified a real request with it and these unchanged headers, and the
// package README has documented it from the start. Both bodies spread this
// one object, so they can never name different sources.
const BODY_IDENTITY = Object.freeze({ source: "CatX", mode: "CATX_APP" })

async function gatewayPost(pathname, body, token, extraHeaders, signal) {
  const res = await fetch(ORIGIN + pathname, {
    method: "POST",
    headers: gatewayHeaders(token, extraHeaders),
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  return { status: res.status, text }
}

// buildPrompt flattens the messages into the one text the conversation
// protocol carries (the proxy's buildPrompt)
function buildPrompt(messages) {
  const parts = []
  for (const msg of messages) {
    const role = msg.role || "user"
    const content =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((c) => c.text || "").join("")
          : ""
    if (role === "system") parts.push(`[System Instructions]\n${content}`)
    else if (role === "user") parts.push(`[User]\n${content}`)
    else if (role === "assistant") parts.push(`[Assistant]\n${content}`)
  }
  if (messages.length === 1 && messages[0].role === "user") {
    const m = messages[0]
    return typeof m.content === "string"
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map((c) => c.text || "").join("")
        : ""
  }
  return parts.join("\n\n")
}

// The upstream OpenResty ingress rejects a round/turn JSON body above
// roughly 1 MiB with "413 Request Entity Too Large" *before* the model is
// invoked. The flattened prompt is the only unbounded part of that body.
// Keep a small safety margin (the limit was measured between a 1,048,110
// byte success and a 1,048,806 byte rejection) and compact the prompt view
// locally: the client's complete history stays intact, while this request
// carries its instructions plus the most recent messages that fit.
const configuredBudget = Number(process.env.CATPAW_UPSTREAM_BODY_BUDGET)
const UPSTREAM_BODY_BUDGET = Number.isFinite(configuredBudget) && configuredBudget > 0 ? Math.floor(configuredBudget) : 1_000_000
const utf8Size = (text) => (typeof Buffer !== "undefined" ? Buffer.byteLength(text, "utf8") : new TextEncoder().encode(text).length)

function upstreamBodyBytes(prompt, modelType = 77) {
  // Same envelope/fields as the actual round and turn bodies below. UUID
  // placeholder has the same 36-char shape, so the byte count is exact for
  // any real ids.
  const id = "00000000-0000-4000-8000-000000000000"
  const message = { type: "user", messageId: id, content: [{ type: "text", text: prompt }], finished: true }
  const round = { conversationId: id, message, modelType, ...BODY_IDENTITY, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2", repositories: [] }
  const turn = { conversationId: id, turnRequestId: id, message, modelType, ...BODY_IDENTITY, permissionMode: "unsafeBypassPermissions", toolConfigs: [], toolVersion: "2.0.2" }
  return Math.max(utf8Size(JSON.stringify(round)), utf8Size(JSON.stringify(turn)))
}

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff
function utf8Head(text, units) {
  let end = Math.min(Math.max(0, units), text.length)
  if (end > 0 && end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end--
  return text.slice(0, end)
}
function utf8Tail(text, units) {
  let start = Math.max(0, text.length - Math.max(0, units))
  if (start > 0 && start < text.length && isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) start++
  return text.slice(start)
}

// Cut to at most maxBytes of UTF-8 without leaving a lone surrogate or
// splitting a code point. Both ends are kept: tool output often carries its
// verdict at the end. The marker deliberately says nothing about the vendor
// or the upstream infrastructure.
function clipUtf8Middle(text, maxBytes, what = "message") {
  if (utf8Size(text) <= maxBytes) return text
  const note = `\n[... ${what} shortened to fit the context window ...]\n`
  const avail = maxBytes - utf8Size(note)
  if (avail <= 32) return ""
  const headBudget = Math.floor(avail * 0.62)
  const tailBudget = avail - headBudget
  let lo = 0, hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8Size(utf8Head(text, mid)) <= headBudget) lo = mid
    else hi = mid - 1
  }
  const head = utf8Head(text, lo)
  lo = 0
  hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8Size(utf8Tail(text, mid)) <= tailBudget) lo = mid
    else hi = mid - 1
  }
  const tail = utf8Tail(text, lo)
  return head + note + tail
}

// The request's prompt is JSON-encoded inside message.content. Keep the byte
// model exact: JSON.stringify escapes each newline, so a "\n\n" separator is
// four JSON bytes, not two. escSize(text) is the encoded size of a string
// without its surrounding quotes; adding four models the separator before
// each part. (The joined string has one fewer separator; leaving that four
// bytes unused is safe headroom.)
const JSON_SEPARATOR_BYTES = 4
const jsonEscapedSize = (text) => utf8Size(JSON.stringify(String(text ?? ""))) - 2

function contextWindowMarker(omittedCount, omittedBytes, shortenedCount) {
  const messages = `${omittedCount} earlier message${omittedCount === 1 ? "" : "s"}`
  const items = `${shortenedCount} long item${shortenedCount === 1 ? "" : "s"}`
  return `[Context note: ${messages} (${omittedBytes} bytes) omitted or compacted and ${items} shortened to fit the context window. Full history remains on the client. Re-read referenced files or rerun checks if an omitted detail is needed.]`
}

// Priority-aware context budgeting for the single flattened prompt. The
// client's history is never modified; only this request's prompt view is
// compacted. Returns the full prompt byte-for-byte when it already fits.
function boundedPrompt(messages, modelType = 77, budget = UPSTREAM_BODY_BUDGET) {
  const full = buildPrompt(messages)
  if (upstreamBodyBytes(full, modelType) <= budget) return full
  if (!Array.isArray(messages) || !messages.length) return full

  // buildPrompt has a special raw form for a single user message. Clip that
  // one text until the exact envelope fits (needed only when the message
  // alone exceeds the budget).
  if (messages.length === 1 && messages[0]?.role === "user") {
    let lo = 0, hi = utf8Size(full)
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = clipUtf8Middle(full, mid, "message")
      if (upstreamBodyBytes(candidate, modelType) <= budget) lo = mid
      else hi = mid - 1
    }
    const clipped = clipUtf8Middle(full, lo, "message")
    if (clipped && upstreamBodyBytes(clipped, modelType) <= budget) return clipped
    throw new Error("unable to fit the prompt under the request-size limit")
  }

  const items = messages.map((msg, i) => {
    const role = msg.role || "user"
    const content = textOfContent(msg.content)
    const meta = msg._catpaw || {}
    let kind = meta.kind
    if (!kind) {
      if (role === "system") kind = "system"
      else if (role === "assistant") kind = "assistant_text"
      else if (role === "user" && content.startsWith("Tool result for ")) kind = "tool_result"
      else kind = role
    }
    let text = ""
    if (role === "system") text = `[System Instructions]\n${content}`
    else if (role === "user") text = `[User]\n${content}`
    else if (role === "assistant") text = `[Assistant]\n${content}`
    const escaped = jsonEscapedSize(text)
    return { i, role, kind, meta, text, bytes: utf8Size(text), escaped, cost: escaped + JSON_SEPARATOR_BYTES }
  })
  const baseCost = upstreamBodyBytes("", modelType)
  const available = budget - baseCost
  const chosen = new Map()
  let used = 0
  const choose = (item, text = item.text) => {
    if (chosen.has(item.i)) return true
    const cost = jsonEscapedSize(text) + JSON_SEPARATOR_BYTES
    if (used + cost > cap) return false
    chosen.set(item.i, text)
    used += cost
    return true
  }
  const systems = items.filter((x) => x.role === "system" || x.kind === "system")
  const systemCost = systems.reduce((sum, x) => sum + x.cost, 0)
  if (systemCost > available) throw new Error("system instructions alone exceed the request-size limit")
  // Reserve for the largest marker this conversation could need. The marker
  // is only inserted when at least one message is actually omitted.
  const nonSystem = items.filter((x) => x.role !== "system" && x.kind !== "system")
  const totalOriginalBytes = nonSystem.reduce((sum, x) => sum + x.bytes, 0)
  const maxMarkerCost = jsonEscapedSize(contextWindowMarker(nonSystem.length, totalOriginalBytes, nonSystem.length)) + JSON_SEPARATOR_BYTES
  const cap = available - Math.min(maxMarkerCost, Math.max(0, available - systemCost))
  for (const item of systems) choose(item)
  const users = nonSystem.filter((x) => x.kind === "user")
  const latestUser = users.length ? users[users.length - 1] : null

  function chooseClipped(item, maxCost, what) {
    const wasChosen = chosen.get(item.i)
    const previousCost = wasChosen === undefined ? 0 : jsonEscapedSize(wasChosen) + JSON_SEPARATOR_BYTES
    const allowCost = Math.min(maxCost, cap - (used - previousCost))
    if (allowCost <= JSON_SEPARATOR_BYTES + 48) return false
    let lo = 0, hi = item.bytes
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = clipUtf8Middle(item.text, mid, what)
      if (jsonEscapedSize(candidate) + JSON_SEPARATOR_BYTES <= allowCost) lo = mid
      else hi = mid - 1
    }
    if (lo <= 0) return false
    const clipped = clipUtf8Middle(item.text, lo, what)
    if (!clipped) return false
    if (clipped === item.text) return choose(item)
    chosen.set(item.i, clipped)
    used = used - previousCost + jsonEscapedSize(clipped) + JSON_SEPARATOR_BYTES
    return true
  }

  // 1) User instructions. Normally all fit and are kept verbatim. With many
  // or very long user messages, keep the newest one first (full, or clipped
  // if it alone is too large), then as many recent older ones as fit.
  let remaining = cap - used
  const userTotal = users.reduce((sum, x) => sum + x.cost, 0)
  if (userTotal <= Math.floor(remaining * 0.42)) {
    for (const x of users) choose(x)
  } else {
    const userBudget = Math.floor(remaining * 0.42)
    let left = userBudget
    if (latestUser) {
      if (latestUser.cost <= left) {
        choose(latestUser)
        left -= latestUser.cost
      } else {
        chooseClipped(latestUser, userBudget, "current message")
        left = 0
      }
    }
    for (let k = users.length - (latestUser ? 2 : 1); k >= 0 && left > 0; k--) {
      const x = users[k]
      if (x.cost <= left && choose(x)) left -= x.cost
    }
  }

  // 2) Earlier assistant actions and answers.
  const assistants = nonSystem.filter((x) => (x.kind === "assistant_tool_call" || x.kind === "assistant_text") && !chosen.has(x.i))
  remaining = cap - used
  const assistantTotal = assistants.reduce((sum, x) => sum + x.cost, 0)
  if (assistantTotal <= Math.floor(remaining * 0.46)) {
    for (const x of assistants) choose(x)
  } else {
    let left = Math.floor(remaining * 0.46)
    for (let k = assistants.length - 1; k >= 0; k--) {
      const x = assistants[k]
      if (x.cost <= left && choose(x)) left -= x.cost
    }
  }

  // 3) Newest full tool outputs get the room left after a small ledger for
  // compact notes about older items.
  const tools = nonSystem.filter((x) => x.kind === "tool_result" && !chosen.has(x.i))
  remaining = cap - used
  const toolsTotal = tools.reduce((sum, x) => sum + x.cost, 0)
  let ledgerReserve = Math.min(Math.floor(remaining * 0.13), 85_000)
  if (toolsTotal <= remaining - ledgerReserve) ledgerReserve = 0
  let toolLeft = remaining - ledgerReserve
  for (let k = tools.length - 1; k >= 0; k--) {
    const x = tools[k]
    if (x.cost <= toolLeft && choose(x)) toolLeft -= x.cost
  }

  // 4) Compact notes for omitted or shortened older items, newest first.
  const omittedInitially = nonSystem.filter((x) => !chosen.has(x.i))
  const noteFor = (x, maxBytes) => {
    const who = x.kind === "assistant_tool_call"
      ? `[Earlier assistant action compacted: requested ${x.meta.toolNames?.join(", ") || "tool"}; original ${x.bytes} bytes]`
      : x.kind === "assistant_text"
        ? `[Earlier assistant answer compacted; original ${x.bytes} bytes]`
        : x.kind === "tool_result"
          ? `[Earlier tool result omitted: ${x.meta.toolName || "tool"}${x.meta.toolCallId ? ` (${x.meta.toolCallId})` : ""}; original ${x.bytes} bytes]`
          : `[Earlier message omitted (${x.kind || "other"}; original ${x.bytes} bytes)]`
    if (maxBytes === Infinity) return who
    const budget = Math.max(0, maxBytes - jsonEscapedSize(who) - JSON_SEPARATOR_BYTES)
    if (budget < 40) return null
    let body = ""
    if (x.kind === "assistant_tool_call" && x.meta.proseChars > 0) body = x.text.slice(0, Math.min(x.meta.proseChars, x.text.length))
    if (!body) body = x.text
    // clipUtf8Middle counts the marker in its byte budget; binary search on
    // the final escaped cost keeps the note exact for any Unicode content.
    let lo = 0, hi = utf8Size(body)
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = `${who}\n${clipUtf8Middle(body, mid, x.kind === "tool_result" ? "old tool output" : "old message")}`
      if (jsonEscapedSize(candidate) + JSON_SEPARATOR_BYTES <= maxBytes) lo = mid
      else hi = mid - 1
    }
    if (lo <= 0) return null
    const snippet = clipUtf8Middle(body, lo, x.kind === "tool_result" ? "old tool output" : "old message")
    return snippet ? `${who}\n${snippet}` : who
  }
  let ledgerLeft = cap - used
  if (omittedInitially.length && ledgerLeft > 100) {
    const per = Math.min(1200, Math.max(180, Math.floor(ledgerLeft / Math.max(1, Math.min(omittedInitially.length, 48)))))
    for (let k = omittedInitially.length - 1; k >= 0 && ledgerLeft > 40; k--) {
      const x = omittedInitially[k]
      const note = noteFor(x, Math.min(per, ledgerLeft))
      if (!note) continue
      const cost = jsonEscapedSize(note) + JSON_SEPARATOR_BYTES
      if (cost > ledgerLeft) continue
      chosen.set(x.i, note)
      used += cost
      ledgerLeft -= cost
    }
  }
  // 5) Spend any room left on restoring notes/excerpts to full originals,
  // then on clipped excerpts for the next newest still-omitted messages.
  for (let k = omittedInitially.length - 1; k >= 0; k--) {
    const x = omittedInitially[k]
    if (!chosen.has(x.i) || chosen.get(x.i) === x.text) continue
    const extra = x.cost - (jsonEscapedSize(chosen.get(x.i)) + JSON_SEPARATOR_BYTES)
    if (extra > 0 && extra <= cap - used) { chosen.set(x.i, x.text); used += extra }
  }
  for (let k = omittedInitially.length - 1; k >= 0; k--) {
    const x = omittedInitially[k]
    if (chosen.has(x.i)) continue
    const left = cap - used
    if (left <= JSON_SEPARATOR_BYTES + 48) break
    if (x.cost <= left) { choose(x); continue }
    chooseClipped(x, left, "older message")
  }

  const render = () => {
    const missingNow = items.filter((x) => x.role !== "system" && x.kind !== "system" && !chosen.has(x.i))
    const shortenedNow = [...chosen].filter(([i, text]) => text !== items[i].text).length
    const marker = contextWindowMarker(missingNow.length, missingNow.reduce((sum, x) => sum + x.bytes, 0), shortenedNow)
    const out = []
    let inserted = false
    for (const x of items) {
      if (chosen.has(x.i)) out.push(chosen.get(x.i))
      else if (x.role !== "system" && x.kind !== "system" && !inserted) { out.push(marker); inserted = true }
    }
    return out.join("\n\n")
  }
  let result = render()
  if (upstreamBodyBytes(result, modelType) > budget) {
    // Safety net only. With exact JSON byte accounting this is not expected,
    // but if an unforeseen encoding detail pushes it over, discard the OLDEST
    // non-system items first; the newest user turn is protected and may only
    // be clipped, never dropped.
    for (let k = 0; k < items.length && upstreamBodyBytes(result, modelType) > budget; k++) {
      const x = items[k]
      if (x.role === "system" || x.kind === "system" || !chosen.has(x.i)) continue
      if (latestUser && x.i === latestUser.i) continue
      const cost = jsonEscapedSize(chosen.get(x.i)) + JSON_SEPARATOR_BYTES
      chosen.delete(x.i)
      used -= cost
      result = render()
    }
    if (upstreamBodyBytes(result, modelType) > budget && latestUser) {
      if (chosen.has(latestUser.i)) {
        used -= jsonEscapedSize(chosen.get(latestUser.i)) + JSON_SEPARATOR_BYTES
        chosen.delete(latestUser.i)
      }
      chooseClipped(latestUser, cap - used, "current message")
      result = render()
    }
  }
  if (upstreamBodyBytes(result, modelType) > budget) throw new Error("unable to fit the prompt under the request-size limit")
  return result
}

// ── tools over the flattened prompt ──────────────────────────────────────
//
// The conversation protocol carries one text prompt and returns text, so
// tool definitions travel as instructions and the model's reply is parsed
// back into OpenAI tool_calls. The model can ignore the instruction — every
// path answers with what actually came back, and a forced tool_choice gets
// one explicit retry before giving up (no silent success).

function normalizeToolChoice(toolChoice) {
  if (toolChoice === undefined || toolChoice === null) return { mode: "auto" }
  if (typeof toolChoice === "string") {
    if (toolChoice === "none") return { mode: "none" }
    if (toolChoice === "required" || toolChoice === "any") return { mode: "required" }
    if (toolChoice === "auto") return { mode: "auto" }
    return { mode: "named", name: toolChoice }
  }
  if (typeof toolChoice === "object") {
    const type = toolChoice.type || "auto"
    if (type === "none") return { mode: "none" }
    if (type === "required" || type === "any") return { mode: "required" }
    if (type === "tool" || type === "function") {
      const name = toolChoice.name || toolChoice.function?.name || ""
      return name ? { mode: "named", name } : { mode: "required" }
    }
    return { mode: "auto" }
  }
  return { mode: "auto" }
}

const isToolChoiceRequired = (toolChoice) => ["required", "named"].includes(normalizeToolChoice(toolChoice).mode)

function toolNameOf(tool) {
  return tool?.function?.name || tool?.name || ""
}

function toolParamsOf(tool) {
  return tool?.function?.parameters || tool?.input_schema || tool?.parameters || {}
}

function summarizeTool(tool) {
  const schema = toolParamsOf(tool)
  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  const names = Object.keys(props).slice(0, 12)
  const params = names.length
    ? `args: ${names.map((n) => `${n}: ${props[n]?.type ?? "?"}${required.has(n) ? "*" : ""}`).join(", ")}`
    : "args: object"
  const desc = String(tool?.function?.description || tool?.description || "").replace(/\s+/g, " ").trim()
  return `- ${toolNameOf(tool) || "tool"}: ${desc ? desc.slice(0, 120) : "No description"} (${params})`
}

function buildToolInstruction(tools, toolChoice) {
  const choice = normalizeToolChoice(toolChoice)
  const lines = [
    "You can call tools, but this API only accepts a strict JSON tool-call response.",
    "When a tool is needed, respond with JSON only and no prose.",
    "For any file, code, shell, workspace, search, read, edit, write, or project task, you MUST call tools instead of describing the change.",
    "Never claim that you changed, read, searched, or executed anything unless you returned a tool call for it.",
    "Use exactly this shape:",
    '{"tool_calls":[{"name":"ToolName","arguments":{"arg":"value"}}]}',
    "Required argument names are marked with *.",
  ]
  if (choice.mode === "required") lines.push("tool_choice=required: you MUST return a JSON tool_calls payload now. Plain text answers are forbidden.")
  else if (choice.mode === "named") lines.push(`tool_choice forces tool "${choice.name}": return JSON tool_calls that call ONLY this tool. Plain text answers are forbidden.`)
  else lines.push("Only answer normally for pure explanation or conversation tasks that do not need workspace access.")
  lines.push("Available tools:", ...tools.map(summarizeTool))
  return lines.join("\n")
}

function forcedToolRetryMessage(toolChoice) {
  const choice = normalizeToolChoice(toolChoice)
  if (choice.mode === "named")
    return [
      "Your previous reply did not include a valid tool call.",
      `Return ONLY JSON tool_calls that invoke "${choice.name}". No markdown, no explanation.`,
      `{"tool_calls":[{"name":"${choice.name}","arguments":{...}}]}`,
    ].join("\n")
  return [
    "Your previous reply did not include a valid tool call.",
    "Return ONLY a JSON tool_calls payload now. No markdown, no explanation.",
    '{"tool_calls":[{"name":"ToolName","arguments":{"arg":"value"}}]}',
  ].join("\n")
}

function textOfContent(content) {
  if (typeof content === "string") return content
  return Array.isArray(content)
    ? content
        .map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text || "" : ""))
        .join("")
    : ""
}

// tool results become user text and assistant tool calls become their text
// record — the roles buildPrompt would otherwise skip entirely (a silent
// drop)
function flattenMessagesForPrompt(messages) {
  const out = []
  const callNames = new Map()
  for (const msg of messages) {
    if (!Array.isArray(msg.tool_calls)) continue
    for (const call of msg.tool_calls) {
      const id = call?.id || call?.tool_call_id || ""
      const name = call?.function?.name || call?.name || ""
      if (id) callNames.set(String(id), name)
    }
  }
  const tagged = (obj, meta) => {
    Object.defineProperty(obj, "_catpaw", { value: meta, enumerable: false, configurable: true })
    return obj
  }
  for (const msg of messages) {
    if (msg.role === "tool") {
      out.push(tagged({ role: "user", content: `Tool result${msg.tool_call_id ? ` for ${msg.tool_call_id}` : ""}:\n${textOfContent(msg.content)}` }, {
        kind: "tool_result",
        toolCallId: String(msg.tool_call_id || ""),
        toolName: callNames.get(String(msg.tool_call_id || "")) || "",
      }))
      continue
    }
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
    if (calls.length) {
      const content = textOfContent(msg.content)
      // in the very shape the instruction asks for: the model copies what
      // it sees itself do, and "Tool call requested: Bash {…}" taught it to
      // answer with that line, which no parser reads as a call
      const callText = JSON.stringify({
        tool_calls: calls.map((call) => {
          const name = call?.function?.name || call?.name || "tool"
          const args = call?.function?.arguments ?? call?.arguments ?? "{}"
          const parsed = typeof args === "string" ? (parseJsonLoose(args) ?? args) : args
          return { name, arguments: parsed }
        }),
      })
      out.push(tagged({ role: msg.role || "assistant", content: content ? `${content}\n${callText}` : callText }, {
        kind: "assistant_tool_call",
        hasProse: Boolean(content.trim()),
        proseChars: content.length,
        toolNames: calls.map((call) => call?.function?.name || call?.name || "tool"),
      }))
      continue
    }
    const role = msg.role || "user"
    out.push(tagged({ role, content: textOfContent(msg.content) }, {
      kind: role === "assistant" ? "assistant_text" : role === "user" ? "user" : role === "system" ? "system" : "other",
    }))
  }
  return out
}

function messagesWithToolInstruction(messages, tools, toolChoice) {
  const instruction = buildToolInstruction(tools, toolChoice)
  const system = (kind) => {
    const obj = { role: "system", content: instruction }
    Object.defineProperty(obj, "_catpaw", { value: { kind }, enumerable: false, configurable: true })
    return obj
  }
  return [system("system"), ...flattenMessagesForPrompt(messages), system("system")]
}

const parseJsonLoose = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// kimi sometimes writes the tool-call JSON with literal newlines or tabs
// INSIDE string values (a long command, say); strict JSON.parse refuses and
// the whole call would leak to the agent as text. Only control characters
// found inside string literals get escaped — structure outside strings is
// untouched, and this runs only after a strict parse already failed
function repairJsonControlChars(text) {
  let out = ""
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString && ch === "\\") {
      out += ch + (text[i + 1] ?? "")
      i++
      continue
    }
    if (ch === '"') inString = !inString
    if (inString && (ch === "\n" || ch === "\r" || ch === "\t")) {
      out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t"
      continue
    }
    out += ch
  }
  return parseJsonLoose(out)
}

// tool-name resolution with drift tolerance: exact (case-insensitive)
// first; then the same name with its separators dropped (todo_write for a
// declared todowrite, AaronWong1999's plugins#2153); then a prefix drift —
// the model wrote read_file for a declared read, or powershell_command for
// powershell. The longest declared name that matches wins; two equally
// good matches stay unknown (ambiguous beats wrong)
const compactName = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "")

function resolveToolName(rawName, tools) {
  const wanted = String(rawName ?? "").toLowerCase()
  if (!wanted) return null
  const declared = tools.map(toolNameOf).filter(Boolean)
  const exact = declared.find((n) => n.toLowerCase() === wanted)
  if (exact) return exact
  const same = declared.filter((n) => compactName(n) === compactName(wanted))
  if (same.length === 1) return same[0]
  const matches = declared.filter((n) => {
    const l = n.toLowerCase()
    return l.startsWith(wanted) || wanted.startsWith(l)
  })
  if (matches.length === 0) return null
  const best = matches.reduce((a, b) => (b.length > a.length ? b : a))
  return matches.filter((n) => n.length === best.length).length === 1 ? best : null
}

// a call's id: unique across every payload of one reply, which a
// Date.now()-and-index id was not once a reply could carry two payloads
const callId = () => `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`

// a call's arguments as an object. A plain string (the model wrote the
// input itself, as for Codex's apply_patch, offered as {input: string})
// goes into the tool's one property when it has just one; else {value}
function argsObject(args, name, tools) {
  if (typeof args === "string") {
    const p = parseJsonLoose(args) ?? repairJsonControlChars(args)
    if (p && typeof p === "object" && !Array.isArray(p)) return p
    const schema = toolParamsOf(tools.find((t) => toolNameOf(t) === name))
    const props = schema?.properties && typeof schema.properties === "object" ? Object.keys(schema.properties) : []
    const required = Array.isArray(schema?.required) ? schema.required : []
    const only = required.length === 1 ? required[0] : props.length === 1 ? props[0] : null
    return only ? { [only]: args } : { value: args }
  }
  return args && typeof args === "object" && !Array.isArray(args) ? args : {}
}

// one parsed payload → OpenAI tool_calls: {"tool_calls":[…]}, {"tool_uses":
// […]}, an array of calls, or one bare {name, arguments}. Unknown names are
// dropped; a drifted name case is matched back to the declaration. repaired
// (a payload repairJson mended) takes its calls only when every one of them
// names a tool it may call and has an object for its arguments: a mend that
// read any of it wrong reads as no call
function callsOfPayload(parsed, tools, toolChoice, strict = false, repaired = false) {
  if (!parsed || typeof parsed !== "object") return []
  // a payload wrapped in an array is the same payload ([{"tool_calls":
  // […]}], AaronWong1999's plugins#2153)
  if (Array.isArray(parsed) && parsed.length === 1 && isObject(parsed[0]) && !parsed[0].name && (Array.isArray(parsed[0].tool_calls) || Array.isArray(parsed[0].tool_uses)))
    parsed = parsed[0]
  let items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.tool_calls)
      ? parsed.tool_calls
      : Array.isArray(parsed.tool_uses)
        ? parsed.tool_uses
        : []
  // a bare object is one call only when it actually carries arguments —
  // {"name":"Read"} alone reads like an answer, not a call
  if (!items.length && !Array.isArray(parsed)) {
    const bare = parsed.function?.name
      ? { name: parsed.function.name, arguments: parsed.function.arguments }
      : parsed
    if ((bare.name || bare.tool) && bare.arguments !== undefined) items = [bare]
  }
  const choice = normalizeToolChoice(toolChoice)
  const out = []
  for (const call of items) {
    const rawName = call?.name || call?.tool || call?.function?.name || ""
    const name = resolveToolName(rawName, tools)
    const given = call?.arguments ?? call?.input ?? call?.parameters ?? call?.function?.arguments
    const raw = given ?? {}
    const ok = name && (choice.mode !== "named" || name === choice.name)
    // mended, the arguments are the model's own object, never {} for none
    if (repaired && (!ok || !isObject(typeof given === "string" ? parseJsonLoose(given) : given))) return []
    if (!ok) continue
    const args = inSchemaSpelling(argsObject(raw, name, tools), call, name, tools)
    if (missesRequired(rawName, name, args, tools, strict)) {
      if (repaired) return []
      continue
    }
    out.push({ id: callId(), type: "function", function: { name, arguments: JSON.stringify(args) } })
  }
  return out
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)

// the keys of a call that are the call's, not an argument
const CALL_KEYS = new Set(["name", "tool", "function", "arguments", "input", "parameters", "id", "type"])

// a call's arguments in its tool's own spelling: a key the schema doesn't
// declare that is a declared one with its case or separators changed
// (file_path, old_string for filePath, oldString: Claude Code's names
// written to OpenCode's tools), and a declared argument the model put
// beside "arguments" instead of inside it ({"name":"edit","arguments":
// {…},"filePath":…}), both from AaronWong1999's plugins#2153. Only what
// the model wrote is moved, onto a key the schema declares and the
// arguments don't have; a key two declared ones could be stays as it is
function inSchemaSpelling(args, call, name, tools) {
  const props = toolParamsOf(tools.find((t) => toolNameOf(t) === name))?.properties
  if (!isObject(props)) return args
  const declared = Object.keys(props)
  const declaredAs = (k) => {
    if (Object.hasOwn(props, k)) return k
    const hits = declared.filter((d) => compactName(d) === compactName(k))
    return hits.length === 1 ? hits[0] : null
  }
  let out = args
  const put = (k, v) => {
    if (out === args) out = { ...args }
    out[k] = v
  }
  for (const [k, v] of Object.entries(args)) {
    const d = declaredAs(k)
    if (!d || d === k || out[d] !== undefined) continue
    put(d, v)
    delete out[k]
  }
  if (isObject(call) && call.arguments !== undefined)
    for (const [k, v] of Object.entries(call)) {
      const d = CALL_KEYS.has(k) ? null : declaredAs(k)
      if (d && out[d] === undefined && v !== undefined) put(d, v)
    }
  return out
}

const parsePayload = (text) => parseJsonLoose(text) ?? repairJsonControlChars(text)

// ── a call the model wrote almost right ──────────────────────────────────
//
// longcat-2.5 writes the instructed {"tool_calls":[…]} wrong now and then
// (aaron0x10 on X, catpaw 0.2.9: 94 of 1980 calls in a day): a bracket too
// many or too few, a tool-call tag around it or a cut-off piece of one after
// it, a backslash JSON has no escape for (grep "\d+"). JSON.parse refused
// those, and the call went to the agent as text with finish_reason stop: the
// agent ran nothing. repairJson mends just those, with bounds, and a mended
// call is taken only when it parses, names a tool the request declared, has
// an object for its arguments and every argument its tool requires. It never
// adds a value: a reply cut inside a string, or after a key or a comma, is
// not mended.

// a tag a model wraps a call in: its own chat template's
// (<longcat_tool_call>, <tool_call>, <|tool_call_begin|>, <function_call>)
const CALL_TAG = /^<\|?\/?[^<>\s]{0,48}>/
const isCallTag = (tag) => /tool|function/i.test(tag)
// what may follow a call's closing bracket and still leave it a call:
// closing tags or the cut-off rest of one (</tool_ca, call>), brackets too
// many, a fence's end. Each piece reads one way only, so a tail that isn't
// junk fails at once, however long
const TAIL_JUNK = /^(?:\s|<[^<>\s]{0,48}>|<[^<>\s]{0,48}$|[^<>\s\]}`]{1,48}>|[\]}]|```)*$/
// a line with nothing but a call's closing tag, or the start of one where
// the reply ends: </longcat_tool_call>, <|tool_call_end|>, </tool_ca
const CLOSING_TAG = /^<(?:\/[^<>\s]{1,48}|\|[^<>\s]{0,40}end[^<>\s]{0,8})>?$/i
const closingTagLine = (line) =>
  line.length > 0 && line.length <= 160 && isCallTag(line) && line.split(/(?=<)/).every((t) => CLOSING_TAG.test(t.trim()))
// a line still too short to tell from a tag's start
const tagSoFar = (line) => /^<\|?\/?[^<>\s]{0,48}$/.test(line)
// mended brackets in one call at most: a model's slip, not a rewrite
const MAX_BRACKET_FIXES = 6
// a call object's head: {"name": …, {"tool": …, {"function": {
const CALL_HEAD = /^\s*\{\s*"(?:name|tool)"\s*:\s*"|^\s*\{\s*"function"\s*:\s*\{/
// the instructed payload's own key, where a call is meant: {"tool_calls":
const CALL_MARKER = /\{\s*"(?:tool_calls|tool_uses)"\s*:/g

// the call tags and fence that open text, skipped: where its JSON starts
function payloadStart(text) {
  let s = String(text ?? "").trim()
  const fence = s.match(/^```(?:json)?[ \t]*\n?/i)
  if (fence) s = s.slice(fence[0].length).trimStart()
  let tagged = false
  for (let tag; (tag = s.match(CALL_TAG)) && isCallTag(tag[0]); tagged = true) s = s.slice(tag[0].length).trimStart()
  return { s, tagged }
}

// the tool-call JSON in text, mended: {value, closed} (closed: brackets
// were added where the text ended), {cut: true} for a text that ends inside
// a value, or null. dropStray: a closing bracket that doesn't close what is
// open is dropped, else the brackets it skips are closed before it (both
// are tried)
function repairJson(text, dropStray) {
  const { s, tagged } = payloadStart(text)
  if (tagged && s === "") return { cut: true } // a call tag and nothing after it
  if (s[0] !== "{" && s[0] !== "[") return null
  let out = ""
  const stack = []
  let inString = false
  let fixes = 0
  let i = 0
  let closed = false
  for (; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (ch === "\\") {
        const n = s[i + 1]
        if (n === undefined) return { cut: true }
        if ('"\\/bfnrt'.includes(n)) {
          out += ch + n
          i++
        } else if (n === "u" && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += s.slice(i, i + 6)
          i += 5
        } else out += "\\\\" // a backslash JSON has no escape for stands for itself
        continue
      }
      if (ch === '"') inString = false
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
        continue
      }
      out += ch
      continue
    }
    if (ch === '"') {
      // a stray quote before the next call in the list (},"{"name"…,
      // AaronWong1999's plugins#2153)
      if (stack.at(-1) === "]" && CALL_HEAD.test(s.slice(i + 1, i + 160))) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        continue
      }
      inString = true
      out += ch
      continue
    }
    // the next call's head where the last call is still open: its closing
    // braces left out between two calls ({…"arguments":{…},{"name"…)
    if (ch === "{" && stack.at(-1) === "}" && /,\s*$/.test(out) && CALL_HEAD.test(s.slice(i, i + 160)) && stack.includes("]")) {
      while (stack.at(-1) === "}") {
        if (++fixes > MAX_BRACKET_FIXES) return null
        out = out.replace(/,\s*$/, "") + stack.pop() + ","
      }
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]")
      out += ch
      continue
    }
    if (ch === "}" || ch === "]") {
      if (stack.at(-1) !== ch) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        const under = stack.lastIndexOf(ch)
        if (dropStray || under === -1) continue
        while (stack.length > under + 1) out += stack.pop()
      }
      stack.pop()
      out += ch
      if (!stack.length) {
        closed = true
        break
      }
      continue
    }
    // a tag or a fence where the JSON should go on: the call ended there,
    // its brackets left open
    if ((ch === "<" || ch === "`") && TAIL_JUNK.test(s.slice(i))) break
    out += ch
  }
  if (inString) return { cut: true } // cut inside a string: its value isn't whole
  if (closed) {
    if (!TAIL_JUNK.test(s.slice(i + 1))) return null
    const value = parseJsonLoose(out)
    return value == null ? null : { value, closed: false }
  }
  // still open where the text ends: closed only after a whole value, and
  // only where every call's arguments are whole already. A text cut inside
  // the arguments ("command":["rm","-rf","/tmp/a" of a longer list) closed
  // there would run another command than the one the model was writing
  const callDepth = /^\[\s*\{\s*"(?:tool_calls|tool_uses)"/.test(s) ? 4 : s[0] === "[" ? 2 : /^\{\s*"(?:tool_calls|tool_uses)"/.test(s) ? 3 : 1
  if (!/(?:["}\]\d]|true|false|null)\s*$/.test(out) || stack.length > callDepth || fixes + stack.length > MAX_BRACKET_FIXES) return { cut: true }
  const value = parseJsonLoose(out + stack.reverse().join(""))
  return value == null ? { cut: true } : { value, closed: true }
}

// whether text is a tool call the model meant to write: the instructed
// {"tool_calls":…} (or {"tool_uses":…}), an object after a call tag, or a
// bare {"name": a declared tool, "arguments": …}. Such a text that can't be
// read is never the answer (callsOfBody)
function meantAsCall(text, tools) {
  const { s, tagged } = payloadStart(text)
  if (tagged && (s === "" || s.startsWith("{"))) return true
  if (/^\[?\s*\{\s*"(?:tool_calls|tool_uses)"\s*:/.test(s)) return true
  const bare = s.match(/^\{\s*"name"\s*:\s*"([^"\\]{1,128})"\s*,\s*"arguments"\s*:/)
  return !!bare && Array.isArray(tools) && !!resolveToolName(bare[1], tools)
}

// a payload's text → its calls, read as it is first and mended when that
// fails. broken, when no call could be read from a text meant as one
// (meantAsCall): "cut" for one that ends before it is whole, "unreadable"
// for one that is whole and still can't be read, or that reads only mended
// and then not as a call it may make (a tool it wasn't given, arguments
// that aren't an object, one it requires left out). A text that reads as
// written is what it was before: a call, or the text it is
function callsOfBody(body, tools, toolChoice, strict = false) {
  const parsed = parsePayload(body)
  if (parsed) {
    const calls = callsOfPayload(parsed, tools, toolChoice, strict)
    // a whole payload whose calls name only tools it wasn't given
    // (multi_edit, task_stop: AaronWong1999's plugins#2153) is no answer
    // either: asked again, once, with the tools it has. Only as the whole
    // reply: among prose such a payload is an example, and stays text.
    // Asked again and still unknown, it goes out as text as before: no
    // account is rested for the model's choice of tool
    const unknown = !strict && !calls.length && meantAsCall(body, tools) && namesUnknownTool(parsed, tools)
    return { calls, broken: unknown ? "unknown" : null }
  }
  let cut = false
  for (const dropStray of [true, false]) {
    const mended = repairJson(body, dropStray)
    if (!mended) continue
    if (mended.cut || mended.closed) cut = true
    if (!mended.value) continue
    // mended, a call is held to its tool's required arguments and to an
    // object for them: nothing the model didn't write is made up
    const calls = callsOfPayload(mended.value, tools, toolChoice, true, true)
    if (calls.length) return { calls, broken: null }
  }
  if (!meantAsCall(body, tools)) return { calls: [], broken: null }
  return { calls: [], broken: cut ? "cut" : "unreadable" }
}

// whether a payload's calls name a tool the request didn't declare
function namesUnknownTool(parsed, tools) {
  const top = Array.isArray(parsed) && parsed.length === 1 && isObject(parsed[0]) ? parsed[0] : parsed
  const items = Array.isArray(top) ? top : Array.isArray(top?.tool_calls) ? top.tool_calls : Array.isArray(top?.tool_uses) ? top.tool_uses : []
  return items.some((c) => {
    const n = c?.name || c?.tool || c?.function?.name
    return typeof n === "string" && n !== "" && !resolveToolName(n, tools)
  })
}

// the plugins' contract for a text-form call that isn't sent on (plugins#38,
// packages/trae and qoder): the turn ends with this error, never with the
// call as the answer's text. magpie reads CUT_SHORT as a cut, asked again
// with nobody resting (magpie's cutWords, #2873); UNREADABLE as any other
// failure, retried and failed over (#2414)
const CUT_SHORT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"
const brokenCallMessage = (broken) => `妙手 (CatPaw): ${broken === "cut" ? CUT_SHORT : UNREADABLE}`

// whether a streamed reply's head may still be a call, and is held: an
// object, a fence, or a call tag (or what may yet become one)
function mayOpenCall(head) {
  if (head.startsWith("{") || head.startsWith("```")) return true
  // [{"tool_calls":…, or what may yet become it; any other [ is prose
  if (head[0] === "[") {
    const bare = head.slice(0, 40).replace(/\s+/g, "")
    return ['[{"tool_calls":', '[{"tool_uses":'].some((k) => k.startsWith(bare) || bare.startsWith(k))
  }
  if (head[0] !== "<") return false
  const tag = head.slice(0, 64).match(CALL_TAG)
  return tag ? isCallTag(tag[0]) : tagSoFar(head)
}

// asked once again, after a reply whose tool call couldn't be read: the
// failed reply rides along as the assistant's turn
function brokenToolRetryMessage(toolChoice, broken, tools) {
  const choice = normalizeToolChoice(toolChoice)
  const name = choice.mode === "named" ? choice.name : "ToolName"
  const names = choice.mode === "named" ? [choice.name] : (Array.isArray(tools) ? tools.map(toolNameOf).filter(Boolean) : [])
  return [
    broken === "unknown"
      ? `Your previous reply called a tool you don't have, so it could not be run. Call only these tools, by their exact names: ${names.join(", ")}.`
      : "Your previous reply's tool call was not valid JSON, so it could not be run.",
    "Write the call again as ONLY one JSON tool_calls payload: every bracket closed once, backslashes escaped, no tags, no explanation.",
    `{"tool_calls":[{"name":"${name}","arguments":{"arg":"value"}}]}`,
  ].join("\n")
}

// where the JSON object that opens at text[from] ("{") closes, or -1 while
// it is still open. Strings are skipped whole, a literal newline inside one
// too (kimi writes those, see repairJsonControlChars). memo, when given,
// keeps how far an open object was read, so a stream that grows it is read
// once, not again on every delta (a 240KB apply_patch took 2.3s that way)
function objectEnd(text, from, memo) {
  let depth = 0
  let inString = false
  let i = from
  if (memo && memo.from === from && memo.i <= text.length) ({ depth, inString, i } = memo)
  for (; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === "\\") i++
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{" || ch === "[") depth++
    else if (ch === "}" || ch === "]") {
      depth--
      if (depth === 0) return i
    }
  }
  // an escape's backslash as the last character is read again next time
  if (memo) Object.assign(memo, { from, i: i > text.length ? text.length - 1 : i, depth, inString })
  return -1
}

// payloadAt reads what starts on the line at ls: a ```json (or bare ```)
// fence, a JSON object standing alone on its lines, or one after a call tag
// (<longcat_tool_call>{…}). {start, end, body} for a whole one, {start,
// open: true} for one the text so far ends inside (or a line too short yet
// to tell), null for anything else. A fence of another language, or an
// object with words after it on its line ("例如 {…} 之类" is prose), is
// null; a closing tag or a stray bracket after it is not words. A line with
// nothing but a call's closing tag is {start, end, junk: true}: it is said
// to nobody. done: the text is the whole reply, and an object or a fence it
// ends inside is whole as far as it goes (open: "cut" too)
function payloadAt(text, ls, memo, done = false) {
  let j = ls
  while (text[j] === " " || text[j] === "\t") j++
  const nl = text.indexOf("\n", j)
  const lineEnd = nl === -1 ? text.length : nl
  const line = text.slice(j, lineEnd)
  if (nl === -1 && !done && (line === "" || "```".startsWith(line) || tagSoFar(line))) return { start: ls, open: true }
  const unclosed = (body) => (done ? { start: ls, end: text.length, body, cut: true } : { start: ls, open: true })
  if (line.startsWith("```")) {
    if (nl === -1) return unclosed(text.slice(lineEnd)) // the info string isn't whole yet
    if (!/^(json)?\s*$/i.test(line.slice(3))) return null
    const close = text.indexOf("```", lineEnd + 1)
    if (close === -1) return unclosed(text.slice(lineEnd + 1))
    const after = text.indexOf("\n", close + 3)
    if (after === -1 && !done && text.slice(close + 3).trim() === "") return { start: ls, open: true } // could still be ````
    const end = after === -1 ? text.length : after
    if (text.slice(close + 3, end).trim() !== "") return null
    return { start: ls, end, body: text.slice(lineEnd + 1, close) }
  }
  if (closingTagLine(line.trimEnd())) return { start: ls, end: lineEnd, junk: true }
  let k = j // where the object opens
  for (let tag; text[k] === "<" && (tag = text.slice(k, k + 64).match(CALL_TAG)) && isCallTag(tag[0]); ) {
    k += tag[0].length
    while (/\s/.test(text[k] ?? "")) k++
  }
  if (k > j && k >= text.length) return unclosed(text.slice(j))
  if (text[k] !== "{") return null
  const close = objectEnd(text, k, memo)
  if (close === -1) return unclosed(text.slice(j))
  const after = text.indexOf("\n", close + 1)
  const end = after === -1 ? text.length : after
  const rest = text.slice(close + 1, end)
  if (!TAIL_JUNK.test(rest)) return null
  // a closing tag may still be coming on this line
  if (after === -1 && !done && rest.trim() !== "") return { start: ls, open: true }
  return { start: ls, end, body: text.slice(j, end) }
}

// the line starts in text at or after from
// where a payload may start in text from from on: each line's start, and
// the instructed {"tool_calls": key inside a line, after prose on it ("I'll
// read those lines. {"tool_calls":…}", AaronWong1999's plugins#2153).
// There it is a call only as the rest of its line (payloadAt): "例如 {…}
// 这样的格式" stays prose
function* payloadStarts(text, from) {
  const marks = [...text.slice(from).matchAll(CALL_MARKER)].map((m) => from + m.index)
  let k = 0
  for (const ls of lineStarts(text, from)) {
    while (k < marks.length && marks[k] < ls) yield marks[k++]
    if (marks[k] === ls) k++
    yield ls
  }
  while (k < marks.length) yield marks[k++]
}

// the first {"tool_calls": key in text[from, to), -1 for none; or, where
// to is the end of text, the start of what may yet become one
function markerAt(text, from, to) {
  const re = new RegExp(CALL_MARKER.source, "g")
  re.lastIndex = from
  const m = re.exec(text)
  if (m && m.index < to) return m.index
  if (to !== text.length) return -1
  const brace = text.lastIndexOf("{", to - 1)
  if (brace < from) return -1
  const bare = text.slice(brace, to).replace(/\s+/g, "")
  return bare.length <= 15 && ['{"tool_calls":', '{"tool_uses":'].some((k) => k.startsWith(bare)) ? brace : -1
}

function* lineStarts(text, from) {
  let ls = from
  if (ls > 0 && text[ls - 1] !== "\n") {
    const nl = text.indexOf("\n", ls)
    if (nl === -1) return
    ls = nl + 1
  }
  while (ls <= text.length) {
    yield ls
    const nl = text.indexOf("\n", ls)
    if (nl === -1) return
    ls = nl + 1
  }
}

// the reply text → its tool calls and the prose around them. The whole
// reply may be the call (a bare object or a single fenced block), or the
// call may follow prose ("I'll list the files.\n{"tool_calls":[…]}"), or
// sit among it, as long as it stands on lines of its own: models that are
// asked for JSON alone still say what they are about to do first, and a
// call after that prose went out to the agent as text, so the agent ran
// nothing and the turn ended (aaron0x10 on X, catpaw 0.2.7). A call quoted
// inside a sentence is not a call. broken (callsOfBody) when no call was
// read and the reply holds one that couldn't be
function splitReply(text, tools, toolChoice) {
  const raw = String(text ?? "")
  const none = { calls: [], prose: raw, broken: null }
  if (normalizeToolChoice(toolChoice).mode === "none") return none
  if (!Array.isArray(tools) || tools.length === 0) return none
  const whole = raw.trim()
  if (!whole) return none
  const fenced = whole.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  const own = callsOfBody(fenced ? fenced[1].trim() : whole, tools, toolChoice)
  if (own.calls.length) return { calls: own.calls, prose: "", broken: null }
  const among = callsAmongProse(raw, tools, toolChoice)
  return among.calls.length ? among : { ...among, broken: own.broken ?? among.broken }
}

// the calls that stand on lines of their own in raw, held to their required
// arguments, and the prose left around them. A call that can't be read
// leaves the prose too (broken says so), and so does a call's closing tag
function callsAmongProse(raw, tools, toolChoice) {
  const none = { calls: [], prose: raw, broken: null }
  if (normalizeToolChoice(toolChoice).mode === "none") return none
  // the reply is whole: its end ends its last line, so a fence that closes
  // right at the end is closed
  const src = raw + "\n"
  const found = []
  const kept = []
  let broken = null
  let at = 0
  let callEnd = -1 // where the last call (or its closing tag) ended
  for (const ls of payloadStarts(src, 0)) {
    if (ls < at || ls >= raw.length) continue
    const seg = payloadAt(src, ls, undefined, true)
    if (!seg || seg.open) continue
    // a closing tag is the call's only right after one: in an answer's
    // own XML it is the answer's
    if (seg.junk && !(callEnd >= 0 && raw.slice(callEnd, seg.start).trim() === "")) continue
    const got = seg.junk ? { calls: [], broken: null } : callsOfBody(seg.body.trim(), tools, toolChoice, true)
    if (!got.calls.length && !got.broken && !seg.junk) continue
    found.push(...got.calls)
    broken ??= got.broken
    kept.push(raw.slice(at, seg.start))
    at = Math.min(seg.end, raw.length)
    callEnd = at
  }
  if (at === 0) return none
  kept.push(raw.slice(at))
  return { calls: found, prose: kept.join("").replace(/\n{3,}/g, "\n\n").trim(), broken: found.length ? null : broken }
}

// streaming, once the reply reads as prose: how far past from the text can
// go out now. A line that starts a fence, a JSON object or a call tag is
// held until it closes; a call there is taken out (calls), one that can't
// be read is held back too (broken), anything else goes out as it was. A
// call's closing tag on its own line goes out to nobody. A line that
// starts any other way, or the rest of a line already begun, goes out at
// once
function streamStep(text, from, tools, toolChoice, memo) {
  let p = from
  let emit = ""
  const calls = []
  let broken = null
  // where the last call (or its closing tag) ended, kept across steps in
  // memo: a closing tag is the call's only right after one
  const at = memo ?? {}
  const afterCall = (q) => at.callEnd >= 0 && text.slice(at.callEnd, q).trim() === ""
  while (p < text.length) {
    const lineStart = p === 0 || text[p - 1] === "\n"
    let seg = lineStart || p === at.marker ? payloadAt(text, p, memo) : null
    if (seg?.junk && (!lineStart || !afterCall(p))) seg = null
    if (seg?.open) break
    if (seg) {
      // a closing tag line is whole only with its newline
      if (seg.junk && seg.end >= text.length) break
      const got = seg.junk ? { calls: [], broken: null } : callsOfBody(seg.body.trim(), tools, toolChoice, true)
      if (got.calls.length) calls.push(...got.calls)
      else if (got.broken) broken ??= got.broken
      else if (!seg.junk) emit += text.slice(p, seg.end)
      if (seg.junk || got.calls.length || got.broken) at.callEnd = seg.end
      p = seg.end
      continue
    }
    const nl = text.indexOf("\n", p)
    // a call after prose on the same line: the prose goes out, and the
    // line from the {"tool_calls": key (or what may become it) is read as
    // a payload
    if (p !== at.marker) {
      const m = markerAt(text, p, nl === -1 ? text.length : nl)
      if (m >= p) {
        emit += text.slice(p, m)
        p = at.marker = m
        continue
      }
    }
    const end = nl === -1 ? text.length : nl + 1
    emit += text.slice(p, end)
    p = end
  }
  return { emit, next: p, calls, broken }
}

// a whole reply → its calls and the text left to say: native tool_use blocks
// win over an equivalent text call.
function callsOfReply(uses, text, chat) {
  const native = toolCallsFromUses(uses, chat.tools, chat.tool_choice)
  const { calls, prose, broken } = splitReply(text, chat.tools, chat.tool_choice)
  return { calls: native.length ? native : calls, text: prose, broken: native.length || calls.length ? null : broken }
}

// the reply text → OpenAI tool_calls (splitReply's calls)
function toolCallsFromText(text, tools, toolChoice) {
  return splitReply(text, tools, toolChoice).calls
}

// a call that leaves out an argument its tool requires is dropped when its
// name only drifted to the tool: a name matched by prefix to the wrong tool
// (BashOutput's bash_output read as Bash) carries the other tool's
// arguments, and must not run. A call that names the tool exactly goes to
// the agent as it is: the agent answers the missing argument as the call's
// result and the model writes it again. Dropped, its JSON went out as the
// answer's text and the agent stopped. A call found among prose is held to
// its required arguments either way (strict): there, a whole call is what
// tells it apart from an example
function missesRequired(rawName, name, args, tools, strict = false) {
  if (!strict && String(rawName ?? "").toLowerCase() === name.toLowerCase()) return false
  const schema = toolParamsOf(tools.find((t) => toolNameOf(t) === name))
  const required = Array.isArray(schema?.required) ? schema.required : []
  return required.some((k) => args[k] === undefined)
}

// native tool_use blocks → OpenAI tool_calls. Same drop rules as the text
// path: unknown names, a call to a tool other than the one tool_choice names,
// params that fail to parse and a missing required argument are dropped
function toolCallsFromUses(uses, tools, toolChoice) {
  const choice = normalizeToolChoice(toolChoice)
  if (choice.mode === "none") return []
  if (!Array.isArray(uses) || uses.length === 0) return []
  const out = []
  for (const use of uses) {
    const name = resolveToolName(use?.name, tools)
    if (!name) continue
    if (choice.mode === "named" && name !== choice.name) continue
    let args
    try {
      const p = typeof use.params === "string" ? parseJsonLoose(use.params) : use.params
      if (!p || typeof p !== "object") continue
      args = p
    } catch {
      continue
    }
    if (missesRequired(use?.name, name, args, tools)) continue
    out.push({
      id: use.id || `call_${Date.now().toString(36)}_${out.length}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    })
  }
  return out
}

// the gateway sometimes answers with an HTML page (a WAF or a rate limit);
// surface that as what it is instead of a bare JSON parse error
const NOT_JSON = "（妙手网关返回了非 JSON 页面 —— 多为限流或临时故障；超大 prompt 也可能触发，稍等重试）"
function friendlyUpstreamMessage(e) {
  const m = String(e?.message ?? e)
  return /JSON Parse error|Unrecognized token|Unexpected token '<'/i.test(m) || /^\s*</.test(m)
    ? m + NOT_JSON
    : m
}

// runConversation: round → event(running) → turn(SSE), yielding OpenAI-shaped
// deltas from the cumulative frames (the proxy's catpawComplete, as a stream)
async function* runConversation(token, chat, signal, modelType = modelTypeOf(chat.model)) {
  const convId = crypto.randomUUID()
  const msgId = crypto.randomUUID()
  const turnId = crypto.randomUUID()
  // A client-side full-history fallback can arrive as 2+ MB / thousands of
  // messages. Keep the upstream round itself small enough to finish well
  // inside the gateway timeout instead of replaying an unbounded prompt.
  let inboundBytes = 0
  try { inboundBytes = Buffer.byteLength(JSON.stringify(chat.messages ?? []), "utf8") } catch {}
  const budget = inboundBytes > 1_000_000 ? Math.min(UPSTREAM_BODY_BUDGET, 450_000) : UPSTREAM_BODY_BUDGET
  const prompt = boundedPrompt(chat.messages ?? [], modelType, budget)

  // ① round: create the conversation
  const r1 = await gatewayPost(
    "/api/agent/conversation/round",
    {
      conversationId: convId,
      message: { type: "user", messageId: msgId, content: [{ type: "text", text: prompt }], finished: true },
      modelType,
      // see BODY_IDENTITY: the source the gateway still serves
      ...BODY_IDENTITY,
      // the client's own round/turn bodies carry this exact value (captured
      // 2026-10-09, both requests) — the client's default, not ours
      permissionMode: "unsafeBypassPermissions",
      toolVersion: "2.0.2",
      repositories: [],
    },
    token,
    { "m-spanid": "0.2", "m-spanname": "conversation.round" },
    signal,
  )
  // the status first: a 429 or a WAF page is no JSON to parse
  if (r1.status !== 200) throw stepRefused("round", r1.status, r1.text)
  const r1j = JSON.parse(r1.text || "{}")
  if (r1j.code !== 0) {
    const said = String(r1j.msg ?? r1j.message ?? "")
    if (said.includes("余额不足")) throw outOfCredit(said)
    throw new Error(`妙手 round 失败：HTTP ${r1.status} code=${r1j.code ?? "?"} msg=${said}`)
  }

  // ② event: mark the conversation as running
  const r2 = await gatewayPost(
    "/api/agent/conversation/event",
    { conversationId: convId, eventType: "conversation", data: { status: "running" } },
    token,
    { "m-spanid": "0.3", "m-spanname": "conversation.event" },
    signal,
  )
  if (r2.status !== 200) throw stepRefused("event", r2.status, r2.text)

  // ③ turn: the SSE answer. Every frame's content is the whole text so far,
  // so each is diffed against the last; the reply is yielded as deltas.
  const turnBody = JSON.stringify({
    conversationId: convId,
    turnRequestId: turnId,
    message: { type: "user", messageId: msgId, content: [{ type: "text", text: prompt }], finished: true },
    modelType,
    // see BODY_IDENTITY: round and turn always name the same source
    ...BODY_IDENTITY,
    // the client's own round/turn bodies carry this exact value (captured
    // 2026-10-09, both requests) — the client's default, not ours
    permissionMode: "unsafeBypassPermissions",
    toolConfigs: [],
    toolVersion: "2.0.2",
  })
  const res = await fetch(ORIGIN + "/api/agent/conversation/turn", {
    method: "POST",
    headers: gatewayHeaders(token, {
      Accept: "text/event-stream",
      enableheartbeat: "true",
      "m-spanid": "0.4.1",
      "m-spanname": "conversation.turn",
    }),
    body: turnBody,
    // a total timeout over the whole response, as the reference's
    // SSE_TIMEOUT_MS = 15min: long tool-loop answers stream the whole time,
    // a shorter cap would cut them off mid-answer
    signal: signal ?? AbortSignal.timeout(15 * 60e3),
  })
  if (res.status !== 200) throw stepRefused("turn", res.status, await res.text().catch(() => ""))
  if (!res.body) throw new Error("妙手 turn 返回了空流")

  const decoder = new TextDecoder()
  const reader = res.body.getReader()
  let buffered = ""
  let prevText = ""
  let prevReasoning = ""
  let finalText = ""
  let finalReasoning = ""
  let finalUsage = null
  let frameCount = 0
  // kimi-k3.1-pro intermittently skips the instructed JSON and emits
  // NATIVE tool_use blocks instead; the latest cumulative params per
  // toolCallId are collected here and handed out with the done event
  const toolUses = new Map()
  // a head held as maybe the credit gate that never became it goes out
  // before the end
  function* held() {
    if (finalText.length > prevText.length && finalText.startsWith(prevText)) {
      yield { delta: finalText.slice(prevText.length) }
      prevText = finalText
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffered += decoder.decode(value, { stream: true })
    const lines = buffered.split("\n")
    buffered = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data:")) continue
      const data = line.slice(5).trim()
      if (data === "[DONE]") {
        yield* held()
        yield { done: true, text: finalText, reasoning: finalReasoning, toolUses: [...toolUses.values()], usage: finalUsage }
        return
      }
      let frame
      try {
        frame = JSON.parse(data)
      } catch {
        continue
      }
      frameCount++
      // 用量只在收尾帧出现，且是累计值：同一轮里取最后一次，不能相加
      const frameUsage = usageFromFrame(frame)
      if (frameUsage) finalUsage = frameUsage
      if (frame.error) {
        const said = String(frame.error.message || "")
        if (said.includes("余额不足")) throw outOfCredit(said)
        throw new Error(`妙手 SSE 错误：code=${frame.error.code} msg=${said}`)
      }
      const msg = frame.message
      if (!msg || !Array.isArray(msg.content)) continue
      for (const c of msg.content) {
        if (c.type === "tool_use") {
          const key = String(c.toolCallId ?? c.toolName ?? crypto.randomUUID())
          toolUses.set(key, {
            id: String(c.toolCallId ?? ""),
            name: String(c.toolName ?? ""),
            params: typeof c.toolParams === "string" ? c.toolParams : JSON.stringify(c.toolParams ?? {}),
          })
          continue
        }
        if (c.type !== "text") continue
        const curText = c.text || ""
        // the credit gate (plugins#933), judged only before any text went
        // out and only in a frame that names no model: a model's answer
        // quoting the sentence names its model. A head that could still
        // grow into the sentence is held until it either does or doesn't.
        if (prevText === "" && modelless(msg)) {
          const head = curText.trimStart()
          if (head.startsWith(QUOTA_GATE)) throw outOfCredit(curText)
          if (head !== "" && QUOTA_GATE.startsWith(head)) {
            finalText = curText
            continue
          }
        }
        if (curText.length > prevText.length) {
          yield { delta: curText.slice(prevText.length) }
          prevText = curText
        }
        finalText = curText
        const curReasoning = c.reasoningContent || ""
        if (curReasoning.length > prevReasoning.length) {
          yield { reasoningDelta: curReasoning.slice(prevReasoning.length) }
          prevReasoning = curReasoning
        }
        finalReasoning = curReasoning
      }
    }
  }
  // the stream ended without [DONE]
  if (finalText === "" && frameCount === 0) throw new Error("妙手 SSE 流结束但没有任何帧")
  yield* held()
  yield { done: true, text: finalText, reasoning: finalReasoning, toolUses: [...toolUses.values()], usage: finalUsage }
}

// ── optional native tool protocol (opt-in, default OFF) ───────────────────
// opt-in only: `options.nativeTools === true`. Everything this transport does
// not explicitly accept falls through to the hardened text-tool adaptor below.
function nativeToolsEligible(chat, imagesEnabled = true) {
  if (normalizeToolChoice(chat.tool_choice).mode !== "auto") return false
  if (!Array.isArray(chat.messages) || chat.messages.length === 0) return false
  const hasTools = Array.isArray(chat.tools) && chat.tools.length > 0
  let hasImages = false
  for (const m of chat.messages) {
    if (!m || typeof m !== "object") return false
    if (Array.isArray(m.content)) {
      for (const c of m.content) {
        if (!c || typeof c !== "object") return false
        if (c.type === "image_url") {
          if (m.role !== "user") return false
          hasImages = true
          continue
        }
        if (c.type === "input_image" || c.type === "image") return false
        if (c.type !== "text" && c.type !== "output_text") return false
        if (typeof c.text === "string" && c.text.startsWith("data:image/")) return false
      }
    } else if (m.content !== undefined && m.content !== null && typeof m.content !== "string") return false
    for (const tc of m.tool_calls || []) {
      if (!tc || tc.type !== "function" || !tc.id || typeof tc.function?.name !== "string") return false
    }
  }
  if (hasImages && !imagesEnabled) return false
  try {
    // Native-first: large histories may enter preflight; native_proto prunes
    // old whole task groups to a steady-state byte target (and, if still
    // needed, oldest images) before serializing. Only absurdly large input is
    // rejected here; a single oversized indivisible group fails preflight and
    // transparently uses the bounded text path.
    const messageBytes = Buffer.byteLength(JSON.stringify(chat.messages), "utf8")
    if (messageBytes > 32 * 1024 * 1024) return false
    if (hasTools && Buffer.byteLength(JSON.stringify(chat.tools), "utf8") > 120_000) return false
  } catch { return false }
  return hasTools || hasImages
}

const NATIVE_CONTINUE_AFTER_TOOL = "Tool results were returned above. Continue the original task using those real results. If another tool call is genuinely needed, call it; otherwise answer the user. Do not repeat an identical tool call whose result is already present."

// Official desktop modelParams.context tiers (labels as shown by the client).
// The server returns these actual token windows in contextInfo; we only send
// the declared numeric value to the same official requestContext field.
const NATIVE_CONTEXT_ALIASES = Object.freeze({
  "200K": "204800", "200KB": "204800", "204800": "204800",
  "500K": "512000", "500KB": "512000", "512000": "512000",
  "1M": "1024000", "1MB": "1024000", "1024000": "1024000",
})

function normalizeNativeContextLength(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string" && typeof value !== "number") throw new TypeError("nativeContextLength must be a string or omitted")
  const raw = String(value).trim()
  if (!raw) return null
  const key = raw.replace(/\s+/g, "").toUpperCase()
  if (["DEFAULT", "AUTO", "OFF", "NONE"].includes(key)) return null
  const canonical = NATIVE_CONTEXT_ALIASES[key]
  if (!canonical) throw new TypeError(`unsupported nativeContextLength ${JSON.stringify(value)}; use default, 200K, 500K, or 1M`)
  return canonical
}

// Precedence mirrors nativeTools: an explicit plugin option always wins, even
// when it explicitly disables a tier; otherwise an environment override. No
// value means omit requestContext entirely and keep the server's previous default.
async function configuredNativeContextLength(options) {
  if (options?.nativeContextLength !== undefined && options?.nativeContextLength !== null) {
    return normalizeNativeContextLength(options.nativeContextLength)
  }
  const env = String(process.env.CATPAW_NATIVE_CONTEXT_LENGTH ?? "").trim()
  if (env) return normalizeNativeContextLength(env)
  return null
}

// Keep native conversation state for as long as a long agent task can stay idle
// between user turns. The official client persists its CLI/agent sessions far
// beyond an hour; the old 60-minute TTL caused otherwise resumable large
// tasks to fall back to a fresh full-history round. Capacity is still bounded;
// official resume-data recovery is layered on top for entries that are evicted
// or predate the local table.
const NATIVE_SESSION_TTL_MS = 24 * 60 * 60 * 1000
const NATIVE_SESSION_MAX = 128
const NATIVE_PENDING_MAX_IDS = 512
// Bounded recovery receipts survive state eviction/TTL. They hold no raw
// token and no tool schemas; resume-data confirms the server conversation
// before any receipt is trusted.
const NATIVE_ARCHIVE_MAX = 512
const NATIVE_ARCHIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000

async function nativeTokenFingerprint(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(token)))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

// Session scope fingerprints must survive the client re-serializing the same
// logical history: OpenAI-compatible clients legitimately reorder object keys
// or change whitespace between turns, and the official stateful client does not
// replay bytes at all. Hash the canonical JSON meaning instead of the raw
// serialization so an unchanged conversation keeps matching its live state.
// The raw form is still computed so state written by an older worker (which
// stored the raw hash) keeps matching after an upgrade instead of replaying.
async function nativeMessagesFingerprintPair(messages) {
  const encoder = new TextEncoder()
  const digest = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("")
  const raw = await digest(JSON.stringify(messages))
  const canonical = await digest(canonicalNativeJson(messages))
  return { raw, canonical }
}

async function nativeMessagesFingerprint(messages) {
  return (await nativeMessagesFingerprintPair(messages)).canonical
}

const fingerprintMatches = (stored, pair) => Boolean(stored) && (stored === pair.raw || stored === pair.canonical)

function canonicalNativeJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalNativeJson).join(",")}]`
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalNativeJson(value[key])}`).join(",")}}`
  return JSON.stringify(value)
}

// Native tool arguments are a JSON-object string. OpenAI-compatible clients
// legitimately re-serialize that same object with different whitespace/key
// order between turns, so compare its JSON meaning rather than raw bytes.
function sameNativeToolArguments(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false
  if (left === right) return true
  try { return canonicalNativeJson(JSON.parse(left)) === canonicalNativeJson(JSON.parse(right)) } catch { return false }
}

// Text of the official finished `type:"user"` summary message. The summary is
// the first element of the post-compaction transcript, so only its visible text
// matters for rebuilding an equivalent local history.
function nativeSummaryText(message) {
  if (!message || !Array.isArray(message.content)) return ""
  return message.content.map((block) => (block && typeof block.text === "string" ? block.text : "")).join("").trim()
}

// Mirrors native_proto.nativeContextBudget for synchronous session-store
// decisions. totalUsageTokens / server contextInfo describe the conversation
// server-side, including model output and tool context.
function nativeContextTight(info) {
  if (!info || typeof info !== "object") return false
  const used = Number.isInteger(info.totalUsageTokens) ? info.totalUsageTokens : null
  let threshold = null
  if (Number.isInteger(info.contextWindowTokens) && info.contextWindowTokens > 0 && Number.isInteger(info.maxOutputTokens) && info.maxOutputTokens > 0) threshold = info.contextWindowTokens - Math.min(info.maxOutputTokens, 20000) - 13000
  else if (Number.isInteger(info.maxTokens) && info.maxTokens > 0) threshold = info.maxTokens - 13000
  else if (Number.isInteger(info.compactThresholdTokens) && info.compactThresholdTokens > 0) threshold = info.compactThresholdTokens
  return threshold !== null && threshold > 0 && used !== null && used >= threshold
}

/**
 * In-process mapping from the tool call ids returned by a native turn to that
 * live NativeConversation. The next HTTP request from the same authenticated
 * account that carries only those tool results continues the SAME conversation
 * with one `/turn` (no repeated `/round`, no history re-upload). States are
 * never shared across tokens/models/tool sets, expire, and are dropped on
 * completion/error; after a worker restart the next request safely starts a
 * fresh native round from the full history.
 */
function createNativeSessionStore({ ttlMs = NATIVE_SESSION_TTL_MS, maxSessions = NATIVE_SESSION_MAX, maxPendingIds = NATIVE_PENDING_MAX_IDS, archiveMax = NATIVE_ARCHIVE_MAX, archiveTtlMs = NATIVE_ARCHIVE_TTL_MS, now = Date.now, persistence = null } = {}) {
  const sessions = new Set()
  const pending = new Map()
  let persistenceEnabled = Boolean(persistence)
  const loaded = persistence?.load?.() || []
  const archives = new Map()
  for (const a of persistence?.loadArchive?.() || []) {
    if (a && typeof a.conversationId === "string" && a.conversationId && typeof a.tokenHash === "string" && Number.isFinite(a.savedAt)) archives.set(a.conversationId, a)
  }
  let hydrated = false
  const remove = (session) => {
    if (!session) return
    for (const id of session.pendingIds || []) if (pending.get(id) === session) pending.delete(id)
    session.pendingIds = []
    sessions.delete(session)
  }
  const prune = () => {
    const t = now()
    for (const s of [...sessions]) if (s.expiresAt <= t) remove(s)
  }
  const trim = () => {
    while (sessions.size > maxSessions) {
      let oldest = null
      for (const s of sessions) if (!oldest || s.expiresAt < oldest.expiresAt) oldest = s
      remove(oldest)
    }
  }
  const toolScopeMatches = (session, toolNames, toolHash, toolRawHash = null) => {
    if (typeof toolHash === "string") return typeof session.toolHash === "string" && (toolHash === session.toolHash || (typeof toolRawHash === "string" && toolRawHash === session.toolHash))
    return !Array.isArray(toolNames) || (toolNames.length === session.state.availableTools.length && toolNames.every((n, i) => n === session.state.availableTools[i]))
  }
  // The official client rebuilds its local transcript as
  // `[summaryMessage, ...retained]` after auto-compact and keeps sending only
  // deltas from then on. We record the same baseline: the summary text plus the
  // exact pre-compaction client history it replaces. Any later full-history
  // fallback can then replay `[summary, ...post-compaction tail]` instead of the
  // whole stale transcript that the server has already folded away.
  const compactBaselineOf = (entry) => (entry && typeof entry.compactSummary === "string" && entry.compactSummary && Number.isInteger(entry.compactClientLength) && entry.compactClientLength >= 0 && typeof entry.preCompactHash === "string"
    ? { compactSummary: entry.compactSummary, compactClientLength: entry.compactClientLength, preCompactHash: entry.preCompactHash }
    : null)
  const serializedState = (state) => ({
    phase: state.phase, conversationId: state.conversationId, turnRequestId: state.turnRequestId, revision: state.revision,
    pendingCalls: state.pendingCalls, modelType: state.modelType, systemPromptContext: state.systemPromptContext,
    rulesMessage: state.rulesMessage, toolConfigs: state.toolConfigs, availableTools: state.availableTools,
    contextLength: state.contextLength ?? null,
  })
  const persist = () => {
    if (!persistence || !persistenceEnabled || !hydrated) return
    const rows = [...sessions].filter((s) => s.completed || (s.pendingIds?.length || 0) > 0).map((s) => ({
      stateData: serializedState(s.state), tokenHash: s.tokenHash, pendingIds: [...s.pendingIds], completed: s.completed === true,
      expiresAt: s.expiresAt, clientHash: s.clientHash, clientLength: s.clientLength, finalText: s.finalText, contextInfo: s.contextInfo, toolHash: s.toolHash,
      compactSummary: s.compactSummary ?? null, compactClientLength: s.compactClientLength ?? null, preCompactHash: s.preCompactHash ?? null,
      sessionKey: s.sessionKey ?? null,
    }))
    for (const s of sessions) {
      if (!s.completed && !(s.pendingIds?.length > 0)) continue
      const cid = s.state?.conversationId
      if (typeof cid !== "string" || !cid) continue
      archives.delete(cid)
      archives.set(cid, {
        conversationId: cid, tokenHash: s.tokenHash, modelType: s.state.modelType, toolHash: s.toolHash,
        contextLength: s.state.contextLength ?? null, completed: s.completed === true, pendingIds: [...s.pendingIds],
        clientHash: s.clientHash, clientLength: s.clientLength, finalText: s.finalText,
        contextInfo: s.contextInfo || null, savedAt: now(),
        compactSummary: s.compactSummary ?? null, compactClientLength: s.compactClientLength ?? null, preCompactHash: s.preCompactHash ?? null,
        sessionKey: s.sessionKey ?? null,
      })
    }
    const cutoff = now() - archiveTtlMs
    for (const [cid, a] of archives) if (!Number.isFinite(a.savedAt) || a.savedAt < cutoff) archives.delete(cid)
    while (archives.size > archiveMax) archives.delete(archives.keys().next().value)
    persistence.save(rows, [...archives.values()])
  }
  return {
    close() {
      persistenceEnabled = false
      try { persistence?.release?.() } catch {}
    },
    hydrate(StateClass) {
      if (hydrated) return
      hydrated = true
      for (const raw of loaded) {
        try {
          const sd = raw?.stateData
          if (!sd || typeof sd.conversationId !== "string" || !sd.conversationId || typeof raw.tokenHash !== "string" || !raw.tokenHash) continue
          if (!Array.isArray(sd.pendingCalls) || !Array.isArray(sd.toolConfigs) || !Array.isArray(sd.availableTools)) continue
          if (!Array.isArray(sd.pendingCalls) || sd.pendingCalls.some((c) => !c || typeof c.id !== "string" || !c.id || typeof c.name !== "string" || typeof c.arguments !== "string")) continue
          const rawIds = Array.isArray(raw.pendingIds) ? raw.pendingIds : []
          if (rawIds.some((id) => typeof id !== "string" || !id) || new Set(rawIds).size !== rawIds.length) continue
          const state = new StateClass()
          state.phase = sd.phase
          state.conversationId = sd.conversationId
          state.turnRequestId = typeof sd.turnRequestId === "string" ? sd.turnRequestId : null
          state.revision = Number.isInteger(sd.revision) && sd.revision >= 0 ? sd.revision : 0
          state.lastSnapshot = null; state.lastTurn = null; state.error = null
          state.pendingCalls = sd.pendingCalls
          state.modelType = Number.isInteger(sd.modelType) ? sd.modelType : 77
          state.contextLength = typeof sd.contextLength === "string" && /^[1-9][0-9]*$/.test(sd.contextLength) ? sd.contextLength : null
          state.systemPromptContext = typeof sd.systemPromptContext === "string" ? sd.systemPromptContext : ""
          state.rulesMessage = typeof sd.rulesMessage === "string" ? sd.rulesMessage : ""
          state.toolConfigs = sd.toolConfigs; state.availableTools = sd.availableTools
          const expiresAt = Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0
          const session = { state, tokenHash: raw.tokenHash, pendingIds: [...rawIds], completed: raw.completed === true, expiresAt, clientHash: raw.clientHash, clientLength: raw.clientLength, finalText: raw.finalText, contextInfo: raw.contextInfo || null, toolHash: typeof raw.toolHash === "string" ? raw.toolHash : undefined, ...compactBaselineOf(raw) }
          if (typeof raw.sessionKey === "string" && raw.sessionKey) session.sessionKey = raw.sessionKey
          if (session.completed) {
            if (state.phase !== "complete" || typeof session.clientHash !== "string" || !Number.isInteger(session.clientLength) || typeof session.finalText !== "string") continue
            session.pendingIds = []
          } else {
            if (state.phase !== "awaiting_tools" || !rawIds.length) continue
            const ids = state.pendingCalls.map((c) => c.id)
            if (ids.length !== rawIds.length || ids.some((id) => !session.pendingIds.includes(id))) continue
            session.pendingIds = ids
          }
          if (session.pendingIds.length) {
            const clash = session.pendingIds.find((id) => pending.has(id))
            if (clash !== undefined) {
              // Ambiguous reused ids: drop both the old owner and this new
              // owner so neither conversation can be cross-wired.
              for (const id of session.pendingIds) { const old = pending.get(id); if (old) remove(old) }
              continue
            }
          }
          sessions.add(session)
          for (const id of session.pendingIds) pending.set(id, session)
        } catch { /* ignore a damaged saved entry, keep loading others */ }
      }
      loaded.length = 0
      prune()
      persist()
    },
    create(state, tokenHash, toolHash, sessionKey = null) {
      const session = { state, tokenHash, toolHash: typeof toolHash === "string" ? toolHash : undefined, sessionKey: typeof sessionKey === "string" && sessionKey ? sessionKey : null, pendingIds: [], completed: false, expiresAt: now() + ttlMs }
      sessions.add(session)
      prune()
      return session
    },
    findArchivedPending(messages, { tokenHash, modelType, toolHash, toolRawHash = null, contextLength = null }) {
      if (!Array.isArray(messages) || !messages.length) return null
      // Queued user messages after the tool run are not part of the archived
      // tool group; mirror claim()'s trailing-user skip before matching.
      let toolEnd = messages.length
      while (toolEnd > 0 && messages[toolEnd - 1]?.role === "user") toolEnd -= 1
      let start = toolEnd
      while (start > 0 && start <= toolEnd && messages[start - 1]?.role === "tool") start -= 1
      const assistant = messages[start - 1]
      const historyCalls = Array.isArray(assistant?.tool_calls) ? assistant.tool_calls : []
      if (assistant?.role !== "assistant" || !historyCalls.length) return null
      const ids = new Set(historyCalls.map((c) => c?.id).filter((id) => typeof id === "string" && id))
      if (ids.size !== historyCalls.length) return null
      let best = null
      for (const a of archives.values()) {
        if (a.completed || a.tokenHash !== tokenHash || a.modelType !== modelType || (a.toolHash !== toolHash && a.toolHash !== toolRawHash)) continue
        if (!Array.isArray(a.pendingIds) || a.pendingIds.length !== ids.size || a.pendingIds.some((id) => !ids.has(id))) continue
        if (!best || a.savedAt > best.savedAt) best = a
      }
      return best
    },
    async findArchivedCompleted(messages, { tokenHash, modelType, toolHash, toolRawHash = null, contextLength = null }) {
      if (!Array.isArray(messages) || messages.length < 2) return null
      for (const a of [...archives.values()].sort((x, y) => y.savedAt - x.savedAt)) {
        if (!a.completed || a.tokenHash !== tokenHash || a.modelType !== modelType || (a.toolHash !== toolHash && a.toolHash !== toolRawHash)) continue
        if (!Number.isInteger(a.clientLength) || messages.length !== a.clientLength + 2) continue
        const assistant = messages[a.clientLength], nextUser = messages[a.clientLength + 1]
        if (assistant?.role !== "assistant" || nextUser?.role !== "user") continue
        const text = typeof assistant.content === "string" ? assistant.content : Array.isArray(assistant.content) ? assistant.content.map((b) => typeof b === "string" ? b : b?.type === "text" ? b.text || "" : "").join("") : ""
        if (text.trim() !== String(a.finalText ?? "").trim()) continue
        if (!fingerprintMatches(a.clientHash, await nativeMessagesFingerprintPair(messages.slice(0, a.clientLength)))) continue
        return a
      }
      return null
    },
    restoreArchived(entry, state) {
      if (!entry) return null
      const existing = [...sessions].find((s) => s.state.conversationId === entry.conversationId)
      if (existing) {
        // A tier change invalidates the old budget scope, but the server
        // conversation is still the same account/model/tool-bound thread.
        // Only replace an idle state after official resume-data proved it.
        if (existing.state.phase !== "awaiting_tools" && existing.state.phase !== "complete") return null
        remove(existing)
      }
      if (!state || state.conversationId !== entry.conversationId || state.modelType !== entry.modelType) return null
      const ids = entry.completed ? [] : [...(entry.pendingIds || [])]
      if (ids.some((id) => pending.has(id))) return null
      const session = {
        state, tokenHash: entry.tokenHash, toolHash: entry.toolHash, pendingIds: ids,
        completed: entry.completed === true, expiresAt: now() + ttlMs,
        clientHash: entry.clientHash, clientLength: entry.clientLength, finalText: entry.finalText,
        contextInfo: entry.contextLength === (state.contextLength ?? null) ? (entry.contextInfo || null) : null,
        ...compactBaselineOf(entry),
        sessionKey: typeof entry.sessionKey === "string" && entry.sessionKey ? entry.sessionKey : null,
      }
      sessions.add(session)
      for (const id of ids) pending.set(id, session)
      persist()
      return session
    },
    /**
     * Find the auto-compacted baseline that replaces an earlier span of this
     * client history. The official client keeps `[summaryMessage, ...retained]`
     * after compacting; we verify the stored pre-compaction fingerprint against
     * the incoming replay before reusing it, so a rewritten transcript never
     * gets a foreign summary grafted on.
     */
    async findCompactBaseline(messages, { tokenHash, modelType, toolHash, toolRawHash = null }) {
      if (!Array.isArray(messages) || !messages.length) return null
      const live = [...sessions]
        .filter((s) => s.tokenHash === tokenHash && s.state.modelType === modelType && toolScopeMatches(s, null, toolHash, toolRawHash))
        .sort((a, b) => b.expiresAt - a.expiresAt)
      const saved = [...archives.values()]
        .filter((a) => a.tokenHash === tokenHash && a.modelType === modelType && a.toolHash === toolHash)
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      for (const entry of [...live, ...saved]) {
        const baseline = compactBaselineOf(entry)
        if (!baseline) continue
        const length = baseline.compactClientLength
        if (length > messages.length) continue
        if (!fingerprintMatches(baseline.preCompactHash, await nativeMessagesFingerprintPair(messages.slice(0, length)))) continue
        return { compactSummary: baseline.compactSummary, compactClientLength: length }
      }
      return null
    },
    claim(messages, { tokenHash, modelType, toolNames, toolHash, toolRawHash = null, contextLength = null, sessionKey = null, toolState = null }) {
      prune()
      if (!Array.isArray(messages) || !messages.length) return null
      let toolEnd = messages.length
      while (toolEnd > 0 && messages[toolEnd - 1]?.role === "user") toolEnd -= 1
      let start = toolEnd
      while (start > 0 && messages[start - 1]?.role === "tool") start -= 1
      const trailing = messages.slice(start, toolEnd)
      const queuedUsers = messages.slice(toolEnd)
      if (!trailing.length) return null
      if (queuedUsers.some((m) => m?.role !== "user")) return null
      const firstId = trailing[0]?.tool_call_id
      let session = pending.get(firstId)
      if (!session && sessionKey) {
        // A gateway session id is an explicit thread identity. If the pending
        // index lost the entry (or the id was re-derived), the bound live
        // conversation can still prove this tool result belongs to it.
        const bound = [...sessions].find((s) => s.sessionKey === sessionKey && s.tokenHash === tokenHash && s.state.phase === "awaiting_tools" && Array.isArray(s.pendingIds) && s.pendingIds.includes(firstId))
        if (bound) session = bound
      }
      if (!session || session.tokenHash !== tokenHash) return null
      const state = session.state
      if (state.phase !== "awaiting_tools") return null
      const sameThread = Boolean(sessionKey && (session.sessionKey === sessionKey || !session.sessionKey))
      const adoptModelType = state.modelType !== modelType
      if (adoptModelType && !sameThread) return null
      const ids = session.pendingIds
      if (trailing.length !== ids.length) return null
      const expected = new Set(ids)
      if (trailing.some((m) => !expected.has(m.tool_call_id) || pending.get(m.tool_call_id) !== session)) return null
      const assistant = messages[start - 1]
      const historyCalls = Array.isArray(assistant?.tool_calls) ? assistant.tool_calls : []
      if (assistant?.role !== "assistant" || historyCalls.length !== ids.length || new Set(historyCalls.map((c) => c?.id)).size !== ids.length || historyCalls.some((c) => !expected.has(c?.id))) return null
      for (const historyCall of historyCalls) {
        const original = state.pendingCalls.find((c) => c.id === historyCall.id)
        if (!original || historyCall.type !== "function" || historyCall.function?.name !== original.name || !sameNativeToolArguments(historyCall.function?.arguments, original.arguments)) return null
      }
      const adoptTools = !toolScopeMatches(session, toolNames, toolHash, toolRawHash)
      if (adoptTools && !sameThread) return null
      const byId = new Map(trailing.map((m) => [m.tool_call_id, m]))
      if (byId.size !== ids.length) return null
      // Everything is proven: only now adopt the new thread attributes, so a
      // rejected claim never leaves partial state behind.
      if (sessionKey && !session.sessionKey) session.sessionKey = sessionKey
      if (adoptModelType) state.modelType = modelType
      if (adoptTools) {
        if (toolState && Array.isArray(toolState.configs) && Array.isArray(toolState.available)) {
          state.toolConfigs = toolState.configs
          state.availableTools = toolState.available
        }
        session.toolHash = toolHash
      }
      if ((state.contextLength ?? null) !== contextLength) {
        // Official keeps a single conversation alive across context-tier menu
        // changes; the server reports the new budget in contextInfo. Adopt the
        // tier only once the continuation is fully proven.
        state.contextLength = contextLength
        session.contextInfo = null
      }
      // At the official threshold the caller first requests summary_stream on
      // this live conversation. If compaction cannot be proven successful it
      // falls back to a fresh byte-budgeted round.
      const needsSummary = nativeContextTight(session.contextInfo)
      const results = ids.map((id) => ({ toolCallId: id, content: byId.get(id).content }))
      for (const id of ids) pending.delete(id)
      session.pendingIds = []
      session.expiresAt = now() + ttlMs
      persist()
      return { session, state, results, needsSummary, queuedUsers }
    },
    async claimNextUser(messages, { tokenHash, modelType, toolNames, toolHash, toolRawHash = null, contextLength = null, sessionKey = null, toolState = null }) {
      prune()
      if (!Array.isArray(messages) || messages.length < 2) return null
      for (const session of [...sessions]) {
        if (!session.completed || session.tokenHash !== tokenHash) continue
        const state = session.state
        if (state.phase !== "complete") continue
        // A gateway session id is the official stateful thread identity: the
        // same client session keeps its Miaoshou conversation even when the
        // selected model or the tool catalog changed between turns.
        const sameThread = Boolean(sessionKey && session.sessionKey === sessionKey)
        if (!sameThread) {
          if (state.modelType !== modelType) continue
          if (!toolScopeMatches(session, toolNames, toolHash, toolRawHash)) continue
        }
        if (!Number.isInteger(session.clientLength) || messages.length < session.clientLength + 2) continue
        const assistant = messages[session.clientLength]
        if (assistant?.role !== "assistant") continue
        if (!sameThread) {
          const text = typeof assistant.content === "string" ? assistant.content : Array.isArray(assistant.content) ? assistant.content.map((b) => typeof b === "string" ? b : b?.type === "text" ? b.text || "" : "").join("") : ""
          if (text.trim() !== String(session.finalText ?? "").trim()) continue
        }
        const prefix = await nativeMessagesFingerprintPair(messages.slice(0, session.clientLength))
        // Hashing tens of KB is async. A concurrent request for the same next
        // user task may have consumed this completed session while we awaited;
        // re-check ownership atomically before mutating or returning it.
        if (!sessions.has(session) || !session.completed || session.tokenHash !== tokenHash || state.phase !== "complete") continue
        if (!fingerprintMatches(session.clientHash, prefix)) continue
        if (sessionKey && !session.sessionKey) session.sessionKey = sessionKey
        // Clients append several user-role messages after one assistant answer
        // (the real prompt plus injected goal/reminder notes). They are one
        // queued batch on the same conversation, exactly like the official
        // client's pendingRoundMessages — not a reason to replay history.
        const nextUsers = messages.slice(session.clientLength + 1)
        if (!nextUsers.length || nextUsers.some((m) => m?.role !== "user")) continue
        if (sameThread) {
          if (state.modelType !== modelType) state.modelType = modelType
          if (!toolScopeMatches(session, toolNames, toolHash, toolRawHash)) {
            if (toolState && Array.isArray(toolState.configs) && Array.isArray(toolState.available)) {
              state.toolConfigs = toolState.configs
              state.availableTools = toolState.available
            }
            session.toolHash = toolHash
          }
        }
        if ((state.contextLength ?? null) !== contextLength) {
          // Same conversation, new context tier: keep the thread and let the
          // server report the new budget instead of replaying the history.
          state.contextLength = contextLength
          session.contextInfo = null
        }
        const needsSummary = nativeContextTight(session.contextInfo)
        session.completed = false
        session.expiresAt = now() + ttlMs
        persist()
        return { session, state, message: nextUsers.length === 1 ? nextUsers[0] : undefined, users: nextUsers, needsSummary }
      }
      return null
    },
    settle(opened, result) {
      const session = opened.session
      if (!session) return
      remove(session)
      session.contextInfo = result.contextInfo || null
      session.expiresAt = now() + ttlMs
      if (result.calls.length) {
        const ids = opened.state.pendingCalls.map((c) => c.id)
        if (!ids.length || ids.length > maxPendingIds) { persist(); return }
        if (new Set(ids).size !== ids.length) { persist(); return }
        // tool_call_id is the only join key the client gives us on the next
        // HTTP request. If two live conversations ever return the same id,
        // neither can be resumed safely: discard the old owner and leave this
        // one unarmed, so both next requests fall back to a fresh round.
        const conflicts = ids.filter((id) => pending.has(id))
        if (conflicts.length) {
          for (const id of conflicts) { const old = pending.get(id); if (old) remove(old) }
          persist()
          return
        }
        session.pendingIds = ids
        sessions.add(session)
        for (const id of ids) pending.set(id, session)
      } else {
        // A clean final answer stays reusable for the next new user task.
        // Match is by SHA-256 of the complete prior client history plus the
        // exact assistant text, scoped to the same token/model/tools.
        if (!opened.clientHash || !Number.isInteger(opened.clientLength)) { persist(); return }
        session.completed = true
        session.clientHash = opened.clientHash
        session.clientLength = opened.clientLength
        session.finalText = result.text
        sessions.add(session)
      }
      trim()
      persist()
    },
    /**
     * Gateway session-id catch-up: the client session is the same thread, but
     * its replayed history no longer matches the stored fingerprint (client
     * compaction, or another provider answered a step). The official stateful
     * client never re-uploads history at all — it just sends the new user
     * message(s) on the same conversation. Do exactly that: deliver the
     * trailing user-role block to the bound conversation, without requiring
     * the prefix hash to match.
     */
    async claimBySessionCatchup(messages, { tokenHash, modelType, toolNames, toolHash, toolRawHash = null, contextLength = null, sessionKey = null, toolState = null }) {
      if (!sessionKey || !Array.isArray(messages) || !messages.length) return null
      let start = messages.length
      while (start > 0 && messages[start - 1]?.role === "user") start -= 1
      if (start === 0) return null
      const trailingUsers = messages.slice(start)
      // Catch-up only delivers a pure new-user-message block. A tail that
      // still carries tool results belongs to the claim() path; dropping
      // those results would lose real tool output. Likewise a request ending
      // in a tool result has no trailing users to deliver.
      if (!trailingUsers.length) return null
      if (messages[start - 1]?.role === "tool") return null
      // A gateway session key may be bound to more than one state: the real
      // thread and, possibly, auxiliary requests that once shared the header
      // (e.g. a context-checkpoint summarization call). Catch up on the most
      // substantive completed conversation: skip candidates whose stored
      // history is only a tiny sliver of the incoming history (an auxiliary
      // call), then prefer the largest history, breaking ties by most recent.
      let chosen = null
      for (const candidate of sessions) {
        if (!candidate.completed || candidate.tokenHash !== tokenHash) continue
        if (candidate.sessionKey !== sessionKey) continue
        if (candidate.state.phase !== "complete") continue
        const known = candidate.clientLength ?? 0
        if (known * 4 + 16 < messages.length) continue
        const best = chosen ? (chosen.clientLength ?? 0) : -1
        if (!chosen || known > best || (known === best && candidate.expiresAt > chosen.expiresAt)) chosen = candidate
      }
      const session = chosen
      if (session) {
        const state = session.state
        if (state.modelType !== modelType) state.modelType = modelType
        if (!toolScopeMatches(session, toolNames, toolHash, toolRawHash)) {
          if (toolState && Array.isArray(toolState.configs) && Array.isArray(toolState.available)) {
            state.toolConfigs = toolState.configs
            state.availableTools = toolState.available
          }
          session.toolHash = toolHash
        }
        if ((state.contextLength ?? null) !== contextLength) {
          state.contextLength = contextLength
          session.contextInfo = null
        }
        const needsSummary = nativeContextTight(session.contextInfo)
        session.completed = false
        session.expiresAt = now() + ttlMs
        persist()
        return { session, state, users: trailingUsers, message: trailingUsers.length === 1 ? trailingUsers[0] : undefined, needsSummary, catchup: true }
      }
      return null
    },
    discard(opened) {
      remove(opened?.session)
      persist()
    },
    state() {
      prune()
      return { sessions: sessions.size, pendingIds: pending.size }
    },
  }
}

// Official client resume: when an idle conversation is no longer in the live
// table (TTL/capacity/restart), resume-data supplies the authoritative last
// assistant message for a locally retained conversation receipt. The receipt
// only says where to look; the server response must match the exact client
// history scope before the state is rebuilt and normal claim rules run.
async function officialNativeResumeData(token, conversationId, signal) {
  const res = await fetch(`${ORIGIN}/api/agent/conversation/resume-data?conversationId=${encodeURIComponent(conversationId)}`, {
    method: "GET", headers: gatewayHeaders(token), signal,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`official resume-data HTTP ${res.status}`)
  let json
  try { json = JSON.parse(text) } catch { throw new Error("official resume-data returned non-JSON") }
  if (json?.code !== 0 || !json?.data || typeof json.data !== "object") throw new Error("official resume-data did not confirm the conversation")
  return json.data
}

async function tryReviveArchivedNative({ proto, store, token, input, chat, modelType, toolHash, toolRawHash, contextLength, timeout }) {
  if (!store) return false
  const tokenHash = await nativeTokenFingerprint(token)
  const identity = { tokenHash, modelType, toolHash, toolRawHash, contextLength }
  const pendingEntry = store.findArchivedPending(input, identity)
  if (pendingEntry) {
    let data
    try { data = await officialNativeResumeData(token, pendingEntry.conversationId, timeout) } catch (e) { if (timeout.aborted) throw e; return false }
    const last = data.lastAssistantMessage
    const calls = Array.isArray(last?.toolCalls) ? last.toolCalls : []
    if (last?.type === "assistant" && calls.length === pendingEntry.pendingIds.length && calls.every((c) => c && typeof c.id === "string" && c.id && typeof c.name === "string" && c.name && typeof c.arguments === "string")) {
      const ids = new Set(calls.map((c) => c.id))
      if (ids.size === calls.length && pendingEntry.pendingIds.every((id) => ids.has(id))) {
        let tools
        try { tools = proto.prepareNativeTools({ tools: chat.tools ?? [], tool_choice: chat.tool_choice ?? "auto" }) } catch { return false }
        const state = new proto.NativeConversation({ contextLength })
        state.conversationId = pendingEntry.conversationId
        state.modelType = modelType
        state.contextLength = contextLength
        state.phase = "awaiting_tools"
        state.pendingCalls = calls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments }))
        state.toolConfigs = tools.configs
        state.availableTools = tools.available
        // The archived receipt has no directives; rebuild them from the same
        // system/developer messages this request carries so turn 2+ keeps them.
        try {
          const rebuilt = proto.buildNativeHistory(input, () => crypto.randomUUID())
          state.systemPromptContext = rebuilt.system_prompt || ""
          state.rulesMessage = rebuilt.rules_message || ""
        } catch { return false }
        return Boolean(store.restoreArchived(pendingEntry, state))
      }
    }
    return false
  }
  const completedEntry = await store.findArchivedCompleted(input, identity)
  if (!completedEntry) return false
  let data
  try { data = await officialNativeResumeData(token, completedEntry.conversationId, timeout) } catch (e) { if (timeout.aborted) throw e; return false }
  const last = data.lastAssistantMessage
  if (last?.type !== "assistant" || (Array.isArray(last.toolCalls) && last.toolCalls.length) || String(last.content ?? "").trim() !== String(completedEntry.finalText ?? "").trim()) return false
  let tools
  try { tools = proto.prepareNativeTools({ tools: chat.tools ?? [], tool_choice: chat.tool_choice ?? "auto" }) } catch { return false }
  const state = new proto.NativeConversation({ contextLength })
  state.conversationId = completedEntry.conversationId
  state.modelType = modelType
  state.contextLength = contextLength
  state.phase = "complete"
  state.pendingCalls = []
  state.toolConfigs = tools.configs
  state.availableTools = tools.available
  // The archived receipt has no directives; rebuild them from this request's
  // system/developer messages, exactly like the pending branch above, so a
  // revived completed conversation keeps them on the next turn.
  try {
    const rebuilt = proto.buildNativeHistory(input, () => crypto.randomUUID())
    state.systemPromptContext = rebuilt.system_prompt || ""
    state.rulesMessage = rebuilt.rules_message || ""
  } catch { return false }
  return Boolean(store.restoreArchived(completedEntry, state))
}

/**
 * Latency-safe budget for a full-history fallback round, keyed on the raw
 * inbound body size. 妙手's edge gateway answers 504 after roughly 96 seconds;
 * a ~450 KB replay (~200k tokens) can outrun that, while anything at or below
 * ~300 KB stays comfortably inside it. Ordinary sized requests keep the
 * steady-state target (`null`), and the vision budget is untouched because
 * buildNativeRound only prunes images down to its own hard cap.
 */
export function nativeFallbackBudgets(inboundBytes) {
  const bytes = Number(inboundBytes)
  if (!Number.isFinite(bytes) || bytes <= 0) return { historyTargetBytes: null, bodyBudget: null }
  if (bytes > 1_500_000) return { historyTargetBytes: 200_000, bodyBudget: 300_000 }
  if (bytes > 350_000) return { historyTargetBytes: 180_000, bodyBudget: 260_000 }
  return { historyTargetBytes: null, bodyBudget: null }
}

/**
 * Prepare a native round and wait until round, event and turn were accepted.
 * A matching pending tool-call continuation reuses its live conversation and
 * sends only `/turn` with the new tool results.
 * Shape validation happens before the first request is sent; a validation
 * rejection returns null so the caller transparently uses the default text
 * path instead. Network/upstream refusals are thrown and keep their status.
 */
async function openNativeToolChat({ token, chat, spec, signal, store, contextLength = null, imagesEnabled = true, auditPath = null, sessionKey = null }) {
  const proto = await import("./native_proto.mjs")
  if (store) store.hydrate(proto.NativeConversation)
  const input = Array.isArray(chat.messages) ? chat.messages.slice() : []
  if (!input.length) return null
  const callerSignal = signal ?? AbortSignal.timeout(15 * 60e3)
  // One controller covers both the caller's timeout/abort and a downstream
  // SSE consumer cancelling its response body after headers were committed.
  const abortController = new AbortController()
  const timeout = AbortSignal.any([callerSignal, abortController.signal])
  const abort = () => { try { abortController.abort("native downstream cancelled") } catch {} }
  const modelType = spec?.type ?? modelTypeOf(chat.model)
  const transport = new proto.NativeHTTPTransport({ origin: ORIGIN, headers: gatewayHeaders(token), fetchImpl: fetch, auditPath })
  const tokenHash = await nativeTokenFingerprint(token)
  const clientLength = input.length
  const clientHash = await nativeMessagesFingerprint(input)
  // 妙手的 openresty 边缘大约 96 秒返回 504；实测 ~450KB（≈20 万 token）的
  // 整段重放可能跑赢这个超时，而 ≲300KB 的回合稳定在 60 秒内。只有"匹配不到
  // 续接、必须全量重放"的灾难路径才收紧预算；普通请求仍走 stable 目标，
  // 有图会话的 1MB 视觉预算不受影响（由 buildNativeRound 单独处理）。
  let inboundBytes = 0
  try { inboundBytes = Buffer.byteLength(JSON.stringify(input), "utf8") } catch {}
  const { historyTargetBytes, bodyBudget: nativeBodyBudget } = nativeFallbackBudgets(inboundBytes)
  const toolNames = Array.isArray(chat.tools) ? chat.tools.map((t) => t?.function?.name) : []
  const toolHashes = await nativeMessagesFingerprintPair(Array.isArray(chat.tools) ? chat.tools : [])
  const toolHash = toolHashes.canonical
  const toolRawHash = toolHashes.raw
  let toolState = null
  try { toolState = proto.prepareNativeTools({ tools: chat.tools ?? [], tool_choice: chat.tool_choice ?? "auto" }) } catch {}
  if (store) {
    const scope = { tokenHash, modelType, toolNames, toolHash, toolRawHash, contextLength, sessionKey, toolState }
    // Claim the LIVE conversation first. Archive/recovery must never run for a
    // live turn: persist() mirrors every live session into archives, so reviving
    // here would add a resume-data request per normal turn and could replace a
    // healthy live state with one missing its directives.
    let liveClaimDiscarded = false
    const useClaim = async (claim) => {
      if (!claim) return null
      if (claim.needsSummary) {
        try {
          const packed = await transport.summaryStream(claim.state, timeout)
          claim.session.contextInfo = packed.contextInfo || null
          claim.session.compacted = true
          // Keep the official post-compact transcript: `[summaryMessage, ...]`.
          // Later fallbacks rebuild from this baseline instead of re-uploading
          // (and re-trimming) the stale pre-compaction history.
          const summaryText = nativeSummaryText(packed.summaryMessage)
          if (summaryText) {
            claim.session.compactSummary = summaryText
            claim.session.preCompactHash = clientHash
            claim.session.compactClientLength = clientLength
          }
        } catch (e) {
          // A caller cancellation is not an upstream summary refusal. Do not
          // start extra work (a fresh round) for a request that is already gone.
          if (timeout.aborted) { store.discard({ session: claim.session }); liveClaimDiscarded = true; throw e }
          // Official auto-compact falls through to the next turn when its
          // summary fails; the conversation itself stays authoritative. Do the
          // same instead of discarding the thread and replaying the full
          // history into a brand-new conversation.
        }
      }
      try {
        const response = claim.queuedUsers?.length
          ? await transport.openQueuedRound(claim.state, {
              results: claim.results,
              userMessages: ((imagesEnabled ? await proto.prepareNativeImages(claim.queuedUsers) : { messages: claim.queuedUsers })).messages,
            }, timeout)
          : Array.isArray(claim.users) && claim.users.length > 1
            ? await transport.continueWithQueuedUsers(claim.state, ((imagesEnabled ? await proto.prepareNativeImages(claim.users) : { messages: claim.users })).messages, timeout)
            : claim.message
              ? await transport.continueWithUserMessage(claim.state, (imagesEnabled ? await proto.prepareNativeImages([claim.message]) : { messages: [claim.message] }).messages[0], timeout)
              : await transport.continueWithToolResults(claim.state, claim.results, timeout)
        return { state: claim.state, transport, response, session: claim.session, store, clientLength, clientHash, abort }
      } catch (e) {
        store.discard({ session: claim.session })
        liveClaimDiscarded = true
        // Only a shape/size rejection before the turn is sent may fall back to
        // a full fresh round. HTTP refusals keep their gateway classification.
        if (!(e instanceof proto.NativeValidationError)) throw e
        return null
      }
    }
    let opened = await useClaim(store.claim(input, scope))
    if (opened) return opened
    opened = await useClaim(await store.claimNextUser(input, scope))
    if (opened) return opened
    // No live state matched: an evicted/TTL-expired/restarted session (or a
    // context-tier change) may still be proven by official resume-data. If a
    // live claim DID match but useClaim discarded it (shape rejection), do not
    // revive the just-discarded receipt from archives: that would undo the
    // fresh-round fallback the caller asked for. The session-key catch-up below
    // is skipped for the same reason.
    if (!liveClaimDiscarded) {
      await tryReviveArchivedNative({ proto, store, token, input, chat, modelType, toolHash, toolRawHash, contextLength, timeout })
      opened = await useClaim(store.claim(input, scope))
      if (opened) return opened
      opened = await useClaim(await store.claimNextUser(input, scope))
      if (opened) return opened
    }
    // Same gateway session, but the replayed prefix no longer matches the
    // stored fingerprint (client-side compaction, or another provider answered
    // a step). The official stateful client would simply send the new user
    // message(s) on the existing conversation — worth more than a full
    // fresh-round replay.
    if (sessionKey && !liveClaimDiscarded) {
      opened = await useClaim(await store.claimBySessionCatchup(input, scope))
      if (opened) return opened
    }
  }
  // A conversation the server already auto-compacted must not be rebuilt from
  // its stale full transcript. Replay the official `[summaryMessage, ...]`
  // shape — the recorded summary plus only the messages added after it — so a
  // fallback stays small instead of re-uploading (and re-trimming) everything.
  let roundInput = input
  if (store) {
    const baseline = await store.findCompactBaseline(input, { tokenHash, modelType, toolHash, toolRawHash })
    if (baseline && baseline.compactClientLength < input.length) {
      roundInput = [{ role: "user", content: baseline.compactSummary }, ...input.slice(baseline.compactClientLength)]
    }
  }
  const lastRole = roundInput[roundInput.length - 1]?.role
  if (lastRole === "tool") roundInput.push({ role: "user", content: NATIVE_CONTINUE_AFTER_TOOL, _nativeContinuation: true })
  else if (lastRole !== "user") return null
  const state = new proto.NativeConversation({ contextLength, historyTargetBytes, bodyBudget: nativeBodyBudget })
  let response
  try {
    const prepared = await proto.prepareNativeRoundInput(roundInput, chat.tools, modelType, { contextLength, historyTargetBytes, bodyBudget: nativeBodyBudget })
    response = await transport.openRound(state, {
      messages: prepared.messages,
      tools: chat.tools,
      toolChoice: "auto",
      modelType,
    }, timeout)
  } catch (e) {
    if (e instanceof proto.NativeValidationError) return null
    throw e
  }
  return { state, transport, response, session: store?.create(state, tokenHash, await nativeMessagesFingerprint(Array.isArray(chat.tools) ? chat.tools : []), sessionKey), store, clientLength, clientHash, abort }
}

function nativeToolResult(result) {
  if (result.status === "tool_calls") {
    return { text: result.text || "", reasoning: result.reasoning || "", calls: result.calls || [], usage: result.usage || null, contextInfo: result.contextInfo || null }
  }
  if (!String(result.text ?? "").trim()) throw new Error("native turn finished with no visible assistant text and no tool call; refusing to report an empty successful stop")
  return { text: result.text || "", reasoning: result.reasoning || "", calls: [], usage: result.usage || null, contextInfo: result.contextInfo || null }
}

async function finishNativeToolChat(opened, onSnapshot = null) {
  try {
    const result = nativeToolResult(await opened.transport.readTurn(opened.response, opened.state, onSnapshot))
    opened.store?.settle(opened, result)
    return result
  } catch (e) {
    opened.store?.discard(opened)
    throw e
  }
}

// Preserve the same HTTP classifications as the default path: 401 -> login
// expired, 402 -> out of credit, 429 -> rate limit + Retry-After; other
// upstream failures become a gateway error instead of a fake HTTP 200 SSE.
function nativeFailureResponse(e) {
  if (e?.name === "NativeHTTPError") {
    if (e.status) return failResponse(stepRefused(e.step || "native", e.status, e.body || e.message))
    if (e.code === 401 || e.code === 4010) return failResponse(stepRefused(e.step || "native", 401, e.said || e.message))
    if (e.code === 402 || String(e.said ?? e.message ?? "").includes("余额不足")) return failResponse(outOfCredit(e.said || e.message))
  }
  if (String(e?.message ?? "").includes("余额不足")) return failResponse(outOfCredit(e.message))
  return failResponse(e)
}

function nativeToolResponse(result, { id, created, model }) {
  const calls = Array.isArray(result.calls) ? result.calls : []
  return new Response(JSON.stringify({
    id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: {
      role: "assistant",
      content: calls.length ? (result.text?.trim() || null) : result.text,
      ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
      ...(calls.length ? { tool_calls: calls } : {}),
    }, finish_reason: calls.length ? "tool_calls" : "stop" }],
    ...(result.usage ? { usage: result.usage } : {}),
  }), { status: 200, headers: { "content-type": "application/json" } })
}

// Native snapshots are cumulative. Relay their newly grown suffix as real
// OpenAI SSE deltas: the desktop client's idle watchdog resets on yielded
// reasoning/content/tool-call chunks, not on SSE comments (`: ka`). The
// caller only gets here after openNativeToolChat has awaited the accepted
// round/event/turn headers, so refusals before that keep their HTTP status.
function nativeToolStreamingResponse(meta, opened, signal) {
  const encoder = new TextEncoder()
  let closed = false
  let keepalive = null
  let onAbort = null
  const abortUpstream = () => {
    opened.state?.cancel?.("client cancelled")
    try { opened.response?.body?.cancel?.().catch?.(() => {}) } catch {}
  }
  const body = new ReadableStream({
    start(controller) {
      const push = (text) => {
        if (closed) return false
        try { controller.enqueue(encoder.encode(text)); return true } catch { closed = true; return false }
      }
      const stop = () => {
        clearInterval(keepalive)
        keepalive = null
        if (onAbort) { signal?.removeEventListener?.("abort", onAbort); onAbort = null }
        if (!closed) { closed = true; try { controller.close() } catch {} }
      }
      onAbort = () => { abortUpstream(); stop() }
      if (signal?.aborted) { onAbort(); return }
      signal?.addEventListener?.("abort", onAbort, { once: true })
      const frame = (delta, finish = null) => {
        if (!push(`data: ${JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)) return false
        return true
      }
      // Valid first data frame, same shape as the buffered native answer.
      frame({ role: "assistant" })
      keepalive = setInterval(() => { if (!push(": ka\n\n")) stop() }, 3000)
      let sentReasoning = ""
      let sentText = ""
      const sentCalls = []
      const publish = (snap) => {
        if (closed || !snap) return
        const reasoning = typeof snap.reasoning === "string" ? snap.reasoning : ""
        if (reasoning.length < sentReasoning.length || !reasoning.startsWith(sentReasoning)) throw new Error("native reasoning changed while streaming")
        if (reasoning.length > sentReasoning.length) {
          frame({ reasoning_content: reasoning.slice(sentReasoning.length) })
          sentReasoning = reasoning
        }
        const text = typeof snap.text === "string" ? snap.text : ""
        if (text.length < sentText.length || !text.startsWith(sentText)) throw new Error("native assistant text changed while streaming")
        if (text.length > sentText.length) {
          frame({ content: text.slice(sentText.length) })
          sentText = text
        }
        const calls = Array.isArray(snap.calls) ? snap.calls : []
        calls.forEach((call, index) => {
          let previous = sentCalls[index]
          if (!previous) {
            previous = { id: call.id, name: call.function.name, arguments: "" }
            sentCalls[index] = previous
            frame({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: "" } }] })
          } else if (previous.id !== call.id || previous.name !== call.function.name) {
            throw new Error("native tool call identity changed while streaming")
          }
          const args = String(call.function?.arguments ?? "")
          if (args.length < previous.arguments.length || !args.startsWith(previous.arguments)) throw new Error("native tool call arguments changed while streaming")
          if (args.length > previous.arguments.length) {
            frame({ tool_calls: [{ index, function: { arguments: args.slice(previous.arguments.length) } }] })
            previous.arguments = args
          }
        })
      }
      Promise.resolve().then(() => finishNativeToolChat(opened, publish)).then((result) => {
        // All snapshots, including the terminal one, normally reached publish
        // through onSnapshot. Flush once more to be exact about final state.
        publish(result)
        if (keepalive) clearInterval(keepalive)
        keepalive = null
        const calls = Array.isArray(result.calls) ? result.calls : []
        frame({}, calls.length ? "tool_calls" : "stop")
        if (result.usage) push(`data: ${JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [], usage: result.usage })}\n\n`)
        push("data: [DONE]\n\n")
        stop()
      }).catch((e) => {
        if (keepalive) clearInterval(keepalive)
        keepalive = null
        push(`data: ${JSON.stringify({ error: { message: `native tool transport failed: ${String(e?.message ?? e)}` } })}\n\n`)
        push("data: [DONE]\n\n")
        stop()
      })
    },
    cancel() {
      closed = true
      clearInterval(keepalive)
      keepalive = null
      if (onAbort) { signal?.removeEventListener?.("abort", onAbort); onAbort = null }
      abortUpstream()
      // The downstream consumer is gone: stop spending vendor generation on
      // this turn and do not arm a pending/completed state for a response it
      // never received. The finishing readTurn observes the aborted signal and
      // rejects rather than settling successfully.
      try { opened.state?.cancel?.("native downstream cancelled") } catch {}
      try { opened.store?.discard(opened) } catch {}
      try { opened.abort?.() } catch {}
    },
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
}

// ── the plugin ─────────────────────────────────────────────────────────────

export async function CatPawAuthPlugin({ client, directory } = {}, options = {}) {
  // Native toolConfigs/tool_use is opt-in only; the plugin option is the interface.
  const nativeToolsEnabled = options?.nativeTools === true
  const nativeContextLength = nativeToolsEnabled ? await configuredNativeContextLength(options) : null
  // Vision is part of the native protocol. It is enabled with native mode
  // unless explicitly disabled; the text-only fallback still refuses images.
  const nativeImagesEnabled = nativeToolsEnabled && options?.nativeImages !== false
  // Opt-in diagnostics only: an explicit CATPAW_NATIVE_AUDIT_LOG path (a file
  // the operator chose) receives one-line records of >300KB native bodies.
  // Normal runs never write hidden files into the user's working directory.
  const nativeAuditPath = nativeToolsEnabled ? (String(process.env.CATPAW_NATIVE_AUDIT_LOG ?? "").trim() || null) : null
  // Per-plugin-instance native conversation continuity. Pending states are
  // scoped to token fingerprint, model, tool list and returned call ids.
  let nativeSessionStore = null
  if (nativeToolsEnabled) {
    let persistence = null
    if (typeof directory === "string" && directory && options?.persistNativeSessions !== false && !["0", "false", "off", "no"].includes(String(process.env.CATPAW_PERSIST_NATIVE_SESSIONS ?? "").trim().toLowerCase())) {
      try { persistence = (await import("./native_session_persistence.mjs")).createNativeSessionPersistence(directory) } catch {}
    }
    nativeSessionStore = createNativeSessionStore({ persistence })
  }
  return {
    auth: {
      provider: ID,
      // CatPaw has no refresh: the sign-in lives in the desktop client's
      // auth.json and is re-read before every request (mtime-checked), so
      // an "expiry" is just the next read finding a new file
      async loader(getAuth) {
        const a = await getAuth()
        return {
          baseURL: ORIGIN,
          apiKey: "catpaw",
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            if (!/\/chat\/completions$/.test(new URL(url).pathname))
              return errorResponse(404, "only chat completions are served")
            const raw = await bodyText(input, init)
            let chat
            try {
              chat = JSON.parse(raw)
            } catch {
              return errorResponse(400, "a request that isn't JSON")
            }
            if (!Array.isArray(chat.messages) || chat.messages.length === 0)
              return errorResponse(400, "messages is required")
            // The gateway forwards the conversation key it computed for this
            // request as `x-magpie-session`. When the client attaches the
            // real session id as `x-session-id`, that key is a stable thread
            // identity — the official stateful-client model — instead of a
            // content fingerprint that any re-serialization or compaction can
            // invalidate.
            let sessionKey = null
            try {
              const hh = new Headers(init?.headers || {})
              const rawKey = String(hh.get("x-magpie-session") ?? "").trim()
              if (rawKey && rawKey.length <= 300) sessionKey = rawKey
            } catch {}
            // tools ride as instructions over the flattened text prompt and
            // the reply is parsed back into OpenAI tool_calls (see
            // messagesWithToolInstruction / toolCallsFromText); a forced
            // tool_choice gets one explicit retry. Images still cannot ride
            // along a text-only prompt: refuse them instead of dropping them.
            const toolChoiceMode = normalizeToolChoice(chat.tool_choice).mode
            const wantsTools = toolChoiceMode !== "none" && Array.isArray(chat.tools) && chat.tools.length > 0
            const hasToolParts = chat.messages.some((m) => m.role === "tool" || (Array.isArray(m.content) && m.content.some((c) => c?.type === "tool_call" || c?.type === "tool_use" || c?.type === "tool_result")))
            // image_url is what @ai-sdk/openai-compatible actually sends
            // ({"type":"image_url","image_url":{…}}); input_image is the
            // responses-API shape some clients carry over. Native vision can
            // carry user images; every other path still refuses explicitly.
            const hasImageInput = chat.messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c?.type === "image" || c?.type === "image_url" || c?.type === "input_image" || (typeof c?.text === "string" && c.text.startsWith("data:image/"))))

            // the token: only the desktop method's credentials live in the
            // client's auth.json — a web sign-in or a paste carries its own
            // token in the account record, and a request made in account A's
            // name must never be spent on whatever account the desktop app
            // happens to hold
            let token
            let accountName
            const a = await getAuth()
            if (a?.type === "oauth" && a.access && a.source !== "desktop") {
              token = a.access
              accountName = a.name || a.accountId || (a.source === "web" ? "妙手网页登录" : "手动粘贴")
            } else {
              try {
                const file = desktopAuth(a)
                token = file.token
                accountName = authAccount()
              } catch (e) {
                if (e instanceof NotHeld) return errorResponse(401, e.message, {}, { "X-Magpie-Sign-In": "expired" })
                return errorResponse(e instanceof SignedOut ? 401 : 502, String(e?.message ?? e))
              }
            }
            if (!token) return errorResponse(401, "妙手登录态缺失：请登录妙手桌面端或手动粘贴 token")

            // the model: the table's, or one the vendor added since (its own
            // list, read with this account's token)
            let spec = null
            if (String(chat.model ?? "").trim() !== "") {
              spec = await specOf(token, chat.model, init.signal)
              if (!spec) {
                const known = Object.keys({ ...MODELS, ...(liveLists.get(token)?.models ?? {}) })
                return errorResponse(400, `unknown model "${chat.model}" (known: ${known.join(", ")})`)
              }
            }

            // the answer as an OpenAI Response, streaming or not
            const model = chat.model || "longcat-2.0"
            const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
            const created = Math.floor(Date.now() / 1000)
            if (hasImageInput && nativeImagesEnabled && nativeToolsEligible(chat, nativeImagesEnabled) && spec?.image === false)
              return errorResponse(400, `model "${model}" does not support image input`)

            // Optional native toolConfigs/tool_use transport. Enabled only by
            // the gate above; eligibility is deliberately narrow (auto mode,
            // tools and/or user images, bounded history). Other request shapes
            // fall through to the hardened text path unchanged.
            if (nativeToolsEnabled && nativeToolsEligible(chat, nativeImagesEnabled)) {
              let opened
              try {
                // Shape validation happens before round/event/turn are sent;
                // null means this request is not natively representable and
                // must fall through to the default path, not become a 502.
                opened = await openNativeToolChat({ token, chat, spec, signal: init.signal, store: nativeSessionStore, contextLength: nativeContextLength, imagesEnabled: nativeImagesEnabled, auditPath: nativeAuditPath, sessionKey })
              } catch (e) {
                return nativeFailureResponse(e)
              }
              if (opened && chat.stream) {
                // round, event and turn were accepted with HTTP 200; only now
                // is it safe to commit to a 200 SSE response. Later read or
                // protocol failures are reported as an SSE error chunk.
                return nativeToolStreamingResponse({ id, created, model }, opened, init.signal)
              }
              if (opened) {
                try {
                  return nativeToolResponse(await finishNativeToolChat(opened), { id, created, model })
                } catch (e) {
                  return nativeFailureResponse(e)
                }
              }
            }

            if (hasImageInput)
              return errorResponse(400, "this provider cannot take images through the text-only conversation prompt (refused rather than silently dropped)")

            // tools: inject the instruction, run the conversation, parse the
            // reply back into tool_calls. Streaming holds the reply back only
            // while it still reads as the strict JSON a tool call must be —
            // the moment it reads as prose it flushes and streams live, so
            // agents see bytes during long turns. Tool results without a
            // tools array still ride along (as text); they are just
            // flattened, with nothing to parse.
            if (wantsTools || hasToolParts) {
              const baseMessages = wantsTools
                ? messagesWithToolInstruction(chat.messages ?? [], chat.tools, chat.tool_choice)
                : flattenMessagesForPrompt(chat.messages ?? [])
              const runTurn = async (messages) => {
                let text = ""
                let reasoning = ""
                let toolUses = []
                let usage = null
                for await (const ev of runConversation(token, { ...chat, messages }, init.signal, spec?.type)) {
                  if (ev.delta) text += ev.delta
                  if (ev.reasoningDelta) reasoning += ev.reasoningDelta
                  if (ev.done) {
                    text = ev.text
                    reasoning = ev.reasoning
                    toolUses = Array.isArray(ev.toolUses) ? ev.toolUses : []
                    usage = ev.usage ?? null
                  }
                }
                return { text, reasoning, toolUses, usage }
              }
              if (!chat.stream) {
                // buffered: collect the whole turn, parse, retry once if a
                // forced tool_choice went unanswered
                let text = ""
                let reasoning = ""
                let usage = null
                let calls = []
                let answer = ""
                try {
                  const out = await runTurn(baseMessages)
                  text = out.text
                  reasoning = out.reasoning
                  usage = out.usage
                  if (wantsTools) {
                    // native tool_use blocks win; the instructed-JSON text
                    // path stays as the fallback
                    let broken
                    ;({ calls, text: answer, broken } = callsOfReply(out.toolUses, text, chat))
                    if (!calls.length && (broken || isToolChoiceRequired(chat.tool_choice))) {
                      // one explicit retry: the failed reply rides along as
                      // an assistant turn, since the retry line alone refers
                      // to something the model cannot see
                      const retried = await runTurn([
                        ...baseMessages,
                        { role: "assistant", content: text },
                        { role: "user", content: broken ? brokenToolRetryMessage(chat.tool_choice, broken, chat.tools) : forcedToolRetryMessage(chat.tool_choice) },
                      ])
                      text = retried.text
                      reasoning = retried.reasoning
                      usage = addUsage(usage, retried.usage)
                      ;({ calls, text: answer, broken } = callsOfReply(retried.toolUses, text, chat))
                    }
                    // a call it meant to write and couldn't, twice: an
                    // error the gateway asks again on, never the call's
                    // text as the answer (aaron0x10 on X, 0.2.9)
                    if (broken === "unknown") broken = null
                    if (broken) return errorResponse(502, brokenCallMessage(broken), { type: "api_error" })
                    text = answer
                  }
                } catch (e) {
                  return failResponse(e)
                }
                // with calls, content is the prose said around them, if any
                const message = {
                  role: "assistant",
                  content: calls.length ? text.trim() || null : text,
                  ...(calls.length ? { tool_calls: calls } : {}),
                  ...(reasoning ? { reasoning_content: reasoning } : {}),
                }
                return new Response(
                  JSON.stringify({
                    id,
                    object: "chat.completion",
                    created,
                    model,
                    choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop" }],
                    ...(usage ? { usage } : {}),
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                )
              }

              // streaming: for a forced tool_choice the whole reply is held
              // (keep-alives feed the idle timeout) so the promised retry is
              // always possible; otherwise only the JSON-shaped head is held
              // and prose flushes and streams live. The hold matters because
              // a tool call split into content deltas can't be un-sent.
              const forced = wantsTools && isToolChoiceRequired(chat.tool_choice)
              let events
              try {
                events = await primed(runConversation(token, { ...chat, messages: baseMessages }, init.signal, spec?.type))
              } catch (e) {
                return failResponse(e)
              }
              const encoder = new TextEncoder()
              const sse = (delta, finish, reasoningDelta) => {
                const choices = [{ index: 0, delta: {}, finish_reason: finish ?? null }]
                if (delta) choices[0].delta.content = delta
                if (reasoningDelta) choices[0].delta.reasoning_content = reasoningDelta
                return encoder.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices })}\n\n`)
              }
              const toolChunk = (part, finish) =>
                encoder.encode(
                  `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { tool_calls: [part] }, finish_reason: finish ?? null }] })}\n\n`,
                )
              const doneFrame = encoder.encode("data: [DONE]\n\n")
              const usageChunk = (usage) =>
                encoder.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`)
              const stream = new ReadableStream({
                async start(controller) {
                  let closed = false
                  let ka = null
                  const halt = () => {
                    if (ka) {
                      clearInterval(ka)
                      ka = null
                    }
                  }
                  const push = (bytes) => {
                    if (closed) return
                    try {
                      controller.enqueue(bytes)
                    } catch {
                      closed = true
                      halt()
                    }
                  }
                  const stop = () => {
                    halt()
                    if (!closed) {
                      try {
                        controller.close()
                      } catch {}
                      closed = true
                    }
                  }
                  // the gateway can think a long while before the first
                  // frame; SSE comments keep the agent's idle timeout fed
                  ka = setInterval(() => push(encoder.encode(": ka\n\n")), 3_000)
                  init.signal?.addEventListener("abort", () => stop())
                  push(sse(null, null)) // the role frame
                  let pending = "" // held back: still could be the tool JSON
                  let committed = false // decided prose — streaming live from here
                  // once committed: the reply so far as its deltas came,
                  // how far into it has gone out, and the calls found among
                  // its prose (streamStep holds a fence or an object on its
                  // own lines until it closes)
                  let live = ""
                  let sent = 0
                  let liveCalls = []
                  let liveBroken = null // a call among the prose that couldn't be read
                  const memo = {}
                  const goLive = () => {
                    const step = streamStep(live, sent, chat.tools, chat.tool_choice, memo)
                    if (step.emit) push(sse(step.emit))
                    sent = step.next
                    liveCalls.push(...step.calls)
                    liveBroken ??= step.broken
                  }
                  let fullText = ""
                  let calls = []
                  let nativeUses = []
                  let usage = null
                  try {
                    for await (const ev of events) {
                      if (closed) return
                      if (ev.reasoningDelta) push(sse(null, null, ev.reasoningDelta))
                      if (ev.delta) {
                        fullText += ev.delta
                        if (!wantsTools) push(sse(ev.delta))
                        else if (committed) {
                          live += ev.delta
                          goLive()
                        } else if (forced) {
                          // held whole: the promised retry must stay possible
                          pending += ev.delta
                        } else {
                          pending += ev.delta
                          const head = pending.trimStart()
                          if (head !== "" && !mayOpenCall(head)) {
                            // reads as prose: go live from here
                            committed = true
                            live = pending
                            pending = ""
                            goLive()
                          }
                        }
                      }
                      if (ev.done) {
                        fullText = ev.text
                        nativeUses = Array.isArray(ev.toolUses) ? ev.toolUses : []
                        usage = ev.usage ?? null
                      }
                    }
                    // native tool_use blocks win, and count after prose
                    // that already streamed too: the model may say what it
                    // is about to do and then call. A text call counts
                    // after prose as well: the model says what it is about
                    // to do, then writes the instructed JSON on its own
                    // lines, and that went out as text before (aaron0x10,
                    // 0.2.7). The retry needs the reply held, so it stays
                    // for a forced choice, where nothing went out
                    let rest = "" // held text that still goes out
                    let broken = null
                    if (wantsTools) {
                      const native = toolCallsFromUses(nativeUses, chat.tools, chat.tool_choice)
                      if (committed) {
                        // what is still held is an object or a fence that
                        // never closed, or one that closed at the very end
                        const tail = callsAmongProse(live.slice(sent), chat.tools, chat.tool_choice)
                        liveCalls.push(...tail.calls)
                        rest = tail.prose
                        calls = native.length ? native : liveCalls
                        // prose went out already, so it can't be asked again
                        // here; the gateway can
                        if (!calls.length) broken = liveBroken ?? tail.broken
                      } else {
                        ;({ calls, text: rest, broken } = callsOfReply(nativeUses, fullText, chat))
                        if (!calls.length && (broken || forced)) {
                          // nothing streamed yet, so a retry is invisible to
                          // the agent; the failed reply rides along as an
                          // assistant turn, since the retry line alone refers
                          // to something the model cannot see
                          const retried = await runTurn([
                            ...baseMessages,
                            { role: "assistant", content: fullText },
                            { role: "user", content: broken ? brokenToolRetryMessage(chat.tool_choice, broken, chat.tools) : forcedToolRetryMessage(chat.tool_choice) },
                          ])
                          usage = addUsage(usage, retried.usage)
                          ;({ calls, text: rest, broken } = callsOfReply(retried.toolUses, retried.text, chat))
                        }
                      }
                    }
                    // a call it meant to write and couldn't: the stream ends
                    // with the contract's error, which the gateway asks again
                    // on, never with the call's text and finish stop, where
                    // the agent runs nothing (aaron0x10 on X, 0.2.9)
                    if (broken === "unknown") broken = null
                    if (broken) throw new Error(brokenCallMessage(broken))
                    // prose that was held (it started JSON-shaped but never
                    // parsed, or sat around a call) still goes out —
                    // answering beats silence
                    if (calls.length ? rest.trim() : rest) push(sse(calls.length ? rest.trim() : rest))
                    if (calls.length) {
                      calls.forEach((call, index) => {
                        push(toolChunk({ index, id: call.id, type: "function", function: { name: call.function.name, arguments: "" } }))
                        push(toolChunk({ index, function: { arguments: call.function.arguments } }))
                      })
                      push(sse(null, "tool_calls"))
                    } else {
                      push(sse(null, "stop"))
                    }
                  } catch (e) {
                    push(encoder.encode(`data: ${JSON.stringify({ error: { message: friendlyUpstreamMessage(e), ...(e instanceof Refused ? e.fields : {}) } })}\n\n`))
                    push(doneFrame)
                    stop()
                    return
                  }
                  if (usage) push(usageChunk(usage))
                  push(doneFrame)
                  stop()
                },
              })
              return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
            }

            if (chat.stream) {
              let events
              try {
                events = await primed(runConversation(token, chat, init.signal, spec?.type))
              } catch (e) {
                return failResponse(e)
              }
              const encoder = new TextEncoder()
              const chunk = (delta, finish, reasoningDelta) => {
                const choices = [{ index: 0, delta: {}, finish_reason: finish ?? null }]
                if (delta) choices[0].delta.content = delta
                if (reasoningDelta) choices[0].delta.reasoning_content = reasoningDelta
                return encoder.encode(
                  `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices })}\n\n`,
                )
              }
              const usageChunk = (usage) =>
                encoder.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`)
              const stream = new ReadableStream({
                async start(controller) {
                  controller.enqueue(chunk(null, null)) // the role frame
                  let usage = null
                  try {
                    for await (const ev of events) {
                      if (ev.delta) controller.enqueue(chunk(ev.delta, null))
                      if (ev.reasoningDelta) controller.enqueue(chunk(null, null, ev.reasoningDelta))
                      if (ev.done) {
                        usage = ev.usage ?? null
                        controller.enqueue(chunk(null, "stop"))
                        if (usage) controller.enqueue(usageChunk(usage))
                        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                      }
                    }
                  } catch (e) {
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify({ error: { message: String(e?.message ?? e), ...(e instanceof Refused ? e.fields : {}) } })}\n\n`),
                    )
                    controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                  }
                  controller.close()
                },
              })
              return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
            }

            let text = ""
            let reasoning = ""
            let usage = null
            try {
              for await (const ev of runConversation(token, chat, init.signal, spec?.type)) {
                if (ev.done) {
                  text = ev.text
                  reasoning = ev.reasoning
                  usage = ev.usage ?? null
                }
              }
            } catch (e) {
              return failResponse(e)
            }
            return new Response(
              JSON.stringify({
                id,
                object: "chat.completion",
                created,
                model,
                choices: [{ index: 0, message: { role: "assistant", content: text, ...(reasoning ? { reasoning_content: reasoning } : {}) }, finish_reason: "stop" }],
                ...(usage ? { usage } : {}),
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            )
          },
        }
      },
      // the credit balance the desktop client's own gateway API serves.
      //
      // ⚠️ This endpoint's auth header is `X-Auth-Token`, **not** the
      // conversation gateway's `Cookie: X-Passport-Token` — the same
      // accessToken either way, but the cookie here answers 401 code 4010
      // ("Authentication token is required"). Getting that wrong is not a
      // cosmetic bug: a 401 from usage is how magpie learns an account's
      // sign-in is gone, so the wrong header marks a live account as signed
      // out on its card (`lapsed` in logins.json).
      async usage(getAuth) {
        const a = await getAuth()
        let token
        // same split as the loader: only the desktop method reads the
        // client's auth.json; every stored account spends its own token
        if (a?.type === "oauth" && a.access && a.source !== "desktop") token = a.access
        else {
          try {
            token = desktopAuth(a).token
          } catch (e) {
            return { error: String(e?.message ?? e), signIn: e instanceof NotHeld ? "expired" : "kept" }
          }
        }
        let res
        try {
          res = await fetch(balanceUrl(), {
            headers: {
              Accept: "application/json",
              "X-Auth-Token": token,
              // the client's own marker; not required, but its real shape
              "gray-set": "new-agent-sdk",
            },
            signal: AbortSignal.timeout(20_000),
          })
        } catch (e) {
          return { error: String(e?.message ?? e), signIn: "kept" }
        }
        const payload = await res.json().catch(() => null)
        const code = typeof payload?.code === "number" ? payload.code : null
        // two credential paths: HTTP 401, and the body's 4010 (no token) /
        // 4011 (token refused)
        if (res.status === 401 || code === 4010 || code === 4011)
          return { error: "妙手登录态已过期，请在妙手桌面端重新登录", signIn: "expired" }
        if (!res.ok) return { error: `妙手余额查询返回 HTTP ${res.status}`, signIn: "kept" }
        if (!payload) return { error: "妙手余额响应无法解析", signIn: "kept" }
        if (code !== 0) return { error: `妙手余额查询返回异常 code=${code ?? "null"}`, signIn: "kept" }
        const data = payload.data
        if (!data || typeof data !== "object") return { error: "妙手余额响应缺少 data", signIn: "kept" }
        const credit = data.availableCredits ?? data.credit ?? data.balance ?? data.available
        const plan = data.userPlan ?? {}
        if (credit == null) return { error: `余额接口没有返回积分数额（${JSON.stringify(data).slice(0, 120)}）`, signIn: "kept" }
        // no `signIn` on a clean read: magpie reads that as "the sign-in is
        // fine" and takes the expired mark back off the account. Saying
        // "kept" here instead would leave a lapse — this read's or an
        // earlier transient 401's — on the card until a manual re-login.
        return {
          plan: plan.planName || (plan.pro ? "妙手 CatPaw Pro" : NAME),
          user: a?.type === "oauth" && a.source !== "desktop" ? a.name || a.accountId || "妙手网页登录" : authAccount(),
          windows: [creditWindow(credit, plan.nextRefreshTime)],
        }
      },
      // CatPaw has no check-in (confirmed: no such activity in its client)
      methods: [
        {
          type: "oauth",
          label: "网页登录（妙手官方授权页，Web sign-in）",
          authorize: async () => {
            // the vendor's own two-channel web login, the poll channel only:
            // login-config names the entry URL, the browser login claims the
            // sid, and GET poll-token?sid hands the token straight to us —
            // server-to-server, no loopback listener, immune to the browser's
            // private-network check that breaks the vendor's own POST channel
            // (agent2api login/catpaw.rs, the official client's Promise.race)
            const state = crypto.randomUUID().replace(/-/g, "")
            const sid = crypto.randomUUID().replace(/-/g, "")
            let entry
            try {
              const res = await fetch(`${passportBase()}/api/gateway/passport/login-config`, {
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(10_000),
              })
              const payload = await res.json().catch(() => null)
              entry = payload?.data?.loginEntryUrl
            } catch (e) {
              return { type: "failed", error: `无法连接妙手登录服务: ${e?.message ?? e}` }
            }
            if (!entry) return { type: "failed", error: "妙手登录服务未返回登录入口地址" }
            const url = new URL(entry)
            url.searchParams.set("state", state)
            url.searchParams.set("sid", sid)
            url.searchParams.set("redirect", `http://127.0.0.1:9/catpaw-callback`)
            return {
              url: url.href,
              instructions:
                "浏览器打开上面的妙手登录页并完成登录。登录成功后本插件会自动拿到登录态（约几秒），无需手动输入任何东西；若长时间停在完成页，请回到 magpie 重试一次。",
              method: "auto",
              callback: async () => {
                // poll-token every second until the browser login claims the
                // sid (data: null = not yet), 3 minutes overall like agent2api
                const deadline = Date.now() + 180_000
                let token
                while (Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 1000))
                  try {
                    const res = await fetch(`${passportBase()}/api/gateway/passport/poll-token?sid=${sid}`, {
                      headers: { Accept: "application/json" },
                      signal: AbortSignal.timeout(5_000),
                    })
                    const payload = await res.json().catch(() => null)
                    const t = typeof payload?.data === "string" ? payload.data.trim() : ""
                    if (t) {
                      token = t
                      break
                    }
                  } catch {
                    // a single failed poll is skipped, like the vendor's client
                  }
                }
                if (!token) return { type: "failed", error: "网页登录超时（3 分钟内未取到登录态），请重试" }
                // current-user fills uid/name; failing it does not fail the
                // sign-in (the token itself is already in hand)
                let accountId = "妙手网页登录"
                let uid = ""
                try {
                  const res = await fetch(`${passportBase()}/api/gateway/passport/current-user`, {
                    headers: { Accept: "application/json", "X-Auth-Token": token },
                    signal: AbortSignal.timeout(10_000),
                  })
                  const payload = await res.json().catch(() => null)
                  const data = payload?.data
                  if (data) {
                    uid = String(data.userId ?? "") === "null" ? "" : String(data.userId ?? "")
                    if (data.userName) accountId = data.userName
                  }
                } catch {}
                return { type: "success", refresh: "", access: token, expires: 0, accountId, ...(uid ? { uid } : {}), source: "web" }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "妙手桌面端登录态（CatPaw desktop sign-in）",
          authorize: () => ({
            url: "",
            instructions: "使用本机妙手桌面端已保存的登录态（每次请求前实时读取，重开妙手即自动刷新）。",
            method: "auto",
            callback: async () => {
              try {
                const auth = readAuth()
                // refresh is present-but-empty: magpie's host only keeps a
                // sign-in whose result has a refresh field, and CatPaw has
                // no refresh to give (the token lives in the desktop file)
                return { type: "success", refresh: "", access: auth.token, expires: 0, accountId: authAccount(), uid: auth.uid, source: "desktop" }
              } catch (e) {
                return { type: "failed", error: String(e?.message ?? e) }
              }
            },
          }),
        },
        {
          type: "oauth",
          label: "手动粘贴 token（Paste token）",
          prompts: [{ type: "text", key: "token", message: "accessToken（X-Passport-Token 的值）", validate: (v) => (v && v.trim() ? undefined : "必填") }],
          // an oauth authorize() hands back {url, method, instructions,
          // callback} and the host finishes the sign-in by calling
          // callback() — returning the account directly leaves the host
          // waiting on a callback that doesn't exist
          authorize: async (inputs) => {
            const token = String(inputs?.token ?? "").trim()
            if (!token) return { type: "failed", error: "token 必填" }
            // current-user fills uid/name, like the web sign-in; failing it
            // does not fail the sign-in (the token itself is already in
            // hand). It also gives every pasted account a distinct identity:
            // the host derives each account's storage slot from
            // accountId/uid, so without this a second paste — same
            // hardcoded "手动粘贴", no uid — overwrites the first.
            let accountId = "手动粘贴"
            let uid = ""
            try {
              const res = await fetch(`${passportBase()}/api/gateway/passport/current-user`, {
                headers: { Accept: "application/json", "X-Auth-Token": token },
                signal: AbortSignal.timeout(10_000),
              })
              const payload = await res.json().catch(() => null)
              const data = payload?.data
              if (data) {
                uid = String(data.userId ?? "") === "null" ? "" : String(data.userId ?? "")
                if (data.userName) accountId = data.userName
              }
            } catch {}
            // the fingerprint keeps two pastes apart without keeping a piece
            // of the token in the account's stored id, which the page shows
            if (!uid) uid = `manual-${createHash("sha256").update(token).digest("hex").slice(0, 8)}`
            return {
              url: "",
              instructions: "已取到粘贴的 token，确认即完成登录。",
              method: "auto",
              callback: async () => ({ type: "success", refresh: "", access: token, expires: 0, accountId, uid, source: "manual" }),
            }
          },
        },
      ],
    },
    // the account's own list: the table plus what the vendor serves now
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        let token
        if (auth?.type === "oauth" && auth.access && auth.source !== "desktop") token = auth.access
        else {
          try {
            token = readAuth().token
          } catch {
            return provider?.models ?? {}
          }
        }
        const live = await liveListFor(token)
        if (!live) return provider?.models ?? {}
        const have = provider?.models ?? {}
        const extra = Object.fromEntries(Object.entries(live).filter(([id]) => !(id in have)).map(([id, m]) => [id, configModel(id, m, nativeImagesEnabled)]))
        // a table model gets the list's multiplier and free mark unless the
        // user's own config already set one
        const known = Object.fromEntries(Object.entries(have).map(([id, m]) => {
          const l = live[id]
          if (!l) return [id, m]
          return [id, { ...m, ...(l.rate !== undefined && m.rate === undefined ? { rate: l.rate } : {}), ...(l.free && m.free === undefined ? { free: true } : {}) }]
        }))
        return { ...known, ...extra }
      },
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: NAME,
        npm: "@ai-sdk/openai-compatible",
        api: ORIGIN,
        ...was,
        models: { ...Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, configModel(id, m, nativeImagesEnabled)])), ...(was.models ?? {}) },
      }
    },
    // Graceful worker shutdown/test handoff: disable further disk writes and
    // release this process's single-writer lease. Memory continuity is intact
    // for the remaining lifetime if a caller still uses this instance.
    closeNativeSessions() { nativeSessionStore?.close?.() },
  }
}

// for tests
export const _internal = { ID, BODY_IDENTITY, NAME, MODELS, modelTypeOf, buildPrompt, boundedPrompt, messagesWithToolInstruction, flattenMessagesForPrompt, upstreamBodyBytes, clipUtf8Middle, UPSTREAM_BODY_BUDGET, gatewayHeaders, gatewayHeadersForTest: gatewayHeaders, readAuth, authPath, configModel, liveModels, liveListFor, primed, forgetLive: () => liveLists.clear(), toolCallsFromUses, repairJsonControlChars, repairJson, callsOfBody, resolveToolName, streamStep, splitReply, usageFromFrame, addUsage, callsOfReply, nativeToolsEligible, createNativeSessionStore, nativeToolStreamingResponse }
