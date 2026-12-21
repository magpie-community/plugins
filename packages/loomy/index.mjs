// @magpie-community/opencode-loomy-auth — the Loomy (讯飞) provider plugin
// for OpenCode and magpie.
//
// Signs in with a Loomy account (SMS code or a pasted session), forwards
// chat completions, image generations and videos to its OpenAI-compatible
// model gateway, lists its models,
// reads its two point wallets, and checks in for the day's grant (每日签到)
// on the website with its session cookie, when the account has one. Request shapes are ported from aimod-cc/agent2api
// (MIT), providers/loomy, rewritten for magpie's plugin API.

import { createHash, createHmac, randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const ID = "loomy"
const NAME = "Loomy（讯飞）"

// the three planes (agent2api endpoints.rs; env-overridable the same way)
const env = (name, fallback) => {
  const v = process.env[name]?.trim()
  return v ? v.replace(/\/+$/, "") : fallback
}
const integrationBase = () => env("LOOMY_POINTS_BASE_URL", "https://loomyad.xunfei.cn")
// the account host is the Loomy client's own CAccount domain: it comes from
// the install package's encrypted .env.prod (VITE_XFYUN_BASE_URL, unpacked
// from app.asar with the client's own env-file-crypto.js) — xfinfr.com is
// xfyun's account infrastructure, not a third-party host (reference
// endpoints.rs, itself sourced from the installed client)
const xfyunBase = () => env("LOOMY_XFYUN_BASE_URL", "https://account.xfinfr.com")
const accessKeyId = () => env("LOOMY_XFYUN_ACCESS_KEY_ID", "2thryby66wxi53sk")
const accessKeySecret = () => env("LOOMY_XFYUN_ACCESS_KEY_SECRET", "zsak6eadrbawz683wf5r3m2snrwj868r")
const appId = () => env("LOOMY_XFYUN_APP_ID", "GM3LOOMY")
const modelBase = () => `${integrationBase()}/api/v1`
// the Loomy website (loomy.xunfei.cn): the daily check-in that credits the
// day's grant lives here, behind the website's own session cookie,
// loomy_web_session (plugins#2489). The gateway session above is not that
// cookie, and the reporter found no endpoint that trades one for the other
// (401/404), so the account keeps the cookie the user pastes beside it
const webBase = () => env("LOOMY_WEB_BASE_URL", "https://loomy.xunfei.cn")

// business codes (agent2api client.rs): 000000 ok; 020002/100002 sign-in gone
const OK = "000000"
const AUTH_CODES = new Set(["020002", "100002"])

const REQUEST_TIMEOUT = 20_000

// the session the client asks for at sign-in (expire: 1209600, as Loomy's
// own client sends it); there is no endpoint that renews one
const SESSION_TTL = 14 * 86400e3

// when an account's session began: the time an SMS sign-in kept, else its
// 14-day end less 14 days (accounts signed in before 0.1.12); 0 when not
// known (a pasted session)
function signedInAt(a) {
  const at = Number(a?.signedInAt)
  if (Number.isFinite(at) && at > 0) return at
  const exp = Number(a?.expires)
  return Number.isFinite(exp) && exp > SESSION_TTL ? exp - SESSION_TTL : 0
}

// what a lapsed account says: the vendor refused the session, with the day
// it was signed in. No lifetime is claimed: the client asks for 14 days, but
// agent2api found sessions still served past that, so the day is the fact
// and the reader can set it beside the drop
function lapsedText(a, said) {
  const at = signedInAt(a)
  let when = ""
  if (at) {
    const d = new Date(at + 8 * 3600e3) // Beijing
    when = `；这次登录在 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`
  }
  return `Loomy 登录态已失效（${said || "code=100002"}${when}），请重新登录`
}


// the chat models the live /api/v1/models returned on 2026-10-16 (the image
// models come from the live list only; the loader draws with them through
// /images/generations, #609). The live list replaces or extends this —
// entries here only make the picker usable before the first sign-in.
const STATIC_MODELS = {
  "DeepSeek-V4.1-Flash": { name: "DeepSeek V4.1 Flash (x2.0)", limit: { context: 1_048_576, output: 384_000 } },
  "deepseek-v4-flash-0731": { name: "DeepSeek V4 Flash 0731 (x3.0)", limit: { context: 1_048_576, output: 384_000 } },
  "MiniMax-M3": { name: "MiniMax M3 (x4.0)", limit: { context: 1_048_576, output: 512_000 } },
  "Kimi-k2.6": { name: "Kimi k2.6 (x6.5)", limit: { context: 262_144, output: 65_536 } },
  "qwen-3.8-max": { name: "Qwen 3.8 Max (x12.0)", limit: { context: 1_000_000, output: 65_536 } },
  "GLM-5.3-Flash": { name: "GLM 5.3 Flash (x0.8)", limit: { context: 1_048_576, output: 131_072 } },
  "qwen3.8-flash": { name: "qwen 3.8 flash (x0.8)", limit: { context: 1_000_000, output: 131_072 } },
  "spark-x": { name: "Spark-X2.5 (限时免费) (x0.0)", limit: { context: 1_048_576, output: 65_536 } },
  "mimo-v2.5": { name: "MiMo V2.5 (x3.3)", limit: { context: 1_048_576, output: 131_072 } },
  auto: { name: "自动 · 均衡" },
}

// the client's _makeBase() envelope for the account domain
const makeBase = () => ({
  appid: appId(),
  modelid: "Web",
  version: "1.0.0",
  devid: "web",
  ua: "Loomy|Desktop|Electron|macOS",
  traceid: [...createHash("md5").update(randomUUID()).digest().slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join(""),
})

// ── what Loomy 2.0's own client puts on a model request ────────────────────
//
// Loomy 2.0.0 (loomy-desktop-v2, 2026-12) names itself on every request to
// its model service: X-Loomy-Client is a fixed contract with the service's
// request fingerprint (the client's src/adapters/models/client-identity.js,
// "loomy-core docs/2026-11-27-desktop-client-fingerprint.md"), set on each
// request that carries the sign-in (core-fetch.js); X-Loomy-Kernel names the
// agent behind it, pi/1.4.0 for the default one (harness/shared/
// kernel-identity.js, model-proxy.js). A chat also carries a W3C traceparent,
// TurnId (which the service adds a turn's points up by) and the install's
// X-Loomy-Device-ID, `desktop-<uuid>` (official-provider-headers.js,
// device-id-store.js); a draw names its purpose (images/provider.js). The
// plugin had none of these (#1970). The device id is the Loomy install's own
// (~/.loomy/device-id) when this computer has one, so the plugin's requests
// come from the same device as the client's (#2779); else one per account,
// made from its user id, so an account always looks like the same install.
//
// Loomy 2.0.2 also names the conversation and the reply on a chat (#2779,
// read from the reporter's LOOMY_LLM_DEBUG_PROXY log): chatid, the same for
// every turn of a conversation, and msgid, new for each reply. chatid here is
// made from the conversation magpie or the agent names (x-magpie-session),
// hashed with the account, so it says nothing of the id it came from.
//
// Not sent: X-Loomy-Device-Token and X-Loomy-Risk-Authorized. The token is
// the client's device evidence, made by a risk-check SDK in a browser window
// for that install; a plugin can't have one, and claiming it was checked
// without one would be a false statement to Loomy's risk control.
const CLIENT_VERSION = "2.0.0"
const KERNEL = "pi/1.4.0"
const hex = (n) => randomUUID().replaceAll("-", "").slice(0, n)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// installDevice is the Loomy client's device id on this computer, read again
// at most once a minute; a file that is missing, unreadable or not an id
// counts as none, and the per-account id is sent
let install = { at: -Infinity, id: null }
function installDevice() {
  const now = Date.now()
  if (now - install.at < 60e3) return install.id
  let id = null
  try {
    const raw = readFileSync(join(process.env.HOME || process.env.USERPROFILE || homedir(), ".loomy", "device-id"), "utf8").trim()
    const bare = raw.replace(/^desktop-/i, "")
    if (UUID.test(bare)) id = `desktop-${bare.toLowerCase()}`
  } catch {}
  install = { at: now, id }
  return id
}
function deviceId(a) {
  const own = installDevice()
  if (own) return own
  const who = String(a?.userId || a?.uid || a?.accountId || "").trim()
  if (!who) return null
  const h = createHash("sha256").update(`loomy-device:${who}`).digest("hex")
  // a v4-shaped uuid, as the client's randomUUID() gives
  const v = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  return `desktop-${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`
}
function clientHeaders(a, { kernel = true, purpose } = {}) {
  const device = deviceId(a)
  return {
    "X-Loomy-Client": `loomy-desktop/${CLIENT_VERSION}`,
    ...(kernel ? { "X-Loomy-Kernel": KERNEL } : {}),
    ...(purpose ? { "X-Loomy-Request-Purpose": purpose } : {}),
    traceparent: `00-${hex(32)}-${hex(16)}-01`,
    TurnId: randomUUID(),
    ...(device ? { "X-Loomy-Device-ID": device } : {}),
  }
}

// the headers an agent or magpie names its conversation in, first magpie's
const CONVERSATIONS = ["x-magpie-session", "x-magpie-conversation", "x-session-id", "x-session-affinity"]
// chats of each account that name no conversation share one chatid for as
// long as this runs, as one open conversation in the client does
const loneChats = new Map() // account → UUID
// uuidOf is a version 4 UUID made of the hash of s and the account
function uuidOf(s, who) {
  const b = createHash("sha256").update("loomy chat\0").update(String(who)).update("\0").update(String(s)).digest().subarray(0, 16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const x = b.toString("hex")
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}
// chatHeaders are chatid and msgid for a chat of account a that came with
// headers h (a Headers)
function chatHeaders(a, h) {
  const who = String(a?.userId || a?.uid || a?.accountId || a?.access || "")
  const named = CONVERSATIONS.map((k) => h?.get(k)?.trim()).find(Boolean)
  let chatid
  if (named) chatid = uuidOf(named, who)
  else {
    if (!loneChats.has(who)) loneChats.set(who, randomUUID())
    chatid = loneChats.get(who)
  }
  return { chatid, msgid: randomUUID() }
}
function headersOf(input, init) {
  try {
    return new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  } catch {
    return new Headers()
  }
}

// ── small helpers ──────────────────────────────────────────────────────────

const toNum = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}
const codeOf = (payload) => String(payload?.code ?? "").trim()
const messageOf = (payload) => String(payload?.desc ?? payload?.message ?? "").trim()

const beijingMidnight = () => Math.floor((Date.now() + 8 * 3600e3) / 86400e3) * 86400e3 + 86400e3 - 8 * 3600e3

// the vendor's business day, YYYY-MM-DD in Asia/Shanghai (UTC+8 all year),
// as the check-in's businessDate: worked from the instant, never from the
// machine's own zone, so a computer in UTC or UTC-11 asks for Beijing's day
const businessDate = (now = Date.now()) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10)

// the website session as kept: the value of the loomy_web_session cookie. A
// paste of `loomy_web_session=…` or of a whole Cookie header is cut to that
// value; anything that can't sit in a Cookie header is no session ("")
function webSessionOf(raw) {
  const s = String(raw ?? "").trim()
  if (!s) return ""
  const named = /(?:^|;\s*)loomy_web_session=([^;]*)/.exec(s)
  const v = (named ? named[1] : s).trim()
  if (!v || /[\s;,"\\\x00-\x1f\x7f]/.test(v)) return ""
  return v
}

// what a refused check-in's reply said: its error code and message as
// fields, else the first ~200 characters of its body
function webSaid(payload, text) {
  const e = payload?.error
  const words = [typeof e === "string" ? e : e?.code, e?.message, payload?.code, payload?.message, payload?.msg]
    .filter((x) => (typeof x === "string" && x.trim()) || typeof x === "number")
    .map((x) => String(x).trim())
  if (words.length) return [...new Set(words)].join(" ")
  const said = String(text ?? "").replace(/\s+/g, " ").trim()
  return said.length > 200 ? said.slice(0, 200).trimEnd() + "…" : said
}

// where a web session goes in for an account signed in already: its row's
// ⋯ › 重新登录 in magpie, the web session only, the sign-in kept (#2764)
const WEB_ONLY_WAY = "在 magpie 这个账号那一行的 ⋯ › 重新登录 里选「只更新网页会话」填入，账号和登录不变"
const NO_WEB_SESSION =
  `未签到：Loomy 的每日签到要用网页会话 loomy_web_session，这个账号没有。请在 loomy.xunfei.cn 网页登录，从浏览器 Cookie 复制 loomy_web_session 的值，${WEB_ONLY_WAY}（客户端登录的 session 不能代替它）`

// totalOf is the account's whole credits as the window routing reads: the
// daily wallet (spent of its limit when the vendor tells the pair, else only
// what is left) and the permanent balance added up. Spent is what the daily
// wallet has spent; the permanent balance has nothing spent to tell, so the
// total is spent of spent + left, and with nothing left it is all used. It
// renews with the daily wallet at Beijing midnight, when the daily credits
// left are lost (runsOutAt, runsOut), so routing spends those first. With
// the daily credits spent and permanent ones left, midnight loses nothing,
// so the total names no reset: smart routing puts an account whose reset
// does lose credits first (plugins#1153). Used up, it names midnight, when
// it is back. null with neither wallet told.
function totalOf(dailyWallet, dailyLeft, permanent) {
  if (dailyLeft == null && permanent == null) return null
  const spent = dailyWallet?.amount ?? 0
  const left = Math.max(0, dailyLeft ?? 0) + Math.max(0, permanent ?? 0)
  const limit = spent + left
  const w = {
    name: "积分合计",
    used: limit > 0 ? (100 * spent) / limit : 100,
    display: `${left} credits left`,
    amount: spent,
    limit,
    unit: "credits",
  }
  if (dailyWallet) {
    // no span either: magpie reads a window with a span and no reset as
    // renewing a span from now, which would rank it again
    if (dailyLeft > 0 || left === 0) {
      w.resetsAt = beijingMidnight()
      if (dailyWallet.span) w.span = dailyWallet.span
    }
    if (dailyLeft > 0) Object.assign(w, { runsOutAt: w.resetsAt, runsOut: dailyLeft })
  }
  return w
}

class SignedOut extends Error {}
const expired = (message) => Object.assign(new Error(message), { signIn: "expired" })

const errorResponse = (status, message) =>
  new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } })

