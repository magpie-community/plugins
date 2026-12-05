// OpenCode provider plugins for MiniMax Code (mcode) accounts: the credits
// a MiniMax Code account gets (the daily check-in's among them) and its
// M Plan, on MiniMax Code's own models.
//   - minimax-code:        the China site (account.minimax.cn, agent.minimax.cn)
//   - minimax-code-global: the international site (account.minimax.io, agent.minimax.io)
// An account signs in here, with MiniMax Code's device sign-in (OAuth 2
// device flow with PKCE, client mcode-public): nothing is read from or
// written to MiniMax Code's own sign-in (~/.minimax). Its chats are
// Anthropic messages at <agent>/mavis/api/v1/llm/v1/messages, sent with
// MiniMax Code's headers. The account's daily check-in (每日签到) is
// claimed with the same token, on the minimax-cloud endpoints.

import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { compactToolsOn, createConnectorTools } from "./connector-tools.mjs"
import { createWebTools } from "./web-tools.mjs"
import { mediaConfigModels, withMediaModels, createSearchHook, handleMediaFetch } from "./native.mjs"

const CLIENT_ID = "mcode-public"
const SCOPE = "agent.default"
const AUDIENCE = "agent-backend"
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
const EARLY_MS = 2 * 60 * 1000 // a token this close to its end is refreshed before a request
const LEAD_MS = 10 * 60 * 1000 // and this close, magpie renews it ahead of time (auth.refresh)
const SIGN_IN_MS = 10 * 60 * 1000 // when the device code gives no end of its own
const KEEP_RENEWED_MS = 30 * 24 * 3600 * 1000 // how long a refresh's result answers for the token it spent
const SIGN_SECRET = "I*7Cf%WZ#S&%1RlZJ&C2" // MiniMax Code's request signing (x-signature)
const NPM = "@ai-sdk/anthropic"
// the key the Anthropic SDK is given in MiniMax Code: a placeholder, the
// account going in Authorization
const PLACEHOLDER_KEY = "sk-xxx"

// Each site's hosts, as MiniMax Code's prod build has them. Tests point
// these at fakes of their own.
const SITES = {
  "minimax-code": {
    id: "minimax-code",
    name: "MiniMax Code",
    region: "cn",
    lang: "zh",
    account: "https://account.minimax.cn", // OAuth
    llm: "https://agent.minimax.cn", // chats and the model list
    agent: "https://agent.minimaxi.com", // the account and its membership
    agentFallback: "https://agent.minimax.cn", // the same account API, when agent.minimaxi.com can't be reached
    platform: "https://www.minimaxi.com", // the M Plan's windows
  },
  "minimax-code-global": {
    id: "minimax-code-global",
    name: "MiniMax Code (Global)",
    region: "en",
    lang: "en",
    account: "https://account.minimax.io",
    llm: "https://agent.minimax.io",
    agent: "https://agent.minimax.io",
    platform: "https://platform.minimax.io",
  },
}

const api = (site) => site.llm + "/mavis/api/v1/llm/v1"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const md5 = (s) => createHash("md5").update(s).digest("hex")
const str = (o, k) => (typeof o?.[k] === "string" && o[k].trim() ? o[k].trim() : undefined)
const pos = (o, k) => (typeof o?.[k] === "number" && Number.isFinite(o[k]) && o[k] > 0 ? o[k] : undefined)
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : undefined)
const num = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

// ---- a request to one of a site's hosts ------------------------------------------

// MiniMax's international hosts sit behind Akamai, which answers a request
// from a mainland-China network with a 307 to the China site
// (agent.minimax.io → agent.minimaxi.com, X-From: ak). The China site turns
// the international token away ({"error":"invalid access token"}), so a
// fetch that follows the redirect reads as a refused sign-in on every
// call: the account card, the check-in, the chats (hetingyi, #666). The
// two sites' tokens are not interchangeable either way.
//
// So every request to a site's hosts goes with redirect "manual": a
// redirect on the same host is followed (up to five), one to another host
// is an OtherSite, which says where it went and what to do, and is never
// taken for a refused sign-in (no refresh is spent on it).
class OtherSite extends Error {
  constructor(site, what, from, to, status) {
    const hint = site.region === "en"
      ? `MiniMax does that for a network in mainland China; set a proxy outside mainland China for ${site.name}`
      : `MiniMax sends some networks to its other site; set a proxy for ${site.name} on a network it serves from ${from.host}`
    super(`${what}: ${from.host} sent the request on to ${to.host} (HTTP ${status}), which doesn't take ${site.name}'s sign-in. ${hint}.`)
    this.from = from.host
    this.to = to.host
    this.status = status
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])

// siteFetch is fetch(url, init) for a request to one of site's hosts, with
// a redirect to another host thrown as an OtherSite.
async function siteFetch(site, url, init = {}, what = site.name) {
  let at = new URL(url)
  let method = init.method ?? "GET"
  let body = init.body
  for (let hop = 0; ; hop++) {
    const res = await fetch(at.toString(), { ...init, method, body, redirect: "manual" })
    const loc = REDIRECTS.has(res.status) ? res.headers.get("location") : null
    if (!loc) return res
    let next
    try {
      next = new URL(loc, at)
    } catch {
      return res
    }
    if (next.host !== at.host) {
      await res.body?.cancel().catch(() => {})
      throw new OtherSite(site, what, at, next, res.status)
    }
    // the same host: followed as fetch would, a body sent again only when
    // it can be
    const again = res.status === 307 || res.status === 308
    if (hop >= 5 || (again && body !== undefined && body !== null && typeof body !== "string")) return res
    await res.body?.cancel().catch(() => {})
    if (!again && method !== "GET" && method !== "HEAD") {
      method = "GET"
      body = undefined
    }
    at = next
  }
}

// ---- the models -------------------------------------------------------------

// The limits the endpoint really allows, for the models whose advertised
// ones are MiniMax Code's conservative declaration. Its model config says
// 512K/128K for the M3 family, but the endpoint accepts 1,048,576 input
// tokens and 524,288 output tokens for every one of them: a request of
// 1,048,140 input tokens is answered, one of 1,048,700 is refused with
// "context window exceeds limit (2013)", and max_tokens of 524,288 is
// accepted where 600,000 is refused with "does not support max tokens >
// 524288". The advertised numbers are the same for a signed-in account and
// for nobody, so they are not a plan's limit, and an agent that believes
// them compacts its history about half way too early.
const VERIFIED_LIMITS = {
  "MiniMax-M3.1-Flash": { context: 1048576, output: 524288 },
  "MiniMax-M3.1-Flash-Preview": { context: 1048576, output: 524288 },
  "MiniMax-M3": { context: 1048576, output: 524288 },
}

// limits is a model's context and output: the verified ones where they are
// known, the advertised ones otherwise.
function limits(id, context, output) {
  const v = VERIFIED_LIMITS[id]
  return {
    context: v ? v.context : context ?? 0,
    output: v ? v.output : output ?? 0,
  }
}

// MiniMax Code's own list, for when the live one can't be had.
// thinking: "switchable" (on or off), "forced_on" (always on, at an effort)
// inputs: what its modalities.input says the model takes (#985)
const MODELS = [
  { id: "MiniMax-M3.1-Flash-Preview", name: "M3.1-Flash-Preview", context: 1048576, output: 524288, inputs: ["text", "image", "video"], thinking: "forced_on", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "MiniMax-M3", name: "MiniMax-M3", context: 1048576, output: 524288, inputs: ["text", "image", "video"], thinking: "switchable", efforts: [] },
  { id: "MiniMax-M2.7", name: "MiniMax-M2.7", context: 200000, output: 128000, inputs: ["text"], thinking: "on", efforts: [] },
  { id: "MiniMax-M2.7-highspeed", name: "MiniMax-M2.7-highspeed", context: 200000, output: 128000, inputs: ["text"], thinking: "on", efforts: [] },
]

// MODALITIES are the input kinds a model can be said to take, in
// OpenCode's order.
const MODALITIES = ["text", "image", "audio", "video", "pdf"]

// inputsOf is what the model takes as this host can send it (#985). In
// magpie the gateway writes the Anthropic body itself and the fetch below
// sends it on as it is, so a video or audio block reaches MiniMax. In
// OpenCode the body is @ai-sdk/anthropic's, which throws on a file part
// that isn't an image, a PDF or text ("media type: video/mp4"), so there
// they are left out and OpenCode tells the user the model can't read it.
function inputsOf(m, magpie) {
  const said = m.inputs ?? ["text"]
  return MODALITIES.filter((k) => k === "text" || (said.includes(k) && (magpie || (k !== "video" && k !== "audio"))))
}

// attachment is whether the model takes files: as its config says when it
// says, else whether it takes anything but text.
const attachment = (m, inputs) => (typeof m.attachment === "boolean" ? m.attachment : inputs.length > 1)

// variants are a model's reasoning levels as @ai-sdk/anthropic options,
// sent as MiniMax Code sends them: adaptive thinking at an effort
// (output_config.effort), "none" turning thinking off where it can be.
function variants(m) {
  const out = {}
  if (m.thinking === "switchable") out.none = { thinking: { type: "disabled" } }
  if (m.efforts?.length) for (const e of m.efforts) out[e] = { thinking: { type: "adaptive" }, effort: e }
  else if (m.thinking === "switchable") out.high = { thinking: { type: "adaptive" } }
  return out
}

const reasons = (m) => m.thinking !== "off"

function configModels(magpie) {
  return {
    ...Object.fromEntries(MODELS.map((m) => {
      const inputs = inputsOf(m, magpie)
      return [m.id, {
        name: m.name,
        reasoning: reasons(m),
        tool_call: true,
        attachment: attachment(m, inputs),
        modalities: { input: inputs, output: ["text"] },
        limit: limits(m.id, m.context, m.output),
        cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
        variants: variants(m),
      }]
    })),
    ...mediaConfigModels(),
  }
}

