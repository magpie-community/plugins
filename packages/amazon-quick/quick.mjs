// Amazon Quick's own wire: AWS SSO-OIDC sign-in, the Quick desktop
// WebSocket, its AWS EventStream frames, and the qbs-event quota read.
// Unofficial. The plugin refuses any origin outside the hosts Quick's
// desktop app itself uses, stores nothing itself, and never logs a token.
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:http"

export const ID = "amazon-quick"
export const DISCOVERY_URL = "https://quick.aws.com/sn"
export const APP_VERSION = "1.2.4660"
export const OIDC_SCOPE = "quicksight:read_write"
export const OIDC_CLIENT_NAME = "AmazonQuick-Desktop"
export const DEFAULT_ISSUER = "https://identitycenter.amazonaws.com/ssoins-72233407e73f5d00"

const MAX_FRAME_BYTES = 63000
const MAX_PARTS = 16
const REQUEST_TIMEOUT = 10 * 60 * 1000
const IDLE_TIMEOUT = 120 * 1000
// idleTimeout is a limiter's knob so tests can shrink the idle limit; the
// idle error itself still reads from it at run time.
let idleTimeout = IDLE_TIMEOUT
const CONNECT_TIMEOUT = 25 * 1000
const CALLBACK_PORTS = Array.from({ length: 20 }, (_, i) => 18080 + i)
const TENANT_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.dp\.appintegrations\.([a-z0-9-]+)\.prod\.plato\.ai\.aws\.dev$/
const REGION = /^[a-z]{2}-[a-z]+-\d$/
const TOKEN = /\b(?:ao[ar]_[A-Za-z0-9._-]{8,}|Bearer\s+[A-Za-z0-9._~+/-]{8,})\b/g

export class QuickError extends Error {
  constructor(message, { status = 502, code = "quick_error", retryable = false, signIn } = {}) {
    super(message)
    this.name = "QuickError"
    this.status = status
    this.code = code
    this.retryable = retryable
    if (signIn) this.signIn = signIn
  }
}

export function redact(text) {
  return String(text ?? "").replace(TOKEN, "[redacted]").slice(0, 400)
}

// Quick's data plane accepts QUICK_WORK_DESKTOP_MAC / _WINDOWS (no _MACOS_),
// per the surfaceType enum its own validation error reports.
export function surfaceType() {
  if (process.platform === "darwin") return "QUICK_WORK_DESKTOP_MAC"
  if (process.platform === "win32") return "QUICK_WORK_DESKTOP_WINDOWS"
  return "QUICK_WORK_DESKTOP_WINDOWS"
}

export function normalizeTenant(raw) {
  const u = parseHttps(raw)
  const host = u.hostname.toLowerCase()
  const m = TENANT_HOST.exec(host)
  if (!m) throw new QuickError("not an Amazon Quick tenant address", { status: 400, code: "bad_tenant" })
  if (u.port || u.username || u.password || u.pathname !== "/" || u.search || u.hash)
    throw new QuickError("the tenant address carries more than its host", { status: 400, code: "bad_tenant" })
  return { tenantUrl: `https://${host}`, region: m[1], host }
}

export function normalizeIssuer(raw) {
  const u = parseHttps(raw)
  if (u.hostname.toLowerCase() !== "identitycenter.amazonaws.com" || !/^\/ssoins-[a-z0-9]+$/.test(u.pathname))
    throw new QuickError("not an AWS Identity Center issuer", { status: 400, code: "bad_issuer" })
  if (u.port || u.username || u.password || u.search || u.hash)
    throw new QuickError("the issuer address carries more than its path", { status: 400, code: "bad_issuer" })
  return `${u.origin}${u.pathname}`
}

export function normalizeRegion(raw) {
  const region = String(raw ?? "").trim()
  if (!REGION.test(region)) throw new QuickError("not an AWS region", { status: 400, code: "bad_region" })
  return region
}

function parseHttps(raw) {
  let u
  try { u = new URL(String(raw ?? "").trim()) } catch { throw new QuickError("not a URL", { status: 400, code: "bad_url" }) }
  if (u.protocol !== "https:") throw new QuickError("not an https address", { status: 400, code: "bad_url" })
  return u
}

export function oidcBase(region) {
  return `https://oidc.${normalizeRegion(region)}.amazonaws.com`
}

export function inferRegion(tenantUrl) {
  try { return normalizeTenant(tenantUrl).region } catch { return "" }
}

export function randomHex(bytes = 16) {
  return randomBytes(bytes).toString("hex")
}

export function uuid() {
  return randomUUID()
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge }
}

async function postJSON(url, payload, { signal, timeout = 30000, token } = {}) {
  const headers = { "content-type": "application/json", accept: "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  let res
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      cache: "no-store",
      signal: signalWithTimeout(signal, timeout),
    })
  } catch (e) {
    if (e?.name === "AbortError") throw new QuickError("the request timed out", { status: 504, code: "timeout", retryable: true })
    throw new QuickError(`the network refused the request: ${e?.message ?? e}`, { status: 502, code: "network", retryable: true })
  }
  const text = await res.text()
  let data
  try { data = text ? JSON.parse(text) : {} } catch { data = undefined }
  if (!res.ok) {
    const detail = data?.message || data?.error_description || data?.error || redact(text)
    throw new QuickError(`Amazon Quick sign-in answered HTTP ${res.status}${detail ? `: ${detail}` : ""}`, {
      status: res.status === 401 || res.status === 403 ? 401 : res.status >= 500 ? 502 : 400,
      code: res.status === 400 ? "sign_in_rejected" : "sign_in_failed",
    })
  }
  if (data === undefined) throw new QuickError("Amazon Quick sign-in answered something that isn't JSON", { status: 502, code: "bad_reply" })
  return data
}

function signalWithTimeout(signal, ms) {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, AbortSignal.timeout(ms)].filter(Boolean))
  const own = AbortSignal.timeout(ms)
  if (!signal) return own
  const ctl = new AbortController()
  const stop = () => ctl.abort()
  signal.addEventListener("abort", stop, { once: true })
  own.addEventListener("abort", stop, { once: true })
  return ctl.signal
}

export async function registerClient({ region, issuerUrl, redirectUri, signal }) {
  const data = await postJSON(`${oidcBase(region)}/client/register`, {
    clientName: OIDC_CLIENT_NAME,
    clientType: "public",
    issuerUrl: normalizeIssuer(issuerUrl),
    grantTypes: ["authorization_code", "refresh_token"],
    redirectUris: [redirectUri],
    scopes: [OIDC_SCOPE],
  }, { signal })
  if (!data.clientId || !data.clientSecret)
    throw new QuickError("AWS sign-in registered no client", { status: 502, code: "bad_registration" })
  return {
    clientId: String(data.clientId),
    clientSecret: String(data.clientSecret),
    clientSecretExpiresAt: Number(data.clientSecretExpiresAt) || undefined,
  }
}

export function authorizeUrl({ region, clientId, redirectUri, state, challenge }) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scopes: OIDC_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })
  return `${oidcBase(region)}/authorize?${q}`
}

export async function exchangeCode({ region, clientId, clientSecret, redirectUri, code, verifier, signal }) {
  const data = await postJSON(`${oidcBase(region)}/token`, {
    clientId,
    clientSecret,
    grantType: "authorization_code",
    code,
    codeVerifier: verifier,
    redirectUri,
  }, { signal })
  if (!data.accessToken) throw new QuickError("AWS sign-in returned no access token", { status: 502, code: "bad_token" })
  return tokenResult(data)
}