/**
 * 「内容太长了，请精简输入或开启新对话」 does not name 「上下文」, so magpie
 * versions before v0.1.2189 do not match it with `tooLongRe`
 * (`internal/gateway/gateway.go`): the try is filed as an error that rests the
 * account, the group's other members are never asked, and the whole turn fails.
 *
 * This rewrites the wording to one `tooLongRe` knows, so the agent compacts
 * instead of the turn failing. The status code is passed through unchanged:
 * whether the request is really over length or the upstream is merely busy is
 * not something this plugin can tell from the body, and guessing wrong (turning
 * a real overflow into a 502) makes magpie retry every account and end the turn
 * in 502.
 *
 * v0.1.2189 and later already match this wording in the host, so this is a
 * fallback for older hosts.
 *
 * ⚠ History: the 502 branch was removed on review. A fixed character threshold
 * knows nothing about the model's own window (Kimi-k2.6 is 262,144 tokens, but
 * 1.5M ASCII characters is already ~375k tokens), so it reported genuine
 * over-length requests as upstream failures — magpie then retried every account
 * and the turn ended in 502. This version only rewrites the wording; it never
 * changes the status.
 */
const TOO_LONG_SAID = /内容太长(了)?|内容过长/
const TOO_LONG_REWORDED = "上下文超出长度限制"

function retryableRefusal(status, body) {
  if (status !== 400 && status !== 413 && status !== 422) return null
  if (!TOO_LONG_SAID.test(body)) return null
  return new Response(body.replace(TOO_LONG_SAID, TOO_LONG_REWORDED), {
    status,
    headers: { "content-type": "application/json", "x-loomy-vendor-status": String(status) },
  })
}

/**
 * Loomy's gateway refuses a request over its size limit with a 400 whose words
 * say nothing of size: 「请求有误，请重试；若多次出现请更新应用版本」
 * ("the request is wrong, try again; if it keeps happening update the app").
 *
 * Measured against loomyad.xunfei.cn on 2026-12-11 and 12-12, four accounts,
 * every rate-limited 429 retried rather than counted:
 *
 * - Everything given to the model is counted: the messages' contents (the
 *   system message among them) and the tools' schemas. A request of 3,000,000
 *   bytes of message content alone is answered; the same content with ~1.9 MB
 *   of tool schemas beside it is refused. An agent that writes large files
 *   puts most of its bytes in `tool_calls[].function.arguments`, and those
 *   count too — a session refused at ~4.5 MB of body had 35K tokens of system
 *   prompt and 17K of tool schemas in it.
 * - It is not the characters: 1M CJK characters (three times the bytes of the
 *   same ASCII ones) are refused where the ASCII are answered.
 * - It is not the JSON that wraps it: the same request, pretty-printed so the
 *   body is the same size but the content shorter, is answered.
 * - One message of 3,145,476 bytes of content is answered and one of
 *   3,145,477 is refused, every time; a body of that content is 3,145,623
 *   bytes.
 *
 * magpie reads such a 400 as the request's own fault and ends the turn with
 * it: the words match neither of the host's patterns — not `tooLongRe` (the
 * conversation's length) nor `bodyCapWords` (the body's bytes) — so the agent
 * is never told to compact and the group's other members are never asked,
 * while a member that holds the request would have answered it. A session
 * whose tool results, tool schemas and images carry it past the limit loses
 * every turn that way (#2083).
 *
 * So a 400 that came with a request over the limit is said as what it is: the
 * request's bytes over Loomy's ~3 MiB, in Loomy's own words beside them. The
 * status is 413, the one the host reads as a body's bytes being over a cap
 * (`byteCapRefusal`), so magpie does what it does for any provider's cap: it
 * learns the cap, fits later requests under it (the oldest images of the
 * history left out), and asks the group's other members for a request this
 * one can't take.
 *
 * `sent` is the body this plugin sends — everything the gateway counts plus
 * the JSON around it, a few hundred bytes more. The cap is 3 MiB less a
 * little room, so a request the gateway refuses is counted and one it answers
 * is not; the room costs nothing, a session over the limit being over it by
 * megabytes.
 *
 * A 400 under that size is something else — a model that is gone, a tool
 * schema the gateway can't read — and is left as it came, and a refusal that
 * names its own cause is left as it came whatever the size.
 */
const BODY_CAP = 3 * 1024 * 1024 - 4096 // bytes of body Loomy still answers, with room
// the refusal Loomy answers a request over its limit with, and the one it
// answers a request it can't read with; the first is told as what it is, the
// second only when the request was over the limit
const CAP_SAID = /请求有误，请重试|若多次出现请更新应用版本/

// vendorSaid is the message Loomy's own envelope carries: 「请求有误，请重试；
// 若多次出现请更新应用版本」, so the agent is told what it said as well as the
// size. The envelope is the one Loomy answers with: {"error":{"message":…}}.
function vendorSaid(body) {
  try {
    const said = JSON.parse(body)?.error?.message
    if (typeof said === "string" && said.trim()) return said.trim()
  } catch {}
  return "no reason given"
}

function bodyCapRefusal(status, body, sent) {
  if (status !== 400 && status !== 413 && status !== 422) return null
  if (sent <= BODY_CAP) return null
  if (!CAP_SAID.test(body)) return null
  return new Response(
    JSON.stringify({
      error: {
        message: `request body is too large: the request is ${(sent / 1048576).toFixed(1)} MB, over the 3 MB Loomy takes in one request (Loomy said: ${vendorSaid(body)})`,
        type: "request_too_large",
        param: null,
        code: 413,
        metadata: { provider_name: "iflytek-spark-loomy-2" },
      },
    }),
    {
      status: 413,
      headers: {
        "content-type": "application/json",
        "x-loomy-vendor-status": String(status),
        "x-loomy-body-bytes": String(sent),
      },
    },
  )
}

// The gateway refuses a session with HTTP 200 and a business code, on the
// model paths as on the others: a made-up or dropped session on
// /api/v1/chat/completions, asked for a stream, got 200 application/json
// {"code":"100002","desc":"登录已失效，请重新登录"} (measured 2026-11-16).
// Passed through, that 200 was no answer for the agent, magpie didn't try
// the next account, and as a success it took the account's signed-out mark
// off, which the next usage read (100002) put back: the account was signed
// out and in again over and over (jenxingyoung on X, "轮着掉登录").
// So a JSON 200 with a code other than 000000 is a refusal: a sign-in code
// is a 401 that says the sign-in expired, and any other a 502 with the
// vendor's words. A model's own answer (an SSE stream, or a completion or
// a draw, neither of which has a top-level code) goes through as it came.
const REFUSAL_MAX = 64 << 10
async function businessRefusal(res, a) {
  const ct = res.headers.get("content-type") ?? ""
  if (!/json/i.test(ct) || /event-stream/i.test(ct)) return res
  const text = await res.text()
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  const same = () => new Response(text, { status: res.status, statusText: res.statusText, headers })
  if (text.length > REFUSAL_MAX) return same()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return same()
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return same()
  const code = codeOf(payload)
  if (!code || code === OK) return same()
  const said = messageOf(payload)
  if (AUTH_CODES.has(code)) {
    const r = errorResponse(401, lapsedText(a, said || `code=${code}`))
    r.headers.set("x-magpie-sign-in", "expired")
    return r
  }
  return errorResponse(502, `Loomy 拒绝了请求：${said || "无错误说明"}（code=${code}）`)
}

// The gateway's verdict on a session is its business code: a made-up,
// dropped or missing token gets HTTP 200 with 100002 on every path (chat,
// draw, models, points and first-login; measured 2026-11-16 and again
// 2026-11-17), never a 401 or a 403. A 401 or 403 that doesn't carry a
// sign-in code came from something on the way, a proxy or a firewall
// turning the exit address away, and says nothing about the session.
// Read as "signed out", it marked a good account for sign-in again
// whenever the user's proxy was refused, a different account each time
// (jenxingyoung on X: four accounts on a proxy, "今天这个掉，明天那个掉").
// So such a status is a failure of this try that leaves the sign-in as it
// is ("kept"), and only a sign-in code in its body says the session ended.
async function deniedStatus(res, a) {
  const text = await res.text().catch(() => "")
  let code = ""
  let said = ""
  try {
    const payload = JSON.parse(text)
    code = codeOf(payload)
    said = messageOf(payload)
  } catch {}
  if (AUTH_CODES.has(code)) {
    const r = errorResponse(401, lapsedText(a, said || `code=${code}`))
    r.headers.set("x-magpie-sign-in", "expired")
    return r
  }
  const r = errorResponse(502, deniedText(res.status, said || text))
  r.headers.set("x-magpie-sign-in", "kept")
  return r
}

function deniedText(status, said) {
  const words = String(said ?? "").replace(/\s+/g, " ").trim().slice(0, 300)
  return `Loomy 网关返回 HTTP ${status}，不是登录失效（Loomy 的登录失效是 HTTP 200 加业务码 100002），多半是代理或网络拦截了这次请求${words ? `：${words}` : ""}`
}