function modelOf(site, provider, m, magpie) {
  const inputs = inputsOf(m, magpie)
  return {
    id: m.id,
    providerID: provider.id,
    name: m.name,
    api: { id: m.id, url: api(site), npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: limits(m.id, m.context, m.output),
    capabilities: {
      temperature: true,
      reasoning: reasons(m),
      attachment: attachment(m, inputs),
      toolcall: true,
      input: Object.fromEntries(MODALITIES.map((k) => [k, inputs.includes(k)])),
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: variants(m),
  }
}

// parseModels reads MiniMax Code's model config ({providers:[{providerId:
// "minimax", config:{models:{<id>:{…}}, model_order?}}]}) as models.
function parseModels(body) {
  const p = (Array.isArray(body?.providers) ? body.providers : []).find((x) => x?.providerId === "minimax")
  const ms = obj(obj(p?.config)?.models)
  if (!ms) return []
  const order = Array.isArray(p.config.model_order) ? p.config.model_order.filter((id) => ms[id]) : []
  const ids = [...order, ...Object.keys(ms).filter((id) => !order.includes(id))]
  const out = []
  for (const id of ids) {
    const d = obj(ms[id])
    if (!d || !id.trim()) continue
    const input = (Array.isArray(d.modalities?.input) ? d.modalities.input : [])
      .filter((k) => typeof k === "string").map((k) => k.toLowerCase())
    // a model said to take attachments takes images, as before #985
    if (d.attachment === true && !input.includes("image")) input.push("image")
    const mode = str(d.thinking_config, "mode")
    const efforts = (d.thinking?.effortOptions ?? d.thinking?.effort_options ?? d.effort_options ?? [])
      .filter((e) => typeof e === "string" && e && e !== "default" && e !== "none")
    out.push({
      id,
      name: str(d, "name") ?? id,
      context: num(d.limit?.context) ?? 0,
      output: num(d.limit?.output) ?? 0,
      inputs: ["text", ...input.filter((k) => k !== "text")],
      ...(typeof d.attachment === "boolean" ? { attachment: d.attachment } : {}),
      thinking: mode === "switchable" ? "switchable"
        : mode === "forced_off" ? "off"
        : mode === "forced_on" ? "forced_on"
        : d.reasoning === false ? "off" : "on",
      efforts,
    })
  }
  return out
}

// liveModels asks MiniMax Code's model config, as mcode does at start: the
// signed-in account's first, then, when that is refused, no one's.
async function liveModels(site, access) {
  const url = new URL("/mavis/api/v1/models", site.llm)
  url.searchParams.set("region", site.region)
  url.searchParams.set("buildEnv", "prod")
  const ask = (auth) => siteFetch(site, url, {
    headers: { Accept: "application/json", ...(auth ? { Authorization: "Bearer " + auth } : {}) },
    signal: AbortSignal.timeout(10000),
  })
  let res = await ask(access)
  if (res.status === 401 || res.status === 403) res = await ask("")
  if (!res.ok) throw new Error(`${site.name}'s models: HTTP ${res.status}`)
  return parseModels(await res.json())
}

// ---- signing in (OAuth device flow) ---------------------------------------------

class OAuthError extends Error {
  constructor(code, status, message) {
    super(message ?? `MiniMax's sign-in server said ${code}${status ? ` (HTTP ${status})` : ""}`)
    this.code = code
    this.httpStatus = status
  }
}

// postForm posts an OAuth form, as MiniMax Code's client does; ok is false
// when the answer is an HTTP error or carries an "error".
async function postForm(site, url, fields, timeoutMs = 30000) {
  const res = await siteFetch(site, url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  }, "sign-in")
  const text = await res.text() // preserve transport errors while reading the body
  let body
  try {
    body = obj(JSON.parse(text))
  } catch {}
  if (!body) throw new OAuthError("invalid_json_response", res.status)
  const error = str(body, "error")
  return { ok: res.ok && !error, status: res.status, body, error }
}

const jwt = (t) => {
  try {
    return obj(JSON.parse(Buffer.from(String(t).split(".")[1] ?? "", "base64url").toString("utf8")))
  } catch {
    return undefined
  }
}

// token reads a token answer: refresh is the one to keep when none is sent.
function token(body, refresh) {
  const access = str(body, "access_token")
  const expiresIn = pos(body, "expires_in")
  if (!access || !expiresIn) throw new OAuthError("invalid_token_response")
  const claims = jwt(access)
  return {
    access,
    refresh: str(body, "refresh_token") ?? refresh ?? "",
    expires: Date.now() + expiresIn * 1000,
    subject: str(claims, "sub"),
    accountID: str(claims, "account_id"),
  }
}

async function startDevice(site) {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url")
  const r = await postForm(site, site.account + "/oauth2/device/code", {
    client_id: CLIENT_ID,
    scope: SCOPE,
    audience: AUDIENCE,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })
  if (!r.ok) throw new OAuthError(r.error ?? "oauth_request_failed", r.status)
  const b = r.body
  const userCode = str(b, "user_code")
  const deviceCode = str(b, "device_code")
  const expiredIn = pos(b, "expired_in")
  // MiniMax's own variant: no device_code, the user code polled for, an
  // end that may be an at-ms, an interval in ms
  const byUser = !deviceCode && !!userCode && expiredIn !== undefined
  const uri = str(b, "verification_uri") ?? str(b, "verification_url")
  const at = expiredIn === undefined ? undefined : expiredIn < 1e12 ? expiredIn : Math.ceil((expiredIn - Date.now()) / 1000)
  const expiresIn = pos(b, "expires_in") ?? (at > 0 ? at : undefined)
  const interval = pos(b, "interval")
  if (!(deviceCode ?? (byUser ? userCode : undefined)) || !userCode || !uri) throw new OAuthError("invalid_device_authorization_response")
  return {
    verifier,
    userCode,
    poll: byUser ? { user_code: userCode } : { device_code: deviceCode },
    url: str(b, "verification_uri_complete") ?? uri,
    deadline: Date.now() + (expiresIn ? expiresIn * 1000 : SIGN_IN_MS),
    intervalMs: byUser && interval !== undefined ? interval : (interval ?? 5) * 1000,
  }
}

// Only device-code polling is retried. Refresh tokens may be single-use.
function transientDeviceError(e) {
  const code = e?.code ?? e?.cause?.code
  if (["ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED", "EAI_AGAIN"].includes(code) || e?.name === "TimeoutError") return true
  if (!(e instanceof OAuthError)) return false
  const status = e.httpStatus
  if (["invalid_grant", "access_denied", "expired_token", "invalid_client", "unauthorized_client"].includes(e.code)) return false
  return status === 408 || status === 429 || status >= 500 && status <= 599 ||
    e.code === "invalid_json_response" && status === 400
}

async function pollDevice(site, d) {
  let wait = d.intervalMs
  let failures = 0
  let delay = wait
  while (Date.now() < d.deadline) {
    await sleep(Math.min(delay, Math.max(0, d.deadline - Date.now())))
    if (Date.now() >= d.deadline) break
    let r
    try {
      r = await postForm(site, site.account + "/oauth2/token", {
        grant_type: DEVICE_GRANT,
        ...d.poll,
        client_id: CLIENT_ID,
        code_verifier: d.verifier,
      }, Math.max(1, Math.min(30000, d.deadline - Date.now())))
      if (!r.ok && r.error !== "authorization_pending" && r.error !== "slow_down") {
        throw new OAuthError(r.error ?? "device_authorization_failed", r.status)
      }
    } catch (e) {
      if (!transientDeviceError(e) || ++failures > 3) throw e
      delay = Math.max(wait, Math.min(30000, Math.max(wait, 1000) * 2 ** failures))
      // Fixed text and numeric status only: never log forms, URLs or tokens.
      console.warn(`MiniMax device authorization: temporary transport/response failure${e.httpStatus ? ` (HTTP ${e.httpStatus})` : ""}; retry ${failures}/3`)
      continue
    }
    failures = 0
    delay = wait
    const status = str(r.body, "status")
    if (r.ok && status === "pending" || r.error === "authorization_pending") continue
    if (r.ok && status === "slow_down" || r.error === "slow_down") {
      wait += 5000
      delay = wait
      continue
    }
    if (r.ok && (status === "denied" || status === "access_denied")) throw new OAuthError("access_denied", 0, "the sign-in was turned down")
    if (r.ok && (status === "expired" || status === "expired_token")) throw new OAuthError("expired_token", 0, "the sign-in code expired")
    if (r.ok) return token(r.body)
    throw new OAuthError(r.error ?? "device_authorization_failed", r.status)
  }
  throw new OAuthError("expired_token", 0, "the sign-in code expired")
}

// refreshToken trades a refresh token for a new access token.
async function refreshToken(site, refresh) {
  const r = await postForm(site, site.account + "/oauth2/token", {
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: CLIENT_ID,
    scope: SCOPE,
    audience: AUDIENCE,
  })
  if (!r.ok) throw new OAuthError(r.error ?? "oauth_request_failed", r.status)
  return token(r.body, refresh)
}

// signedOut is the one answer that means the account is signed out, as
// MiniMax Code reads it: invalid_grant with HTTP 400. Anything else (a
// 5xx, a timeout, another error) is passing, and the sign-in is kept.
const signedOut = (e) => e instanceof OAuthError && e.code === "invalid_grant" && e.httpStatus === 400

class SignInExpired extends Error {
  constructor(site) {
    super(`this ${site.name} account is signed out; sign in again`)
    this.signIn = "expired"
  }
}

// ---- MiniMax Code's signed account API -------------------------------------------

// signed is a request of MiniMax Code's account API, signed as mcode signs
// one: yy over the path and query, the body ("{}" for a GET) and the time;
// x-signature over the time (and the body of a POST).
function signed(site, path, { access, userID, body, origin = site.agent, query, now = Date.now(), tz = new Date().getTimezoneOffset() * -60, platform = process.platform } = {}) {
  const url = new URL(path, origin)
  url.search = new URLSearchParams({
    device_platform: "mcode", biz_id: "3", app_id: "3001", version_code: "22201",
    ...query,
    unix: String(now), timezone_offset: String(tz), sys_language: site.lang, lang: site.lang,
    device_id: "0", os_name: platform, browser_name: "mcode", user_id: String(userID ?? "").trim() || "0", client: "mcode",
  }).toString()
  const at = url.pathname + url.search
  const ts = Math.floor(now / 1000)
  const json = body === undefined ? undefined : JSON.stringify(body)
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "MiniMaxCode",
    Authorization: "Bearer " + access,
    yy: json === undefined ? md5(`${encodeURIComponent(at)}_{}${md5(String(now))}ooui`) : md5(`${encodeURIComponent(at)}_${json}${md5(String(now))}ooui`),
    "x-timestamp": String(ts),
    "x-signature": json === undefined ? md5(`${ts}${SIGN_SECRET}`) : md5(`${ts}${SIGN_SECRET}${json}`),
  }
  return { url: url.toString(), init: { method: json === undefined ? "GET" : "POST", headers, ...(json === undefined ? {} : { body: json }) } }
}