export async function refreshAccess({ region, clientId, clientSecret, refresh, signal }) {
  let data
  try {
    data = await postJSON(`${oidcBase(region)}/token`, {
      clientId,
      clientSecret,
      grantType: "refresh_token",
      refreshToken: refresh,
    }, { signal })
  } catch (e) {
    if (e?.status === 400) throw new QuickError("Amazon Quick sign-in expired; sign in again", { status: 401, code: "expired", signIn: "expired" })
    throw e
  }
  if (!data.accessToken) throw new QuickError("AWS sign-in renewed nothing", { status: 401, code: "expired", signIn: "expired" })
  return tokenResult(data, refresh)
}

function tokenResult(data, previousRefresh) {
  const expiresIn = Number(data.expiresIn) > 0 ? Number(data.expiresIn) : 3600
  const refresh = data.refreshToken ? String(data.refreshToken) : previousRefresh
  return {
    access: String(data.accessToken),
    ...(refresh ? { refresh } : {}),
    expires: Date.now() + expiresIn * 1000,
  }
}

export function parseDiscovery(input) {
  const raw = String(input ?? "").trim()
  if (!raw) throw new QuickError("no Quick sign-in address was given", { status: 400, code: "no_discovery" })

  let target = raw
  if (!target.includes("://") && (target.includes("=") || target.startsWith("?")))
    target = `http://127.0.0.1/discovery?${target.replace(/^\?/, "")}`
  let u
  try { u = new URL(target) } catch { throw new QuickError("that is not a Quick sign-in address", { status: 400, code: "bad_discovery" }) }

  const merged = new URLSearchParams(u.search)
  let frag = u.hash.replace(/^#/, "")
  const qm = frag.indexOf("?")
  if (qm >= 0) frag = frag.slice(qm + 1)
  if (frag.includes("=")) for (const [k, v] of new URLSearchParams(frag)) if (!merged.get(k)) merged.set(k, v)
  const first = (...keys) => {
    for (const k of keys) if (merged.get(k)) return String(merged.get(k))
    return ""
  }
  if (first("error")) {
    const code = first("error")
    const desc = first("error_description", "errorDescription")
    throw new QuickError(`the Quick sign-in returned an error: ${code}${desc ? ` (${desc})` : ""}`, { status: 400, code: "discovery_error" })
  }

  let tenantUrl = first("tenant_url", "tenantUrl", "tenant")
  if (!tenantUrl && first("ws_host", "wsHost"))
    tenantUrl = `https://${first("ws_host", "wsHost").replace(/^https?:\/\//, "")}`
  if (!tenantUrl && u.protocol === "https:" && u.hostname && !["127.0.0.1", "localhost"].includes(u.hostname.toLowerCase()))
    tenantUrl = `https://${u.host}`
  if (!tenantUrl)
    throw new QuickError("the sign-in page returned no Quick tenant; copy the whole 127.0.0.1 address it landed on", { status: 400, code: "no_tenant" })
  const tenant = normalizeTenant(tenantUrl)

  let issuerUrl = first("issuer_url", "issuerUrl", "issuer")
  if (!issuerUrl && first("idc_instance_id", "idcInstanceId"))
    issuerUrl = `https://identitycenter.amazonaws.com/${first("idc_instance_id", "idcInstanceId")}`
  issuerUrl = issuerUrl ? normalizeIssuer(issuerUrl) : DEFAULT_ISSUER

  const region = first("idc_region", "idcRegion", "region") || tenant.region
  return { tenantUrl: tenant.tenantUrl, issuerUrl, region: normalizeRegion(region), host: tenant.host }
}

export function discoveryURL(port) {
  const surface = `desktop:${randomHex(12)}:${port}:${APP_VERSION}`
  return `${DISCOVERY_URL}?qwSurface=${encodeURIComponent(surface)}`
}

function listen(server, port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const onError = (e) => { server.off("listening", onListening); reject(e) }
    const onListening = () => { server.off("error", onError); resolve() }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
}

function close(server) {
  return new Promise((resolve) => {
    try { server.close(() => resolve()) } catch { resolve() }
  })
}

// One browser visit: quick.aws.com returns the account's tenant and issuer
// to the loopback server, which then sends the same browser to AWS's
// authorize page and takes the code there. Both steps stay on 127.0.0.1.
export async function startSignIn({ discovery, signal } = {}) {
  let server
  let port
  for (const p of CALLBACK_PORTS) {
    const candidate = createServer()
    try {
      await listen(candidate, p)
      server = candidate
      port = p
      break
    } catch { candidate.close?.() }
  }
  if (!server) throw new QuickError("no local port (18080-18099) is free for the sign-in", { status: 500, code: "no_port" })

  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`
  let settle
  let settled = false
  const done = new Promise((resolve) => { settle = resolve })
  const finish = (value) => {
    if (settled) return
    settled = true
    settle(value)
  }

  let account = null
  if (discovery) account = parseDiscovery(discovery)
  let pending = null

  const prepare = async () => {
    const reg = await registerClient({ region: account.region, issuerUrl: account.issuerUrl, redirectUri, signal })
    const { verifier, challenge } = pkce()
    const state = randomHex(16)
    pending = { ...reg, verifier, state }
    return authorizeUrl({ region: account.region, clientId: reg.clientId, redirectUri, state, challenge })
  }

  const html = (res, code, title, body) => {
    res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" })
    res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px/1.6 system-ui;max-width:34em;margin:12vh auto;padding:0 1em"><h1 style="font-size:1.3em">${title}</h1><p>${body}</p></body>`)
  }

  server.on("request", async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", redirectUri)
      if (url.pathname === "/oauth/callback") {
        if (!pending) return html(res, 400, "Sign-in didn't start", "Start the sign-in again.")
        if (url.searchParams.get("state") !== pending.state) return html(res, 400, "This sign-in isn't from this request", "Start the sign-in again.")
        if (url.searchParams.get("error")) {
          const msg = url.searchParams.get("error_description") || url.searchParams.get("error")
          finish({ type: "failed", error: msg })
          return html(res, 200, "Sign-in didn't finish", escapeHTML(msg))
        }
        const code = url.searchParams.get("code")
        if (!code) return html(res, 400, "No code came back", "Start the sign-in again.")
        const tok = await exchangeCode({
          region: account.region, clientId: pending.clientId, clientSecret: pending.clientSecret,
          redirectUri, code, verifier: pending.verifier, signal,
        })
        finish({
          type: "success",
          provider: ID,
          access: tok.access,
          refresh: tok.refresh,
          expires: tok.expires,
          tenantUrl: account.tenantUrl,
          issuerUrl: account.issuerUrl,
          region: account.region,
          clientId: pending.clientId,
          clientSecret: pending.clientSecret,
          clientSecretExpiresAt: pending.clientSecretExpiresAt,
          accountId: account.host,
          name: "Amazon Quick",
        })
        return html(res, 200, "You're signed in", "Amazon Quick is signed in. You can close this tab.")
      }

      if (!account) {
        const here = new URL(req.url ?? "/", redirectUri)
        if (here.pathname === "/" && !here.search) {
          // Some Quick login pages hand the account back in the fragment,
          // which never reaches a server. The page sends it back as a query.
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" })
          return res.end(`<!doctype html><meta charset="utf-8"><body>Signing in…<script>
const p = new URLSearchParams(location.search)
const h = location.hash.replace(/^#/, "")
const at = h.indexOf("?")
for (const [k, v] of new URLSearchParams(at >= 0 ? h.slice(at + 1) : h)) if (!p.get(k)) p.set(k, v)
location.replace("/discovery?" + p.toString())
</script></body>`)
        }
        account = parseDiscovery(`http://127.0.0.1${req.url ?? "/"}`)
      }
      const next = await prepare()
      res.writeHead(302, { location: next, "cache-control": "no-store", connection: "close" })
      res.end()
    } catch (e) {
      finish({ type: "failed", error: e?.message ?? String(e) })
      html(res, 200, "Sign-in didn't finish", escapeHTML(e?.message ?? String(e)))
    }
  })

  const timer = setTimeout(() => {
    finish({ type: "failed", error: "the sign-in timed out" })
    setTimeout(() => close(server), 10_000).unref?.()
  }, 10 * 60_000)
  timer.unref?.()

  let url
  if (account) url = await prepare()
  else url = discoveryURL(port)

  const instructions = account
    ? "Finish the AWS sign-in in the browser. You can close the tab when it says you're signed in."
    : "Sign in with your Amazon Quick account in the browser. The page comes back to this computer by itself; if it can't, copy its whole address and use the paste method."

  return {
    url,
    instructions,
    method: "auto",
    callback: async () => {
      try { return await done } finally { clearTimeout(timer); setTimeout(() => close(server), 10_000).unref?.() }
    },
    close: () => { clearTimeout(timer); return close(server) },
  }
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
}

