/**
 * DevEco Code's built-in models (Huawei's OpenCode fork) for OpenCode and
 * magpie, signed in with a HUAWEI ID the way DevEco Code signs in.
 *
 * Every endpoint, header and field here is read from DevEco Code's own MIT
 * source (gitcode.com/openharmony-sig/deveco-code, packages/opencode,
 * src/plugin/deveco and huawei-endpoints.json at 0.2.6), and a chat call's
 * headers from its 0.3.1-stable release (src/session/llm/request.ts):
 *
 *   sign-in   a loopback server on 127.0.0.1 (10101, then 34567-34570), the
 *             browser at {studio}/console/DevEcoIDE/apply, a callback with a
 *             tempToken traded at authrouter/auth/api/temptoken/check for a
 *             JWT, and the JWT checked at authrouter/auth/api/jwToken/check
 *             for a 30-minute access token. The JWT is the lasting
 *             credential: a renewal is the same check with `refresh: true`,
 *             and it keeps the JWT.
 *   models    GET {studio}/codeGenie/modelConfig, the account's own list.
 *   chat      OpenAI chat completions at {studio}/sse/codeGenie/maas/v2, a
 *             non-streamed call at /no-stream/chat/completions, and
 *             exitSessionQueue after each call.
 *   usage     POST {studio}/codeGenie/credit/query, and the hourly, weekly
 *             and monthly windows of /sse/codeGenie/queryUsageQuota where
 *             credits aren't on.
 *
 * What DevEco Code asks of an account is asked here too: a mainland China
 * account (nationalCode CN, siteId 1), HUAWEI real-name verification, its
 * product agreements accepted in DevEco Code, and no use from a European
 * time zone.
 */

import { createServer } from "node:http"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const PROVIDER = "deveco"
const NPM = "@ai-sdk/openai-compatible"
// The DevEco Code release these requests are read from (npm @deveco/deveco-code).
const CLIENT_VERSION = "0.3.1-stable"
const APP_ID = "1008"
const ACCESS_MS = 30 * 60 * 1000
const REFRESH_LEAD_MS = 5 * 60 * 1000
const LOGIN_WAIT_MS = 10 * 60 * 1000
const MODELS_TTL_MS = 10 * 60 * 1000
const PRODUCT_AGREEMENT_VERSION = "1"
// DevEco Code's own sign-in ports, in its order: the vendor's login page
// sends the browser back to one of these.
const PORTS = [10101, 34567, 34568, 34569, 34570]
// The auth calls go out as DevEco Code's auth client sends them.
const AUTH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "zh-CN",
}

export const ENDPOINTS = { studio: "https://cn.devecostudio.huawei.com" }
const maasBase = () => `${ENDPOINTS.studio}/sse/codeGenie/maas/v2`

const MAINLAND_ONLY = "DevEco Code's models are only available in mainland China, and DevEco Code doesn't serve them from a European time zone."
const CHINA_ACCOUNT_ONLY = "DevEco Code only serves mainland China HUAWEI IDs."
const REAL_NAME = "Complete HUAWEI real-name verification for this HUAWEI ID, then sign in again."
const AGREEMENTS = "DevEco Code has no record on this computer that you accepted its product agreements, and signing in to it writes none. Run `deveco auth consent --accept` (or accept them in DevEco Studio's DevEco Code), then sign in here again."

// region-policy.ts: DevEco Code refuses its models from these time zones.
const EUROPEAN_TIMEZONES = new Set([
  "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Faroe", "Atlantic/Faeroe", "Atlantic/Madeira", "Atlantic/Reykjavik",
  "Arctic/Longyearbyen", "Atlantic/Jan_Mayen", "Africa/Ceuta", "Asia/Nicosia", "Asia/Famagusta", "America/Cayenne",
  "America/Guadeloupe", "America/Marigot", "America/Martinique", "America/Miquelon", "America/St_Barthelemy",
  "Indian/Kerguelen", "Indian/Mayotte", "Indian/Reunion", "Pacific/Gambier", "Pacific/Marquesas", "Pacific/Noumea",
  "Pacific/Tahiti", "Pacific/Wallis", "Antarctica/DumontDUrville", "America/Danmarkshavn", "America/Nuuk",
  "America/Godthab", "America/Scoresbysund", "America/Thule", "America/Aruba", "America/Curacao", "America/Kralendijk",
  "America/Lower_Princes", "America/Anguilla", "America/Cayman", "America/Grand_Turk", "America/Montserrat",
  "America/Tortola", "Atlantic/Bermuda", "Atlantic/South_Georgia", "Atlantic/Stanley", "Atlantic/St_Helena",
  "Indian/Chagos", "Pacific/Pitcairn", "Antarctica/Rothera", "Antarctica/Troll", "Asia/Yerevan", "Asia/Baku",
  "Asia/Tbilisi", "Asia/Almaty", "Asia/Aqtau", "Asia/Aqtobe", "Asia/Atyrau", "Asia/Oral", "Asia/Qostanay",
  "Asia/Qyzylorda", "Asia/Anadyr", "Asia/Barnaul", "Asia/Chita", "Asia/Irkutsk", "Asia/Kamchatka", "Asia/Khandyga",
  "Asia/Krasnoyarsk", "Asia/Magadan", "Asia/Novokuznetsk", "Asia/Novosibirsk", "Asia/Omsk", "Asia/Sakhalin",
  "Asia/Srednekolymsk", "Asia/Tomsk", "Asia/Ust-Nera", "Asia/Vladivostok", "Asia/Yakutsk", "Asia/Yekaterinburg",
  "CET", "EET", "WET", "MET", "GB", "GB-Eire", "Eire", "Iceland", "Poland", "Portugal", "Turkey", "Asia/Istanbul", "W-SU",
])

export function europeanTimezone(tz) {
  return typeof tz === "string" && (tz.startsWith("Europe/") || EUROPEAN_TIMEZONES.has(tz))
}

function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

const hex = () => randomUUID().replace(/-/g, "")

// DevEco Code's own ids (packages/core/src/id/id.ts): a prefix, "_", 12 hex
// digits and 14 base62 characters, 30 characters in all. Huawei turns away
// a Session-Id or X-DevEco-Task over 32 characters.
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const ID_SHAPE = { ses: /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/, msg: /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/ }
const base62 = (bytes) => Array.from(bytes, (b) => B62[b % 62]).join("")