async function bodyText(input, init) {
  const b = init.body ?? (input instanceof Request ? await input.clone().text() : undefined)
  return typeof b === "string" ? b : new TextDecoder().decode(b)
}

// ── the account domain's HMAC-SHA1 signature (agent2api sign.rs, itself a
// copy of the client's electron/xfyun/sign.js). Nine parts, \n-joined; the
// last two (signed headers, canonicalized headers) are always empty here.
// This is client-fingerprint reproduction, not a security boundary.

function escapeSegment(segment) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase())
}
function escapedPath(path) {
  let clean = path.startsWith("/") ? path : `/${path}`
  if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1)
  return clean.split("/").map(escapeSegment).join("/")
}
function contentMD5(bodyString) {
  if (!bodyString) return ""
  return createHash("md5").update(bodyString).digest("base64")
}
function utcDateString() {
  return new Date().toUTCString()
}
function signHeaders(method, path, bodyString) {
  const md5 = contentMD5(bodyString)
  const date = utcDateString()
  const nonce = randomUUID() // with hyphens, as the client signs it
  const stringToSign = [method.toUpperCase(), escapedPath(path), "", md5, "application/json", date, nonce, "", ""].join("\n")
  const signature = createHmac("sha1", accessKeySecret()).update(stringToSign).digest("base64")
  const headers = {
    Authorization: `account ${accessKeyId()}:${signature}`,
    Date: date,
    Nonce: nonce,
    "Content-Type": "application/json",
  }
  if (md5) headers["Content-MD5"] = md5
  return headers
}

// one signed POST on the account domain (the login chain); the signature
// must cover the exact bytes sent, so the body is serialized once here
async function signedPost(pathname, body) {
  const bodyString = JSON.stringify(body)
  const res = await fetch(xfyunBase() + pathname, {
    method: "POST",
    headers: signHeaders("POST", pathname, bodyString),
    body: bodyString,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  })
  const payload = await res.json().catch(() => null)
  if (!payload) throw new Error(`Loomy 账号接口返回了无法解析的内容（HTTP ${res.status}）`)
  if (!res.ok) throw new Error(`Loomy 账号接口返回 HTTP ${res.status}: ${messageOf(payload)}`)
  return payload
}

// readReply is the body, or why it could not be read. "" is a body that
// arrived empty. A thrown read is not that, and must not be reported as
// one (plugins#2342).
async function readReply(res) {
  try {
    return { text: await res.text() }
  } catch (e) {
    const unread = e instanceof Error && e.message ? e.message : String(e)
    return { text: "", unread }
  }
}

// one request on the integration gateway with the session's double headers
// (the model and points gateways prefer different header names; the client
// sends both, and so does this)
async function tokenRequest(method, path, session, body, signal) {
  if (!session?.trim()) throw new SignedOut("Loomy 账号缺少 session")
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT)
  const init = {
    method,
    headers: { token: session, Authorization: `Bearer ${session}` },
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  }
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json"
    init.body = JSON.stringify(body)
  }
  const res = await fetch(integrationBase() + path, init)
  const { text, unread } = await readReply(res)
  // a read that threw is not an empty body: reporting "" made a failed
  // points or models read look like the vendor said nothing (plugins#2342)
  // A 401/403 that could not be read has no sign-in code either, so it is
  // still the gateway's refusal, not a lapsed sign-in (deniedText).
  if (unread && (res.status === 401 || res.status === 403)) throw new Error(deniedText(res.status, `响应读不出来：${unread}`))
  if (unread) throw new Error(`Loomy 接口返回 HTTP ${res.status}，响应读不出来：${unread}`)
  if (res.status === 401 || res.status === 403) {
    // only a sign-in code says the session ended (deniedStatus)
    let payload = null
    try {
      payload = JSON.parse(text)
    } catch {}
    if (AUTH_CODES.has(codeOf(payload))) throw expired(messageOf(payload) || `code=${codeOf(payload)}`)
    throw new Error(deniedText(res.status, messageOf(payload) || text))
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  if (!res.ok) {
    // what the reply says, when it has no message field: the first ~200
    // characters of a body that isn't JSON, so a failed check-in's card and
    // magpie's log say more than the status (plugins#2342)
    let said = messageOf(payload)
    if (!said && !payload) {
      const head = text.trim().slice(0, 16384)
      said = (/^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : head)
        .replace(/\s+/g, " ").trim()
      if (said.length > 200) said = said.slice(0, 200).trimEnd() + "…"
    }
    throw new Error(`Loomy 接口返回 HTTP ${res.status}${said ? `：${said}` : ""}`)
  }
  if (!payload) throw new Error("Loomy 接口返回了无法解析的内容")
  return payload
}


// a pasted session's account name: its last six characters, as the token
// tails other subscriptions show
function pastedName(session) {
  return `手动粘贴 ···${String(session).slice(-6)}`
}

// the phone number as the client normalizes it (agent2api login.rs)
function normalizePhone(raw) {
  const trimmed = String(raw ?? "").replace(/[\s-]/g, "")
  let digits = trimmed.replace(/^\+86/, "")
  if (digits.length === 13 && digits.startsWith("86")) digits = digits.slice(2)
  if (/^1[3-9]\d{9}$/.test(digits)) return digits
  return null
}

function maskPhone(phone) {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`
}

// ── JSON import & account matching (yetone/magpie#10795) ───────────────────

function epochMs(v) {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : Math.round(v)
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim())
    if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.round(n * 1000) : Math.round(n)
    const t = Date.parse(v.trim())
    if (Number.isFinite(t) && t > 0) return t
  }
  return 0
}

function firstStr(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k]
    if (typeof v === "string" && v.trim()) return v.trim()
  }
  return ""
}

// parseLoomyEntry normalizes one JSON object (Loomy desktop auth-session.json,
// dsh-connect-loomy / dsh-connect-desktop export record, magpie plugin-auth
// record, or a custom account JSON), returning null when it carries no session.
function parseLoomyEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const session = firstStr(raw, ["session", "access", "material", "token", "access_token", "accessToken"])
  if (!session) return null
  const userId = firstStr(raw, ["userId", "userid", "uid"])
  const phoneRaw = firstStr(raw, ["phone"])
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null
  const label = firstStr(raw, ["accountId", "label", "name"])
  const accountId = phone ? maskPhone(phone) : label || phoneRaw || pastedName(session)
  const webRaw = firstStr(raw, ["webSession", "loomy_web_session", "web_session"])
  const webSession = webRaw ? webSessionOf(webRaw) : ""
  const signedInAt = epochMs(raw.signedInAt) || epochMs(raw.loginAt) || epochMs(raw.updatedAt) || epochMs(raw.addedAt)
  const expires = epochMs(raw.expires) || (signedInAt ? signedInAt + SESSION_TTL : 0)
  return { session, userId, accountId, webSession, signedInAt, expires }
}

// parseLoomyImportText accepts single account objects, arrays, {accounts:[…]},
// {bundle:{accounts:[…]}} (dsh-connect-loomy / dsh-connect-desktop), or a
// magpie plugin-auth.json map (taking only "loomy" and "loomy#…" entries).
function parseLoomyImportText(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return { error: "JSON 内容为空" }
  let doc
  try {
    doc = JSON.parse(raw)
  } catch (e) {
    return { error: `JSON 解析失败：${e?.message ?? e}` }
  }
  const entries = []
  const collect = (node) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const item of node) {
        const e = parseLoomyEntry(item)
        if (e) entries.push(e)
      }
      return
    }
    if (node.bundle && typeof node.bundle === "object") {
      collect(node.bundle)
      return
    }
    if (Array.isArray(node.accounts)) {
      collect(node.accounts)
      return
    }
    const single = parseLoomyEntry(node)
    if (single) {
      entries.push(single)
      return
    }
    for (const [k, v] of Object.entries(node)) {
      if (k !== ID && !k.startsWith(`${ID}#`)) continue
      const e = parseLoomyEntry(v)
      if (e) entries.push(e)
    }
  }
  collect(doc)
  if (!entries.length) {
    return {
      error: "没有从 JSON 中识别出 Loomy 账号（支持 Loomy 桌面端 auth-session.json、dsh-connect-loomy 导出的账号 JSON、单个或数组形式的 {session/access/material/token}）",
    }
  }
  return { entries }
}

const IMPORT_FROM = {
  en: "Loomy desktop auth-session.json, dsh-connect-loomy exported JSON, or Loomy account JSON (object, array, or {accounts: [...]})",
  froms: {
    zh: "Loomy 桌面端 auth-session.json、dsh-connect-loomy 导出的账号 JSON，或自定义 Loomy 账号 JSON（单个对象、数组或 {accounts: [...]}）",
    "zh-TW": "Loomy 桌面端 auth-session.json、dsh-connect-loomy 匯出的帳號 JSON，或自訂 Loomy 帳號 JSON（單一物件、陣列或 {accounts: [...]}）",
  },
}

// sameAccount tells magpie's host when two Loomy records are the same account
// (matched by userId/uid, or by identical gateway session token) so pasting or
// re-importing a session updates the existing account in place instead of
// creating a duplicate under pastedName.
function sameAccount(a, b) {
  if (!a || !b) return false
  const uidA = String(a.userId || a.uid || "").trim()
  const uidB = String(b.userId || b.uid || "").trim()
  if (uidA && uidB) return uidA === uidB
  const tokA = String(a.access || "").trim()
  const tokB = String(b.access || "").trim()
  return !!tokA && tokA === tokB
}

// ── chat body adaptation ───────────────────────────────────────────────────

// the thinking levels Loomy's client offers are low/medium/high; a wider
// level the agent asked is folded into them, off/none and unknowns are left
// off (agent2api mod.rs reasoning_patch)
function foldReasoning(body) {
  let changed = false
  const of = (v) => {
    if (v === "minimal" || v === "low") return "low"
    if (v === "medium") return "medium"
    if (v === "high" || v === "max") return "high"
    return null
  }
  if (typeof body.reasoning_effort === "string") {
    const folded = of(body.reasoning_effort)
    if (folded !== body.reasoning_effort) {
      if (folded) body.reasoning_effort = folded
      else delete body.reasoning_effort
      changed = true
    }
  }
  if (body.reasoning && typeof body.reasoning === "object" && typeof body.reasoning.effort === "string") {
    const folded = of(body.reasoning.effort)
    if (folded !== body.reasoning.effort) {
      if (folded) body.reasoning.effort = folded
      else delete body.reasoning.effort
      changed = true
    }
  }
  return changed
}