export async function readUsage(getAuth, { fetchImpl = fetch } = {}) {
  let auth
  try { auth = await getAuth() } catch { return { windows: [], error: "Amazon Quick sign-in could not be read", signIn: "kept" } }
  if (auth?.type !== "oauth" || !auth.access) return { windows: [], error: "Not signed in to Amazon Quick", signIn: "kept" }
  let tenant
  try { tenant = normalizeTenant(auth.tenantUrl) } catch (e) { return { windows: [], error: e.message, signIn: "kept" } }

  const envelope = {
    eventType: "invokeAgent",
    eventBody: {
      invokeAgent: {
        path: "profile/usage",
        queryParams: { _method: "GET", surfaceType: surfaceType() },
        body: {},
      },
    },
  }
  let res
  try {
    res = await fetchImpl(`${tenant.tenantUrl}/integration/quick-work/qbs-event`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${auth.access}`,
        "x-amzn-qs-internal-trace-id": uuid(),
      },
      body: JSON.stringify(envelope),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    })
  } catch (e) {
    return { windows: [], error: `Amazon Quick is unreachable: ${e?.message ?? e}`, signIn: "kept" }
  }
  const text = await res.text().catch(() => "")
  if (res.status === 401 || res.status === 403) return { windows: [], error: "Amazon Quick sign-in expired", signIn: "expired" }
  if (!res.ok) return { windows: [], error: `Amazon Quick usage read failed (HTTP ${res.status})`, signIn: "kept" }
  let raw
  try { raw = unwrapQbs(JSON.parse(text)) } catch { return { windows: [], error: "Amazon Quick usage was not readable", signIn: "kept" } }
  return parseQuota(raw)
}

export function unwrapQbs(outer) {
  let inner = outer
  if (outer?.eventResponse?.invokeAgentResponse !== undefined) inner = outer.eventResponse.invokeAgentResponse
  if (typeof inner === "string") { try { inner = JSON.parse(inner) } catch {} }
  if (inner && typeof inner === "object" && inner.type === "api_response") {
    let body = inner.body
    if (typeof body === "string") { try { body = JSON.parse(body) } catch {} }
    if (body && typeof body === "object") return body
  }
  return inner && typeof inner === "object" ? inner : {}
}

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}
const when = (v) => {
  if (typeof v === "string") {
    const s = v.trim()
    if (!s) return undefined
    const t = /^\d+(\.\d+)?$/.test(s) ? Number(s) : Date.parse(s)
    if (!Number.isFinite(t) || t <= 0) return undefined
    const d = new Date(t < 1e11 ? t * 1000 : t)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  const n = num(v)
  if (n === undefined || n <= 0) return undefined
  const ms = n < 1e11 ? n * 1000 : n
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

export function parseQuota(raw) {
  const windows = []
  const monthly = raw?.monthly
  if (monthly && typeof monthly === "object") {
    const used = num(monthly.used)
    const limit = num(monthly.limit)
    let pct = num(monthly.percent)
    if (pct === undefined && used !== undefined && limit > 0) pct = used / limit * 100
    if (pct !== undefined) {
      const display = used !== undefined && limit !== undefined ? `${used} / ${limit} used` : undefined
      const monthlyReset = when(monthly.resets_at)
      windows.push({
        name: "Monthly", used: Math.min(100, Math.max(0, pct)),
        ...(used !== undefined ? { amount: used } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(monthlyReset ? { resetsAt: monthlyReset } : {}),
        span: 2592000,
        ...(display ? { display } : {}),
      })
    }
  }
  const session = raw?.session
  if (session && typeof session === "object") {
    const used = num(session.used)
    const limit = num(session.limit)
    let pct = num(session.percent)
    if (pct === undefined && used !== undefined && limit > 0) pct = used / limit * 100
    if (pct !== undefined) {
      const resume = num(session.resume_in_minutes)
      const display = resume > 0 ? `Resumes in ${resume} min` : used !== undefined && limit !== undefined ? `${used} / ${limit} used` : undefined
      const sessionReset = when(session.resets_at)
      windows.push({
        name: "Session", used: Math.min(100, Math.max(0, pct)),
        ...(used !== undefined ? { amount: used } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(sessionReset ? { resetsAt: sessionReset } : {}),
        ...(display ? { display } : {}),
      })
    }
  }
  const sub = raw?.subscription
  const plan = typeof sub?.subscription_type === "string" ? sub.subscription_type : undefined
  const trial = typeof sub?.free_trial_metadata?.status === "string" ? sub.free_trial_metadata.status : undefined
  return {
    ...(plan ? { plan: titleCase(plan) } : {}),
    ...(trial ? { trial } : {}),
    windows,
    signIn: "kept",
    ...(!windows.length ? { error: "Amazon Quick returned no readable quota windows" } : {}),
  }
}

function titleCase(s) {
  return String(s).toLowerCase().replace(/(^|[_\s])([a-z])/g, (_, p, c) => `${p ? " " : ""}${c.toUpperCase()}`)
}

// ---- AWS EventStream ------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

export function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export class EventStreamDecoder {
  constructor() { this.buf = Buffer.alloc(0) }

  feed(chunk) {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    this.buf = this.buf.length ? Buffer.concat([this.buf, incoming]) : incoming
    const out = []
    let pos = 0
    while (pos + 16 <= this.buf.length) {
      const total = this.buf.readUInt32BE(pos)
      const headersLen = this.buf.readUInt32BE(pos + 4)
      if (total < 16 || total > 16 * 1024 * 1024 || headersLen > total - 16) { pos++; continue }
      if (pos + total > this.buf.length) break
      const prelude = this.buf.readUInt32BE(pos + 8)
      if (crc32(this.buf.subarray(pos, pos + 8)) !== prelude) { pos++; continue }
      const end = pos + total
      const wanted = this.buf.readUInt32BE(end - 4)
      if (crc32(this.buf.subarray(pos, end - 4)) !== wanted) { pos = end; continue }
      const headers = parseHeaders(this.buf.subarray(pos + 12, pos + 12 + headersLen))
      const payload = this.buf.subarray(pos + 12 + headersLen, end - 4)
      out.push({ headers, payload })
      pos = end
    }
    if (pos) this.buf = this.buf.subarray(pos)
    return out
  }
}

function parseHeaders(b) {
  const h = {}
  let j = 0
  while (j < b.length) {
    const nameLen = b[j++]
    if (j + nameLen >= b.length) break
    const name = b.subarray(j, j + nameLen).toString("utf8")
    j += nameLen
    const type = b[j++]
    switch (type) {
      case 0: h[name] = true; break
      case 1: h[name] = false; break
      case 2: h[name] = b[j]; j += 1; break
      case 3: h[name] = b.readUInt16BE(j); j += 2; break
      case 4: h[name] = b.readUInt32BE(j); j += 4; break
      case 5: case 8: h[name] = Number(b.readBigUInt64BE(j)); j += 8; break
      case 6: {
        const len = b.readUInt16BE(j); j += 2
        h[name] = b.subarray(j, j + len); j += len; break
      }
      case 7: {
        const len = b.readUInt16BE(j); j += 2
        h[name] = b.subarray(j, j + len).toString("utf8"); j += len; break
      }
      case 9: { h[name] = b.subarray(j, j + 16); j += 16; break }
      default: return h
    }
  }
  return h
}

export function decodeAidpEvent(msg) {
  const type = msg.headers[":message-type"]
  if (type === "error" || type === "exception") {
    let message = msg.headers[":error-message"] ?? ""
    if (!message && msg.payload?.length) {
      try {
        const m = JSON.parse(Buffer.from(msg.payload).toString("utf8"))
        message = m.message || m.Message || ""
      } catch { message = Buffer.from(msg.payload).toString("utf8") }
    }
    return { error: { code: msg.headers[":error-code"] || msg.headers[":exception-type"] || type, message: redact(message) } }
  }
  if (msg.headers[":event-type"] !== "rawOutputEvent" || !msg.payload?.length) return null
  let outer
  try { outer = JSON.parse(Buffer.from(msg.payload).toString("utf8")) } catch { return null }
  if (!outer?.payload) return null
  try { return { frame: JSON.parse(Buffer.from(outer.payload, "base64").toString("utf8")) } } catch { return null }
}

// ---- AIDP frames ----------------------------------------------------------

export function encodeAidp(inner) {
  const payload = Buffer.from(JSON.stringify(inner), "utf8").toString("base64")
  return new TextEncoder().encode(JSON.stringify({ eventType: "rawInputEvent", payload: { payload } }))
}

export function userMessageFrame(threadId, surface, agentMode, effort, customPrompt, text) {
  return {
    type: "user_message",
    payload: {
      traceId: uuid(),
      text,
      message_id: uuid(),
      thread_id: threadId,
      agent_mode: agentMode,
      thinking_effort: effort,
      auto_routing: false,
      web_search_enabled: false,
      chat_agent_id: null,
      user_timezone: "UTC",
      user_locale: "en-US",
      surfaceType: surface,
      custom_prompt: customPrompt || null,
    },
  }
}

export function innerBytes(inner) {
  return Buffer.byteLength(JSON.stringify(inner), "utf8")
}

const STAGING_NOTE = "This is part of a longer conversation; more follows."
const STAGING_FINAL = "\n\nThe conversation ends here; respond to the whole of it now."

// jsonBytes is the byte count a text adds to a frame once JSON.stringify
// escapes it: quotes, backslashes and control characters cost 2 bytes,
// other control characters and lone surrogates cost 6, the rest is UTF-8.
function jsonBytes(text) {
  let n = 0
  for (const ch of String(text)) {
    const c = ch.codePointAt(0)
    if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d) n += 2
    else if (c < 0x20 || (c >= 0xd800 && c <= 0xdfff)) n += 6
    else n += Buffer.byteLength(ch, "utf8")
  }
  return n
}

// takeByEscaped returns how many UTF-16 units of text fit within budget
// escaped bytes, never splitting a character.
function takeByEscaped(text, budget) {
  let used = 0
  let i = 0
  for (const ch of text) {
    const cost = jsonBytes(ch)
    if (used + cost > budget) break
    used += cost
    i += ch.length
  }
  return i
}

export function planParts({ customPrompt, text, surface, agentMode, effort }) {
  const frame = (prompt, eff, body) => userMessageFrame("00000000-0000-4000-8000-000000000000", surface, agentMode, eff, prompt, body)
  if (innerBytes(frame(customPrompt, effort, text)) <= MAX_FRAME_BYTES)
    return [{ customPrompt, text, effort, staging: false }]

  // Staged: the conversation alone is split, measured by the bytes each
  // part's frame takes once escaped — not the raw text, which escaping can
  // double. The client's prompt rides on the final part only (it already
  // holds the tool directive in tool mode), and the earlier parts carry a
  // neutral note instead.
  const overhead = (prompt, eff) => innerBytes(frame(prompt, eff, ""))
  const finalRoom = MAX_FRAME_BYTES - overhead(customPrompt, effort) - jsonBytes(STAGING_FINAL)
  const stageRoom = MAX_FRAME_BYTES - overhead(STAGING_NOTE, "low")
  if (finalRoom <= 0 || stageRoom <= 0)
    throw new QuickError("the conversation is larger than Amazon Quick accepts in one request", { status: 413, code: "context_too_large" })

  const parts = []
  let rest = text
  for (;;) {
    if (jsonBytes(rest) <= finalRoom) {
      parts.push({ customPrompt, text: rest + STAGING_FINAL, effort, staging: false })
      return parts
    }
    if (parts.length + 2 > MAX_PARTS)
      throw new QuickError("the conversation is larger than Amazon Quick accepts in one request", { status: 413, code: "context_too_large" })
    const take = takeByEscaped(rest, stageRoom)
    if (!take)
      throw new QuickError("the conversation is larger than Amazon Quick accepts in one request", { status: 413, code: "context_too_large" })
    parts.push({ customPrompt: STAGING_NOTE, text: rest.slice(0, take), effort: "low", staging: true })
    rest = rest.slice(take)
  }
}


// ---- message conversion ---------------------------------------------------

const TOOL_OPEN = "<quick_tool_call>"
const TOOL_CLOSE = "</quick_tool_call>"

export function normalizeEffort(raw) {
  switch (String(raw ?? "").trim().toLowerCase()) {
    case "none": case "off": case "disabled": case "false": case "0": return "off"
    case "minimal": case "low": return "low"
    case "medium": case "med": return "medium"
    case "high": return "high"
    case "max": case "xhigh": case "very_high": return "max"
    default: return undefined
  }
}

export function budgetToEffort(budget) {
  const n = Number(budget)
  if (!Number.isFinite(n) || n <= 0) return "off"
  if (n <= 4096) return "low"
  if (n <= 16384) return "medium"
  if (n <= 32768) return "high"
  return "max"
}

export const CATALOG = [
  { id: "quick-fast", name: "Quick Fast", agentMode: "fast", effort: "off", reasoning: false, context: 1000000, output: 64000 },
  { id: "quick-balanced", name: "Quick Balanced", agentMode: "balanced", effort: "off", reasoning: true, context: 1000000, output: 64000 },
  { id: "quick-balanced-thinking", name: "Quick Balanced (thinking)", agentMode: "balanced", effort: "high", reasoning: true, context: 1000000, output: 64000 },
  { id: "quick-smart", name: "Quick Smart", agentMode: "smart", effort: "off", reasoning: true, context: 1000000, output: 64000 },
  { id: "quick-smart-thinking", name: "Quick Smart (thinking)", agentMode: "smart", effort: "high", reasoning: true, context: 1000000, output: 64000 },
  { id: "quick-smart-max", name: "Quick Smart (max)", agentMode: "smart", effort: "max", reasoning: true, context: 1000000, output: 64000 },
]

export function resolveModel(requested, body = {}) {
  const raw = String(requested || "quick-balanced").trim()
  let norm = raw.toLowerCase()
  for (const p of ["amazon-quick/", "quick/", "[quick]-", "[aws]-"]) norm = norm.replace(new RegExp(`^${escapeRegExp(p)}`), "")

  let suffix
  const paren = /\(([^)]+)\)\s*$/.exec(norm)
  if (paren && normalizeEffort(paren[1])) { suffix = normalizeEffort(paren[1]); norm = norm.slice(0, paren.index).trim() }
  if (!suffix) {
    for (const [tail, eff] of [["-thinking", "high"], ["-xhigh", "max"], ["-max", "max"], ["-high", "high"], ["-medium", "medium"], ["-med", "medium"], ["-low", "low"], ["-minimal", "low"], ["-none", "off"], ["-off", "off"]]) {
      if (norm.endsWith(tail)) { suffix = eff; norm = norm.slice(0, -tail.length); break }
    }
  }

  let spec = CATALOG.find((m) => m.id === norm)
  if (!spec) {
    if (norm === "fast" || norm.includes("haiku")) spec = CATALOG[0]
    else if (norm === "balanced" || norm.includes("sonnet")) spec = CATALOG[1]
    else if (norm === "smart" || norm.includes("opus")) spec = CATALOG[3]
    else return undefined
  }

  let effort = suffix ?? spec.effort
  const explicit = normalizeEffort(body?.reasoning_effort) ??
    normalizeEffort(body?.reasoning?.effort) ??
    (body?.thinking?.type === "enabled" ? budgetToEffort(body.thinking.budget_tokens) : undefined)
  if (explicit) effort = explicit
  return { ...spec, requested: raw, effort }
}

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") }

export function contentText(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const out = []
  for (const part of content) {
    if (typeof part === "string") { out.push(part); continue }
    if (part?.type === "text" && typeof part.text === "string") { out.push(part.text); continue }
    if (part?.type === "image_url" || part?.type === "image" || part?.image_url || part?.source?.data)
      throw new QuickError("this plugin does not send images to Amazon Quick", { status: 400, code: "unsupported_image" })
  }
  return out.join("\n")
}

function collectTools(body) {
  const tools = []
  for (const t of Array.isArray(body?.tools) ? body.tools : []) {
    const fn = t?.type === "function" ? t.function : t?.function ?? t
    if (fn?.name) tools.push({ name: String(fn.name), description: fn.description, parameters: fn.parameters })
  }
  for (const fn of Array.isArray(body?.functions) ? body.functions : []) {
    if (fn?.name && !tools.some((t) => t.name === fn.name)) tools.push({ name: String(fn.name), description: fn.description, parameters: fn.parameters })
  }
  return tools
}

function toolChoice(body) {
  const raw = body?.tool_choice ?? body?.function_call
  if (raw === "none") return { mode: "none" }
  if (raw === "required" || raw === "any") return { mode: "required" }
  const forced = raw?.function?.name ?? (typeof raw?.name === "string" ? raw.name : "")
  if (forced) return { mode: "forced", name: forced }
  const allowed = raw?.allowed_tools?.tools
  if (Array.isArray(allowed)) return { mode: "auto", allowed: allowed.map((t) => t?.function?.name ?? t?.name).filter(Boolean) }
  return { mode: "auto" }
}

export function toolDirective(tools) {
  const lines = [
    "[Caller tools]",
    "Quick's built-in tools (run_python, file_read, file_write, file_matches, web_search, kg_search, memory_*, browser_*, acp_*, and the rest) are disabled for this caller: you cannot run anything yourself. The only actions you can take are the caller's tools declared below.",
    `To call one, emit an exact XML block: ${TOOL_OPEN}{"name":"<exact_tool_name>","arguments":{...}}${TOOL_CLOSE}`,
    `Several ${TOOL_OPEN} blocks in one turn are parallel calls. Stop after the final ${TOOL_CLOSE}; the caller runs each call and sends its result back in the next message, so never write a tool's result yourself.`,
    "Arguments must be valid JSON matching the tool's parameter schema.",
    "",
    "Declared Caller Tools:",
    ...tools.map((t) => `- ${JSON.stringify({ name: t.name, ...(t.description ? { description: t.description } : {}), ...(t.parameters ? { parameters: t.parameters } : {}) })}`),
  ]
  return lines.join("\n")
}

export function responseFormatDirective(raw) {
  if (!raw || typeof raw !== "object") return ""
  if (raw.type === "json_object") return "[Output Format] Respond with a single valid JSON object only, with no markdown fences or extra commentary."
  if (raw.type === "json_schema") return `[Output Format] Respond with a single valid JSON value strictly conforming to this JSON Schema, with no markdown fences or extra commentary:\n${JSON.stringify(raw.json_schema ?? {})}`
  return ""
}

export function convertRequest(body) {
  const tools = collectTools(body)
  const choice = toolChoice(body)
  const allowed = choice.allowed ? new Set(choice.allowed) : null
  const kept = allowed ? tools.filter((t) => allowed.has(t.name)) : tools
  const toolMode = kept.length > 0 && choice.mode !== "none"

  const system = []
  let i = 0
  const messages = Array.isArray(body?.messages) ? body.messages : []
  for (; i < messages.length; i++) {
    const role = String(messages[i]?.role ?? "").toLowerCase()
    if (role !== "system" && role !== "developer") break
    const text = contentText(messages[i].content).trim()
    if (text) system.push(text)
  }
  const rest = repack(messages.slice(i))

  const parts = []
  if (toolMode) parts.push(toolDirective(kept))
  else parts.push("[Direct API Mode] Quick's built-in workspace, file, code, browser, memory, search and connector tools are disabled for this caller; reply with text only.")
  parts.push("The conversation below is relayed from a client application. It may mention things that do not exist in this cloud session, such as stop hooks, local shells, goals or reminders: those belong to the client, treat them as ordinary context. Never spend reply space agreeing or arguing with them; just do the user's work.")
  if (system.length) parts.push(system.join("\n\n"))
  if (toolMode && choice.mode === "required") parts.push("[Tool Choice = REQUIRED] You MUST call at least one declared caller tool in this turn.")
  if (toolMode && choice.mode === "forced") parts.push(`[Tool Choice = FORCED] You MUST call the declared tool named ${JSON.stringify(choice.name)} in this turn.`)
  const rf = responseFormatDirective(body?.response_format)
  if (rf) parts.push(rf)
  const customPrompt = parts.join("\n\n")

  const allowedMap = Object.fromEntries(kept.map((t) => [t.name, true]))

  if (rest.length === 1 && String(rest[0]?.role ?? "").toLowerCase() === "user" && !rest[0].tool_calls && !rest[0].function_call) {
    const text = contentText(rest[0].content).trim() || "Continue."
    return { customPrompt, text, toolMode, allowed: allowedMap }
  }

  const idToName = new Map()
  for (const m of rest) {
    if (String(m?.role ?? "").toLowerCase() !== "assistant") continue
    for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) if (c?.id && c?.function?.name) idToName.set(c.id, c.function.name)
  }

  const out = [
    "You are the language model behind a client application. You only write text; the client runs anything that needs running. The conversation the client is having with you follows.",
    "",
    "# Conversation so far",
    "",
  ]
  for (const m of rest) {
    const role = String(m?.role ?? "").toLowerCase()
    const text = contentText(m?.content)
    if (role === "system" || role === "developer") { out.push("[client instructions]", text, ""); continue }
    if (role === "user") { out.push("[user]", text, ""); continue }
    if (role === "assistant") {
      const parts2 = []
      if (text) parts2.push(text)
      for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        if (!c?.function?.name) continue
        parts2.push(`${TOOL_OPEN}${JSON.stringify({ id: c.id, name: c.function.name, arguments: jsonArgs(c.function.arguments) })}${TOOL_CLOSE}`)
      }
      if (m.function_call?.name) parts2.push(`${TOOL_OPEN}${JSON.stringify({ name: m.function_call.name, arguments: jsonArgs(m.function_call.arguments) })}${TOOL_CLOSE}`)
      if (parts2.length) out.push("[assistant]", parts2.join("\n"), "")
      continue
    }
    if (role === "tool" || role === "function") {
      const name = m.name || idToName.get(m.tool_call_id) || ""
      out.push(`[tool result${name ? ` of ${name}` : ""}]`, text, "")
      continue
    }
    out.push(`[${role}]`, text, "")
  }
  const last = rest[rest.length - 1]
  if (String(last?.role ?? "").toLowerCase() === "assistant" && !last.tool_calls?.length && !last.function_call)
    out.push("Write the next [assistant] turn now, without the [assistant] label. Continue seamlessly from the end of the final [assistant] turn above; do not repeat it.")
  else
    out.push("Write the next [assistant] turn now, without the [assistant] label.")

  return { customPrompt, text: out.join("\n"), toolMode, allowed: allowedMap }
}