// idFrom gives the id of that shape a seed always maps to, so one caller's
// session or turn keeps one id, and two seeds don't share one.
export function idFrom(prefix, seed) {
  const d = createHash("sha256").update(String(seed)).digest()
  return `${prefix}_${d.subarray(0, 6).toString("hex")}${base62(d.subarray(6, 20))}`
}

// freshId is a new id, ascending as DevEco Code's are: the time in ms times
// 0x1000 plus a counter, then random base62.
let lastMs = 0
let counter = 0
export function freshId(prefix, ms = Date.now()) {
  if (ms !== lastMs) {
    lastMs = ms
    counter = 0
  }
  counter++
  const n = (BigInt(ms) * 0x1000n + BigInt(counter)) & 0xffffffffffffn
  return `${prefix}_${n.toString(16).padStart(12, "0")}${base62(randomBytes(14))}`
}

// openingOf names a conversation that names no session: its messages up to
// and with the first user message, and the account. Every step of one agent
// turn sends that same opening, so they keep one Session-Id, and another
// conversation gets another. A new ses_ id on every call opened a new session
// at Huawei for each tool step, which trips UserSessionLimitExceeded
// (plugins#2784).
export function openingOf(messages, account) {
  if (!Array.isArray(messages)) return ""
  const first = messages.findIndex((m) => m?.role === "user")
  if (first < 0) return ""
  return `opening\n${account ?? ""}\n${JSON.stringify(messages.slice(0, first + 1).map((m) => [m?.role, m?.content ?? ""]))}`
}

// sessionOf is the ses_ id a caller's session goes to Huawei as: one of
// DevEco Code's own as it came, any other (OpenCode's x-session-affinity,
// magpie's X-Magpie-Session, DSH's session-<uuid>) the id it maps to, and
// none a new one for this call.
export function sessionOf(caller) {
  const id = String(caller ?? "").trim()
  if (!id) return freshId("ses")
  return ID_SHAPE.ses.test(id) ? id : idFrom("ses", id)
}

// taskOf is X-DevEco-Task, DevEco Code's id of the user message a call
// answers: the same for every step of one turn (its tool calls), new with
// the next user message.
export function taskOf(session, messages) {
  if (!Array.isArray(messages)) return freshId("msg")
  const users = messages.filter((m) => m?.role === "user")
  if (!users.length) return freshId("msg")
  return idFrom("msg", `${session}\n${users.length}\n${JSON.stringify(users.at(-1)?.content ?? "")}`)
}

const expired = (message) => Object.assign(new Error(message), { signIn: "expired" })

// jwtFromInput accepts either a bare JWT or a JSON object (e.g. a pasted
// JWT.json) and returns the token string. A JSON-looking input that yields no
// string token returns "" (a JWT never starts with "{"), so a malformed blob
// is refused before any request is sent. Used by the paste-a-JWT sign-in method.
function jwtFromInput(raw) {
  const t = String(raw ?? "").trim()
  if (!t) return ""
  if (t.startsWith("{")) {
    try {
      const p = JSON.parse(t)
      const c = [p?.jwtToken, p?.jwt, p?.refresh].find((v) => typeof v === "string")
      return (c ?? "").trim()
    } catch {
      return ""
    }
  }
  return t
}

export function decodeJwt(token) {
  const part = String(token ?? "").split(".")[1]
  if (!part) return {}
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) ?? {}
  } catch {
    return {}
  }
}

// --- sign-in -----------------------------------------------------------------

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve(server)
    })
  })
}

// listenLoopback takes the first of DevEco Code's ports that is free.
export async function listenLoopback(ports = PORTS) {
  let last
  for (const port of ports) {
    try {
      return await listenOn(port)
    } catch (e) {
      last = e
    }
  }
  throw new Error(`Ports ${ports.join(", ")} are all in use (DevEco Code signing in at the same time?): ${last?.message ?? last}`)
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => resolve(body))
    req.on("error", () => resolve(body))
  })
}