// the older deepseek models on Loomy (deepseek-v4-flash-0731) read
// images only as <image_base64> markers, not OpenAI image_url parts; their
// data-URI images are turned into the marker and merged into the text before
// them (agent2api images.rs). DeepSeek-V4.1-Flash takes image_url parts and
// reads the marker as plain text (10k prompt tokens, an empty reply), so it
// keeps the parts as sent (plugins#811), and so does deepseek-v4-flash-1017
// (plugins#1139). Loomy renames these freely, so only the old line the marker
// was made for gets it; any other DeepSeek id keeps OpenAI's shape.
function prefersTagFormat(model) {
  const m = String(model ?? "").toLowerCase().replace(/^.*\//, "")
  return /^deepseek-v4-flash(?:-0731)?$/.test(m)
}
function toTagText(part) {
  const kind = String(part?.type ?? "").trim().toLowerCase()
  if (kind !== "image_url" && kind !== "input_image") return null
  const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
  if (typeof url !== "string" || !url.startsWith("data:")) return null
  return `<image_base64>${url}</image_base64>`
}
function rewriteImagesToTags(body) {
  let converted = 0
  for (const message of body.messages ?? []) {
    if (!Array.isArray(message.content)) continue
    for (let i = message.content.length - 1; i >= 0; i--) {
      const tag = toTagText(message.content[i])
      if (!tag) continue
      message.content.splice(i, 1)
      const prev = i > 0 && message.content[i - 1]?.type === "text" ? message.content[i - 1] : null
      if (prev) prev.text += `\n${tag}`
      else if (message.content[i]?.type === "text") message.content[i].text = `${tag}\n${message.content[i].text}`
      else message.content.splice(i, 0, { type: "text", text: tag })
      converted++
    }
  }
  return converted
}

// the vendor's /models: OpenAI-shaped entries whose capabilities say what a
// model does, and whose display name ends in its point rate "(x3.0)"
// (agent2api models.rs)
function splitRateSuffix(name) {
  const trimmed = String(name ?? "").trimEnd()
  for (const [close, open] of [
    [")", "("],
    ["）", "（"],
  ]) {
    if (!trimmed.endsWith(close)) continue
    const body = trimmed.slice(0, -1)
    const at = body.lastIndexOf(open)
    if (at < 0) continue
    const inner = body.slice(at + 1).trim()
    if (!/^x\d+(\.\d+)?$/i.test(inner)) return { name: trimmed, rate: undefined }
    const bare = body.slice(0, at).trimEnd()
    return { name: bare || trimmed, rate: inner.toLowerCase() }
  }
  return { name: trimmed, rate: undefined }
}
function catalogModel(entry) {
  const id = String(entry?.id ?? "").trim()
  if (!id) return null
  const caps = entry?.capabilities ?? {}
  const { name, rate } = splitRateSuffix(entry?.name ?? entry?.display_name ?? id)
  const config = { name: name || id }
  const limit = {}
  const context = toNum(entry?.context_window ?? entry?.context_length ?? entry?.limit?.context)
  const output = toNum(entry?.max_tokens ?? entry?.max_output_tokens ?? entry?.limit?.output)
  if (context != null) limit.context = context
  if (output != null) limit.output = output
  if (Object.keys(limit).length) config.limit = limit
  if (caps.reasoning) config.reasoning = true
  if (caps.function_calling) config.tool_call = true
  if (caps.vision) config.modalities = { input: ["text", "image"], output: ["text"] }
  // the kinds the vendor lists, in OpenCode's config shape too
  const { inputs, outputs, added } = modalitiesOf(entry)
  if (inputs || outputs || added) {
    const known = inputs ?? config.modalities?.input ?? ["text"]
    const input = [...new Set([...known, ...(added ?? [])])]
    config.modalities = {
      input: caps.vision === true && !input.includes("image") ? [...input, "image"] : input,
      output: outputs ?? config.modalities?.output ?? ["text"],
    }
  }
  if (rate) config.rate = rate
  return { id, config }
}

// listedModel is the vendor's entry as the models hook gives it: the
// config's fields, and the capabilities OpenCode (and magpie's host) read
// a listed model by. The config's fields alone left the vendor's vision,
// reasoning and tool calls unread, so deepseek-v4-flash-1017, which
// models.dev doesn't know, went as a text-only model of no known
// vision (plugins#1141). What the vendor doesn't say keeps what was known
// of the model (models.dev, the static table).
function listedModel(was, m, entry) {
  const caps = entry?.capabilities ?? {}
  const had = was?.capabilities ?? { temperature: true, toolcall: true, input: { text: true }, output: { text: true } }
  const capabilities = { ...had, input: { ...(had.input ?? { text: true }) } }
  // what the model takes and makes, as the vendor lists it: Seedance's
  // output ["video"], the image models' ["image"]. Read without it, every
  // model went as one that answers in text, so magpie's video picker had
  // none of Loomy's video models (Sun QAQ on Discord)
  const { inputs, outputs, added } = modalitiesOf(entry)
  if (outputs) capabilities.output = Object.fromEntries(KINDS.map((k) => [k, outputs.includes(k)]))
  if (inputs) {
    capabilities.input = Object.fromEntries(KINDS.map((k) => [k, inputs.includes(k)]))
    capabilities.attachment = inputs.some((k) => k !== "text")
  }
  for (const k of added ?? []) {
    if (!KINDS.includes(k)) continue
    capabilities.input[k] = true
    if (k !== "text") capabilities.attachment = true
  }
  if (typeof caps.reasoning === "boolean") capabilities.reasoning = caps.reasoning
  if (typeof caps.function_calling === "boolean") capabilities.toolcall = caps.function_calling
  if (typeof caps.vision === "boolean") {
    capabilities.input.image = caps.vision
    capabilities.attachment = caps.vision
  }
  return {
    ...(was ?? {}),
    ...m.config,
    id: m.id,
    limit: { ...(was?.limit ?? {}), ...(m.config.limit ?? {}) },
    capabilities,
  }
}

// KINDS are the kinds of input and output OpenCode's capabilities name
const KINDS = ["text", "image", "audio", "video", "pdf"]

// modalitiesOf is what a /api/v1/models row says the model takes and makes,
// read as Loomy 2.0's own client reads its catalog (official-models.js
// normalizeOfficialModels): capabilities.{input,output}_modalities, else
// modalities.{input,output}, else architecture.{input,output}_modalities,
// and a row of type "image" or "video" makes that. Undefined where the row
// says nothing, so what was known of the model stays.
function modalitiesOf(entry) {
  const list = (...values) => {
    const v = values.find(Array.isArray)
    if (!v) return undefined
    return [...new Set(v.filter((k) => typeof k === "string").map((k) => k.trim().toLowerCase()).filter(Boolean))]
  }
  // Loomy 2.0's own reader (core/models/official-models.js) first; then the
  // flat row /models has answered since 2026-11, {id, type: "chat" | "image"
  // | "video", input_modalities, context_length, max_output_tokens}, where
  // the type says what the model makes, ahead of any flat output list. The
  // flat input list is known to leave image out for a model that reads
  // images (qwen-3.8-max), so it only adds kinds (added), never takes one
  // away.
  const inputs = list(entry?.capabilities?.input_modalities, entry?.modalities?.input, entry?.architecture?.input_modalities)
  const added = inputs ? undefined : list(entry?.input_modalities)
  const type = typeof entry?.type === "string" ? entry.type.trim().toLowerCase() : ""
  const outputs =
    list(entry?.capabilities?.output_modalities, entry?.modalities?.output, entry?.architecture?.output_modalities) ??
    (["image", "video"].includes(type) ? [type] : undefined) ??
    list(entry?.output_modalities)
  return { inputs, outputs, added }
}

// ── videos ─────────────────────────────────────────────────────────────────
//
// Loomy makes videos (Seedance) at the same gateway's OpenAI-shaped videos
// API, as Loomy 2.0's own video tool asks it (src/adapters/videos/
// video-service.js, src/core/tools/video-tools.js):
//   POST {base}/videos {model, prompt?, size, seconds?, generate_audio,
//     frame_images?: [{type: "image_url", image_url: {url}, frame_type:
//     "first_frame"}]}, with an Idempotency-Key, answers a task
//     {id: "video-…", status, …};
//   GET {base}/videos/{id} is the task again: queued, in_progress,
//     acceptance_unknown, then completed, failed, cancelled or expired;
//   GET {base}/videos/{id}/content is the mp4, or a redirect to it that the
//     client follows without the session.
// A body over 3 MiB is refused, sizes are 720p (1280x720, the default) and
// 1080p (1920x1080), Fast/Mini/Flash models make 720p only, seconds are 4 to
// 15 or -1 (the model's), audio is asked for unless turned off, and one
// first frame is the only image a video takes.
const VIDEO_MAX_BYTES = 3 * 1024 * 1024
const VIDEO_SIZES = { "720p": "720p", "1280x720": "1280x720", "16:9": "720p", "1080p": "1080p", "1920x1080": "1920x1080" }
const videoLimitedTo720p = (model) => /(?:^|[^a-z])(?:fast|mini|flash)(?:[^a-z]|$)/i.test(model)
const VIDEO_ID = /^video-[A-Za-z0-9_-]{1,180}$/

// loomyVideoBody is magpie's request for a video (internal/gateway/video.go
// remoteVideoBody: model, prompt, seconds and size as strings, the first
// frame a data URL in input_reference) as Loomy's videos API takes it, or
// {status, message} saying what Loomy doesn't make
function loomyVideoBody(text) {
  let req
  try {
    req = JSON.parse(text)
  } catch {
    return { status: 400, message: "a request that isn't JSON" }
  }
  if (!req || typeof req !== "object" || Array.isArray(req)) return { status: 400, message: "a request that isn't a JSON object" }
  const model = typeof req.model === "string" ? req.model.trim() : ""
  if (!model) return { status: 400, message: "视频请求缺少 model" }
  const refs = Array.isArray(req.reference_images) ? req.reference_images.length : req.reference_images ? 1 : 0
  if (req.last_frame || refs)
    return { status: 400, message: "Loomy 的视频只收一张首帧图（image / input_reference），不收尾帧和参考图" }
  const asked = req.size == null ? "" : String(req.size).trim()
  const size = asked ? VIDEO_SIZES[asked.toLowerCase()] : "720p"
  if (!size) return { status: 400, message: `Loomy 的视频只有 720p（1280x720）和 1080p（1920x1080）两种尺寸，不支持 ${asked}` }
  if (videoLimitedTo720p(model) && (size === "1080p" || size === "1920x1080"))
    return { status: 400, message: `模型 ${model} 最高支持 720p，请改用 720p，或换支持 1080p 的模型` }
  const body = { model }
  const prompt = typeof req.prompt === "string" ? req.prompt.trim() : ""
  if (prompt) body.prompt = prompt
  body.size = size
  if (req.seconds != null && req.seconds !== "") {
    const n = Number(req.seconds)
    if (!Number.isInteger(n) || (n !== -1 && (n < 4 || n > 15)))
      return { status: 400, message: `Loomy 的视频时长是 4 到 15 秒的整数，或 -1（由模型决定），不支持 ${req.seconds}` }
    body.seconds = n
  }
  body.generate_audio = typeof req.generate_audio === "boolean" ? req.generate_audio : true
  const first = req.input_reference
  const url = typeof first === "string" ? first : first?.image_url?.url ?? first?.image_url ?? first?.url
  if (first != null && first !== "") {
    if (typeof url !== "string" || !/^(data:image\/|https:\/\/)/i.test(url))
      return { status: 400, message: "首帧图要是图片的 data URL 或 https 地址" }
    body.frame_images = [{ type: "image_url", image_url: { url }, frame_type: "first_frame" }]
  }
  if (!body.prompt && !body.frame_images) return { status: 400, message: "视频需要提示词或首帧图" }
  const json = JSON.stringify(body)
  if (Buffer.byteLength(json) > VIDEO_MAX_BYTES)
    return { status: 413, message: "视频请求超过 Loomy 的 3 MiB 上限，请缩小首帧图后再试" }
  return { json }
}

// asOpenAIVideo is a Loomy task as magpie reads an OpenAI video object: a
// status of queued, in_progress, completed or failed, the error's message.
// acceptance_unknown (Loomy doesn't know yet whether the task was taken) is
// still going; cancelled and expired are ended, so failed, with why.
function asOpenAIVideo(task) {
  const out = { ...task }
  if (out.object == null) out.object = "video"
  const err = task.error && typeof task.error === "object" ? task.error : null
  const errorOf = (code, message) => ({ code: String(err?.code ?? err?.type ?? code), message: String(err?.message || message) })
  switch (task.status) {
    case "acceptance_unknown":
      out.status = "in_progress"
      break
    case "cancelled":
      out.status = "failed"
      out.error = errorOf("cancelled", "Loomy 的视频任务已取消")
      break
    case "expired":
      out.status = "failed"
      out.error = errorOf("expired", "Loomy 的视频任务已过期，视频不再保留")
      break
    case "failed":
      out.error = errorOf("failed", "Loomy 没有说明视频为什么失败")
      break
  }
  if (typeof out.seconds === "number") out.seconds = String(out.seconds)
  return out
}

// publicHttps is whether a download address Loomy redirects to is a public
// https one, which is fetched without the session, as the client does
// (video-service.js safeUrl)
function publicHttps(href) {
  let u
  try {
    u = new URL(href)
  } catch {
    return false
  }
  if (u.protocol !== "https:" || u.username || u.password) return false
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return false
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127))
  }
  if (h.includes(":")) return !(h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"))
  return true
}