class AccountRefused extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// checked throws on an answer MiniMax's account API says failed in its body.
function checked(env, what) {
  const si = obj(env.statusInfo)
  if (typeof si?.code === "number" && si.code !== 0) {
    if (si.code === 1000048) throw new AccountRefused(`${what}: the sign-in was refused`)
    throw new Error(`${what}: ${str(si, "message") ?? str(si, "msg") ?? "status " + si.code}`)
  }
  const br = obj(env.base_resp)
  if (typeof br?.status_code === "number" && br.status_code !== 0) throw new Error(`${what}: ${str(br, "status_msg") ?? "status " + br.status_code}`)
  return env
}

// unreached is a fetch that never got an HTTP answer: a TLS error (an
// issuer certificate it couldn't get, an expired or unknown chain), a
// refused or reset connection, a name that didn't resolve. A timeout or an
// abort is not one, and neither is a redirect to the other site.
function unreached(e) {
  if (e instanceof OtherSite) return false
  const name = e?.name ?? e?.cause?.name
  return name !== "TimeoutError" && name !== "AbortError"
}

// whyUnreached is a fetch error as one line, its code first when it has
// one (Bun puts it on the error, Node on its cause).
function whyUnreached(e) {
  const code = e?.code ?? e?.cause?.code
  const msg = e?.cause?.message ?? e?.message ?? String(e)
  return code && !String(msg).includes(code) ? `${code}: ${msg}` : String(msg)
}

// accountCall sends one call of the account API. The China site serves
// that API on agent.minimaxi.com and on agent.minimax.cn, with the same
// tokens and the same answers. A call agent.minimaxi.com can't be reached
// for is sent once to agent.minimax.cn: its chain (WoTrus DV Server CA
// under USERTrust) failed with "unable to get issuer certificate" on one
// Windows machine for hours while agent.minimax.cn's verified
// (youyo.p_10001, plugins#757). Only a call that got no HTTP answer goes
// again: a 401, any other status, a business error in the body, a
// redirect and a timeout are the answer, and are never sent twice.
async function accountCall(site, path, opts, what) {
  const signal = AbortSignal.timeout(15000)
  const origin = opts?.origin ?? site.agent
  const send = (o) => {
    const { url, init } = signed(site, path, { ...opts, origin: o })
    return siteFetch(site, url, { ...init, signal }, what)
  }
  let res
  try {
    res = await send(origin)
  } catch (e) {
    const alt = origin === site.agent ? site.agentFallback : undefined
    if (!alt || alt === origin || !unreached(e)) throw e
    try {
      res = await send(alt)
    } catch (e2) {
      if (!unreached(e2)) throw e2
      throw new Error(`${what}: ${new URL(origin).host} couldn't be reached (${whyUnreached(e)}), nor ${new URL(alt).host} (${whyUnreached(e2)})`)
    }
  }
  if (res.status === 401 || res.status === 403) throw new AccountRefused(`${what}: the sign-in was refused (HTTP ${res.status})`, res.status)
  if (!res.ok) throw Object.assign(new Error(`${what}: HTTP ${res.status}`), { status: res.status })
  let env
  try {
    env = obj(JSON.parse(await res.text()))
  } catch {}
  if (!env) throw new Error(`${what}: not JSON`)
  return checked(env, what)
}

// identity is who the account is: its MiniMax user id, email and name.
async function identity(site, access) {
  const env = await accountCall(site, "/v1/api/user/info", { access }, "account")
  const d = obj(env.data)
  const u = obj(d?.userInfo) ?? obj(d?.user_info) ?? obj(env.userInfo) ?? obj(env.user_info)
  const id = str(u, "realUserID") ?? str(u, "real_user_id")
  if (!id) throw new Error("account: no user id in the reply")
  const first = (...ks) => ks.map((k) => str(u, k)).find(Boolean)
  return { realUserID: id, email: first("userEmail", "email", "userMail", "user_email"), name: first("name", "userName", "user_name") }
}

// membershipOf reads a membership answer (or a workspace) as mcode does.
function membershipOf(e) {
  const d = obj(e?.data)
  const pick = (k) => e?.[k] ?? d?.[k]
  const s = (k) => (typeof pick(k) === "string" && pick(k).trim() ? pick(k).trim() : undefined)
  const has = typeof pick("has_token_plan") === "boolean" ? pick("has_token_plan") : undefined
  const ends = num(pick("token_plan_expires_at"))
  const sum = obj(e?.op_credit_summary) ?? obj(d?.op_credit_summary)
  const bal = str(sum, "total_remaining_amount") ?? (() => {
    const v = pick("opcredit_balance")
    return typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined
  })()
  return {
    ...(has !== undefined ? { hasTokenPlan: has } : {}),
    ...(s("op_group_id") ? { opGroupId: s("op_group_id") } : {}),
    ...(s("token_plan_tier") ? { tier: s("token_plan_tier") } : {}),
    ...(ends > 0 ? { expiresAt: ends } : {}),
    ...(bal !== undefined ? { balance: bal } : {}),
  }
}

// membership is the account's plan and credits: its own workspace's
// (workspace_type 0), with what the membership API says of that workspace.
async function membership(site, access, userID) {
  let ws
  try {
    const env = await accountCall(site, "/matrix/api/v1/user/get_user_extra_info", { access, userID, body: {} }, "workspace")
    const list = Array.isArray(env.workspaces) ? env.workspaces : Array.isArray(env.data?.workspaces) ? env.data.workspaces : []
    for (const w of list) {
      if (num(w?.workspace_type) !== 0) continue
      const id = typeof w.workspace_id === "number" && w.workspace_id >= 0 ? w.workspace_id : str(w, "workspace_id")
      if (id !== undefined) {
        ws = { id, m: membershipOf(w) }
        break
      }
    }
  } catch (e) {
    if (e instanceof AccountRefused || e instanceof OtherSite) throw e
    try {
      return membershipOf(await accountCall(site, "/matrix/api/v1/commerce/get_membership_info", { access, userID, body: {} }, "membership"))
    } catch (e2) {
      // neither is on this site: the international one answers both with
      // 404 "404 page not found" (#666), so its plan is unknown, not Free,
      // and the card goes on with the credits ledger
      if (e.status === 404 && e2.status === 404 && !(e2 instanceof AccountRefused)) return { unknown: true }
      throw e2
    }
  }
  if (!ws) return {}
  try {
    const m = membershipOf(await accountCall(site, "/matrix/api/v1/commerce/get_membership_info", { access, userID, body: { workspace_id: ws.id } }, "membership"))
    const has = ws.m.hasTokenPlan === true || m.hasTokenPlan === true ? true : ws.m.hasTokenPlan === false || m.hasTokenPlan === false ? false : undefined
    return { ...ws.m, ...m, ...(has !== undefined ? { hasTokenPlan: has } : {}), ...(ws.m.opGroupId || m.opGroupId ? { opGroupId: ws.m.opGroupId ?? m.opGroupId } : {}) }
  } catch (e) {
    if (e instanceof AccountRefused) throw e
    return ws.m
  }
}