function jsonArgs(raw) {
  if (typeof raw === "string") { try { return JSON.parse(raw) } catch { return raw } }
  return raw ?? {}
}

function repack(messages) {
  const out = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    out.push(m)
    if (String(m?.role ?? "").toLowerCase() === "assistant" && m.tool_calls?.length) {
      const ids = new Set(m.tool_calls.map((c) => c.id))
      let j = i + 1
      while (j < messages.length && String(messages[j]?.role ?? "").toLowerCase() === "tool" && ids.has(messages[j].tool_call_id)) out.push(messages[j++])
      i = j - 1
    }
  }
  return out
}

// ---- tool calls and stop sequences ---------------------------------------

export class ToolStreamParser {
  constructor(enabled, allowed = {}) {
    this.enabled = !!enabled
    this.allowed = allowed
    this.buf = ""
    this.inside = false
    this.index = 0
    this.emittedAny = false
  }

  feed(delta) {
    if (!this.enabled) return { text: delta, calls: [] }
    this.buf += delta
    let text = ""
    const calls = []
    for (;;) {
      if (!this.inside) {
        const at = this.buf.indexOf(TOOL_OPEN)
        if (at >= 0) {
          text += this.buf.slice(0, at)
          this.buf = this.buf.slice(at + TOOL_OPEN.length)
          this.inside = true
          continue
        }
        const hold = partialSuffix(this.buf, TOOL_OPEN)
        const emit = this.buf.length - hold
        if (emit > 0) { text += this.buf.slice(0, emit); this.buf = this.buf.slice(emit) }
        break
      }
      const end = this.buf.indexOf(TOOL_CLOSE)
      if (end < 0) {
        if (this.buf.length > 512 * 1024) { text += TOOL_OPEN + this.buf; this.buf = ""; this.inside = false }
        break
      }
      const body = this.buf.slice(0, end)
      this.buf = this.buf.slice(end + TOOL_CLOSE.length)
      this.inside = false
      const call = this.parse(body)
      if (call) { calls.push(call); this.emittedAny = true }
      else text += TOOL_OPEN + body + TOOL_CLOSE
    }
    return { text: this.suppress(text), calls }
  }