// waitForCallback resolves with the tempToken the login page sends back, by
// GET or a form POST to /callback, as local-auth-server.ts takes it: the
// `code` must be this sign-in's state, `quit` is a cancel, and siteId 1 is
// the China site, the only one DevEco Code serves.
export function waitForCallback(server, { state, timeoutMs = LOGIN_WAIT_MS, signal } = {}) {
  const success = `${ENDPOINTS.studio}/console/DevEcoCode/loginSuccess`
  const failed = `${ENDPOINTS.studio}/console/DevEcoCode/loginFailed`
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      fn(value)
    }
    const onAbort = () => finish(reject, new Error("Sign-in cancelled"))
    if (signal?.aborted) return onAbort()
    signal?.addEventListener?.("abort", onAbort, { once: true })
    const timer = setTimeout(() => finish(reject, new Error(`No sign-in came back within ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs)
    server.on("request", async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname !== "/callback") {
        res.writeHead(404)
        return res.end("Not Found")
      }
      const body = req.method === "POST" ? await readBody(req) : ""
      const params = body.trim() ? new URLSearchParams(body) : url.searchParams
      const go = (to) => {
        res.writeHead(302, { Location: to })
        res.end()
      }
      // Another page's request: not this sign-in's, so it ends nothing.
      if (params.get("code") !== state) {
        res.writeHead(400)
        return res.end("Bad Request")
      }
      const quit = params.get("quit")
      if (quit === "true" || quit === "access_denied") {
        go(failed)
        return finish(reject, new Error("Sign-in cancelled in the browser"))
      }
      const tempToken = params.get("tempToken")
      const siteId = params.get("siteId")
      if (!tempToken || !siteId) {
        go(failed)
        return finish(reject, new Error("The login page sent back no tempToken"))
      }
      if (siteId !== "1") {
        go(failed)
        return finish(reject, new Error(CHINA_ACCOUNT_ONLY))
      }
      go(success)
      finish(resolve, tempToken)
    })
  })
}

async function authGet(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, { headers: { ...AUTH_HEADERS, ...headers }, redirect: "manual", signal: AbortSignal.timeout(30_000) })
  return { status: res.status, text: await res.text() }
}

// jwtFor trades the callback's tempToken for the JWT (a bare text body).
export async function jwtFor(fetchImpl, tempToken) {
  const q = new URLSearchParams({ tempToken: String(tempToken).split("&")[0], site: "CN", version: "1.0.0", appid: APP_ID })
  const { status, text } = await authGet(fetchImpl, `${ENDPOINTS.studio}/authrouter/auth/api/temptoken/check?${q}`)
  if (status !== 200) throw new Error(`HUAWEI ID sign-in: the token exchange answered HTTP ${status}`)
  const jwt = text.trim()
  if (jwt.split(".").length !== 3) throw new Error("HUAWEI ID sign-in: the token exchange sent no JWT")
  return jwt
}

// checkJwt reads the account and an access token for the JWT; `refresh`
// asks for a new access token. A refusal of the JWT itself is a sign-in that
// has ended (signIn: "expired"); a transport failure is not.
export async function checkJwt(fetchImpl, jwt, refresh) {
  const { status, text } = await authGet(fetchImpl, `${ENDPOINTS.studio}/authrouter/auth/api/jwToken/check`, {
    refresh: refresh ? "true" : "false",
    jwtToken: jwt,
  })
  if (status === 401 || status === 403) throw expired(`HUAWEI ID refused this sign-in (HTTP ${status}); sign in again`)
  if (status !== 200) throw new Error(`HUAWEI ID token check answered HTTP ${status}`)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error("HUAWEI ID token check sent no JSON")
  }
  const info = body?.userInfo
  if (!body?.status || !info?.accessToken) throw expired("HUAWEI ID no longer accepts this sign-in; sign in again")
  if (String(info.nationalCode ?? "").trim().toUpperCase() !== "CN") throw expired(CHINA_ACCOUNT_ONLY)
  return { access: info.accessToken, realName: String(info.realName) === "true" }
}

// The folder DevEco Studio keeps its caches in (IntelliJ's system path),
// one DevEcoStudio<version> folder per release under Huawei's.
function studioCaches(env, home, platform) {
  if (platform === "darwin") return join(home, "Library", "Caches", "Huawei")
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Huawei")
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "Huawei")
}

// agreementsAccepted reads DevEco Code's own record that its product
// agreements were accepted on this computer ($XDG_STATE_HOME/deveco). Inside
// DevEco Studio no such record is written: Studio signs the agreements
// itself (its plugin starts DevEco Code with DEVECO_ALWAYS_ACCEPT_AGREEMENT)
// and keeps DevEco Code's files in <system path>/deveco-code/v1, so that
// folder counts as accepted too.
export async function agreementsAccepted({ env = process.env, home = homedir(), read = readFile, list = readdir, platform = process.platform } = {}) {
  const state = env.XDG_STATE_HOME || join(home, ".local", "state")
  try {
    const stored = JSON.parse(await read(join(state, "deveco", "product-agreement.json"), "utf8"))
    if (stored?.version === PRODUCT_AGREEMENT_VERSION) return true
  } catch {}
  const caches = studioCaches(env, home, platform)
  let studios = []
  try {
    studios = (await list(caches)).filter((name) => /^DevEcoStudio/i.test(name))
  } catch {}
  for (const name of studios) {
    try {
      if ((await list(join(caches, name, "deveco-code", "v1"))).length) return true
    } catch {}
  }
  return false
}

// signedIn turns a JWT into the account record magpie keeps: the JWT is the
// refresh credential, the 30-minute token the access.
export async function signedIn(fetchImpl, jwt, now = Date.now()) {
  let { access, realName } = await checkJwt(fetchImpl, jwt, false)
  // Without `refresh` Huawei answers what it knew when the JWT was made,
  // which can still say "not verified" after the user has verified;
  // DevEco Code asks again with `refresh: true` before it says so.
  if (!realName) ({ access, realName } = await checkJwt(fetchImpl, jwt, true))
  if (!realName) throw new Error(REAL_NAME)
  const claims = decodeJwt(jwt)
  const userId = typeof claims.userId === "string" || typeof claims.userId === "number" ? String(claims.userId) : ""
  const username = typeof claims.userName === "string" ? claims.userName.trim() : ""
  return {
    type: "success",
    access,
    refresh: jwt,
    expires: now + ACCESS_MS,
    ...(userId || username ? { accountId: userId || username } : {}),
    ...(username ? { username } : {}),
  }
}

// --- models ------------------------------------------------------------------

function efforts(raw) {
  if (typeof raw !== "string") return { levels: [] }
  try {
    const parsed = JSON.parse(raw)
    const items = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string" && s) : [])
    if (Array.isArray(parsed)) return { levels: items(parsed) }
    const levels = items(parsed?.level)
    return { levels, default: levels.includes(parsed?.default) ? parsed.default : undefined }
  } catch {
    return { levels: [] }
  }
}

const MODALITIES = new Set(["text", "audio", "image", "video", "pdf"])

// modelsOf maps modelConfig's answer onto model rows, as deveco-models.ts
// does: thinking_mode "on" is a reasoning model, tool_call_mode
// "tool_calls" calls tools, the reasoning_effort levels are its variants, and
// a model the answer's own exclusion list names is left out.
export function modelsOf(body) {
  if (body?.code !== 200 || !Array.isArray(body?.body?.inner_models)) throw new Error("DevEco Code sent no model list")
  const groups = body.body.inner_models
  const map = groups.findLast?.((g) => g?.task_default_model_map)?.task_default_model_map ?? {}
  const left = new Set(String(map.blacklist ?? "").split(",").map((s) => s.trim()).filter(Boolean))
  const rows = {}
  for (const group of groups) {
    for (const c of Array.isArray(group?.model_configs) ? group.model_configs : []) {
      const id = typeof c?.model_id === "string" ? c.model_id : ""
      if (!id || left.has(id) || rows[id]) continue
      const reasoning = c.thinking_mode === "on"
      const tools = c.tool_call_mode === "tool_calls"
      const input = (Array.isArray(c.input_modalities) ? c.input_modalities : []).filter((m) => MODALITIES.has(m))
      const inputs = input.length ? input : ["text"]
      const output = typeof c.output === "number" ? c.output : parseInt(c.output, 10)
      const e = efforts(c.reasoning_effort)
      const variants = reasoning && e.levels.length ? Object.fromEntries(e.levels.map((l) => [l, { reasoningEffort: l }])) : undefined
      rows[id] = {
        id,
        name: id,
        ...(group.group_name_cn || group.group_name ? { family: group.group_name_cn || group.group_name } : {}),
        limit: { context: Number(c.context_window) || 32768, output: Number.isFinite(output) && output > 0 ? output : 8192 },
        reasoning,
        tool_call: tools,
        attachment: inputs.includes("image"),
        modalities: { input: inputs, output: ["text"] },
        capabilities: {
          reasoning,
          toolcall: tools,
          attachment: inputs.includes("image"),
          input: Object.fromEntries(inputs.map((m) => [m, true])),
          output: { text: true },
        },
        cost: { input: 0, output: 0 },
        ...(variants ? { variants } : {}),
        ...(reasoning && e.default ? { options: { reasoningEffort: e.default } } : {}),
      }
    }
  }
  return rows
}

// --- chat ----------------------------------------------------------------------

function headersOf(init) {
  const h = new Headers(init?.headers ?? {})
  h.delete("authorization")
  return h
}

// endsThen hands back the response with `done` called once its body has been
// read to the end, failed or been cancelled: the call's turn is over then,
// as DevEco Code leaves the queue when its stream ends or is interrupted.
function endsThen(res, done) {
  let fired = false
  const fire = () => {
    if (fired) return
    fired = true
    try {
      done()
    } catch {}
  }
  if (!res.body) {
    fire()
    return res
  }
  const reader = res.body.getReader()
  const body = new ReadableStream({
    async pull(c) {
      try {
        const { done: end, value } = await reader.read()
        if (end) {
          fire()
          c.close()
        } else c.enqueue(value)
      } catch (e) {
        fire()
        c.error(e)
      }
    },
    cancel(reason) {
      fire()
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

// Huawei refuses a chat call two ways a caller can't see. The reply is HTTP 200
// and the body says which status the refusal is — `{"error":{"code":"403",
// "type":"UserSessionLimitExceeded"}}` — or a streamed call's body is
// application/json for the same reason, its content type saying SSE. Handed on
// as it was, a caller reads the 200 and an empty reply as a model with nothing
// to say, the queue never leaves, and nothing retries.
//
// UserSessionLimitExceeded is Huawei's rate limit on new session creation,
// even when Huawei reports it with HTTP/code 403 (plugins#2784). Mapping it to
// 429 lets magpie's gateway retry with backoff and fall back across accounts
// or models in a routing group instead of failing the turn as a 403 denial.
const isRateLimit = (body) =>
  body?.error?.type === "UserSessionLimitExceeded" || body?.type === "UserSessionLimitExceeded"

// DevEco's upstream refuses an oversized request in ways a caller cannot read
// as a limit: an nginx 413 HTML page, a 400/422 body naming
// OverLimitRequestBody, or an error frame inside an SSE stream. Handed on as it
// came, the agent retries the same request or fails the turn instead of
// compacting the conversation.
//
// A 413 that names no token/context limit is the proxy's byte cap, not the
// model's window: it goes back as HTTP 413 request_too_large so Magpie can
// learn the cap and drop the oldest images, and OpenCode/Pi compact on it. A
// body that names the conversation (OverLimitRequestBody, prompt too long) or
// an SSE overflow frame becomes HTTP 400 context_length_exceeded so the agent
// compacts.
const OVERFLOW_WORDS = [
  /OverLimitRequestBody/i,
  /prompt (?:is )?too long/i,
  /(?:maximum|max) (?:input|context|prompt) length/i,
  /context[_ ]length[_ ]exceeded/i,
  /context (?:window|length) (?:exceeded|is too)/i,
  /too many tokens/i,
  /token limit/i,
  /input (?:is )?too long/i,
  /(?:上下文|输入|请求体|请求内容)[^。\n]{0,20}(?:超限|超出|过长|过大|上限)/i,
]

export const isOverflowText = (text) => typeof text === "string" && text.length > 0 && OVERFLOW_WORDS.some((re) => re.test(text))

// overflowBody says a parsed JSON body is an over-limit error, not an answer
// that happens to mention the words. A body with choices is a completion.
const overflowBody = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false
  if (Array.isArray(body.choices)) return false
  if (body.error === undefined && body.code === undefined && body.type === undefined && body.message === undefined && body.msg === undefined && body.errorMsg === undefined && body.status === undefined && body.detail === undefined) return false
  try {
    return isOverflowText(JSON.stringify(body))
  } catch {
    return false
  }
}

// overflowDetail is the short, printable reason kept beside the rewritten
// status: a JSON message or code when there is one, else an HTML page's
// heading. A proxy's style/script blocks are dropped before tags are stripped,
// or the stylesheet becomes the error message.
const overflowDetail = (text) => {
  const raw = String(text ?? "")
  if (/OverLimitRequestBody/i.test(raw)) return "OverLimitRequestBody"
  let body
  try {
    body = JSON.parse(raw)
  } catch {}
  if (body && typeof body === "object") {
    for (const v of [body?.error?.message, body?.error, body?.message, body?.msg, body?.errorMsg, body?.detail]) {
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 160)
    }
  }
  const clean = raw
    .replace(/<(style|script|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
  const heading = (clean.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || clean.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  const flat = clean.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
  const detail = heading || flat
  if (!detail || /^(?:an?\s+)?error(?:\s+occurred)?\.?$/i.test(detail)) return ""
  return detail.slice(0, 160)
}

const detailFor = (status, text) => {
  const said = overflowDetail(text)
  if (!said) return `HTTP ${status}`
  // An OpenResty page says "413 Request Entity Too Large"; don't repeat 413.
  if (status === 413 && /^413\b/.test(said)) return `HTTP 413: ${said.replace(/^413\s*/, "")}`
  return `HTTP ${status}: ${said}`
}

const contextLimitPayload = (detail) => ({
  error: {
    type: "invalid_request_error",
    code: "context_length_exceeded",
    message: `DevEco upstream context_length_exceeded: the conversation is too long${detail ? ` (${detail})` : ""}. Please compact the conversation.`,
  },
})

const contextLimitResponse = (status, text) =>
  new Response(JSON.stringify(contextLimitPayload(detailFor(status, text))), {
    status: 400,
    statusText: "Bad Request",
    headers: { "content-type": "application/json" },
  })

// request_too_large is the byte-cap refusal OpenAI and Magpie read: the body
// is over what the upstream accepts, not the model's token window. The
// message deliberately avoids context-length wording so Magpie keeps it a
// byte cap (internal/gateway/body_cap.go).
const tooLargePayload = (detail) => ({
  error: {
    type: "request_too_large",
    code: "request_too_large",
    message: `DevEco upstream request_too_large: the request body is too large${detail ? ` (${detail})` : ""}. Remove old images or start a new conversation.`,
  },
})

const tooLargeResponse = (status, text) =>
  new Response(JSON.stringify(tooLargePayload(detailFor(status, text))), {
    status: 413,
    statusText: "Payload Too Large",
    headers: { "content-type": "application/json" },
  })

const contextLimitFrame = () => `data: ${JSON.stringify(contextLimitPayload("SSE error"))}\n\n`

const refusalStatus = (body) => {
  if (isRateLimit(body)) return 429
  const code = Number(body?.error?.code)
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 0
}

const refusalHeaders = (res) => {
  const headers = { "content-type": "application/json" }
  const retryAfter = res?.headers?.get("retry-after")
  if (retryAfter) headers["retry-after"] = retryAfter
  return headers
}

// suspendedIn says a 200's parsed body is a suspension whose code is no status:
// an answer, which has choices, is never read for the words.
const suspendedIn = (body) => !!body && typeof body === "object" && !body.choices && !!suspensionOf(JSON.stringify(body))

// The status the body names is the call's status; the body stays the vendor's
// words, in the shape the caller was given. {refused} is that reply, {pass} the
// one to hand on: the same answer, its body read and put back.
export async function refusalOf(res) {
  const pass = () => ({ pass: res })
  const type = res.headers.get("content-type") ?? ""
  const json = /application\/json/i.test(type)
  const textish = !type || json || /^text\//i.test(type) || /html/i.test(type)
  // 413 is the body being too large however the proxy says it — an HTML page,
  // plain text or no body; 400/422 and a 200's JSON error can name it.
  const maybeOverflow = res.status === 413 || ((res.status === 400 || res.status === 422) && textish) || (res.ok && json)
  if (!res.ok && res.status !== 403 && !maybeOverflow) return pass()
  if (!maybeOverflow && !json) return pass()
  let text
  try {
    text = await res.text()
  } catch {
    return pass()
  }
  const again = () => new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  // A 413 is a byte cap unless the body names a token/context limit. A
  // proxy's HTML page names neither ("413" is the status line), so it stays
  // 413 request_too_large for Magpie's byte-cap handling.
  if (res.status === 413) return { refused: isOverflowText(text) ? contextLimitResponse(413, text) : tooLargeResponse(413, text) }
  if ((res.status === 400 || res.status === 422) && isOverflowText(text)) return { refused: contextLimitResponse(res.status, text) }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  if (overflowBody(body)) return { refused: contextLimitResponse(res.status, text) }
  if (!res.ok) {
    if (isRateLimit(body)) {
      return { refused: new Response(text, { status: 429, statusText: "", headers: refusalHeaders(res) }) }
    }
    return { pass: again() }
  }
  const status = refusalStatus(body) || (suspendedIn(body) ? 403 : 0)
  if (status) {
    return { refused: new Response(text, { status, statusText: "", headers: refusalHeaders(res) }) }
  }
  return { pass: again() }
}

// Huawei suspends an account for a while, and says until when (plugins#2822,
// three accounts since 2026-12-21): "Your account has been temporarily suspended
// due to multiple anomalous usage records. Access will be restored at 2027-01-04
// 12:24." Only the words are known, from screenshots, not the status or the
// fields around them, so the words are what is looked for, in any refusal.
const SUSPENDED = /account has been (?:temporarily )?suspended|(?:账号|账户|帐号|帐户)[^。\n]{0,20}(?:封禁|封停|冻结|暂停使用)/i
const RESTORED_AT = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/
// With no time in the words the account is asked again after this long.
const SUSPEND_HOLD_MS = 24 * 60 * 60 * 1000
// A time further off than this is not believed whole.
const SUSPEND_MAX_MS = 60 * 24 * 60 * 60 * 1000

// saidIn is the refusal's own sentence: the message of {error}, of the body, or
// the body when it is plain text.
const saidIn = (text) => {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return text.trim()
  }
  for (const v of [body?.error?.message, body?.error, body?.message, body?.msg, body?.errorMsg]) if (typeof v === "string" && v.trim()) return v.trim()
  return ""
}

// suspensionOf reads a refusal's text: {said, until}, or null when it says no
// suspension. The time is mainland China's, where DevEco Code is served.
export function suspensionOf(text, now = Date.now()) {
  const said = saidIn(String(text ?? "")).slice(0, 500)
  if (!SUSPENDED.test(said)) return null
  const t = RESTORED_AT.exec(said)
  const at = t ? Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4] - 8, +t[5], +(t[6] ?? 0)) : NaN
  // a time already past is a suspension just ending: asked again in a while
  const until = at > now ? Math.min(at, now + SUSPEND_MAX_MS) : now + (Number.isFinite(at) ? 10 * 60 * 1000 : SUSPEND_HOLD_MS)
  return { said, until }
}

const suspendFile = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "opencode-deveco-auth", "suspended.json")

// suspensions keeps {sign-in: {said, until}} in a file, so a restart doesn't ask
// Huawei for a suspended account again. A file that can't be read holds nobody; a
// write that fails keeps the hold in memory.
function suspensions(file, now) {
  let held
  const all = () => {
    if (!held) {
      held = new Map()
      try {
        for (const [k, v] of Object.entries(JSON.parse(readFileSync(file(), "utf8"))))
          if (Number.isFinite(v?.until) && typeof v.said === "string") held.set(k, { said: v.said, until: v.until })
      } catch {}
    }
    return held
  }
  const save = () => {
    try {
      const path = file()
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(held)))
      renameSync(tmp, path)
    } catch {}
  }
  return {
    of(jwt) {
      if (!jwt) return null
      const key = signInOf(jwt)
      const hold = all().get(key)
      if (hold && now() >= hold.until) {
        held.delete(key)
        save()
        return null
      }
      return hold ?? null
    },
    add(jwt, hold) {
      all().set(signInOf(jwt), hold)
      save()
    },
  }
}