// planWindows reads the plan's windows, each model group's interval and week,
// "general" the plan's own, the rest aside. It reads the console's reply
// (planQuota), which says what MiniMax granted this account: "24%" used of
// "150%". Whatever a plan was given, an older plan's boost or a tier's own
// allowance, is that total, and a total other than 100 shows as a count in
// points ("126 / 150 %"). An item bucket counts its items.
//
// coding_plan/remains, the fallback, has only a whole remaining share, with
// weekly_boost_permille beside it; its count is that share multiplied, as
// MiniMax's CLI does, up to 1.5 points off.
//
// A model's window at status 3 is unlimited, and said so on "general"; both
// at status 3 with zero totals is a bucket the plan doesn't have.
function planWindows(body) {
  const br = obj(body?.base_resp)
  if (br && typeof br.status_code === "number" && br.status_code !== 0) throw new Error(str(br, "status_msg") ?? `MiniMax said ${br.status_code}`)
  if (!br && !Array.isArray(body?.model_remains)) throw new Error("no plan in the reply")
  const ms = (n) => (n < 1e12 ? n * 1000 : n)
  const zero = (v) => num(v) === 0
  const pct = (v) => {
    const n = Number.parseFloat(v)
    return Number.isFinite(n) ? n : undefined
  }
  const out = []
  for (const k of Array.isArray(body.model_remains) ? body.model_remains : []) {
    const name = String(k?.model_name ?? "").trim()
    if (!name || (num(k.current_interval_status) === 3 && num(k.current_weekly_status) === 3 && zero(k.current_interval_total_count) && zero(k.current_weekly_total_count))) continue
    const general = name.toLowerCase() === "general"
    for (const x of [
      { left: num(k.current_interval_remaining_percent), status: num(k.current_interval_status) ?? 0, start: num(k.start_time) ?? 0, end: num(k.end_time) ?? 0, week: false,
        told: pct(k.current_interval_used_percent), total: pct(k.current_interval_total_percent), items: num(k.current_interval_used_count), of: num(k.current_interval_total_count) },
      { left: num(k.current_weekly_remaining_percent), status: num(k.current_weekly_status) ?? 0, start: num(k.weekly_start_time) ?? 0, end: num(k.weekly_end_time) ?? 0, week: true,
        told: pct(k.current_weekly_used_percent), total: pct(k.current_weekly_total_percent) ?? (num(k.weekly_boost_permille) > 1000 ? num(k.weekly_boost_permille) / 10 : undefined), items: num(k.current_weekly_used_count), of: num(k.current_weekly_total_count) },
    ]) {
      if (x.status !== 3 && x.status !== 2 && x.left === undefined && x.told === undefined) continue
      let span = 0
      if (x.start > 0 && x.end > x.start) span = ms(x.end) - ms(x.start)
      else if (x.week) span = 7 * 86400_000
      const own = x.week ? "7 days"
        : span > 86400_000 && span % 86400_000 === 0 ? `${span / 86400_000} days`
        : span >= 3600_000 && span % 3600_000 === 0 ? `${span / 3600_000} hours`
        : span > 0 ? `${Math.floor(span / 60_000)} minutes`
        : "Allowance"
      if (x.status === 3) {
        if (general) out.push({ name: own, display: "Unlimited", aside: true })
        continue
      }
      const total = x.total > 0 ? x.total : 100
      const used = x.status === 2 ? 100
        : x.told !== undefined ? Math.max(0, Math.min(100, (x.told / total) * 100))
        : Math.max(0, Math.min(100, 100 - x.left))
      const w = { used }
      if (span) w.span = span / 1000
      if (x.end > 0) w.resetsAt = new Date(ms(x.end)).toISOString()
      if (x.items >= 0 && x.of > 0 && x.items <= x.of) {
        w.amount = x.status === 2 ? x.of : x.items
        w.limit = x.of
        if (name.toLowerCase() === "video") w.unit = "videos"
      } else if (total !== 100) {
        w.limit = total
        w.amount = x.status === 2 ? total : x.told ?? (used * total) / 100
        w.unit = "%"
      }
      w.name = own
      if (!general) {
        w.name = name[0].toUpperCase() + name.slice(1) + " · " + w.name
        w.aside = true
      }
      out.push(w)
    }
  }
  return out
}

// magpie gives the whole usage call 20 seconds, and the console's endpoints
// aren't documented, so a stalled one gets little of that. The fallback's 10
// keeps planQuota within the 15 that 0.2.1 could take.
const CONSOLE_MS = 5000
const FALLBACK_MS = 10000

// planQuota asks the console's own reply first, then coding_plan/remains.
async function planQuota(site, access, group) {
  const headers = { Accept: "application/json", Authorization: "Bearer " + access, ...(group ? { "X-Group-Id": group } : {}) }
  try {
    const res = await siteFetch(site, site.platform + "/backend/account/token_plan/remains_percent", { headers, signal: AbortSignal.timeout(CONSOLE_MS) }, "M Plan")
    if (res.ok) {
      const body = await res.json()
      if (Array.isArray(body?.model_remains) && body.model_remains.length && !body.base_resp?.status_code) return planWindows(body)
    }
  } catch {}
  const res = await siteFetch(site, site.platform + "/v1/api/openplatform/coding_plan/remains", { headers, signal: AbortSignal.timeout(FALLBACK_MS) }, "M Plan")
  if (!res.ok) throw new Error(`M Plan: HTTP ${res.status}`)
  return planWindows(await res.json())
}

// planTitle is the subscription's name as the console says it,
// "TokenPlanMax-年度会员"; undefined when it can't be read, and usageOf names
// the tier instead.
async function planTitle(site, access, group) {
  try {
    const res = await siteFetch(site, site.platform + "/v1/api/openplatform/charge/combo/cycle_audio_resource_package?biz_line=2&cycle_type=1&resource_package_type=7", {
      headers: { Accept: "application/json", Authorization: "Bearer " + access, ...(group ? { "X-Group-Id": group } : {}) },
      signal: AbortSignal.timeout(CONSOLE_MS),
    }, "M Plan")
    if (!res.ok) return undefined
    const t = (await res.json())?.current_subscribe?.current_subscribe_title
    return typeof t === "string" && t.trim() ? t.trim() : undefined
  } catch {
    return undefined
  }
}

// credits says a balance as a count of credits: "1234.50" is "1234.5 credits".
function credits(b) {
  const n = Number(b)
  if (!Number.isFinite(n)) return String(b)
  return (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")) + " credits"
}

// ---- the credits ledger ----------------------------------------------------------

// MiniMax's own client lists the account's credits batch by batch in
// Settings → Usage → Credit details (积分明细): GET
// /minimax-cloud/api/v1/credit/details, page_number, page_size 20 and
// include_expired, answering { details, total_count }. Each batch has
// credit_type (1 purchased, 2 check-in), granted_amount, consumed_amount
// and remaining_amount as decimal strings ("1,200.5"; a remaining below 0
// is 0), granted_at_ms and expire_at_ms; a batch past expire_at_ms is
// Expired. It goes as the check-in's calls go, to the account host.
const LEDGER_PAGE = 20
const LEDGER_PAGES = 10

// amountOf reads a ledger amount as the client does; null when it isn't one.
function amountOf(v, clampNegative = false) {
  if (v === null || v === undefined || v === "") return null
  let t = String(v).replace(/,/g, "").trim()
  if (clampNegative && t.startsWith("-")) return /^\d+(\.\d+)?$/.test(t.slice(1)) ? 0 : null
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

// ledgerBatches is the batches of every page, or null when the list
// couldn't be read whole: a part of the ledger would tell a wrong share.
async function ledgerBatches(site, access, userID) {
  const out = []
  for (let page = 1; page <= LEDGER_PAGES; page++) {
    const env = await accountCall(site, "/minimax-cloud/api/v1/credit/details", {
      access, userID, origin: site.agent,
      query: { ...CHECKIN_QUERY, page_number: String(page), page_size: String(LEDGER_PAGE), include_expired: "true" },
    }, "credits")
    const d = Array.isArray(env.details) ? env : obj(env.data)
    if (!Array.isArray(d?.details) || typeof d.total_count !== "number") return null
    out.push(...d.details)
    if (out.length >= d.total_count || !d.details.length) return out.length >= d.total_count ? out : null
  }
  return null
}

// creditsWindow is the batches not yet expired as one window: what they
// granted, what of it is used, and when the soonest of them runs out. None
// when no batch is live or a batch can't be read.
function creditsWindow(batches, now = Date.now()) {
  let total = 0, left = 0, soonest
  for (const b of batches) {
    const granted = amountOf(b?.granted_amount), rest = amountOf(b?.remaining_amount, true), exp = Number(b?.expire_at_ms)
    if (b?.credit_type !== 1 && b?.credit_type !== 2) continue
    if (granted === null || rest === null || !Number.isFinite(exp)) return undefined
    if (exp <= now) continue
    total += granted
    left += Math.min(rest, granted)
    if (rest > 0 && (!soonest || exp < soonest.at)) soonest = { at: exp, n: rest }
  }
  if (!(total > 0)) return undefined
  const used = Math.max(0, total - left)
  const round = (n) => Math.round(n * 100) / 100
  return {
    name: "Credits",
    used: (100 * used) / total,
    display: `${round(used)} / ${round(total)}`,
    amount: round(used),
    limit: round(total),
    unit: "credits",
    ...(soonest ? { runsOutAt: new Date(soonest.at).toISOString(), runsOut: round(soonest.n) } : {}),
  }
}

// usageOf is the card: the plan (the console's title, else its tier, else
// Free), the credits left, and the plan's windows when there are any. Plus,
// Max and Ultra are Token Plan's tiers, which M Plan's Go, Explore and Build
// replaced for new subscribers.
function usageOf(m, windows = []) {
  const line = /^(plus|max|ultra)$/i.test(m.tier ?? "") ? "Token Plan " : "M Plan "
  const plan = m.hasTokenPlan ? (m.title ?? (m.tier ? line + m.tier : "M Plan")) : m.unknown ? undefined : "Free"
  return {
    ...(plan ? { plan } : {}),
    ...(m.hasTokenPlan && m.expiresAt ? { until: new Date(m.expiresAt < 1e12 ? m.expiresAt * 1000 : m.expiresAt).toISOString() } : {}),
    ...(m.balance !== undefined ? { balance: credits(m.balance) } : {}),
    windows,
  }
}

// ---- off-peak (night) billing ------------------------------------------------

// MiniMax's own docs (platform.minimax.cn and platform.minimax.io,
// /docs/m-plan/off-peak-offer): during the promotion, M Plan and Token Plan
// subscribers using language models in MiniMax Code between 23:00 and 09:00
// UTC+8 have subscription quota deducted at 0.5x. It is automatic, limited-
// time, MiniMax Code only, and does not cover credit packs. Remaining quota
// still comes from remains_percent / remains; there is no off-peak API field.
// weekly_boost_permille is a plan bonus, not this multiplier. Whether Magpie
// traffic actually gets 0.5x is unverified.
const BJ_MS = 8 * 3600_000
function nowMs() {
  return _internal.now()
}

function bjParts(ms) {
  const d = new Date(ms + BJ_MS)
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), day: d.getUTCDate(), h: d.getUTCHours() }
}

function bjInstant(y, mo, day, h) {
  return Date.UTC(y, mo, day, h) - BJ_MS
}

// offPeakOf is whether `now` is in the daily 23:00–09:00 UTC+8 window, and
// when that window starts and ends.
function offPeakOf(now = nowMs()) {
  const { y, mo, day, h } = bjParts(now)
  const active = h >= 23 || h < 9
  const startToday = bjInstant(y, mo, day, 23)
  if (active) {
    const ends = h >= 23 ? bjInstant(y, mo, day + 1, 9) : bjInstant(y, mo, day, 9)
    const starts = h >= 23 ? startToday : bjInstant(y, mo, day - 1, 23)
    return { active: true, startsAt: new Date(starts).toISOString(), endsAt: new Date(ends).toISOString() }
  }
  return { active: false, startsAt: new Date(startToday).toISOString(), endsAt: new Date(bjInstant(y, mo, day + 1, 9)).toISOString() }
}