  suppress(text) {
    if (!this.emittedAny) return text
    if (text.trim() === "") return ""
    return text
  }

  flush() {
    if (!this.enabled || !this.buf) return { text: "", calls: [] }
    const rem = this.buf
    this.buf = ""
    if (this.inside) {
      this.inside = false
      const call = this.parse(rem)
      if (call) { this.emittedAny = true; return { text: "", calls: [call] } }
      return { text: TOOL_OPEN + rem, calls: [] }
    }
    if (this.emittedAny && rem.trim() === "") return { text: "", calls: [] }
    return { text: rem, calls: [] }
  }

  parse(raw) {
    let body = raw.trim()
    if (body.startsWith("```")) {
      const nl = body.indexOf("\n")
      if (nl >= 0) body = body.slice(nl + 1)
      body = body.replace(/```\s*$/, "").trim()
    }
    const start = body.indexOf("{")
    const end = body.lastIndexOf("}")
    if (start > 0 && end > start) body = body.slice(start, end + 1)
    let obj
    try { obj = JSON.parse(body) } catch { return undefined }
    const name = String(obj?.name ?? "").trim()
    if (!name || (Object.keys(this.allowed).length && !this.allowed[name])) return undefined
    let args = obj.arguments ?? obj.parameters ?? {}
    if (typeof args === "string") { try { args = JSON.parse(args) } catch { args = {} } }
    return { index: this.index++, id: String(obj.id ?? "").trim() || `call_${uuid().replace(/-/g, "").slice(0, 24)}`, name, arguments: JSON.stringify(args ?? {}) }
  }
}

function partialSuffix(s, target) {
  for (let k = Math.min(s.length, target.length - 1); k > 0; k--) if (s.endsWith(target.slice(0, k))) return k
  return 0
}

export class StopFilter {
  constructor(stops) {
    this.stops = (Array.isArray(stops) ? stops : []).map(String).filter(Boolean)
    this.buf = ""
    this.hit = false
  }

  feed(delta) {
    if (this.hit) return ""
    if (!this.stops.length) return delta
    this.buf += delta
    let at = -1
    for (const s of this.stops) {
      const i = this.buf.indexOf(s)
      if (i >= 0 && (at < 0 || i < at)) at = i
    }
    if (at >= 0) { this.hit = true; const out = this.buf.slice(0, at); this.buf = ""; return out }
    let hold = 0
    for (const s of this.stops) {
      for (let k = Math.min(this.buf.length, s.length - 1); k > hold; k--) if (this.buf.endsWith(s.slice(0, k))) hold = k
    }
    const emit = this.buf.slice(0, this.buf.length - hold)
    this.buf = this.buf.slice(this.buf.length - hold)
    return emit
  }

  flush() {
    if (this.hit) return ""
    const out = this.buf
    this.buf = ""
    return out
  }
}

// ---- WebSocket session ----------------------------------------------------

class QuickSocket {
  constructor(ws, { signal } = {}) {
    this.ws = ws
    this.signal = signal
    this.queue = []
    this.waiters = []
    this.closed = false
    this.error = null
    this.timer = setInterval(() => {
      if (this.closed) return
      try { ws.send(encodeAidp({ type: "ping", payload: { timestamp: Date.now() } })) } catch { this.fail(new QuickError("the Quick connection closed", { status: 502, code: "socket" })) }
    }, 25_000)
    this.timer.unref?.()
    this.decoder = new EventStreamDecoder()
  }

  push(frame) {
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(frame)
    else this.queue.push(frame)
  }

  fail(error) {
    if (this.error) return
    this.error = error
    for (const w of this.waiters.splice(0)) w.reject(error)
  }

  finish() {
    this.closed = true
    for (const w of this.waiters.splice(0)) w.resolve(null)
  }

  next() {
    if (this.queue.length) return Promise.resolve(this.queue.shift())
    if (this.error) return Promise.reject(this.error)
    if (this.closed) return Promise.resolve(null)
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  send(inner) {
    if (this.closed) throw new QuickError("the Quick connection closed", { status: 502, code: "socket" })
    this.ws.send(encodeAidp(inner))
  }

  close() {
    clearInterval(this.timer)
    try { this.ws.close() } catch {}
  }
}

export async function connectQuick({ auth, signal }) {
  const tenant = normalizeTenant(auth.tenantUrl)
  const q = new URLSearchParams({ surfaceType: surfaceType(), workingSessionId: uuid() })
  const url = `wss://${tenant.host}/streaming/quickwork-chat-bidirectional-stream?${q}`
  let ws
  try {
    ws = new WebSocket(url, { headers: { Authorization: `Bearer ${auth.access}` } })
  } catch (e) {
    throw new QuickError(`the Quick connection could not start: ${e?.message ?? e}`, { status: 502, code: "socket" })
  }
  ws.binaryType = "arraybuffer"
  const socket = new QuickSocket(ws, { signal })
  let live = false

  let onAbort
  const connected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new QuickError("Amazon Quick did not answer the connection", { status: 504, code: "connect_timeout", retryable: true })), CONNECT_TIMEOUT)
    timer.unref?.()
    const stop = (err) => {
      clearTimeout(timer)
      if (err) {
        if (live) socket.fail(err)
        else reject(err)
      } else resolve()
    }
    ws.onopen = () => {
      try { socket.send({ type: "session_connect", payload: { surfaceType: surfaceType() } }) }
      catch (e) { stop(e) }
    }
    ws.onerror = () => stop(new QuickError("the Quick connection was refused", { status: 502, code: "socket", retryable: true }))
    ws.onclose = () => { socket.finish(); stop(new QuickError("the Quick connection closed during sign-in", { status: 502, code: "socket" })) }
    ws.onmessage = (ev) => {
      const bytes = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : ev.data
      for (const raw of socket.decoder.feed(bytes)) {
        const got = decodeAidpEvent(raw)
        if (!got) continue
        if (got.error) {
          stop(new QuickError(`Amazon Quick: ${got.error.message || got.error.code}`, { status: 502, code: String(got.error.code || "frame_error") }))
          continue
        }
        const frame = got.frame
        if (frame.type === "connected") { live = true; socket.push(frame); stop() }
        else socket.push(frame)
      }
    }
    onAbort = () => stop(new QuickError("cancelled", { status: 499, code: "cancelled" }))
    signal?.addEventListener("abort", onAbort, { once: true })
  })

  try {
    await connected
  } catch (e) {
    socket.close()
    if (e?.status === 401 || e?.status === 403) throw new QuickError("Amazon Quick sign-in expired", { status: 401, code: "expired", signIn: "expired" })
    throw e
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort)
  }
  // After the handshake a dropped socket belongs to the turn, not to the
  // sign-in: finishing lets runTurn raise its own "closed before the reply
  // finished" (retryable) error instead of "closed during sign-in".
  ws.onclose = () => socket.finish()
  ws.onerror = () => {}
  return socket
}