// ── WeChat QR sign-in ──────────────────────────────────────────────────────
//
// Ported from magpie-providers-hub's src/loomy.mjs (itself ported from DSH's
// loomy-wechat.ts / loomy-oauth.ts). The WeChat Open Platform authorization
// page yields a QR uuid; once the phone confirms, wx_code is traded on the
// account domain for an rcode and a session (bind/skip when the WeChat
// account already has a phone bound, otherwise the user binds a phone by SMS
// first).

const wechatOpenBase = () => env("LOOMY_WECHAT_OPEN_BASE_URL", "https://open.weixin.qq.com")
const wechatLongPollBase = () => env("LOOMY_WECHAT_LONG_POLL_BASE_URL", "https://long.open.weixin.qq.com")
const wechatAppId = () => env("LOOMY_WECHAT_APP_ID", "wx18d60be432287cf8")
const wechatRedirectUri = () => env("LOOMY_WECHAT_REDIRECT_URI", "https://loomy.xunfei.cn/oauth/wechat/callback")
const WECHAT_POLL_TIMEOUT = 40_000
const WECHAT_LOGIN_TIMEOUT = 10 * 60 * 1000
const WECHAT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

function withTimeout(ms, signal) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
}

function wechatAuthUrl(state) {
  const query = new URLSearchParams({
    appid: wechatAppId(),
    scope: "snsapi_login",
    redirect_uri: wechatRedirectUri(),
    state,
    login_type: "jssdk",
    self_redirect: "default",
  })
  return `${wechatOpenBase()}/connect/qrconnect?${query.toString()}`
}

function extractWechatUuid(html) {
  const fromImg = html.match(/\/connect\/qrcode\/([A-Za-z0-9_\-=+/]+)/)
  if (fromImg && fromImg[1]) return fromImg[1]
  const fromPoll = html.match(/l\/qrconnect\?uuid=([A-Za-z0-9_\-=+/]+)/)
  return fromPoll && fromPoll[1] ? fromPoll[1] : ""
}

async function fetchWechatUuid(signal) {
  const response = await fetch(wechatAuthUrl(randomUUID()), {
    headers: { "User-Agent": WECHAT_UA },
    signal: withTimeout(REQUEST_TIMEOUT, signal),
  })
  if (!response.ok) throw new Error(`微信授权页拉取失败：HTTP ${response.status}`)
  const uuid = extractWechatUuid(await response.text())
  if (!uuid) throw new Error("微信授权页未包含二维码 uuid（页面结构可能变化）")
  return uuid
}

async function fetchWechatQrImage(uuid, signal) {
  const url = `${wechatOpenBase()}/connect/qrcode/${encodeURIComponent(uuid)}`
  const response = await fetch(url, {
    headers: { "User-Agent": WECHAT_UA, Referer: wechatAuthUrl("") },
    signal: withTimeout(REQUEST_TIMEOUT, signal),
  })
  if (!response.ok) throw new Error(`二维码图片拉取失败：HTTP ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  const type = (response.headers.get("content-type") || "image/jpeg").split(";")[0].trim()
  return `data:${type};base64,${buffer.toString("base64")}`
}

// one long poll of the WeChat Open Platform: 405 + wx_code = confirmed,
// 404 = scanned waiting for confirmation, 403 = cancelled, 402 = expired,
// 408 and anything else = keep waiting. A network hiccup is "error" (the page
// keeps polling), never fatal.
async function pollWechatOnce(uuid, lastErrcode, signal) {
  const query = `uuid=${encodeURIComponent(uuid)}`
    + (lastErrcode ? `&last=${encodeURIComponent(lastErrcode)}` : "")
    + `&_=${Date.now()}`
  let body
  try {
    const response = await fetch(`${wechatLongPollBase()}/connect/l/qrconnect?${query}`, {
      headers: { "User-Agent": WECHAT_UA, Referer: wechatAuthUrl("") },
      signal: withTimeout(WECHAT_POLL_TIMEOUT, signal),
    })
    body = await response.text()
  } catch (error) {
    if (signal?.aborted) return { status: "cancelled", code: "", errcode: "aborted" }
    return { status: "error", code: "", errcode: error instanceof Error ? error.message : "network" }
  }
  const errcode = (body.match(/wx_errcode\s*=\s*(\d+)/) ?? [])[1] ?? ""
  const code = (body.match(/wx_code\s*=\s*'([^']*)'/) ?? [])[1] ?? ""
  if (errcode === "405") {
    return code ? { status: "confirmed", code, errcode } : { status: "scanned", code: "", errcode }
  }
  if (errcode === "404") return { status: "scanned", code: "", errcode }
  if (errcode === "403") return { status: "cancelled", code: "", errcode }
  if (errcode === "402") return { status: "expired", code: "", errcode }
  return { status: "waiting", code: "", errcode }
}

async function wechatBindAuth(code) {
  const payload = await signedPost("/login/thirdAccount/bind/auth", {
    base: makeBase(),
    param: { tcode: { code }, type: "wx" },
  })
  if (codeOf(payload) !== OK) throw new Error(`微信授权失败：${messageOf(payload) || `code=${codeOf(payload)}`}`)
  const data = payload?.data ?? {}
  const rcode = typeof data.rcode === "string" ? data.rcode : ""
  if (!rcode) throw new Error("微信授权响应缺少 rcode")
  return {
    rcode,
    bind: data.bind === 1 ? 1 : 0,
    nickname: typeof data.nickname === "string" ? data.nickname : "",
  }
}

async function wechatBindSendMsg(rcode, phone) {
  const payload = await signedPost("/login/thirdAccount/bind/sendMsg", {
    base: makeBase(),
    param: { rcode, phone, ccode: "86", expire: 300 },
  })
  if (codeOf(payload) !== OK) throw new Error(`发送验证码失败：${messageOf(payload) || `code=${codeOf(payload)}`}`)
  const msgid = typeof payload?.data?.msgid === "string" ? payload.data.msgid : ""
  if (!msgid) throw new Error("绑定手机号响应缺少 msgid")
  return msgid
}

async function wechatBindCheckCode(rcode, mcode, msgid) {
  const payload = await signedPost("/login/thirdAccount/bind/checkCode", {
    base: makeBase(),
    param: { rcode, mcode, msgid, expire: 1209600 },
  })
  if (codeOf(payload) !== OK) throw new Error(`绑定登录失败：${messageOf(payload) || `code=${codeOf(payload)}`}`)
  const data = payload?.data ?? {}
  const session = typeof data.session === "string" ? data.session : ""
  if (!session) throw new Error("绑定登录响应缺少 session")
  return {
    session,
    userid: typeof data.userid === "string" ? data.userid : "",
    phone: typeof data.phone === "string" ? data.phone : "",
  }
}

async function wechatBindSkip(rcode) {
  const payload = await signedPost("/login/thirdAccount/bind/skip", {
    base: makeBase(),
    param: { rcode, expire: 1209600 },
  })
  if (codeOf(payload) !== OK) throw new Error(`微信登录失败：${messageOf(payload) || `code=${codeOf(payload)}`}`)
  const data = payload?.data ?? {}
  const session = typeof data.session === "string" ? data.session : ""
  if (!session) throw new Error("微信登录响应缺少 session")
  return { session, userid: typeof data.userid === "string" ? data.userid : "" }
}

function renderWechatLoginPage(qrDataUrl, key) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 Loomy</title>
<style>
body{font-family:system-ui,-apple-system,"Microsoft YaHei",sans-serif;background:#1a1a1a;color:#eee;
     max-width:420px;margin:40px auto;padding:24px;border-radius:12px}
h2{margin-top:0}
.hint{font-size:13px;color:#9ca3af}
.qr{width:220px;height:220px;display:block;margin:0 auto;border:1px solid #333;border-radius:8px;background:#fff}
.status{margin-top:10px;font-size:13px;min-height:20px;color:#9ca3af;text-align:center}
.bindform{display:none}
label{display:block;margin:14px 0 6px;font-size:13px;color:#aaa}
input{width:100%;padding:10px;box-sizing:border-box;border:1px solid #333;border-radius:6px;background:#0d0d0d;color:#eee}
button{margin-top:14px;width:100%;padding:11px;border:0;border-radius:6px;background:#3b82f6;color:#fff;font-size:15px;cursor:pointer}
</style></head><body>
<h2>登录 Loomy</h2>
<p class="hint">请用微信扫一扫登录。会话有效期 14 天。</p>
<img class="qr" alt="微信二维码" src="${qrDataUrl}">
<div class="status" id="status">等待扫码…</div>
<div class="bindform" id="bindform">
  <p class="hint">该微信账号未绑定手机号，绑定后完成登录：</p>
  <label for="bphone">手机号</label><input id="bphone" autocomplete="tel" placeholder="11 位中国大陆手机号">
  <button id="bsend">获取验证码</button>
  <label for="bcode">验证码</label><input id="bcode" placeholder="6 位数字">
  <button id="bgo">绑定并登录</button>
</div>
<script>
const K = ${JSON.stringify(key)};
let stopped = false;
const st = (t) => { document.getElementById('status').textContent = t };
async function poll() {
  if (stopped) return;
  try {
    const r = await fetch('/poll?k=' + encodeURIComponent(K));
    const j = await r.json();
    if (j.status === 'done') { stopped = true; st('登录成功，可以关闭此页面'); return; }
    if (j.status === 'need_phone') { st('微信未绑定手机号，请在下方绑定手机号完成登录'); document.getElementById('bindform').style.display = 'block'; return; }
    if (j.status === 'confirmed') st('已确认，正在完成登录…');
    else if (j.status === 'scanned') st('已扫码，请在手机上确认…');
    else if (j.status === 'cancelled') st('已取消，请刷新二维码重试');
    else if (j.status === 'expired') { st('二维码已过期，请重新发起登录'); stopped = true; return; }
    else if (j.status === 'error') st('网络抖动，继续等待…');
    else st('等待扫码…');
  } catch (e) {}
  setTimeout(poll, 2000);
}
poll();
document.getElementById('bsend').onclick = async () => {
  const phone = document.getElementById('bphone').value.trim();
  if (!phone) return st('请填手机号');
  st('正在发送验证码…');
  try {
    const r = await fetch('/bind/send?k=' + encodeURIComponent(K), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone }) });
    const j = await r.json();
    st(j.ok ? '验证码已发送（5 分钟内有效）' : (j.message || '发送失败'));
  } catch (e) { st('发送失败：' + e.message); }
};
document.getElementById('bgo').onclick = async () => {
  const phone = document.getElementById('bphone').value.trim();
  const code = document.getElementById('bcode').value.trim();
  if (!phone || !code) return st('请填手机号和验证码');
  st('绑定并登录中…');
  try {
    const r = await fetch('/bind/verify?k=' + encodeURIComponent(K), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, code }) });
    const j = await r.json();
    if (j.ok && j.done) { stopped = true; st('登录成功，可以关闭此页面'); }
    else st(j.message || '绑定失败');
  } catch (e) { st('绑定失败：' + e.message); }
};
</script></body></html>`
}

async function readJsonBody(req) {
  let raw = ""
  for await (const chunk of req) raw += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
  try {
    return JSON.parse(raw || "{}")
  } catch {
    return {}
  }
}

// Starts the local sign-in page and resolves with {url, result}; result is a
// promise of the login ({session, userid, phone?, nickname?}) or a rejection.
async function beginWechatLogin({ signal } = {}) {
  if (signal?.aborted) throw new Error("登录已取消")
  const key = randomUUID().replaceAll("-", "")
  const state = { uuid: "", lastErrcode: "", rcode: "", bind: 0, nickname: "", bindMsgid: "", polling: false, done: false }
  let settleResolve, settleReject
  const result = new Promise((resolve, reject) => { settleResolve = resolve; settleReject = reject })
  result.catch(() => {})
  let server
  let closed = false
  let settled = false
  let timer
  const closeServer = () => {
    if (closed || !server) return
    closed = true
    try { server.close() } catch {}
    try { server.closeIdleConnections?.() } catch {}
  }
  const settle = (ok, value) => {
    if (settled) return
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    signal?.removeEventListener?.("abort", onAbort)
    closeServer()
    ok ? settleResolve(value) : settleReject(value)
  }
  const onAbort = () => settle(false, new Error("登录已取消"))
  signal?.addEventListener?.("abort", onAbort, { once: true })

  let qrDataUrl
  try {
    state.uuid = await fetchWechatUuid(signal)
    qrDataUrl = await fetchWechatQrImage(state.uuid, signal)
  } catch (error) {
    settle(false, error)
    throw error
  }
  if (settled) throw new Error("登录已取消")

  server = createServer(async (req, res) => {
    const sendJson = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      res.end(JSON.stringify(data))
    }
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.searchParams.get("k") !== key) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
        res.end("forbidden")
        return
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/login")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        res.end(renderWechatLoginPage(qrDataUrl, key))
        return
      }
      if (req.method === "GET" && url.pathname === "/poll") {
        if (state.done) return sendJson(200, { status: "done" })
        if (state.rcode && state.bind === 0) return sendJson(200, { status: "need_phone" })
        if (state.polling) return sendJson(200, { status: "waiting" })
        state.polling = true
        try {
          const polled = await pollWechatOnce(state.uuid, state.lastErrcode, signal)
          if (polled.errcode) state.lastErrcode = polled.errcode
          if (polled.status === "confirmed" && polled.code) {
            const bound = await wechatBindAuth(polled.code)
            state.rcode = bound.rcode
            state.bind = bound.bind
            state.nickname = bound.nickname
            if (bound.bind === 1) {
              const login = await wechatBindSkip(bound.rcode)
              state.done = true
              settle(true, { ...login, nickname: state.nickname })
              return sendJson(200, { status: "done" })
            }
            return sendJson(200, { status: "need_phone" })
          }
          return sendJson(200, { status: polled.status })
        } catch (error) {
          settle(false, error)
          return sendJson(200, { status: "error", message: error instanceof Error ? error.message : String(error) })
        } finally {
          state.polling = false
        }
      }
      if (req.method === "POST" && (url.pathname === "/bind/send" || url.pathname === "/bind/verify")) {
        const body = await readJsonBody(req)
        const phone = normalizePhone(body.phone)
        if (!phone) return sendJson(200, { ok: false, message: "请填写 11 位中国大陆手机号" })
        if (url.pathname === "/bind/send") {
          if (!state.rcode) return sendJson(200, { ok: false, message: "二维码尚未确认" })
          state.bindMsgid = await wechatBindSendMsg(state.rcode, phone)
          return sendJson(200, { ok: true })
        }
        const code = String(body.code ?? "").trim()
        if (!/^\d{6}$/.test(code)) return sendJson(200, { ok: false, message: "请输入 6 位数字验证码" })
        if (!state.bindMsgid) return sendJson(200, { ok: false, message: "请先获取验证码" })
        const login = await wechatBindCheckCode(state.rcode, code, state.bindMsgid)
        state.done = true
        settle(true, { ...login, phone: login.phone || phone, nickname: state.nickname })
        return sendJson(200, { ok: true, done: true })
      }
      res.writeHead(404)
      res.end("not found")
    } catch (error) {
      sendJson(200, { ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  })

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject)
        server.unref?.()
        resolve()
      })
    })
  } catch (error) {
    settle(false, error)
    throw error
  }
  if (settled) {
    try { server.close() } catch {}
    throw new Error("登录已取消")
  }
  const port = server.address()?.port ?? 0
  timer = setTimeout(() => settle(false, new Error("Loomy 扫码登录超时（10 分钟无操作），请重新发起登录")), WECHAT_LOGIN_TIMEOUT)
  timer.unref?.()
  const url = `http://127.0.0.1:${port}/login?k=${key}`
  return { url, result }
}