function offPeakWindow(now = nowMs()) {
  const o = offPeakOf(now)
  return {
    name: "Off-peak",
    aside: true,
    display: o.active
      ? "On now · 23:00–09:00 UTC+8 · 0.5× on MiniMax Code only (unverified on Magpie)"
      : "23:00–09:00 UTC+8 · 0.5× on MiniMax Code only (unverified on Magpie)",
    ...(o.active ? { resetsAt: o.endsAt } : {}),
  }
}

// ---- reset cards -------------------------------------------------------------

// MiniMax Code's login-session APIs, confirmed by yetone on magpie#1884:
// GET  /backend/account/reset_card/list
// POST /backend/account/reset_card/use   body { source_type, out_biz_no }
// Taken from each list item; nothing else is required. Using a card is
// irreversible. The JSON schema is unpublished, so the list is parsed for
// an array and an expiry, and a shape this plugin does not know is a
// failed read — never a made-up zero. A failed read must not break the
// rest of the usage card, same as a failed credit ledger.
const RESET_LIST = "/backend/account/reset_card/list"
const RESET_USE = "/backend/account/reset_card/use"
const USE_RESET = "use-reset"
const AUTO_USE = "auto_use_reset_cards"
const USE_LABEL = "Use a reset card · 用一张重置卡"
const USE_CONFIRM = "Using a reset card is irreversible: it spends the card that expires soonest and clears the plan windows. · 使用重置卡不可撤销：会用掉最早到期的一张并重置套餐额度。"
const API_KEY_RESET = "only MiniMax Code plugin login can list or use reset cards; an API Key has no session"

function pick(raw, ...keys) {
  for (const k of keys) {
    const v = raw?.[k]
    if (v !== undefined && v !== null && v !== "") return v
  }
}

function timeOf(v) {
  if (v == null || v === "") return undefined
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return new Date(v < 1e12 ? v * 1000 : v).toISOString()
  }
  if (typeof v === "string") {
    const t = v.trim()
    if (!t) return undefined
    if (/^\d+(\.\d+)?$/.test(t)) return timeOf(Number(t))
    const withZone = /T/.test(t) || /Z|[+-]\d{2}:?\d{2}$/.test(t) ? t : t.replace(" ", "T") + "+08:00"
    const ms = Date.parse(withZone)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
  }
}

function firstArray(env) {
  if (Array.isArray(env)) return env
  const o = obj(env)
  if (!o) return
  for (const k of ["items", "list", "cards", "reset_cards", "reset_card_list", "card_list", "records", "rows"]) {
    if (Array.isArray(o[k])) return o[k]
  }
  for (const k of ["data", "result", "payload"]) {
    const inner = obj(o[k]) ?? (Array.isArray(o[k]) ? o[k] : undefined)
    if (Array.isArray(inner)) return inner
    if (!inner) continue
    for (const n of ["items", "list", "cards", "reset_cards", "reset_card_list", "card_list", "records", "rows"]) {
      if (Array.isArray(inner[n])) return inner[n]
    }
  }
}

function expiryOf(raw) {
  return timeOf(pick(raw, "expire_at_ms", "expireAtMs", "expire_time_ms", "expire_at", "expireAt", "expires_at", "expiresAt", "expire_time", "expireTime", "expired_at", "expiredAt", "valid_until", "validUntil", "end_time", "endTime"))
}

function spentState(raw) {
  const s = String(pick(raw, "state", "status", "card_status", "cardStatus") ?? "").trim().toLowerCase()
  return s !== "" && /^(used|spent|expired|invalid|unavailable|consumed)$/.test(s)
}

function usableParams(raw) {
  const source_type = pick(raw, "source_type", "sourceType")
  const out_biz_no = pick(raw, "out_biz_no", "outBizNo")
  if (source_type === undefined || out_biz_no === undefined) return
  return { source_type, out_biz_no }
}

// resetCardsOf reads a list reply as available cards: unexpired, not
// already spent. Unknown shape throws so the card omits the count rather
// than saying none.
function resetCardsOf(env, now = nowMs()) {
  const items = firstArray(env)
  if (!items) {
    const wrap = obj(env?.data) ?? obj(env)
    const n = num(wrap?.remaining_count) ?? num(wrap?.remain_count) ?? num(wrap?.available_count) ?? num(wrap?.available_num)
    if (n === undefined) throw new Error("reset cards: a shape this plugin does not know")
    const until = expiryOf(wrap)
    return { count: n, until, cards: [] }
  }
  const cards = []
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue
    if (spentState(raw)) continue
    const until = expiryOf(raw)
    if (until && Date.parse(until) <= now) continue
    cards.push({ ...usableParams(raw), until })
  }
  let soonest
  for (const c of cards) {
    const t = Date.parse(c.until ?? "")
    if (!Number.isFinite(t)) continue
    if (!soonest || t < Date.parse(soonest)) soonest = c.until
  }
  return { count: cards.length, until: soonest, cards }
}

// cardToSpend is the unexpired card that runs out first among those that
// still have the use parameters. An unreadable date goes last.
function cardToSpend(cards) {
  const ready = (cards ?? []).filter((c) => c?.source_type !== undefined && c?.out_biz_no !== undefined)
  const at = (c) => {
    const t = Date.parse(c?.until ?? "")
    return Number.isFinite(t) ? t : Infinity
  }
  return [...ready].sort((a, b) => at(a) - at(b))[0] ?? null
}

function planExhausted(windows) {
  const week = (windows ?? []).find((w) => !w.aside && w.used !== undefined && /7 days|^weekly$/i.test(w.name ?? ""))
  if (week) return week.used >= 100
  // an unlimited week is not exhausted: a spent general 5-hour window is
  // not the plan, and on Go/Explore/Build M4 / image / video use the week
  if ((windows ?? []).some((w) => /7 days|^weekly$/i.test(w.name ?? "") && /unlimited/i.test(String(w.display ?? "")))) return false
  const gating = (windows ?? []).filter((w) => !w.aside && w.used !== undefined && w.name !== "Credits")
  return gating.length > 0 && gating.every((w) => w.used >= 100)
}

async function listResetCards(site, access, userID, now = nowMs()) {
  return resetCardsOf(await accountCall(site, RESET_LIST, { access, userID, origin: site.agent }, "reset cards"), now)
}

async function useResetCard(site, access, userID, card) {
  if (card?.source_type === undefined || card?.out_biz_no === undefined || card.source_type === "" || card.out_biz_no === "") {
    throw new Error("reset cards: missing source_type or out_biz_no")
  }
  return accountCall(site, RESET_USE, { access, userID, origin: site.agent, body: { source_type: card.source_type, out_biz_no: card.out_biz_no } }, "reset cards")
}

function resetsOf(cards) {
  if (!cards) return
  return { count: cards.count, ...(cards.until ? { until: cards.until } : {}) }
}

function apiKeyUsage() {
  return {
    windows: [{ name: "Reset cards", aside: true, display: API_KEY_RESET }],
    signIn: "kept",
  }
}

// ---- check-in ----------------------------------------------------------------

// MiniMax pays a few credits for the daily check-in (每日签到). The panel
// lists the week's seven days — status 1 not started, 2 claimable, 3
// claimed, 4 not available — and the claim answers 1 claimed now or 2
// already today. Both calls use the same signed account client as the rest
// of the account API: the gateway checks the signature, and a Bearer-only
// Bun fetch is not what MiniMax Code sends.
//
// They go as MiniMax Code's own /checkin sends them (its daily-check-in
// gateway, 0.6.12): as the account, user_id its realUserID — MiniMax Code
// won't ask without one, and every minimax-cloud call it makes names the
// user — and the desktop's device_platform web, is_desktop 1 and its
// version. Its host is the account API's (agent.minimaxi.com on the China
// site, agent.minimax.io on the international one), not the chat host:
// MiniMax Code's minimax-cloud origin table has these.
//
// A 401 there ({"error":"invalid access token"}) is answered as MiniMax
// Code answers it: the sign-in renewed (a newer token if one is had, else
// refreshed), the user id read again for that token, and the check-in
// asked once more. The chat path does the same on its 401, which is why a
// token minimax-cloud turned away still chatted (Magic_zero on Discord).
const CHECKIN_QUERY = { device_platform: "web", is_desktop: "1", desktop_version: "0.6.12" }

async function checkinCall(site, access, userID, path, body) {
  const opts = { access, userID, origin: site.agent, query: CHECKIN_QUERY }
  if (body !== undefined) opts.body = body
  return accountCall(site, path, opts, "check-in")
}

// checkinOf reads the panel and claims today: claimed (checked in now,
// credit = the points it paid), done (already today), inactive (the day
// hasn't started, or the panel has none), ineligible (the day isn't
// available); a throw is failed. streak counts the claimed days up to and
// including today.
async function checkinOf(site, access, userID) {
  if (!String(userID ?? "").trim()) userID = (await identity(site, access)).realUserID
  const panel = await checkinCall(site, access, userID, "/minimax-cloud/api/v1/signin/status")
  const days = Array.isArray(panel?.data?.days) ? panel.data.days : null
  if (!days?.length) throw new Error("check-in: no panel in the reply")
  const sorted = [...days].sort((a, b) => (a?.day_no ?? 0) - (b?.day_no ?? 0))
  if (sorted.length !== 7 || sorted.some((d, i) => d?.day_no !== i + 1)) throw new Error("check-in: malformed panel")
  const todays = sorted.filter((d) => d?.is_today)
  const claimable = sorted.filter((d) => d?.status === 2)
  if (todays.length > 1 || claimable.length > 1) throw new Error("check-in: malformed panel")
  const today = todays[0]
  if (!today) return { outcome: "inactive" }
  const streakFrom = (i) => {
    let n = 0
    for (let j = i; j >= 0 && sorted[j]?.status === 3; j--) n++
    return n
  }
  if (today.status === 3) {
    const points = pos(today, "points")
    return { outcome: "done", ...(points ? { credit: points } : {}), streak: streakFrom(sorted.indexOf(today)) }
  }
  if (today.status === 2) {
    const claim = await checkinCall(site, access, userID, "/minimax-cloud/api/v1/signin/claim", {})
    const r = pos(claim?.data, "claim_result")
    const credit = pos(claim?.data, "points")
    const got = { ...(credit ? { credit } : {}), streak: streakFrom(sorted.indexOf(today) - 1) + 1 }
    if (r === 1) return { outcome: "claimed", ...got }
    if (r === 2) return { outcome: "done", ...got }
    throw new Error(`check-in: unknown claim_result ${JSON.stringify(claim?.data?.claim_result)}`)
  }
  if (today.status === 4) return { outcome: "ineligible" }
  return { outcome: "inactive" } // 1: the day hasn't started
}