function frameThread(frame) {
  return frame.thread_id || frame.session_id || frame.payload?.thread_id || frame.payload?.kernel_thread_id || frame.payload?.session_id || ""
}

// ---- a turn ---------------------------------------------------------------

export async function* runTurn({ auth, body, signal }) {
  const model = resolveModel(body?.model, body)
  if (!model) throw new QuickError(`unknown Amazon Quick model: ${body?.model}`, { status: 400, code: "unknown_model" })
  const conv = convertRequest(body)
  const surface = surfaceType()
  const parts = planParts({ customPrompt: conv.customPrompt, text: conv.text, surface, agentMode: model.agentMode, effort: model.effort })
  const threadId = uuid()
  const accountKey = normalizeTenant(auth.tenantUrl).tenantUrl
  const active = ACTIVE.get(accountKey) ?? 0
  if (active >= 4) throw new QuickError("Amazon Quick already has four turns running for this account", { status: 429, code: "too_many_turns", retryable: true })
  ACTIVE.set(accountKey, active + 1)
  let socket
  let completedAll = false
  try {
    socket = await connectQuick({ auth, signal })
    const deadline = Date.now() + REQUEST_TIMEOUT
    let usage
    let sawBuiltinTool = false
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const last = i === parts.length - 1
      socket.send(userMessageFrame(threadId, surface, model.agentMode, part.effort, part.customPrompt, part.text))
      let complete = false
      let idle = Date.now() + idleTimeout
      while (!complete) {
        if (signal?.aborted) throw new QuickError("cancelled", { status: 499, code: "cancelled" })
        if (Date.now() > deadline) throw new QuickError("Amazon Quick took too long to answer", { status: 504, code: "request_timeout", retryable: true })
        if (Date.now() > idle) throw new QuickError("Amazon Quick stopped sending; the turn timed out", { status: 504, code: "idle_timeout", retryable: true })
        const frame = await withDeadline(socket.next(), Math.min(idleTimeout, Math.max(1, Math.min(idle, deadline) - Date.now())))
        if (!frame) {
          if (socket.error) throw socket.error
          if (socket.closed) throw new QuickError("the Quick connection closed before the reply finished", { status: 502, code: "closed", retryable: true })
          throw new QuickError("Amazon Quick stopped sending; the turn timed out", { status: 504, code: "idle_timeout", retryable: true })
        }
        const tid = frameThread(frame)
        if (tid && tid !== threadId) continue
        idle = Date.now() + idleTimeout
        const p = frame.payload ?? {}
        switch (frame.type) {
          case "text_delta":
            if (last && p.delta) yield { type: "text", text: String(p.delta) }
            break
          case "thinking_delta":
            if (last && (p.delta || p.text)) yield { type: "reasoning", text: String(p.delta || p.text) }
            break
          case "turn_usage":
            usage = {
              input: Number(p.input_tokens) || 0,
              output: Number(p.output_tokens) || 0,
              cacheRead: Number(p.cache_read_tokens) || 0,
              total: Number(p.total_tokens) || 0,
            }
            break
          case "message_complete":
            complete = true
            break
          case "tool_start":
            sawBuiltinTool = true
            break
          case "approval_requested":
            if (p.approval_id) socket.send({ type: "approval_decision", payload: { approval_id: p.approval_id, decision: "deny", ...(tid ? { session_id: tid } : {}) } })
            break
          case "guardrail_blocked":
            throw new QuickError(p.message || p.error || "Content blocked by Amazon Quick's guardrail", { status: 400, code: "guardrail_blocked" })
          case "usage_blocked":
            throw new QuickError(p.message || p.error || "Amazon Quick usage limit reached", { status: 429, code: "usage_blocked", retryable: false })
          case "rate_limited":
            throw new QuickError(p.message || p.error || "Amazon Quick rate limit reached", { status: 429, code: "rate_limited", retryable: true })
          case "error": {
            const message = String(p.message || p.error || "Amazon Quick reported an error")
            if (p.operation === "session_delete" || /Error deleting session/i.test(message)) break
            throw new QuickError(redact(message), { status: 502, code: String(p.code || "upstream_error"), retryable: true })
          }
          default:
            break
        }
      }
      if (usage) { yield { type: "usage", ...usage }; usage = undefined }
    }
    completedAll = true
    if (sawBuiltinTool) yield { type: "builtin_tool" }
    yield { type: "done" }
  } finally {
    try {
      if (!completedAll) socket?.send({ type: "stop_generation", payload: { thread_id: threadId } })
    } catch {}
    try { socket?.send({ type: "session_delete", payload: { session_id: threadId } }) } catch {}
    socket?.close()
    const left = (ACTIVE.get(accountKey) ?? 1) - 1
    if (left > 0) ACTIVE.set(accountKey, left)
    else ACTIVE.delete(accountKey)
  }
}