// ── the plugin ─────────────────────────────────────────────────────────────

// the website session, asked beside either sign-in and kept on the account
// for the daily check-in alone (chat, draws and points use the gateway
// session). Optional: an account without it signs in and chats as before,
// and its check-in says what it lacks instead of claiming one (plugins#2489)
const WEB_SESSION_PROMPT = {
  type: "password",
  key: "webSession",
  message: "网页会话 loomy_web_session（可选，每日签到要用：loomy.xunfei.cn 网页登录后从浏览器 Cookie 复制）",
  required: false,
  validate: (v) => (!String(v ?? "").trim() || webSessionOf(v) ? undefined : "这不像 loomy_web_session 的值：只填 Cookie 里它的值"),
}
function webSessionInput(inputs) {
  const raw = String(inputs?.webSession ?? "").trim()
  if (!raw) return { session: "" }
  const session = webSessionOf(raw)
  return session ? { session } : { error: "这不像 loomy_web_session 的值：只填 Cookie 里它的值" }
}

export async function LoomyAuthPlugin({ client } = {}) {
  const methods = []

  // WeChat QR sign-in: the local page carries the QR image and the optional
  // phone-binding form; the host opens its url and calls callback() to wait
  // for the scan to complete (method "auto").
  methods.push({
    type: "oauth",
    label: "微信扫码登录（WeChat QR sign-in）",
    prompts: [WEB_SESSION_PROMPT],
    authorize: async (inputs, ctx) => {
      const web = webSessionInput(inputs)
      if (web.error) return { type: "failed", error: web.error }
      let started
      try {
        started = await beginWechatLogin({ signal: ctx?.signal })
      } catch (e) {
        return { type: "failed", error: String(e?.message ?? e) }
      }
      return {
        url: started.url,
        instructions: `在打开的页面里用微信扫码登录（微信未绑定手机号时按页面提示绑定）。完成后自动继续。也可以手动打开：${started.url}`,
        method: "auto",
        callback: async () => {
          try {
            const login = await started.result
            const now = Date.now()
            const phone = normalizePhone(login.phone)
            const userId = String(login.userid ?? "")
            const accountId = phone
              ? maskPhone(phone)
              : login.nickname
                ? `微信 · ${login.nickname}`
                : `微信 ···${userId.slice(-6) || String(login.session).slice(-6)}`
            return {
              type: "success",
              refresh: "",
              access: login.session,
              expires: now + SESSION_TTL,
              signedInAt: now,
              accountId,
              ...(userId ? { uid: userId, userId } : {}),
              source: "wechat",
              ...(web.session ? { webSession: web.session } : {}),
            }
          } catch (e) {
            return { type: "failed", error: String(e?.message ?? e) }
          }
        },
      }
    },
  })

  methods.push({
    type: "oauth",
    label: "短信验证码登录（SMS sign-in）",
    prompts: [{ type: "text", key: "phone", message: "手机号（中国大陆 11 位）", validate: (v) => (normalizePhone(v) ? undefined : "请填写 11 位中国大陆手机号") }, WEB_SESSION_PROMPT],
    authorize: async (inputs) => {
      const phone = normalizePhone(inputs?.phone)
      if (!phone) return { type: "failed", error: "请填写 11 位中国大陆手机号" }
      const web = webSessionInput(inputs)
      if (web.error) return { type: "failed", error: web.error }
      // send the code now; the code the user pastes next completes it
      let msgid
      try {
        const sent = await signedPost("/login/phone/sendMsgCode", { base: makeBase(), param: { ccode: "86", phone, expire: 300 } })
        if (codeOf(sent) !== OK) return { type: "failed", error: `验证码发送失败：${messageOf(sent) || `code=${codeOf(sent)}`}` }
        msgid = sent?.data?.msgid
        if (!msgid) return { type: "failed", error: "验证码发送成功但上游没有返回 msgid" }
      } catch (e) {
        return { type: "failed", error: String(e?.message ?? e) }
      }
      return {
        url: "",
        instructions: `验证码已发送到 ${phone.slice(0, 3)}****${phone.slice(-4)}，请输入收到的 6 位验证码。`,
        method: "code",
        callback: async (code) => {
          const mcode = String(code ?? "").trim()
          if (!/^\d{6}$/.test(mcode)) return { type: "failed", error: "请输入 6 位数字验证码" }
          try {
            const answer = await signedPost("/login/phone/checkCode", {
              base: makeBase(),
              param: { ccode: "86", phone, mcode, msgid, expire: 1209600 },
            })
            if (AUTH_CODES.has(codeOf(answer)))
              return { type: "failed", error: "登录失败：登录态已失效，请重新获取验证码" }
            if (codeOf(answer) !== OK) return { type: "failed", error: `登录失败：${messageOf(answer) || `code=${codeOf(answer)}`}` }
            const session = String(answer?.data?.session ?? "").trim()
            if (!session) return { type: "failed", error: "登录成功但上游没有返回 session" }
            const userId = String(answer?.data?.userid ?? "")
            const now = Date.now()
            return {
              type: "success",
              refresh: "",
              access: session,
              expires: now + SESSION_TTL, // the session the client asks for is 14 days
              signedInAt: now,
              accountId: `${phone.slice(0, 3)}****${phone.slice(-4)}`,
              // two phones masked alike stay two accounts (magpie's host
              // tells accounts of one name apart by uid)
              ...(userId ? { uid: userId } : {}),
              userId,
              source: "sms",
              ...(web.session ? { webSession: web.session } : {}),
            }
          } catch (e) {
            return { type: "failed", error: String(e?.message ?? e) }
          }
        },
      }
    },
  })
  methods.push({
    type: "oauth",
    label: "手动粘贴 session 或 JSON（Paste token / JSON）",
    prompts: [
      {
        type: "text",
        key: "session",
        message: "session（token 头的值，14 天有效）或单个账号 JSON（auth-session.json / dsh-connect-loomy）",
        validate: (v) => (v && v.trim() ? undefined : "必填"),
      },
      WEB_SESSION_PROMPT,
    ],
    // an oauth authorize() hands back {url, method, instructions, callback}
    // and the host finishes the sign-in by calling callback() — returning
    // the account directly leaves the host on a callback that doesn't exist
    authorize: async (inputs, ctx) => {
      const raw = String(inputs?.session ?? "").trim()
      if (!raw) return { type: "failed", error: "session 必填" }
      const web = webSessionInput(inputs)
      if (web.error) return { type: "failed", error: web.error }
      let parsed = null
      if (raw.startsWith("{") || raw.startsWith("[")) {
        const got = parseLoomyImportText(raw)
        if (got.error) return { type: "failed", error: got.error }
        if (got.entries.length > 1) {
          return {
            type: "failed",
            error: `这段 JSON 包含 ${got.entries.length} 个账号，请使用「从文件导入账号…」一次批量导入`,
          }
        }
        parsed = got.entries[0]
      }
      const session = parsed ? parsed.session : raw
      const was = ctx?.account
      const keepWeb = !web.session && !parsed?.webSession && was?.webSession && sameAccount(was, { access: session, userId: parsed?.userId }) ? was.webSession : ""
      const webSession = web.session || parsed?.webSession || keepWeb
      return {
        url: "",
        instructions: parsed ? `已解析账号 JSON（${parsed.accountId}），确认即完成登录。` : "已取到粘贴的 session，确认即完成登录。",
        method: "auto",
        // each pasted session its own name: magpie's host keeps one account
        // per name, so one name for every paste put a second pasted account
        // over the first, and signing one in again dropped another; auth.same
        // matches an existing account by userId or identical session token
        callback: async () => ({
          type: "success",
          refresh: "",
          access: session,
          expires: parsed?.expires || 0,
          ...(parsed?.signedInAt ? { signedInAt: parsed.signedInAt } : {}),
          accountId: parsed ? parsed.accountId : pastedName(session),
          ...(parsed?.userId ? { uid: parsed.userId, userId: parsed.userId } : {}),
          source: parsed ? "json" : "manual",
          ...(webSession ? { webSession } : {}),
        }),
      }
    },
  })

  // the web session alone, for an account signed in already (#2764): its
  // web session goes stale on its own while the gateway session chat runs
  // on still works, and the only way in was a whole new sign-in by SMS.
  // magpie hands a sign-in again its account's saved sign-in (ctx.account,
  // magpie's own field); this keeps every field of it and puts the new web
  // session in, so the account stays the same one
  methods.push({
    type: "oauth",
    label: "只更新网页会话（Web session only）",
    prompts: [{ ...WEB_SESSION_PROMPT, message: "网页会话 loomy_web_session（loomy.xunfei.cn 网页登录后从浏览器 Cookie 复制）", required: true, validate: (v) => (webSessionOf(v) ? undefined : "这不像 loomy_web_session 的值：只填 Cookie 里它的值") }],
    authorize: async (inputs, ctx) => {
      const web = webSessionInput(inputs)
      if (web.error || !web.session) return { type: "failed", error: web.error || "请填写网页会话 loomy_web_session" }
      const was = ctx?.account
      if (was?.type !== "oauth" || !was.access)
        return { type: "failed", error: "这个方式只给已登录的 Loomy 账号换网页会话：请在 magpie 这个账号那一行的 ⋯ › 重新登录 里选它（magpie 太旧没有这一项时先更新 magpie）；新账号请用短信或粘贴 session 登录" }
      const { type: _type, ...kept } = was
      return {
        url: "",
        instructions: "已取到新的网页会话，确认即保存到这个账号。",
        method: "auto",
        callback: async () => ({ ...kept, type: "success", webSession: web.session }),
      }
    },
  })

  return {
    auth: {
      provider: ID,
      // Loomy has no renewal: its own client (0.9.39), web app and every
      // port of it (agent2api, magpie-providers-hub) only sign in again. A
      // session is asked for 14 days, and its end is refreshed only by
      // signing in again (SMS or paste)
      async loader(getAuth) {
        const a = await getAuth()
        if (a?.type !== "oauth") return {}
        // draw sends magpie's images request to the same gateway's
        // /images/generations with the session, as #609's reporter measured:
        // 200 {"created":…,"data":[{"url":…}],"points_consumed":110}. The
        // answer is plain JSON, so it is asked for as JSON, not as a stream;
        // the body goes as magpie wrote it (the chat path's rewrites are
        // about messages, which a draw has none of)
        const draw = async (body, signal) => {
          const now = (await getAuth()) ?? a
          const session = now?.access ?? a.access
          if (!session) return errorResponse(401, "Loomy 登录态缺失，请重新登录")
          let res
          try {
            res = await fetch(`${modelBase()}/images/generations`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json;charset=utf-8",
                Accept: "application/json",
                token: session,
                Authorization: `Bearer ${session}`,
                ...clientHeaders(now, { kernel: false, purpose: "image_generate" }),
              },
              body,
              signal,
            })
          } catch (e) {
            return errorResponse(502, e?.message ?? String(e))
          }
          if (res.status === 401 || res.status === 403) return deniedStatus(res, now)
          if (!res.ok) {
            const raw = await res.text().catch(() => "")
            return errorResponse(res.status, `Loomy 上游返回 ${res.status}: ${raw.slice(0, 4096) || "无错误说明"}`)
          }
          return businessRefusal(res, now)
        }
        // videos at the same gateway, as Loomy 2.0's video tool asks for
        // them (see loomyVideoBody): the session in token and Authorization
        // as on every path here, the client's name, and on a start a fresh
        // Idempotency-Key and a TurnId. A start that failed after it was sent
        // isn't sent again: magpie tries the next account or member only on
        // an answer, and Loomy may have taken it
        const video = async (method, path, body, signal) => {
          const now = (await getAuth()) ?? a
          const session = now?.access ?? a.access
          if (!session) return errorResponse(401, "Loomy 登录态缺失，请重新登录")
          const headers = {
            Accept: "application/json",
            token: session,
            Authorization: `Bearer ${session}`,
            "X-Loomy-Client": `loomy-desktop/${CLIENT_VERSION}`,
          }
          if (method === "POST")
            Object.assign(headers, { "Content-Type": "application/json;charset=utf-8", "Idempotency-Key": randomUUID(), TurnId: randomUUID() })
          let res
          try {
            res = await fetch(`${modelBase()}${path}`, { method, headers, body, signal, redirect: "manual" })
          } catch (e) {
            return errorResponse(502, e?.message ?? String(e))
          }
          return { res, now }
        }
        const videoTask = async (method, path, body, signal, wantId) => {
          const got = await video(method, path, body, signal)
          if (got instanceof Response) return got
          const { res, now } = got
          if (res.status === 401 || res.status === 403) return deniedStatus(res, now)
          if (!res.ok) {
            const raw = await res.text().catch(() => "")
            return errorResponse(res.status, `Loomy 视频服务返回 ${res.status}: ${raw.slice(0, 4096) || "无错误说明"}`)
          }
          const checked = await businessRefusal(res, now)
          if (checked.status !== 200) return checked
          let task
          try {
            task = JSON.parse(await checked.text())
          } catch {
            return errorResponse(502, "Loomy 视频服务的回答不是 JSON")
          }
          if (!task || typeof task.id !== "string" || !VIDEO_ID.test(task.id) || (wantId && task.id !== wantId))
            return errorResponse(502, "Loomy 视频服务回答的不是视频任务")
          return new Response(JSON.stringify(asOpenAIVideo(task)), { status: 200, headers: { "content-type": "application/json" } })
        }
        const videoContent = async (id, signal) => {
          const got = await video("GET", `/videos/${encodeURIComponent(id)}/content`, undefined, signal)
          if (got instanceof Response) return got
          const { res, now } = got
          let download = res
          if ([301, 302, 303, 307, 308].includes(res.status)) {
            const at = res.headers.get("location")
            let target
            try {
              target = new URL(at ?? "", `${modelBase()}/`).href
            } catch {}
            // fetched without the session, never sent anywhere but a public
            // https address or the gateway itself
            if (!target || (!publicHttps(target) && new URL(target).origin !== new URL(modelBase()).origin))
              return errorResponse(502, `Loomy 视频服务给的下载地址不可用：${String(at ?? "").slice(0, 200) || "空"}`)
            try {
              download = await fetch(target, { signal, redirect: "error" })
            } catch (e) {
              return errorResponse(502, `视频下载失败：${e?.message ?? e}`)
            }
            if (!download.ok) return errorResponse(502, `视频下载失败：HTTP ${download.status}`)
          } else {
            if (res.status === 401 || res.status === 403) return deniedStatus(res, now)
            if (!res.ok) {
              const raw = await res.text().catch(() => "")
              return errorResponse(res.status, `Loomy 视频服务返回 ${res.status}: ${raw.slice(0, 4096) || "无错误说明"}`)
            }
            // JSON where the video should be: a sign-in refusal (100002) or
            // a task not made yet, never the video
            if (/json/i.test(res.headers.get("content-type") ?? "")) {
              const checked = await businessRefusal(res, now)
              if (checked.status !== 200) return checked
              const raw = await checked.text().catch(() => "")
              return errorResponse(502, `Loomy 没有给出视频文件：${raw.slice(0, 600) || "空"}`)
            }
          }
          const headers = { "content-type": download.headers.get("content-type")?.startsWith("video/") ? download.headers.get("content-type") : "video/mp4" }
          const length = download.headers.get("content-length")
          if (length) headers["content-length"] = length
          return new Response(download.body, { status: 200, headers })
        }
        return {
          baseURL: modelBase(),
          apiKey: "loomy",
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            const pathname = new URL(url).pathname
            if (/\/images\/generations$/.test(pathname)) return draw(await bodyText(input, init), init.signal)
            const method = String(init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
            if (/\/videos$/.test(pathname) && method === "POST") {
              const made = loomyVideoBody(await bodyText(input, init))
              if (!made.json) return errorResponse(made.status, made.message)
              return videoTask("POST", "/videos", made.json, init.signal)
            }
            const asked = /\/videos\/([^/]+)(\/content)?$/.exec(pathname)
            if (asked && method === "GET") {
              const id = decodeURIComponent(asked[1])
              if (!VIDEO_ID.test(id)) return errorResponse(404, `不是 Loomy 的视频任务：${id.slice(0, 200)}`)
              if (asked[2]) return videoContent(id, init.signal)
              return videoTask("GET", `/videos/${encodeURIComponent(id)}`, undefined, init.signal, id)
            }
            // /images/edits is not served: magpie sends an edit to a plugin
            // as multipart (internal/gateway/draw.go drawImages), and no one
            // has measured what Loomy's gateway takes for one (#609)
            if (!/\/chat\/completions$/.test(pathname))
              return errorResponse(404, "only chat completions, image generations and videos are served")
            let chat
            try {
              chat = JSON.parse(await bodyText(input, init))
            } catch {
              return errorResponse(400, "a request that isn't JSON")
            }
            const now = (await getAuth()) ?? a
            const session = now?.access ?? a.access
            if (!session) return errorResponse(401, "Loomy 登录态缺失，请重新登录")

            // the body as Loomy's own client writes it: reasoning folded to
            // its three levels, and deepseek's images as base64 markers
            try {
              foldReasoning(chat)
              if (prefersTagFormat(chat.model)) rewriteImagesToTags(chat)
            } catch {}
            // the body as it goes on the wire: everything the gateway counts
            // (messages, system, tools, tool calls) and the JSON around it
            const body = JSON.stringify(chat)
            const sent = Buffer.byteLength(body, "utf8")
            let res
            try {
              res = await fetch(`${modelBase()}/chat/completions`, {
                method: "POST",
                headers: {
                  // charset=utf-8 is load-bearing: without it the upstream
                  // reads the body as GBK and CJK text arrives corrupted
                  "Content-Type": "application/json;charset=utf-8",
                  Accept: "text/event-stream",
                  token: session,
                  Authorization: `Bearer ${session}`,
                  ...clientHeaders(now),
                  ...chatHeaders(now, headersOf(input, init)),
                },
                body,
                signal: init.signal,
              })
            } catch (e) {
              return errorResponse(502, e?.message ?? String(e))
            }
            if (res.status === 401 || res.status === 403) return deniedStatus(res, now)
            if (!res.ok) {
              const raw = await res.text().catch(() => "")
              const refusal = retryableRefusal(res.status, raw)
              if (refusal) return refusal
              const capped = bodyCapRefusal(res.status, raw, sent)
              if (capped) return capped
              return errorResponse(res.status, `Loomy 上游返回 ${res.status}: ${raw.slice(0, 4096) || "无错误说明"}`)
            }
            // the answer streams through as it came (OpenAI-shaped); a 200
            // that is a refusal in the vendor's envelope is said as one
            return businessRefusal(res, now)
          },
        }
      },
      async usage(getAuth) {
        let a
        try {
          a = await getAuth()
          if (a?.type !== "oauth") return { error: "not signed in", signIn: "kept" }
          const payload = await tokenRequest("GET", "/api/v2/points/records?pageNo=1&pageSize=1&direction=debit&granularity=chat", a.access)
          const code = codeOf(payload)
          if (AUTH_CODES.has(code)) return { error: lapsedText(a, messageOf(payload) || `code=${code}`), signIn: "expired" }
          if (code !== OK) return { error: `积分查询失败：${messageOf(payload) || `code=${code}`}`, signIn: "kept" }
          const data = payload?.data?.data ?? payload?.data ?? {}
          const daily = toNum(data.dailyBalance)
          const permanent = toNum(data.balance)
          // this endpoint is a records list, so a reply without the balance
          // fields is a realistic case — "unknown" must not read as a
          // confident zero
          const pairPresent = toNum(data.dailyLimitPoints) != null && toNum(data.dailyRemainingPoints) != null
          if (daily == null && permanent == null && !pairPresent)
            return { error: `积分响应没有返回余额字段（${JSON.stringify(data).slice(0, 120)}）`, signIn: "kept" }
          // the daily wallet from the vendor's own numbers: spent is
          // dailyLimitPoints - dailyRemainingPoints. When the pair is absent
          // the wallet is an amount with no limit — a made-up limit would
          // always read as full
          const dailyLimit = toNum(data.dailyLimitPoints)
          const dailyRemaining = toNum(data.dailyRemainingPoints)

          // the daily wallet shows from whichever numbers came back: the
          // limit/remaining pair alone is enough (remaining IS its number);
          // with only dailyBalance it is an amount without a limit; with
          // neither, no daily wallet at all — a missing one is not 0
          // In magpie's window, `used` is the share spent (0–100) and
          // `amount` the credits spent of `limit` (plugins#889): sent as a
          // count and as what was left, a percentage cap read 800 spent as
          // 800% and an amount cap compared the credits left with the cap
          const dailySpent = dailyLimit != null && dailyRemaining != null ? Math.min(dailyLimit, Math.max(0, dailyLimit - dailyRemaining)) : null
          const dailyWallet =
            dailyLimit != null && dailyRemaining != null
              ? { name: "每日赠送积分", used: dailyLimit > 0 ? (100 * dailySpent) / dailyLimit : 0, amount: dailySpent, limit: dailyLimit, unit: "credits", resetsAt: beijingMidnight(), span: 86400 }
              : daily != null
                ? { name: "每日赠送积分", used: 0, display: `${daily} credits` }
                : null
          // the permanent wallet comes back as a balance alone, with no
          // total and nothing spent, so on its own there is no share or
          // spent amount a cap could read
          const permanentWallet = permanent != null ? { name: "永久积分", used: 0, display: `${permanent} credits` } : null
          const windows = [...(dailyWallet ? [dailyWallet] : []), ...(permanentWallet ? [permanentWallet] : [])]
          // A request draws the daily credits first and the permanent ones
          // after, so the account stops only when both are gone (gocccy0 on
          // X): the daily wallet as the window that stops it held an account
          // with permanent credits left, and the permanent one as text alone
          // left routing nothing to read. So routing reads one window, the two
          // added up (totalOf), and the two wallets are shown beside it, set
          // aside, as WorkBuddy's plan and extra credits are.
          const total = totalOf(dailyWallet, dailyLimit != null && dailyRemaining != null ? dailyRemaining : daily, permanent)
          if (total) {
            for (const w of windows) w.aside = true
            windows.unshift(total)
          }
          // no `signIn` on a clean read: that absence is how magpie takes an
          // expired mark back off the account (Loomy has no renewal, so a
          // "kept" here would leave a transient 401's lapse on forever)
          return { plan: NAME, user: a.name || a.accountId, windows }
        } catch (e) {
          if (e?.signIn === "expired") return { error: lapsedText(a, e.message), signIn: "expired" }
          return { error: String(e?.message ?? e), signIn: "kept" }
        }
      },
      // the daily check-in (plugins#2489, AyzRuoshui): the website's
      // POST /api/workspace/points/daily-check-in with the loomy_web_session
      // cookie and {"businessDate":"YYYY-MM-DD"} in Beijing's day is what
      // credits the day's grant. The gateway's /api/v1/points/first-login
      // this pressed before answers success on every call and credits
      // nothing, so its success was shown as 「已签到」 while the day's
      // credits never came; it is no longer sent. Without the cookie nothing
      // is sent and the check-in fails saying so.
      //
      // The reply names the day's state, not what this call did: a repeat
      // answers the same {"status":"claimed","amount":5000,...} and moves no
      // balance. So a confirmed day is "done" (in for today), never
      // "claimed" with a credit this call can't be shown to have given
      async checkin(getAuth) {
        const a = await getAuth()
        if (a?.type !== "oauth" || !a.access) throw new SignedOut("Loomy：未登录")
        const cookie = webSessionOf(a.webSession)
        if (!cookie) return { outcome: "failed", message: NO_WEB_SESSION }
        const date = businessDate()
        let res
        try {
          res = await fetch(`${webBase()}/api/workspace/points/daily-check-in`, {
            method: "POST",
            headers: { Cookie: `loomy_web_session=${cookie}`, "Content-Type": "application/json" },
            body: JSON.stringify({ businessDate: date }),
            // a login page's redirect is an answer, not the check-in
            redirect: "manual",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT),
          })
        } catch (e) {
          return { outcome: "failed", message: `每日签到请求失败：${e?.message ?? e}` }
        }
        const text = await res.text().catch(() => "")
        let payload = null
        try {
          payload = JSON.parse(text)
        } catch {}
        const said = webSaid(payload, text)
        // the website's cookie ending says nothing of the gateway session
        // chat runs on, so it leaves the sign-in as it is
        if (res.status === 401 || (res.status >= 300 && res.status < 400))
          return {
            outcome: "failed",
            message: `未签到：Loomy 网页签到返回 HTTP ${res.status}，网页会话 loomy_web_session 多半已失效，请在网页重新登录后复制新的值，${WEB_ONLY_WAY}${said ? `（${said}）` : ""}`,
          }
        if (!res.ok) return { outcome: "failed", message: `未签到：Loomy 网页签到返回 HTTP ${res.status}${said ? `：${said}` : ""}` }
        const day = payload?.data?.dailyCheckIn
        if (payload?.success !== true || day?.status !== "claimed" || day?.businessDate !== date)
          return { outcome: "failed", message: `未确认今日（${date}）签到：Loomy 回答 ${text.replace(/\s+/g, " ").trim().slice(0, 200) || "空"}` }
        const amount = toNum(day.amount)
        return {
          outcome: "done",
          message: `今日（${date}）签到已确认${amount != null ? `：每日赠送 ${amount} 积分` : ""}`,
          ...(typeof day.resetsAt === "string" && day.resetsAt ? { until: day.resetsAt } : {}),
        }
      },
      same: sameAccount,
      importFrom: IMPORT_FROM.en,
      importFroms: IMPORT_FROM.froms,
      async import(texts, { signal } = {}) {
        const files = Array.isArray(texts) ? texts : [texts]
        const results = []
        const seenSessions = new Set()
        for (const text of files) {
          const parsed = parseLoomyImportText(text)
          if (parsed.error) {
            results.push({ type: "failed", error: parsed.error })
            continue
          }
          for (const entry of parsed.entries) {
            if (seenSessions.has(entry.session)) continue
            seenSessions.add(entry.session)
            try {
              const payload = await tokenRequest("GET", "/api/v1/models", entry.session, undefined, signal)
              const code = codeOf(payload)
              if (AUTH_CODES.has(code)) {
                results.push({ type: "failed", accountId: entry.accountId, error: `Loomy 登录态已失效（${messageOf(payload) || `code=${code}`}）` })
                continue
              }
              if (code && code !== OK) {
                results.push({ type: "failed", accountId: entry.accountId, error: `Loomy 校验失败（${messageOf(payload) || `code=${code}`}）` })
                continue
              }
            } catch (e) {
              if (signal?.aborted) throw e
              results.push({ type: "failed", accountId: entry.accountId, error: String(e?.message ?? e) })
              continue
            }
            results.push({
              type: "success",
              refresh: "",
              access: entry.session,
              expires: entry.expires,
              ...(entry.signedInAt ? { signedInAt: entry.signedInAt } : {}),
              accountId: entry.accountId,
              ...(entry.userId ? { uid: entry.userId, userId: entry.userId } : {}),
              source: "import",
              ...(entry.webSession ? { webSession: entry.webSession } : {}),
            })
          }
        }
        return results
      },
      methods,
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      // the static table (captured from the live endpoint) keeps the picker
      // usable before the first sign-in; once signed in the models hook
      // lists /api/v1/models and drops the static ids it doesn't name
      config.provider[ID] = {
        name: NAME,
        npm: "@ai-sdk/openai-compatible",
        api: modelBase(),
        ...was,
        models: { ...STATIC_MODELS, ...(was.models ?? {}) },
      }
    },
    provider: {
      id: ID,
      async models(p, { auth } = {}) {
        if (auth?.type !== "oauth" || !auth.access) return p.models
        try {
          const payload = await tokenRequest("GET", "/api/v1/models", auth.access)
          // a refusal in a 200 lists nothing: what was given (the static
          // table at first) isn't the account's list, so magpie keeps the
          // one it had and the models picked from it
          if (codeOf(payload) && codeOf(payload) !== OK) return fellBack(p.models)
          const entries = Array.isArray(payload?.data) ? payload.data : []
          const listed = new Set()
          for (const entry of entries) {
            const m = catalogModel(entry)
            if (!m) continue
            p.models[m.id] = listedModel(p.models[m.id], m, entry)
            listed.add(m.id)
          }
          // an empty list says nothing about the account: what was given stays
          if (!listed.size) return fellBack(p.models)
          // the static table is the catalog of 2026-10, there for before a
          // sign-in. Loomy answers an id it no longer lists with Spark
          // (spark-x2.6-low), with a 200, so a static id the account's list
          // doesn't name would go out as a model it isn't (plugins#2273).
          // auto is Loomy's own router, never a listed model, and stays
          for (const id of Object.keys(STATIC_MODELS)) if (id !== "auto" && !listed.has(id)) delete p.models[id]
          return p.models
        } catch {
          return fellBack(p.models)
        }
      },
    },
  }
}

// fellBack marks a list that isn't the account's own (magpie's plugin
// host reads Symbol.for("magpie.fellBack"))
function fellBack(models) {
  return Object.defineProperty(models, Symbol.for("magpie.fellBack"), { value: true, configurable: true })
}

// for tests
export const _internal = {
  retryableRefusal,
  bodyCapRefusal,
  vendorSaid,
  BODY_CAP,
  businessRefusal,
  ID,
  NAME,
  STATIC_MODELS,
  signHeaders,
  escapedPath,
  contentMD5,
  foldReasoning,
  prefersTagFormat,
  rewriteImagesToTags,
  splitRateSuffix,
  catalogModel,
  normalizePhone,
  makeBase,
  toNum,
  beijingMidnight,
  businessDate,
  webSessionOf,
  totalOf,
  deviceId,
  clientHeaders,
  chatHeaders,
  installDevice,
  resetInstallDevice: () => (install = { at: -Infinity, id: null }),
  modalitiesOf,
  listedModel,
  loomyVideoBody,
  asOpenAIVideo,
  publicHttps,
  tokenRequest,
  parseLoomyImportText,
  sameAccount,
}