// ---- requests -----------------------------------------------------------------

// QUOTA says a refusal is about the account's credits or plan running out.
const QUOTA = /insufficient|balance|credit|quota|exhaust|limit|余额|积分|额度|不足|用完|上限/i

// answer is the upstream's answer as magpie reads it: a refusal for running
// out of credits a 429 (so another account can take over), the sign-in
// noted as kept, or renewed when this request refreshed it.
async function answer(res, renewed) {
  const headers = new Headers(res.headers)
  headers.set("X-Magpie-Sign-In", renewed && res.ok ? "renewed" : "kept")
  if (res.status !== 402 && res.status !== 403 && res.status !== 429) return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  const text = await res.text()
  headers.delete("content-length")
  headers.delete("content-encoding")
  if (res.status === 429 || !QUOTA.test(text)) return new Response(text, { status: res.status, statusText: res.statusText, headers })
  let msg = text.trim()
  try {
    const v = JSON.parse(text)
    msg = v?.error?.message ?? v?.message ?? v?.msg ?? v?.base_resp?.status_msg ?? msg
  } catch {}
  headers.set("content-type", "application/json")
  return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "usage limit reached: " + msg } }), { status: 429, statusText: "Too Many Requests", headers })
}

// ---- the plugins ----------------------------------------------------------------

// MiniMax spends a refresh token once: the refresh gives a new one, and
// the old one asked again is invalid_grant, which signs the account out
// (MiniMax Code takes a lock across its processes for it). So a refresh
// token is never sent twice from here.
//
// renewing is each refresh under way, by site and the refresh token it
// spends; renewed is what each gave, by the token it spent. A token MiniMax
// has spent never works again, so what it gave answers for it as long as
// this process runs (KEEP_RENEWED_MS): a request that read the old token
// after the refresh was saved joins it rather than spending the old token
// again, and so does magpie's renewal when the save of what auth.refresh
// gave never reached the disk. It used to be kept one minute once saved,
// and magpie's save was taken as made: a write magpie failed (a file
// another program held on Windows) left the spent token on disk, and the
// next renewal, a minute or more later, sent it again, and MiniMax's
// invalid_grant signed the account out (Tiemo404 on X).
const renewing = new Map()
const renewed = new Map()

// latest is the sign-in a with the newest tokens this process got for it.
function latest(site, a) {
  for (let i = 0; i < 16 && a.refresh; i++) {
    const done = renewed.get(site.id + "\n" + a.refresh)
    if (!done) break
    a = { ...a, ...done.got }
  }
  return a
}

// forgetOld drops what refreshes gave longer ago than KEEP_RENEWED_MS.
function forgetOld() {
  for (const [k, d] of renewed) if (Date.now() - d.at >= KEEP_RENEWED_MS) renewed.delete(k)
}

// renew spends a's refresh token, once: those who come while it runs wait
// for it. save keeps what it gave; one it says failed is marked unsaved,
// and saved again at the next use (unsavedSince).
function renew(site, a, save) {
  const key = site.id + "\n" + a.refresh
  let r = renewing.get(key)
  if (!r) {
    r = (async () => {
      const t = await refreshToken(site, a.refresh)
      const got = { access: t.access, refresh: t.refresh, expires: t.expires }
      forgetOld()
      const d = { got, at: Date.now() }
      renewed.set(key, d)
      if ((await save({ ...a, ...got })) === false) d.unsaved = true
      return got
    })().finally(() => renewing.delete(key))
    renewing.set(key, r)
  }
  return r
}

// unsavedSince says a refresh this process made from the stored sign-in a
// on never reached the store: a holds a refresh token MiniMax has spent.
function unsavedSince(site, a) {
  for (let i = 0; i < 16 && a.refresh; i++) {
    const done = renewed.get(site.id + "\n" + a.refresh)
    if (!done) return false
    if (done.unsaved) return true
    a = { ...a, ...done.got }
  }
  return false
}

// SETTLE_MS are the waits, one after another, for a save another process
// of magpie's may be making when MiniMax turned a refresh token away as
// spent: the two spent it at once, and the one MiniMax answered saves what
// it got a moment after. The account is signed out only once the store
// still holds the token turned away after them (plugins#1909).
const SETTLE_MS = [250, 500, 750]

// storedNewer is the sign-in as stored now when it holds a refresh token
// other than those named (spent ones), waiting SETTLE_MS for one; else
// undefined.
async function storedNewer(getAuth, ...spent) {
  for (const ms of [0, ..._internal.settleMs]) {
    if (ms) await sleep(ms)
    const now = await getAuth().catch(() => undefined)
    if (now?.type === "oauth" && now.refresh && !spent.includes(now.refresh)) return now
  }
}

function accountSession(site, client, accountID = site.id) {
  // save keeps a renewed sign-in, tried three times: MiniMax has spent the
  // token it replaces, so one that never reaches the store signs the account
  // out at the next start (plugins#1909). One that fails is said in
  // magpie's log, and saved again at the account's next use (fresh).
  const save = async (a) => {
    if (typeof client?.auth?.set !== "function") return undefined
    let why
    for (let i = 0; i < 3; i++) {
      if (i) await sleep(100 * i)
      try {
        await client.auth.set({ path: { id: accountID }, body: a })
        return true
      } catch (e) {
        why = e
      }
    }
    try {
      await client.app?.log?.({ body: { service: site.id, level: "error", message: `saving the renewed ${site.name} sign-in: ${why?.message ?? why}; tried again at its next use` } })
    } catch {}
    return false
  }

  // fresh is the account with an access token that isn't about to end,
  // refreshed (and saved) when it is, or when MiniMax turned away the
  // access token rejected and no newer one is had. renewed says the
  // token isn't the one getAuth read: this call or another refreshed it.
  const fresh = async (getAuth, rejected, again = 0) => {
    const stored = await getAuth()
    if (stored?.type !== "oauth" || !stored.access) throw new Error(`${site.name} isn't signed in`)
    const a = latest(site, stored)
    const newer = a.access !== stored.access
    // a refresh whose save failed: saved now, the store still holding the
    // token it spent
    if (newer && unsavedSince(site, stored) && (await save({ ...stored, ...a }))) {
      for (let b = stored, i = 0; i < 16 && b.refresh; i++) {
        const done = renewed.get(site.id + "\n" + b.refresh)
        if (!done) break
        delete done.unsaved
        b = { ...b, ...done.got }
      }
    }
    if (rejected !== undefined && a.access !== rejected) return { a, renewed: true }
    const force = rejected !== undefined
    if (!force && !(a.expires && Date.now() >= a.expires - EARLY_MS)) return { a, renewed: newer }
    if (!a.refresh) {
      if (Date.now() < a.expires) return { a, renewed: newer }
      throw new SignInExpired(site)
    }
    try {
      return { a: { ...a, ...(await renew(site, a, save)) }, renewed: true }
    } catch (e) {
      if (signedOut(e)) {
        // spent by someone else (magpie's renewal, another process of
        // magpie's), who saved the new one, or is saving it: that one is
        // used. Signed out only when the store still holds the one turned
        // away (plugins#1909).
        const now = again < 3 ? await storedNewer(getAuth, a.refresh, stored.refresh) : undefined
        if (now) return fresh(getAuth, rejected, again + 1)
        throw new SignInExpired(site)
      }
      // passing: the token in hand may still do
      if (!force && Date.now() < a.expires) return { a, renewed: newer }
      throw Object.assign(new Error(`${site.name} token refresh: ${e?.message ?? e}`), { signIn: "kept" })
    }
  }
  return fresh
}