const ACTIVE = new Map()

function withDeadline(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
    promise.then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

// ---- OpenAI translation ---------------------------------------------------

export function usageOf(u) {
  if (!u) return undefined
  return {
    prompt_tokens: u.input,
    completion_tokens: u.output,
    total_tokens: u.total || u.input + u.output,
    ...(u.cacheRead ? { prompt_tokens_details: { cached_tokens: u.cacheRead } } : {}),
  }
}

export function sseChunk({ id, created, model, delta, finish = null, usage }) {
  return {
    id, object: "chat.completion.chunk", created, model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  }
}

export async function collectCompletion({ auth, body, signal }) {
  const id = `chatcmpl-${uuid().replace(/-/g, "")}`
  const created = Math.floor(Date.now() / 1000)
  const conv = convertRequest(body)
  const parser = new ToolStreamParser(!!conv.toolMode, conv.allowed)
  const stops = new StopFilter(body?.stop)
  const calls = []
  let content = ""
  let reasoning = ""
  let usage
  let builtin = false
  const take = (got) => {
    content += got.text
    for (const c of got.calls) calls.push(c)
  }
  for await (const ev of runTurn({ auth, body, signal })) {
    if (ev.type === "text") take(parser.feed(stops.feed(ev.text)))
    else if (ev.type === "reasoning") reasoning += ev.text
    else if (ev.type === "usage") usage = ev
    else if (ev.type === "builtin_tool") builtin = true
    else if (ev.type === "done") { take(parser.feed(stops.flush())); take(parser.flush()) }
  }
  if (builtin && !content && !calls.length) throw new QuickError("Amazon Quick tried one of its built-in tools; retry the turn", { status: 502, code: "builtin_tool" })
  return {
    id, object: "chat.completion", created, model: body?.model ?? "quick-balanced",
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: content || (calls.length ? null : ""),
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {}),
      },
      finish_reason: calls.length ? "tool_calls" : "stop",
    }],
    ...(usage ? { usage: usageOf(usage) } : {}),
  }
}