// signInOf names an account's sign-in by its JWT, which every renewal keeps. A
// new sign-in is asked again at once: the way back when Huawei lifts it early.
const signInOf = (jwt) => createHash("sha256").update(String(jwt)).digest("hex").slice(0, 16)

const beijing = (t) => new Date(t + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ")

const suspendedWords = ({ said, until }) =>
  `${said} — Huawei suspended this HUAWEI ID's use of DevEco Code's models, and only Huawei can lift that. No chat request is sent for it until ${beijing(until)} (Beijing time), or until it is signed in again.`

// suspendedReply is the account's answer while it is held, Huawei's own words
// first. 403, as an account that may not be used: no wait of a request's length
// mends it, so magpie goes on to a routing group's next provider.
const suspendedReply = (hold) =>
  Response.json({ error: { type: "permission_error", code: "account_suspended", message: suspendedWords(hold) } }, { status: 403 })

// A streamed call can be refused in its first frames too: HTTP 200, its content
// type text/event-stream, and a frame carrying {"error":{...}} where a delta
// belongs — the model's queue says so this way. A caller reads the empty stream
// as a model with nothing to say. This reads the head of a copy, up to the first
// frame that answers anything: {refused} the refusal, {pass} the stream with
// every frame still at its head.
const PROBE_MAX = 64 * 1024
// A model that takes its time over its first frame is not a refusal: past this
// the stream is handed on unprobed, as it came.
const PROBE_WAIT_MS = 10_000

// SSE lines end in CRLF, LF or CR; an event ends at a blank line, so any two of
// those in a row separate frames. Matching only "\n\n" made a server that sends
// CRLF keep the probe reading to PROBE_MAX before handing the stream on.
const FRAME_END = /\r?\n\r?\n|\r\r/

const payloadsOf = (frame) =>
  frame
    .split(/\r\n|\n|\r/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((p) => p && p !== "[DONE]")

const frameOverflow = (frame) => {
  for (const p of payloadsOf(frame)) {
    if (p[0] !== "{") continue
    let body
    try {
      body = JSON.parse(p)
    } catch {
      continue
    }
    if (overflowBody(body)) return true
  }
  return false
}

const frameRefusal = (frame) => {
  for (const p of payloadsOf(frame)) {
    if (p[0] !== "{") continue
    let body
    try {
      body = JSON.parse(p)
    } catch {
      continue
    }
    if (overflowBody(body)) return contextLimitResponse(400, JSON.stringify(body))
    const status = refusalStatus(body) || (suspendedIn(body) ? 403 : 0)
    if (!status) continue
    const text = JSON.stringify(body)
    return new Response(text, { status, statusText: "", headers: { "content-type": "application/json" } })
  }
  return null
}

const frameAnswers = (frame) => {
  for (const p of payloadsOf(frame)) {
    if (p[0] !== "{") continue
    let body
    try {
      body = JSON.parse(p)
    } catch {
      continue
    }
    if (Array.isArray(body?.choices) || typeof body?.id === "string") return true
  }
  return false
}

export async function streamRefusal(res) {
  const pass = () => ({ pass: res })
  if (!res.ok) return pass()
  if (!/text\/event-stream/i.test(res.headers.get("content-type") ?? "")) return pass()
  if (!res.body) return pass()
  const [copy, rest] = res.body.tee()
  const again = () => new Response(rest, { status: res.status, statusText: res.statusText, headers: res.headers })
  const reader = copy.getReader()
  const decoder = new TextDecoder()
  let timer
  // read or the wait runs out, whichever comes first; the timer is cleared so a
  // probe that ends early leaves nothing behind
  const next = () =>
    Promise.race([
      reader.read(),
      new Promise((r) => {
        timer = setTimeout(() => r({ timeout: true }), PROBE_WAIT_MS)
      }),
    ])
  const stop = () => {
    clearTimeout(timer)
    reader.cancel().catch(() => {})
  }
  // A refusal is answered with our own response, so nobody reads the rest of
  // the stream: cancel it too, or the underlying HTTP body stays buffered
  // until the garbage collector gets to it.
  const refuse = (refused) => {
    stop()
    rest.cancel().catch(() => {})
    return { refused }
  }
  let scanned = ""
  try {
    for (;;) {
      const step = await next()
      clearTimeout(timer)
      if (step.timeout) {
        stop()
        return { pass: again() }
      }
      const { done, value } = step
      if (done) {
        stop()
        return { pass: again() }
      }
      scanned += decoder.decode(value, { stream: true })
      for (;;) {
        const end = FRAME_END.exec(scanned)
        if (!end) break
        const frame = scanned.slice(0, end.index)
        scanned = scanned.slice(end.index + end[0].length)
        const refused = frameRefusal(frame)
        if (refused) {
          return refuse(refused)
        }
        if (frameAnswers(frame)) {
          stop()
          return { pass: again() }
        }
      }
      if (scanned.length > PROBE_MAX) {
        stop()
        return { pass: again() }
      }
    }
  } catch {
    stop()
    return { pass: again() }
  }
}

// A stream that has already answered can still end in an over-limit error
// frame (Huawei sends it where a delta belongs). Rewrite that frame to the
// standard context_length_exceeded error and end the stream there, so the
// agent sees the overflow instead of hanging on a stream that will not answer.
export function overflowStream(res) {
  if (!res.ok || !res.body || !/text\/event-stream/i.test(res.headers.get("content-type") ?? "")) return res
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ""
  const body = new ReadableStream({
    async pull(c) {
      try {
        for (;;) {
          const { done: end, value } = await reader.read()
          if (end) {
            if (pending) c.enqueue(encoder.encode(frameOverflow(pending) ? contextLimitFrame() : pending))
            c.close()
            return
          }
          pending += decoder.decode(value, { stream: true })
          let wrote = false
          for (;;) {
            const m = FRAME_END.exec(pending)
            if (!m) break
            const block = pending.slice(0, m.index + m[0].length)
            pending = pending.slice(m.index + m[0].length)
            if (frameOverflow(block)) {
              c.enqueue(encoder.encode(contextLimitFrame()))
              reader.cancel().catch(() => {})
              c.close()
              return
            }
            c.enqueue(encoder.encode(block))
            wrote = true
          }
          if (wrote) return
          if (pending.length > PROBE_MAX) {
            c.enqueue(encoder.encode(pending))
            pending = ""
            return
          }
        }
      } catch (e) {
        c.error(e)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

export function createPlugin({
  fetchImpl = globalThis.fetch,
  listen = listenLoopback,
  timezone = localTimezone,
  accepted = agreementsAccepted,
  now = () => Date.now(),
  loginWaitMs = LOGIN_WAIT_MS,
  suspendedAt = suspendFile,
} = {}) {
  // One Chat-Id per session, as DevEco Code keeps one per session.
  const chatIds = new Map()
  // The latest model list, for what a request adds to its body.
  let known = {}
  // Access tokens renewed here for a host that doesn't call auth.refresh
  // (OpenCode), by the JWT they were renewed from. A renewal keeps the JWT.
  const renewed = new Map()

  const suspended = suspensions(suspendedAt, now)

  const renew = async (jwt) => {
    const { access, realName } = await checkJwt(fetchImpl, jwt, true)
    if (!realName) throw expired(REAL_NAME)
    const next = { access, expires: now() + ACCESS_MS }
    renewed.set(jwt, next)
    return next
  }

  // accessOf gives a live access token for the account, renewing it when the
  // stored one is due.
  const accessOf = async (auth) => {
    if (auth?.type !== "oauth" || !auth.refresh) return ""
    const mine = renewed.get(auth.refresh)
    const best = mine && mine.expires > (auth.expires ?? 0) ? mine : auth
    if (best.access && (best.expires ?? 0) - now() > 30_000) return best.access
    return (await renew(auth.refresh)).access
  }

  const exitQueue = (access, model, session, chatId, task) =>
    fetchImpl(`${ENDPOINTS.studio}/sse/codeGenie/exitSessionQueue?modelId=${encodeURIComponent(model)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Session-Id": session,
        "x-deveco-session": session,
        "x-deveco-task": task,
        "Chat-Id": chatId,
        authorization: `Bearer ${access}`,
      },
      signal: AbortSignal.timeout(5000),
    }).catch(() => {})

  const chat = async (getAuth, input, init) => {
    if (europeanTimezone(timezone())) {
      return Response.json({ error: MAINLAND_ONLY }, { status: 451, statusText: "Unavailable For Legal Reasons" })
    }
    const auth = await getAuth()
    const hold = suspended.of(auth?.refresh)
    if (hold) return suspendedReply(hold)
    // refusedAs is a refusal as the caller gets it: Huawei's own, or the
    // account's suspension, kept from here on
    const refusedAs = async (res) => {
      const text = await res.text()
      const found = suspensionOf(text, now())
      if (!found) return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
      suspended.add(auth.refresh, found)
      return suspendedReply(found)
    }
    let access
    try {
      access = await accessOf(auth)
    } catch (e) {
      return Response.json({ error: e?.message ?? String(e) }, { status: e?.signIn === "expired" ? 401 : 502 })
    }
    if (!access) return Response.json({ error: "Sign in with HUAWEI ID to use DevEco Code's models." }, { status: 401 })

    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    const headers = headersOf(init)
    let body = init?.body
    let json
    if (typeof body === "string" && /\/chat\/completions\/?$/.test(url.pathname)) {
      try {
        json = JSON.parse(body)
      } catch {}
    }
    const named = headers.get("x-deveco-session") || headers.get("x-magpie-session") || headers.get("x-session-affinity") || headers.get("x-session-id")
    const session = sessionOf(named || openingOf(json?.messages, auth.refresh))
    // DevEco Code sends its session as x-deveco-session and Session-Id only.
    for (const k of ["x-session-affinity", "x-session-id", "x-parent-session-id"]) headers.delete(k)
    let chatId = chatIds.get(session)
    if (!chatId) {
      chatId = hex()
      if (chatIds.size > 500) chatIds.delete(chatIds.keys().next().value)
      chatIds.set(session, chatId)
    }
    let task = ""
    headers.set("authorization", `Bearer ${access}`)
    headers.set("lang", "en")
    headers.set("Chat-Id", chatId)
    headers.set("Session-Id", session)
    headers.set("x-deveco-session", session)
    headers.set("x-deveco-client", `deveco-code@${CLIENT_VERSION}`)
    headers.set("User-Agent", `deveco/${CLIENT_VERSION}`)
    // DevEco Code's "help improve" switch, off unless the user turns it on there.
    headers.set("X-DevEco-Improvement-Enabled", "false")

    let model = ""
    if (json && typeof json === "object") {
      try {
        model = typeof json.model === "string" ? json.model : ""
        const row = known[model]
        if (row?.reasoning) {
          json.thinking ??= { type: "enabled" }
          if (json.reasoning_effort === undefined && row.options?.reasoningEffort) json.reasoning_effort = row.options.reasoningEffort
        }
        task = taskOf(session, json.messages)
        // no-stream answers JSON only (406 to text/event-stream), the stream
        // only text/event-stream (406 to a caller's application/json).
        if (json.stream !== true) {
          url.pathname = url.pathname.replace(/\/$/, "").replace(/\/chat\/completions$/, "/no-stream/chat/completions")
          headers.set("accept", "application/json")
        } else headers.set("accept", "text/event-stream")
        body = JSON.stringify(json)
        headers.delete("content-length")
      } catch {}
    }
    headers.set("x-deveco-task", task || freshId("msg"))
    const res = await fetchImpl(url, { ...init, headers, body })
    if (!model) return res
    const seen = await refusalOf(res)
    // a refused call leaves the queue as a finished one does: DevEco Code's turn
    // is over either way, and a queue slot kept is the next call's wait
    if (seen.refused) {
      exitQueue(access, model, session, chatId, task)
      return refusedAs(seen.refused)
    }
    const streamed = await streamRefusal(seen.pass)
    if (streamed.refused) {
      exitQueue(access, model, session, chatId, task)
      return refusedAs(streamed.refused)
    }
    if (!streamed.pass.ok) {
      exitQueue(access, model, session, chatId, task)
      return refusedAs(streamed.pass)
    }
    return endsThen(overflowStream(streamed.pass), () => exitQueue(access, model, session, chatId, task))
  }

  const usageOf = async (access) => {
    const post = (path, extra = {}) =>
      fetchImpl(`${ENDPOINTS.studio}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, lang: "cn", ...extra },
        signal: AbortSignal.timeout(15_000),
      })
    const res = await post("/codeGenie/credit/query", { "Content-Type": "application/json;charset=UTF-8" })
    let body
    try {
      body = await res.json()
    } catch {}
    if (body?.code === 401 || body?.errorCode === 4016 || body?.errorCode === 5002) throw expired("DevEco Code refused this sign-in; sign in again")
    const notBuilt = res.status === 404 || res.status === 501 || (res.status === 401 && body?.code === 124002)
    const disabled = res.status === 200 && body?.code === 409
    if (!notBuilt && !disabled) {
      if (res.status !== 200 || body?.code !== 200) throw new Error(body?.message || `DevEco Code credits answered HTTP ${res.status}`)
      const num = (v) => (v === "" || v == null ? NaN : Number(v))
      const balance = num(body.data?.availableCredit)
      if (!Number.isFinite(balance)) throw new Error("DevEco Code sent no credit balance")
      const used = num(body.data?.totalUsedCredit)
      const total = num(body.data?.totalGrantedCredit)
      return {
        windows: [
          {
            name: "Credits",
            balance: Math.max(0, balance),
            unit: "credits",
            ...(Number.isFinite(used) && Number.isFinite(total) && total > 0
              ? { display: `${used} / ${total} used · ${balance} left` }
              : {}),
          },
        ],
      }
    }
    // Credits not on for this account: the token windows DevEco Code shows then.
    const q = await post("/sse/codeGenie/queryUsageQuota", { "Content-Type": "application/json", "Chat-Id": hex() })
    let quota
    try {
      quota = await q.json()
    } catch {}
    if (!q.ok) throw new Error(`DevEco Code quota answered HTTP ${q.status}`)
    const windows = []
    for (const [key, name] of [["userHourly", "Hourly"], ["userWeekly", "Weekly"], ["userMonthly", "Monthly"]]) {
      const w = quota?.data?.[key]
      if (!w?.enabled) continue
      const u = Object.values(w.usage ?? {})[0]
      if (!u || !(Number(u.total) > 0)) continue
      const at = Date.parse(w.nextResetTime ?? "")
      windows.push({
        name,
        used: Math.min(100, (Number(u.used) / Number(u.total)) * 100),
        amount: Number(u.used),
        limit: Number(u.total),
        ...(Number.isFinite(at) ? { resetsAt: new Date(at).toISOString() } : {}),
      })
    }
    if (!windows.length) throw new Error("DevEco Code sent no usage windows")
    return { windows }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // `??=` keeps a provider the user configured themselves.
      cfg.provider[PROVIDER] ??= { name: "DevEco Code", npm: NPM, api: maasBase(), models: {} }
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "oauth" || !auth.refresh) return provider.models
        // a suspended account keeps the list it has
        if (suspended.of(auth.refresh)) return provider.models
        const access = await accessOf(auth)
        let res
        try {
          res = await fetchImpl(`${ENDPOINTS.studio}/codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.${CLIENT_VERSION}`, {
            headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
            signal: AbortSignal.timeout(15_000),
          })
        } catch {
          return provider.models
        }
        if (res.status === 403) {
          // the sign-in is good: signing in again wouldn't help
          const found = suspensionOf(await res.text().catch(() => ""), now())
          if (found) {
            suspended.add(auth.refresh, found)
            return provider.models
          }
        }
        if (res.status === 401 || res.status === 403) throw expired(`DevEco Code refused this sign-in (HTTP ${res.status}); sign in again`)
        if (!res.ok) throw new Error(`DevEco Code's model list answered HTTP ${res.status}`)
        let body
        try {
          body = await res.json()
        } catch {
          throw new Error("DevEco Code sent no model list")
        }
        known = modelsOf(body)
        return known
      },
    },

    auth: {
      provider: PROVIDER,
      refreshLead: REFRESH_LEAD_MS,
      methods: [
        {
          type: "oauth",
          label: "Sign in with HUAWEI ID",
          async authorize(_inputs, { signal } = {}) {
            if (!(await accepted())) throw new Error(AGREEMENTS)
            const server = await listen()
            const state = hex()
            const port = server.address().port
            const waiting = waitForCallback(server, { state, timeoutMs: loginWaitMs, signal })
            // nobody may wait on it if the host gives up before the callback
            waiting.catch(() => {})
            return {
              url: `${ENDPOINTS.studio}/console/DevEcoIDE/apply?port=${port}&appid=${APP_ID}&code=${state}`,
              instructions: "Sign in with your HUAWEI ID in the browser (a mainland China account with real-name verification). This finishes by itself.",
              method: "auto",
              async callback() {
                try {
                  const tempToken = await waiting
                  return await signedIn(fetchImpl, await jwtFor(fetchImpl, tempToken), now())
                } catch (e) {
                  return { type: "failed", error: e?.message ?? String(e) }
                } finally {
                  try {
                    server.close()
                  } catch {}
                }
              },
            }
          },
        },
        {
          // Headless / remote machines: paste a JWT token instead of the
          // browser loopback sign-in, which cannot be reached there.
          type: "api",
          label: "Paste a JWT token (headless / remote)",
          prompts: [
            {
              type: "password",
              key: "jwt",
              message: "DevEco Code JWT token (or the contents of JWT.json)",
              placeholder: "eyJ…",
              validate: (v) =>
                jwtFromInput(v).split(".").length === 3
                  ? undefined
                  : "Paste a valid JWT token (three dot-separated parts, or a JSON containing jwtToken)",
            },
          ],
          async authorize(inputs = {}) {
            try {
              const jwt = jwtFromInput(inputs.jwt)
              if (jwt.split(".").length !== 3) return { type: "failed", error: "Not a valid JWT token" }
              return await signedIn(fetchImpl, jwt, now())
            } catch (e) {
              return { type: "failed", error: e?.message ?? String(e) }
            }
          },
        },
      ],

      // magpie renews the access token before it is due; the JWT stays.
      async refresh(stored) {
        if (stored?.type !== "oauth" || !stored.refresh) return undefined
        const next = await renew(stored.refresh)
        return { access: next.access, refresh: stored.refresh, expires: next.expires }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.refresh) return {}
        return { baseURL: maasBase(), apiKey: "deveco-oauth", fetch: (input, init) => chat(getAuth, input, init) }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.refresh) return {}
        // the card says why it is out rather than what it has left
        const hold = suspended.of(auth.refresh)
        if (hold) return { error: suspendedWords(hold), windows: [], signIn: "kept", ...(auth.username ? { user: auth.username } : {}) }
        try {
          const value = await usageOf(await accessOf(auth))
          return { ...value, ...(auth.username ? { user: auth.username } : {}) }
        } catch (e) {
          return { error: e?.message ?? String(e), windows: [], signIn: e?.signIn === "expired" ? "expired" : "kept" }
        }
      },
    },
  }
}

export const DevEcoCodePlugin = async () => createPlugin()

export const _internal = { createPlugin, idFrom, freshId, sessionOf, openingOf, taskOf, modelsOf, checkJwt, jwtFor, signedIn, waitForCallback, listenLoopback, agreementsAccepted, europeanTimezone, decodeJwt, suspensionOf, refusalOf, streamRefusal, overflowStream, isOverflowText, ENDPOINTS, PORTS, CLIENT_VERSION }