function makePlugin(site) {
  return async ({ client, magpie } = {}) => {
    const fresh = accountSession(site, client)
    // magpie's host (OpenCode has no magpie): see inputsOf
    const host = Boolean(magpie)
    const cardActions = Boolean(magpie?.cardActions)
    const autoUseOn = () => {
      try { return magpie?.option?.(site.id, AUTO_USE) === true } catch { return false }
    }
    const using = new Map()

    // one conversation id for requests that come with none of their own
    const session = randomUUID()

    return {
      config: async (config) => {
        config.provider ??= {}
        config.provider[site.id] ??= {}
        const p = config.provider[site.id]
        p.name ??= site.name
        p.npm ??= NPM
        p.api ??= api(site)
        p.models = { ...configModels(host), ...(p.models ?? {}) }
      },
      // Magpie lists this beside Tavily and the rest, signed in as this site
      search: createSearchHook(site, (access, path, body, opts) => postTool(site, access, path, body, opts)),
      // the conversation's id, which MiniMax Code sends with each request
      "chat.headers": async (input, output) => {
        const id = input?.model?.providerID ?? input?.provider?.info?.id
        if (id !== site.id || !input?.sessionID) return
        output.headers["X-Mavis-Session-Id"] = input.sessionID
      },
      provider: {
        id: site.id,
        // MiniMax Code's live list, when it answers; else the list above
        async models(provider, { auth }) {
          if (auth?.type !== "oauth" || !auth.access) return provider.models
          try {
            const { a } = await fresh(async () => auth)
            const ms = await liveModels(site, a.access)
            if (!ms.length) return provider.models
            return withMediaModels(Object.fromEntries(ms.map((m) => [m.id, modelOf(site, provider, m, host)])), site, provider)
          } catch (e) {
            if (e instanceof SignInExpired) throw e
            return provider.models
          }
        },
      },
      auth: {
        provider: site.id,
        // magpie renews the sign-in LEAD_MS before its end, once for the
        // account, before its requests, models and usage ask for it; the
        // check before each request below stays for OpenCode, which
        // doesn't call this
        refreshLead: LEAD_MS,
        rotating: true,
        async refresh(auth) {
          if (auth?.type !== "oauth" || !auth.access || !auth.refresh) return undefined
          const a = latest(site, auth)
          // renewed here already, the store not yet saying so
          if (a.access !== auth.access && Date.now() < a.expires - LEAD_MS) return { access: a.access, refresh: a.refresh, expires: a.expires }
          try {
            // magpie saves what this gives
            return await renew(site, a, async () => true)
          } catch (e) {
            if (signedOut(e)) throw new SignInExpired(site)
            throw e
          }
        },
        async loader(getAuth) {
          const auth = await getAuth()
          if (auth?.type !== "oauth") return {}
          return {
            baseURL: api(site),
            apiKey: PLACEHOLDER_KEY,
            async fetch(input, init) {
              const req = input instanceof Request ? input : null
              let body = init?.body
              if (body === undefined && req) body = await req.clone().arrayBuffer()
              const url = req ? req.url : input instanceof URL ? input.href : input
              const send = (a) => {
                const headers = new Headers(init?.headers ?? req?.headers)
                headers.delete("content-length")
                headers.set("Authorization", "Bearer " + a.access)
                headers.set("x-api-key", PLACEHOLDER_KEY)
                headers.set("User-Agent", "MiniMaxAgent")
                headers.set("X-Mavis-Agent-Id", "main")
                headers.set("X-Mavis-Timezone-Offset", String(new Date().getTimezoneOffset() * -60))
                if (!headers.get("X-Mavis-Session-Id")) headers.set("X-Mavis-Session-Id", session)
                if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01")
                // MiniMax answers a chat it is asked to compress as one gzip
                // member, flushed when the answer is done: the events of a
                // streamed answer all arrive at once, and the first token
                // waits for the last. Asked uncompressed, it sends the
                // events as they come.
                headers.set("accept-encoding", "identity")
                return siteFetch(site, url, { ...init, method: init?.method ?? req?.method ?? "POST", headers, body }, "chat")
              }
              let { a, renewed: did } = await fresh(getAuth)
              // A 401 is renewed per tool call inside the transport, and
              // only that call is asked again: retrying the whole media
              // request would run a paid generate_image a second time when
              // the 401 came on the get_asset_url after it.
              const mediaRequest = makeTokenRequest(site, a.access, async (rejected) => {
                ;({ a } = await fresh(getAuth, rejected))
                did = true
                return a.access
              })
              let res
              try {
                res = await handleMediaFetch(url, {
                  method: init?.method ?? req?.method ?? "POST",
                  body,
                  headers: init?.headers ?? req?.headers,
                  signal: init?.signal ?? req?.signal,
                }, { request: mediaRequest, siteId: site.id })
                if (res) return answer(res, did)
                res = await send(a)
                if (res.status === 401) {
                  // the token was turned away before its end: a newer one
                  // if there is one, else refreshed, and sent once more
                  ;({ a } = await fresh(getAuth, a.access))
                  did = true
                  res = await send(a)
                }
              } catch (e) {
                // sent on to the other site: not the account's fault, so
                // neither a refused sign-in nor a refresh
                if (!(e instanceof OtherSite)) throw e
                return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: e.message } }), {
                  status: 502,
                  statusText: "Bad Gateway",
                  headers: { "content-type": "application/json", "X-Magpie-Sign-In": did ? "renewed" : "kept" },
                })
              }
              return answer(res, did)
            },
          }
        },
        // magpie's own switch (#1884): off until the user turns it on.
        // Using a card is irreversible, so the confirm is asked first.
        options: [
          {
            key: AUTO_USE,
            label: "Auto-use reset cards",
            description: "When the plan's weekly quota is exhausted and an unexpired reset card remains, spend the card that expires soonest and refresh usage. Off by default. Plugin login only; an API Key cannot list or use reset cards. Using a card is irreversible.",
            confirm: USE_CONFIRM,
            labels: { zh: "自动使用重置卡" },
            descriptions: {
              zh: "套餐周额度用尽且还有未过期重置卡时，自动使用最早到期的一张并刷新额度。默认关闭。仅插件登录可用；API Key 不能查询或使用重置卡。使用一张卡不可撤销。",
            },
            confirms: { zh: "使用重置卡不可撤销：会用掉最早到期的一张并重置套餐额度。" },
          },
        ],
        // the account's credits, M Plan, reset cards and off-peak label
        async usage(getAuth) {
          const auth = await getAuth()
          if (auth?.type === "api") return apiKeyUsage()
          if (auth?.type !== "oauth" || !auth.access) return { error: "not signed in" }
          let a, did
          try {
            ;({ a, renewed: did } = await fresh(getAuth))
          } catch (e) {
            return { error: e?.message ?? String(e), ...(e?.signIn ? { signIn: e.signIn } : {}) }
          }
          try {
            const who = a.realUserID ? { realUserID: a.realUserID, email: a.email, name: a.name } : await identity(site, a.access)
            const m = await membership(site, a.access, who.realUserID)
            let windows = []
            let error
            let title
            if (m.hasTokenPlan && m.opGroupId) {
              // asked together: a stalled title costs its 5 seconds at most, not 5 more after the windows
              ;[windows, title] = await Promise.all([
                planQuota(site, a.access, m.opGroupId).catch((e) => {
                  error = e?.message ?? String(e)
                  return []
                }),
                planTitle(site, a.access, m.opGroupId),
              ])
            }
            // the credits as a share of what the live batches granted
            // (#393); beside an M Plan they are its fallback, aside. A
            // ledger that can't be read leaves the balance alone.
            try {
              const b = await ledgerBatches(site, a.access, who.realUserID)
              const cw = b && creditsWindow(b)
              if (cw) windows = [...windows, m.hasTokenPlan ? { ...cw, aside: true } : cw]
            } catch {}
            // reset cards: same policy as a failed credit ledger
            let cards
            try {
              cards = await listResetCards(site, a.access, who.realUserID)
            } catch {}
            if (autoUseOn() && m.hasTokenPlan && planExhausted(windows)) {
              const pick = cardToSpend(cards?.cards)
              if (pick) {
                try {
                  await useResetCard(site, a.access, who.realUserID, pick)
                  if (m.hasTokenPlan && m.opGroupId) {
                    windows = await planQuota(site, a.access, m.opGroupId).catch(() => windows)
                    try {
                      const b = await ledgerBatches(site, a.access, who.realUserID)
                      const cw = b && creditsWindow(b)
                      if (cw) windows = [...windows.filter((w) => w.name !== "Credits"), { ...cw, aside: true }]
                    } catch {}
                  }
                  try { cards = await listResetCards(site, a.access, who.realUserID) } catch { cards = undefined }
                } catch {}
              }
            }
            if (m.hasTokenPlan) windows = [...windows, offPeakWindow()]
            const out = {
              ...usageOf(title ? { ...m, title } : m, windows),
              ...(resetsOf(cards) ? { resets: resetsOf(cards) } : {}),
              ...(error ? { error } : {}),
              user: who.email || who.name || who.realUserID,
              signIn: did ? "renewed" : "kept",
            }
            if (cardActions && cardToSpend(cards?.cards)) {
              out.actions = [{ id: USE_RESET, label: USE_LABEL, confirm: USE_CONFIRM }]
            }
            return out
          } catch (e) {
            return { error: e?.message ?? String(e), signIn: "kept" }
          }
        },
        // the usage-card button: spends the soonest-expiring card. Magpie
        // refreshes the card after this returns. An older magpie without
        // cardActions never draws the button and is refused here.
        async action(getAuth, provider, { id } = {}) {
          if (id !== USE_RESET) throw new Error(`${site.name} has no card action called ${id}`)
          if (!cardActions) throw new Error("This magpie does not run card actions; nothing was spent.")
          const auth = await getAuth()
          if (auth?.type === "api") throw new Error(API_KEY_RESET)
          if (auth?.type !== "oauth" || !auth.access) throw new Error("not signed in")
          const { a } = await fresh(getAuth)
          const who = a.realUserID ? { realUserID: a.realUserID } : await identity(site, a.access)
          const key = site.id + "\n" + who.realUserID
          if (using.has(key)) return using.get(key)
          const run = (async () => {
            const cards = await listResetCards(site, a.access, who.realUserID)
            const pick = cardToSpend(cards.cards)
            if (!pick) throw new Error("This account has no reset card to spend.")
            await useResetCard(site, a.access, who.realUserID, pick)
            return { message: "Reset card used. Using a card is irreversible. · 已使用一张重置卡，不可撤销。" }
          })()
          using.set(key, run)
          try {
            return await run
          } finally {
            using.delete(key)
          }
        },
        // the daily check-in (每日签到): magpie runs it once a day per
        // account, and its Check in now button asks right away; the
        // outcome lands on the account's Usage card.
        async checkin(getAuth) {
          const auth = await getAuth()
          if (auth?.type !== "oauth" || !auth.access) return { outcome: "failed", message: "not signed in" }
          let a
          try {
            ;({ a } = await fresh(getAuth))
          } catch (e) {
            return { outcome: "failed", message: e?.message ?? String(e), ...(e?.signIn ? { signIn: e.signIn } : {}) }
          }
          const failed = (e) => ({ outcome: "failed", message: e?.message ?? String(e), ...(e?.signIn ? { signIn: e.signIn } : {}) })
          try {
            return await checkinOf(site, a.access, a.realUserID)
          } catch (e) {
            if (!(e instanceof AccountRefused && e.status === 401)) return failed(e)
            // MiniMax Code's /checkin on a 401: renewed, and asked once more
            try {
              ;({ a } = await fresh(getAuth, a.access))
            } catch (e2) {
              return e2 instanceof SignInExpired ? failed(e2) : failed(e)
            }
            try {
              return await checkinOf(site, a.access, undefined)
            } catch (e2) {
              return failed(e2)
            }
          }
        },
        methods: [
          {
            type: "oauth",
            label: `${site.name} account`,
            async authorize() {
              const d = await startDevice(site)
              return {
                url: d.url,
                instructions: `Sign in to ${site.name} in the browser and confirm the code ${d.userCode}; this finishes by itself.`,
                method: "auto",
                async callback() {
                  try {
                    const t = await pollDevice(site, d)
                    let who = {}
                    try {
                      who = await identity(site, t.access)
                    } catch {}
                    const uid = who.realUserID ?? t.accountID ?? t.subject ?? ""
                    return {
                      type: "success",
                      access: t.access,
                      refresh: t.refresh,
                      expires: t.expires,
                      accountId: who.email || who.name || uid || site.name,
                      uid,
                      ...(who.realUserID ? { realUserID: who.realUserID } : {}),
                      ...(who.email ? { email: who.email } : {}),
                      ...(who.name ? { name: who.name } : {}),
                    }
                  } catch (e) {
                    return { type: "failed", error: `${site.name} sign-in: ${e?.message ?? e}` }
                  }
                },
              }
            },
          },
        ],
      },
    }
  }
}