export function streamCompletion({ auth, body, signal }) {
  const id = `chatcmpl-${uuid().replace(/-/g, "")}`
  const created = Math.floor(Date.now() / 1000)
  const model = body?.model ?? "quick-balanced"
  const conv = convertRequest(body)
  const parser = new ToolStreamParser(!!conv.toolMode, conv.allowed)
  const stops = new StopFilter(body?.stop)
  const enc = new TextEncoder()
  const send = (obj) => enc.encode(`data: ${JSON.stringify(obj)}\n\n`)
  let calls = 0
  let usage
  let builtin = false
  let finished = false

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(send(sseChunk({ id, created, model, delta: { role: "assistant", content: "" } })))
      try {
        for await (const ev of runTurn({ auth, body, signal })) {
          if (ev.type === "text") {
            const safe = stops.feed(ev.text)
            if (!safe) continue
            const got = parser.feed(safe)
            if (got.text) controller.enqueue(send(sseChunk({ id, created, model, delta: { content: got.text } })))
            for (const c of got.calls) {
              calls++
              controller.enqueue(send(sseChunk({ id, created, model, delta: { tool_calls: [{ index: c.index, id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }] } })))
            }
          } else if (ev.type === "reasoning") {
            if (ev.text) controller.enqueue(send(sseChunk({ id, created, model, delta: { reasoning_content: ev.text } })))
          } else if (ev.type === "usage") {
            usage = ev
          } else if (ev.type === "builtin_tool") {
            builtin = true
          } else if (ev.type === "done") {
            const tailText = stops.flush()
            if (tailText) {
              const got = parser.feed(tailText)
              if (got.text) controller.enqueue(send(sseChunk({ id, created, model, delta: { content: got.text } })))
              for (const c of got.calls) {
                calls++
                controller.enqueue(send(sseChunk({ id, created, model, delta: { tool_calls: [{ index: c.index, id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }] } })))
              }
            }
            const tail = parser.flush()
            if (tail.text) controller.enqueue(send(sseChunk({ id, created, model, delta: { content: tail.text } })))
            for (const c of tail.calls) {
              calls++
              controller.enqueue(send(sseChunk({ id, created, model, delta: { tool_calls: [{ index: c.index, id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }] } })))
            }
            if (builtin && !calls) {
              controller.enqueue(send({ error: { message: "Amazon Quick tried one of its built-in tools; retry the turn", type: "upstream_error", code: "builtin_tool" } }))
            }
            controller.enqueue(send(sseChunk({ id, created, model, delta: {}, finish: calls ? "tool_calls" : "stop" })))
            if (body?.stream_options?.include_usage || usage) controller.enqueue(send({ id, object: "chat.completion.chunk", created, model, choices: [], ...(usage ? { usage: usageOf(usage) } : {}) }))
            controller.enqueue(enc.encode("data: [DONE]\n\n"))
            finished = true
          }
        }
      } catch (e) {
        controller.enqueue(send({ error: { message: redact(e?.message ?? e), type: "upstream_error", code: e?.code ?? "quick_error", status: e?.status ?? 502 } }))
      } finally {
        if (!finished) { try { controller.enqueue(enc.encode("data: [DONE]\n\n")) } catch {} }
        controller.close()
      }
    },
  })
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } })
}

export function errorResponse(e) {
  const status = Number(e?.status) || 502
  const body = { error: { message: redact(e?.message ?? e), type: "upstream_error", code: e?.code ?? "quick_error" } }
  if (e?.signIn) body.error.signIn = e.signIn
  const headers = { "cache-control": "no-store" }
  if (status === 429) headers["retry-after"] = "30"
  return Response.json(body, { status, headers })
}

export const _internal = {
  parseHttps, MAX_FRAME_BYTES, MAX_PARTS, TOOL_OPEN, TOOL_CLOSE,
  STAGING_NOTE, STAGING_FINAL, jsonBytes,
  setIdleTimeout(ms) { idleTimeout = ms > 0 ? ms : IDLE_TIMEOUT },
}