// Tools run outside a chat account's scope. Read the explicitly selected
// account afresh for each call; the site's first stored account is the default.
function toolHttpError(site, status) {
  return Object.assign(new Error(site.name + " tool API: HTTP " + status), { status })
}

function redactSecrets(message, secrets) {
  let out = String(message)
  for (const secret of secrets) if (secret) out = out.replaceAll(secret, "<redacted>")
  return out
}

function toolRequestInit(site, access, path, body, abort) {
  return {
    url: new URL(path, site.llm).href,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "MiniMaxAgent", Authorization: "Bearer " + access },
      body: JSON.stringify(body ?? {}),
      signal: abort,
    },
    what: site.name + " tool API",
  }
}

// MiniMax reports some account refusals inside the envelope (HTTP 200)
// rather than as an HTTP status. These codes, from MiniMax's published
// error code list, are thrown with the HTTP status they mean, so magpie
// rests the account for search the way it does for a real 429 or 402:
// rate, token, connection and plan-window limits are 429; no balance or
// credit is 402. Any other code is thrown with no status.
const REFUSAL_STATUS = new Map([
  [1002, 429], [1039, 429], [1041, 429], [1045, 429], [2045, 429], [2056, 429], [2062, 429],
  [1008, 402], [2053, 402],
])
function envelopeError(code, message) {
  const err = new Error("MiniMax tool API: " + (message ?? "status " + code))
  const status = REFUSAL_STATUS.get(code)
  if (status) err.status = status
  return err
}

// parseToolEnvelope reads one tool API response: a non-OK status is
// thrown with that status (so a 401 can be renewed), then the JSON
// envelope and base_resp are checked the same way for chat tools and
// the native media/search path.
async function parseToolEnvelope(res, site, abort) {
  if (!res.ok) throw toolHttpError(site, res.status)
  let env
  try { env = obj(JSON.parse(await res.text())) } catch {
    abort.throwIfAborted()
    throw new Error("MiniMax tool API: invalid JSON response")
  }
  if (!env) throw new Error("MiniMax tool API: expected a JSON object")
  if (env.code !== undefined) {
    const { code: rawCode, message, ...payload } = env
    const code = num(rawCode)
    if (code === undefined) throw new Error("MiniMax tool API: invalid response code")
    if (code !== 0) throw envelopeError(code, str(env, "message"))
    if (env.base_resp === undefined) env = { ...payload, base_resp: { status_code: code, status_msg: message } }
  }
  if (env.base_resp !== undefined) {
    const br = obj(env.base_resp)
    const code = br && num(br.status_code)
    if (code === undefined) throw new Error("MiniMax tool API: invalid base_resp")
    if (code !== 0) throw envelopeError(code, str(br, "status_msg"))
  }
  checked(env, "MiniMax tool API")
  abort.throwIfAborted()
  return env
}

async function postTool(site, access, path, body, { signal, timeoutMs = 30000 } = {}) {
  const abort = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
  abort.throwIfAborted()
  const req = toolRequestInit(site, access, path, body, abort)
  const res = await siteFetch(site, req.url, req.init, req.what)
  try {
    return await parseToolEnvelope(res, site, abort)
  } catch (e) {
    e.message = redactSecrets(e.message, [access])
    throw e
  }
}

// makeTokenRequest is the tool transport for one signed-in account. Like
// createToolRequest, a 401 is renewed per HTTP call: renewAccess(rejected)
// gives a newer token, and only the call that got the 401 is sent again.
// Later calls keep the newer token. Without renewAccess a 401 is thrown
// with its status.
function makeTokenRequest(site, access, renewAccess) {
  let current = access
  const secrets = new Set([access])
  return async (siteID, path, body, { signal, timeoutMs = 30000 } = {}) => {
    if (siteID !== site.id) throw new Error("account must belong to the selected MiniMax Code site")
    const abort = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
    abort.throwIfAborted()
    const send = (token) => {
      abort.throwIfAborted()
      const req = toolRequestInit(site, token, path, body, abort)
      return siteFetch(site, req.url, req.init, req.what)
    }
    try {
      const sent = current
      let res = await send(sent)
      if (res.status === 401 && renewAccess) {
        await res.body?.cancel()
        // another call may have renewed it already
        if (current === sent) current = await renewAccess(sent)
        secrets.add(current)
        res = await send(current)
      }
      return await parseToolEnvelope(res, site, abort)
    } catch (e) {
      e.message = redactSecrets(e.message, secrets)
      throw e
    }
  }
}

function createToolRequest({ client, directory }) {
  const sessions = new Map()
  return async (siteID, path, body, { signal, timeoutMs = 30000, account } = {}) => {
    const site = SITES[siteID]
    if (!site) throw new Error("unknown MiniMax Code site")
    let id = account
    const belongs = (key) => typeof key === "string" && (key === site.id || key.startsWith(site.id + "#") && key.length > site.id.length + 1)
    if (id !== undefined && !belongs(id))
      throw new Error("account must belong to the selected MiniMax Code site")
    if (!directory) throw new Error("MiniMax tools require Magpie's config directory")
    const abort = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
    abort.throwIfAborted()
    // Stop this tool promptly while a shared token rotation finishes and saves.
    const wait = async (pending) => {
      let onAbort
      const cancelled = new Promise((_, reject) => {
        onAbort = () => reject(abort.reason)
        abort.addEventListener("abort", onAbort, { once: true })
      })
      try {
        abort.throwIfAborted()
        return await Promise.race([pending, cancelled])
      } finally { abort.removeEventListener("abort", onAbort) }
    }
    const getAuth = async () => {
      let store
      try {
        store = obj(JSON.parse(await readFile(join(directory, "plugin-auth.json"), "utf8")))
      } catch (e) {
        if (e.code === "ENOENT") throw new Error("Sign in to " + site.name + " in Magpie before using its tools")
        throw new Error("MiniMax tools: Magpie's plugin-auth.json could not be read")
      }
      if (!store) throw new Error("MiniMax tools: invalid Magpie account store")
      // Resolve once per call so a retry stays on the same account. The
      // default is the one magpie's host takes for a request that names
      // none (accountsOf): the bare site id, else the first key by name,
      // never the order the file happens to hold them in.
      id ??= Object.keys(store).filter(belongs).sort((x, y) => (x === site.id ? -1 : y === site.id ? 1 : x < y ? -1 : x > y ? 1 : 0))[0] ?? site.id
      return Object.hasOwn(store, id) ? store[id] : undefined
    }
    await wait(getAuth())
    if (!sessions.has(id)) sessions.set(id, accountSession(site, client, id))
    const fresh = sessions.get(id)
    let { a } = await wait(fresh(getAuth))
    const secrets = new Set([a.access, a.refresh].filter(Boolean))
    const send = (auth) => {
      abort.throwIfAborted()
      const req = toolRequestInit(site, auth.access, path, body, abort)
      return siteFetch(site, req.url, req.init, req.what)
    }
    try {
      let res = await send(a)
      // A 401 means the request was refused before execution. Transport
      // failures and business errors are surfaced, never replayed.
      if (res.status === 401) {
        await res.body?.cancel()
        ;({ a } = await wait(fresh(getAuth, a.access)))
        secrets.add(a.access)
        if (a.refresh) secrets.add(a.refresh)
        res = await send(a)
      }
      return await parseToolEnvelope(res, site, abort)
    } catch (e) {
      abort.throwIfAborted()
      e.message = redactSecrets(e.message, secrets)
      throw e
    }
  }
}

export const MiniMaxCodeToolsPlugin = async (input, options = {}) => {
  const request = createToolRequest(input)
  const compact = { compactTools: compactToolsOn(options) }
  return { tool: { ...createConnectorTools(request, compact).tool, ...createWebTools(request) } }
}

export const MiniMaxCodeAuthPlugin = makePlugin(SITES["minimax-code"])
export const MiniMaxCodeGlobalAuthPlugin = makePlugin(SITES["minimax-code-global"])

// for tests
export const _internal = { now: () => Date.now(), settleMs: SETTLE_MS, SITES, MODELS, createToolRequest, postTool, makeTokenRequest, parseToolEnvelope, toolHttpError, signed, md5, parseModels, planWindows, membershipOf, usageOf, credits, creditsWindow, ledgerBatches, variants, renewing, renewed, startDevice, pollDevice, checkinOf, offPeakOf, offPeakWindow, resetCardsOf, cardToSpend, planExhausted, listResetCards, useResetCard }
