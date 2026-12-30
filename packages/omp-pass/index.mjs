// OMP Pass (pass.omp.sh): Stencil Cloud's subscription, the one oh-my-pi
// (omp) signs in to, in OpenCode and magpie. Everything here follows omp's
// own client (oh-my-pi 19.8.2): the stencil.so OAuth sign-in
// (catalog/src/compat/rules/auth/stencil.kdl), Stencil Cloud's /v1 routes
// and seed models (providers/stencil.kdl, wire/stencil-cloud.ts,
// provider-models/stencil.ts), the protocol each model family is served on
// (runtime/behavior.kdl api-routes), the X-Stencil-Client and X-Session-ID
// headers (wire/src/stream.ts, providers/inference-headers.ts) and the
// usage gauges (ai/src/usage/stencil.ts).
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"

export const ID = "omp-pass"
const NAME = "OMP Pass"
export const AUTH = "https://auth.stencil.so"
export const CLOUD = "https://cloud.stencil.so"
export const BASE = CLOUD + "/v1"
export const CLIENT_ID = "omp"
export const SCOPE = "openid profile email offline_access"
// the issuer takes this port, or any other on 127.0.0.1 (port-flexible
// loopback), as omp falls back to when it is busy
export const CALLBACK_PORT = 54547
const CALLBACK_PATH = "/callback"
const SIGN_IN_TIMEOUT = 10 * 60 * 1000
const LEAD = 5 * 60 * 1000 // omp's skew-ms: renewed five minutes before it ends
const RETRY = 30 * 1000
export const OMP_VERSION = "19.8.2"
// omp's CLIENT_IDENTITY (utils/src/dirs.ts): `omp/<version> (<os>-<arch>)`
export const CLIENT = `omp/${OMP_VERSION} (${process.platform === "win32" ? "windows" : process.platform}-${process.arch})`

export const CHAT = "@ai-sdk/openai-compatible"
export const RESPONSES = "@ai-sdk/openai"
export const MESSAGES = "@ai-sdk/anthropic"
// the routes the bearer may go to: inference on each protocol, the list
const PATHS = new Set(["/v1/chat/completions", "/v1/responses", "/v1/responses/compact", "/v1/messages", "/v1/models"])
// the headers an agent names its session in, as magpie's gateway hands
// them to a plugin's fetch: magpie's own first
const SESSION_HEADERS = ["x-magpie-session", "x-session-id", "x-claude-code-session-id", "x-opencode-session", "session_id", "session-id", "x-session-affinity", "x-conversation-id"]
const DROP = new Set(["authorization", "x-api-key", "cookie", "proxy-authorization", "content-length", "host", "connection",
  "transfer-encoding", "upgrade", "te", "trailer", "proxy-connection", "keep-alive", ...SESSION_HEADERS])
const DEAD = new Set(["invalid_grant", "invalid_token", "unauthorized_client", "invalid_client"])
const RESET_ACTION = {
  id: "use-reset",
  label: "Use a banked reset",
  confirm: "Uses one of your banked resets now, clearing the 5-hour and weekly windows.",
}
// omp's words for it: Stencil spends a reset for a browser sign-in only
const RESET_LOGIN = "a banked reset needs the browser sign-in, not an API key."
const RESET_CODES = {
  already_redeemed: "that reset was already used.",
  no_credit: "there is no banked reset to use.",
  nothing_to_reset: "the 5-hour and weekly windows have no usage to reset.",
  plan_inactive: "the OMP Pass plan is not active.",
  reset_requires_login: RESET_LOGIN,
  billing_unavailable: "billing is unavailable right now; try again later.",
  invalid_request: "Stencil refused the reset request.",
}

const text = (v) => (typeof v === "string" ? v.trim() : "")
const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
const sha = (v) => createHash("sha256").update(String(v)).digest("hex")
const withTimeout = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))

export class AuthError extends Error {
  constructor(code, expired = false, status = 0) {
    // never a vendor's body, URL or token in an error
    super(`${NAME}: ${code}${status ? ` (HTTP ${status})` : ""}. ${expired ? "Sign in again." : "Sign-in kept; try again later."}`)
    this.code = code
    this.signIn = expired ? "expired" : "kept"
  }
}

// ---- models ------------------------------------------------------------------

// npmOf is the protocol a model is served on, as omp's api-routes for the
// stencil provider route it (case-sensitive prefixes): OpenAI's on
// Responses, Anthropic's on Messages, every other on Chat Completions.
export function npmOf(id) {
  if (id.startsWith("openai/")) return RESPONSES
  if (id.startsWith("anthropic/")) return MESSAGES
  return CHAT
}

const PROTOCOLS = [RESPONSES, MESSAGES, CHAT]
const alsoOf = (npm) => PROTOCOLS.filter((p) => p !== npm)

// SEED is omp's cold-start list (providers/stencil.kdl), list prices in $
// per million tokens; a live /v1/models replaces it.
const m = (id, name, cost, context, output, audio = false) => ({ id, name, cost, context, output, audio })
export const SEED = [
  m("google/gemini-4-neon", "Gemini 4 Neon", [3, 15, 0.15, 3.75], 1048576, 262144),
  m("google/gemini-4-carbon", "Gemini 4 Carbon", [4, 20, 0.2, 5], 1048576, 262144),
  m("google/gemini-4-hydrogen", "Gemini 4 Hydrogen", [1.5, 7.5, 0.075, 1.875], 1048576, 262144),
  m("deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", [0.15, 0.6, 0.003, 0], 1048576, 384000),
  m("anthropic/claude-opus-5-5", "Claude Opus 5.5", [4, 20, 0.2, 5], 1000000, 128000),
  m("anthropic/claude-fable-5-2", "Claude Fable 5.2", [8, 40, 0.2, 10], 1000000, 128000),
  m("anthropic/claude-sonnet-5-5", "Claude Sonnet 5.5", [2, 10, 0.1, 2.5], 1000000, 128000),
  m("anthropic/claude-haiku-5-5", "Claude Haiku 5.5", [0.1, 0.5, 0.01, 0.125], 1000000, 128000),
  m("openai/gpt-6.3-astra", "GPT-6.3 Astra", [8, 40, 0.4, 10], 1050000, 128000, true),
  m("openai/gpt-6.2-astra", "GPT-6.2 Astra", [8, 40, 0.4, 10], 1050000, 128000),
  m("openai/gpt-6-astra", "GPT-6 Astra", [10, 50, 1, 12.5], 1050000, 128000),
  m("openai/gpt-6.2-sol", "GPT-6.2 Sol", [2, 10, 0.1, 2.5], 1050000, 128000),
  m("openai/gpt-6.1-terra", "GPT-6.1 Terra", [1, 5, 0.05, 1.25], 1050000, 128000),
  m("openai/gpt-6-luna", "GPT-6 Luna", [0.1, 0.5, 0.01, 0.125], 1050000, 128000),
]
const SEEDED = new Map(SEED.map((s) => [s.id, s]))

function configModel(s) {
  const npm = npmOf(s.id)
  return {
    name: s.name,
    ...(npm !== CHAT ? { provider: { npm, api: BASE } } : {}),
    also: alsoOf(npm),
    limit: { context: s.context, output: s.output },
    cost: { input: s.cost[0], output: s.cost[1], cache_read: s.cost[2], cache_write: s.cost[3] },
    attachment: true,
    modalities: { input: ["text", "image", ...(s.audio ? ["audio"] : [])], output: ["text"] },
    reasoning: true,
    tool_call: true,
  }
}

// row is one /v1/models entry as a model, or null for one Cloud doesn't
// stream (Spotlight's ranker) or says is unavailable, as omp skips them
// (mapStencilModel). Cloud's contextWindow is what it admits; the output
// budget is omp's for a model it knows, never past the window.
export function row(providerID, e) {
  const id = text(e?.id)
  const caps = Array.isArray(e?.capabilities) ? e.capabilities : []
  if (!id || e.available === false || !caps.includes("streaming")) return null
  const seed = SEEDED.get(id)
  const context = positive(e.contextWindow) ? e.contextWindow : seed?.context ?? 0
  const output = seed ? (context ? Math.min(seed.output, context) : seed.output) : 0
  const p = e.listPrice
  const leg = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0
  const price = object(p) && [p.input, p.output, p.cacheRead, p.cacheWrite].every(leg)
    ? [p.input, p.output, p.cacheRead, p.cacheWrite] : seed?.cost ?? [0, 0, 0, 0]
  const image = caps.includes("vision")
  const audio = caps.includes("audio")
  const npm = npmOf(id)
  return {
    id, providerID, name: text(e.name) || seed?.name || id,
    api: { id, url: BASE, npm }, also: alsoOf(npm), status: "active", headers: {}, options: {},
    cost: { input: price[0], output: price[1], cache: { read: price[2], write: price[3] } },
    limit: { context, output },
    capabilities: {
      temperature: true, reasoning: caps.includes("reasoning"), attachment: image, toolcall: caps.includes("tools"),
      input: { text: true, image, audio, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false }, interleaved: false,
    },
    release_date: "", variants: {},
  }
}

// ---- sign-in -----------------------------------------------------------------

function usable(a, now, lead = 0) {
  return a?.type === "oauth" && !!text(a.access) && positive(a.expires) && a.expires > now + lead
}

function bearerOf(a) {
  return a?.type === "api" ? text(a.key) : text(a?.access)
}

// tokenOf is a token answer as the saved sign-in's fields: omp's
// credential block (access_token, refresh_token, expires_in seconds), the
// old refresh token kept when none is rotated in.
function tokenOf(body, started, old = "") {
  const access = text(body?.access_token)
  const refresh = text(body?.refresh_token) || old
  if (!access) throw new AuthError("no_access_token")
  if (!refresh) throw new AuthError("no_refresh_token")
  const expires = started + (positive(body?.expires_in) ? body.expires_in * 1000 : 3600 * 1000)
  return { access, refresh, expires }
}

async function post(request, form) {
  let res
  try {
    res = await request(AUTH + "/oauth/token", {
      method: "POST", redirect: "error",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20000),
    })
  } catch { throw new AuthError("token_endpoint_unavailable") }
  let body
  try { body = await res.json() } catch {}
  return { ok: res.ok && object(body) && !body.error, status: res.status, body }
}

// refused is what a token endpoint's refusal means: only an OAuth code
// that says the grant is dead ends the sign-in; a proxy's 401 or a 5xx
// keeps it.
function refused(r, refreshing) {
  if (r.status === 408 || r.status === 429 || r.status >= 500) return new AuthError("temporarily_unavailable", false, r.status)
  const code = text(r.body?.error)
  const dead = refreshing && DEAD.has(code)
  return new AuthError(dead ? code : "token_request_failed", dead, r.status)
}

async function whoIs(request, access) {
  try {
    const r = await request(AUTH + "/oauth/userinfo", {
      headers: { Accept: "application/json", Authorization: "Bearer " + access },
      redirect: "error", signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) return {}
    const b = await r.json()
    const name = text(b?.name) || text(b?.preferred_username) || text(b?.username)
    return { email: text(b?.email), name, sub: text(b?.sub) }
  } catch { return {} }
}

async function listen(port) {
  for (const p of [port, 0]) {
    const server = createServer()
    const ok = await new Promise((resolve) => {
      server.once("error", () => resolve(false))
      server.listen(p, "127.0.0.1", () => resolve(true))
    })
    if (ok) return { server, port: server.address().port }
  }
  throw new AuthError("no_free_port")
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const page = (title, line) => `<!doctype html><meta charset="utf-8"><title>${NAME}</title>` +
  `<body style="font:15px system-ui;margin:4em auto;max-width:32em;text-align:center"><h2>${escape(title)}</h2><p>${escape(line)}</p></body>`

// inLock runs fn(stored) holding magpie's renewal lock of the account
// (client.auth.lock), stored being its sign-in as saved now. Without one
// (OpenCode, an older magpie) fn runs as it is, with nothing stored.
// A lock that fails before fn runs (magpie couldn't take it, or couldn't read
// the sign-in as saved now) is thrown on, and nothing is renewed: run without
// it, fn could spend a refresh token another host spent and saved a moment
// before (plugins#2156).
async function inLock(client, fn) {
  const lock = client?.auth?.lock
  if (typeof lock !== "function") return fn(undefined)
  let ran = false
  let out
  await lock.call(client.auth, { path: { id: ID } }, async (stored) => {
    ran = true
    out = await fn(stored)
  })
  return ran ? out : fn(undefined)
}

// one browser sign-in at a time, in every instance: a new one ends the
// last and frees its port
let signingIn = null

export function createAuth(client, { now = Date.now, request = (...a) => fetch(...a), port = CALLBACK_PORT, timeout = SIGN_IN_TIMEOUT } = {}) {
  // each refresh token's fingerprint points at the same session through
  // every rotation, so a stale caller never spends a spent token again
  const sessions = new Map()
  const session = (a) => {
    const k = sha(a.refresh)
    if (!sessions.has(k)) sessions.set(k, { fields: { access: a.access, refresh: a.refresh, expires: a.expires } })
    return sessions.get(k)
  }
  const same = (a, b) => a?.type === b?.type && a?.access === b?.access && a?.refresh === b?.refresh && a?.key === b?.key

  function renew(s) {
    if (s.pending) return s.pending
    if (s.error && now() < s.retryAt) return Promise.reject(s.error)
    s.pending = (async () => {
      await s.saving?.catch(() => {})
      const started = now()
      // omp's refresh: no scope, the old refresh token kept if none comes
      const r = await post(request, { grant_type: "refresh_token", refresh_token: s.fields.refresh, client_id: CLIENT_ID })
      if (!r.ok) throw refused(r, true)
      const got = tokenOf(r.body, started, s.fields.refresh)
      // the rotated pair is kept before any save: a failed write must
      // never make the old refresh token the one sent next
      s.fields = got
      sessions.set(sha(got.refresh), s)
      s.error = undefined
      return got
    })().catch((e) => {
      s.error = e
      s.retryAt = e.signIn === "expired" ? Infinity : now() + RETRY
      throw e
    }).finally(() => { s.pending = undefined })
    return s.pending
  }

  async function read(getAuth) {
    try { return await getAuth() } catch { throw new AuthError("could_not_read_sign_in") }
  }

  function persist(s, getAuth, was) {
    const saved = (s.saving ?? Promise.resolve()).catch(() => {}).then(async () => {
      const current = await read(getAuth)
      if (!same(current, was)) return undefined
      const f = s.fields
      if (current.access === f.access && current.refresh === f.refresh && current.expires === f.expires) return f
      try {
        if (typeof client?.auth?.set !== "function") throw new Error()
        const r = await client.auth.set({ path: { id: ID }, body: { ...current, ...f, type: "oauth" } })
        if (r?.error) throw new Error()
      } catch { throw new AuthError("could_not_save_renewed_sign_in") }
      return f
    })
    const finished = saved.finally(() => { if (s.saving === finished) s.saving = undefined })
    s.saving = finished
    return finished
  }

  // adopt takes a sign-in saved under the lock by another of magpie's
  // hosts, whose refresh token is newer than the one s holds
  function adopt(s, stored) {
    if (s.pending || stored?.type !== "oauth" || !text(stored.access) || !text(stored.refresh)) return
    if (stored.refresh === s.fields.refresh) return
    if (sessions.get(sha(stored.refresh)) === s) return // one s held before: older
    s.fields = { access: stored.access, refresh: stored.refresh, expires: stored.expires }
    sessions.set(sha(stored.refresh), s)
    s.error = undefined
  }

  async function renewed(s, getAuth, was, rejected) {
    let a = s.fields
    const force = rejected !== undefined && rejected === a.access
    if (force || !usable({ type: "oauth", ...a }, now(), LEAD)) {
      try { a = await renew(s) } catch (e) {
        if (!same(await read(getAuth), was)) return undefined
        // a failed early renewal leaves a token still good in use
        if (e.signIn === "expired" || force || !usable({ type: "oauth", ...a }, now())) throw e
      }
    }
    return persist(s, getAuth, was)
  }

  // fresh is the sign-in to send now: an API key as saved, an OAuth one
  // renewed (and saved) when due or when rejected is the access token the
  // vendor just turned away.
  async function fresh(getAuth, rejected) {
    for (let i = 0; i < 3; i++) {
      const was = await read(getAuth)
      if (was?.type === "api") {
        if (!text(was.key)) throw new AuthError("not_signed_in", true)
        return { ...was, signIn: "kept" }
      }
      if (was?.type !== "oauth" || !text(was.refresh)) throw new AuthError("not_signed_in", true)
      const s = session(was)
      const due = (rejected !== undefined && rejected === s.fields.access) || !usable({ type: "oauth", ...s.fields }, now(), LEAD)
      const a = due ? await inLock(client, (stored) => { adopt(s, stored); return renewed(s, getAuth, was, rejected) }) : await persist(s, getAuth, was)
      if (!a) continue
      if (!usable({ type: "oauth", ...a }, now())) throw new AuthError("sign_in_expired", true)
      return { ...was, ...a, signIn: a.access !== was.access || a.refresh !== was.refresh ? "renewed" : "kept" }
    }
    throw new AuthError("sign_in_changed_during_refresh")
  }

  // refresh is magpie's renewal hook: magpie saves what it returns
  async function refresh(a) {
    if (a?.type !== "oauth" || !text(a.refresh)) return undefined
    const s = session(a)
    if (usable({ type: "oauth", ...s.fields }, now(), LEAD)) return { ...s.fields }
    return { ...await renew(s) }
  }

  // authorize is omp's oauth-code login: PKCE S256, back to 127.0.0.1. The
  // browser may be on another computer (magpie on a server): the address
  // its tab ends on is pasted into magpie, which opens it here, on this
  // port (magpie's pluginsignin_paste.go). So the callback takes this
  // sign-in's state once, and anything else is a 404 that ends nothing.
  async function authorize(_inputs, { signal } = {}) {
    signal?.throwIfAborted()
    signingIn?.()
    const { server, port: at } = await listen(port)
    const redirect = `http://127.0.0.1:${at}${CALLBACK_PATH}`
    const state = randomBytes(16).toString("hex")
    const verifier = randomBytes(32).toString("base64url")
    const challenge = createHash("sha256").update(verifier).digest("base64url")
    const url = `${AUTH}/oauth/authorize?` + new URLSearchParams({
      client_id: CLIENT_ID, response_type: "code", redirect_uri: redirect, scope: SCOPE,
      code_challenge: challenge, code_challenge_method: "S256", state,
    })
    let settle
    const done = new Promise((r) => (settle = r))
    let stage = "waiting" // then "busy", then "over"
    let closed = false
    let timer
    const signals = []
    const unwatch = () => {
      for (const s of signals) s.removeEventListener("abort", onAbort)
      signals.length = 0
    }
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      unwatch()
      if (signingIn === end) signingIn = null
      server.close()
      server.closeAllConnections?.()
    }
    const finish = (result, immediate = false) => {
      if (stage === "over") return
      stage = "over"
      settle(result)
      if (immediate) close()
      else setTimeout(close, 50).unref?.()
    }
    const cancel = () => finish({ type: "failed", error: "The sign-in was cancelled." }, true)
    const onAbort = cancel
    const watch = (s) => {
      if (!s || stage === "over" || signals.includes(s)) return
      signals.push(s)
      if (s.aborted) cancel()
      else s.addEventListener("abort", onAbort, { once: true })
    }
    const end = () => finish({ type: "failed", error: "This sign-in was replaced by a new one." })
    signingIn = end
    timer = setTimeout(() => finish({ type: "failed", error: "The sign-in timed out; start it again." }), timeout)
    timer.unref?.()
    watch(signal)

    server.on("request", async (req, res) => {
      res.setHeader("Connection", "close")
      const html = (code, title, line) => {
        res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        res.end(page(title, line))
      }
      const u = new URL(req.url ?? "/", redirect)
      if (req.method !== "GET" || u.pathname !== CALLBACK_PATH) return html(404, "Not found", "")
      const q = u.searchParams
      // a stale tab, another sign-in's address, or a page poking the port
      if (q.get("state") !== state) return html(404, "This address isn't from this sign-in", "Paste the address the sign-in's tab ended on, or start again.")
      if (stage === "over") return html(404, "This sign-in is over", "Start it again.")
      if (stage === "busy") return html(409, "Already finishing", "This sign-in is finishing with this address already.")
      if (q.get("error")) {
        const why = text(q.get("error_description")) || text(q.get("error"))
        finish({ type: "failed", error: `Stencil refused the sign-in: ${why.slice(0, 200)}` })
        return html(200, "Sign-in didn't finish", why)
      }
      const code = text(q.get("code"))
      if (!code) {
        finish({ type: "failed", error: "Stencil sent back no code." })
        return html(200, "Sign-in didn't finish", "Stencil sent back no code.")
      }
      stage = "busy"
      try {
        const started = now()
        const r = await post(request, { grant_type: "authorization_code", client_id: CLIENT_ID, code, redirect_uri: redirect, code_verifier: verifier })
        if (!r.ok) throw refused(r, false)
        const got = tokenOf(r.body, started)
        const who = await whoIs(request, got.access)
        const name = who.email || who.name || who.sub
        finish({ type: "success", ...got, ...(name ? { accountId: name } : {}), ...(who.sub ? { uid: who.sub } : {}), ...(who.email ? { email: who.email } : {}), ...(who.sub ? { sub: who.sub } : {}) })
        html(200, "Signed in to OMP Pass", "You can close this tab.")
      } catch (e) {
        const msg = e instanceof AuthError ? e.message : `${NAME}: the sign-in didn't finish.`
        finish({ type: "failed", error: msg })
        html(200, "Sign-in didn't finish", msg)
      }
    })

    return {
      url, method: "auto",
      instructions: "Sign in to your stencil.so account in the browser. If the browser cannot reach this machine, paste the final redirect URL when prompted.",
      callback: (_code, { signal: callbackSignal } = {}) => {
        watch(callbackSignal)
        return done
      },
    }
  }

  return { authorize, refresh, fresh, read }
}

// ---- requests ----------------------------------------------------------------

function target(input) {
  const u = new URL(input)
  if (u.origin !== CLOUD || u.username || u.password || u.hash || !PATHS.has(u.pathname)) throw new AuthError("refusing_destination")
  return u
}

function abortable(work, signal) {
  if (!signal) return Promise.resolve().then(work)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    Promise.resolve().then(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

// RESTRICTED is what a 403 grant_client_restricted becomes: Stencil serves
// that model to another client or sign-in only (an sk-omp- key reaches
// fewer models than a browser sign-in), so it is the model that is
// refused, not the account. Worded as magpie's gateway reads a model
// refusal ("model … not available"), and with none of the words that
// would rest the account (quota, credit, limit…).
export const RESTRICTED = "This model is not available for this sign-in (grant_client_restricted): Stencil serves it to other sign-ins only. Pick another model, or sign in to OMP Pass with the browser."

async function restricted(res) {
  const raw = await res.text()
  if (!raw.includes("grant_client_restricted")) return new Response(raw, { status: res.status, statusText: res.statusText, headers: res.headers })
  const headers = new Headers(res.headers)
  headers.set("Content-Type", "application/json")
  return new Response(JSON.stringify({ error: { type: "model_not_available", code: "grant_client_restricted", message: RESTRICTED } }),
    { status: 403, statusText: res.statusText, headers })
}

// ---- usage -------------------------------------------------------------------

const WINDOWS = [["rolling5h", "5 Hour", 5 * 3600], ["weekly7d", "Weekly", 7 * 24 * 3600]]

// when is a Cloud time (unix seconds or ms) as ms, as omp's
// parsePositiveTimestamp reads it
function when(v) {
  if (!positive(v)) return undefined
  return v < 1e12 ? v * 1000 : v
}

function pickResetCredit(r) {
  if (!object(r)) return undefined
  const available = Number.isFinite(r.available) ? Math.max(0, Math.trunc(r.available)) : 0
  const redeemable = typeof r.redeemable === "number"
    ? Math.min(available, Math.max(0, Math.trunc(r.redeemable)))
    : r.redeemable === true ? available : 0
  if (redeemable <= 0) return undefined
  const credits = (Array.isArray(r.credits) ? r.credits : []).filter(object)
  const next = text(r.nextCreditId)
  if (next && credits.some((c) => text(c.id) === next)) return next
  return text(credits[0]?.id) || undefined
}

function resetErrorMessage(code, status) {
  if (code && RESET_CODES[code]) return `${NAME}: ${RESET_CODES[code]}`
  if (code) return `${NAME}: reset failed (${code}).`
  return `${NAME}: reset failed${status ? ` (HTTP ${status})` : ""}.`
}

// usageOf is a /v1/usage body as magpie's usage card: the plan, the two
// window gauges (usedFraction of the window; Cloud's own state says when
// one is used up), and the banked resets.
export function usageOf(body, user = "", { cardActions = false } = {}) {
  if (!object(body)) throw new AuthError("invalid_usage_response")
  const plan = object(body.plan) ? body.plan : {}
  const windows = []
  const gauges = object(body.windows) ? body.windows : {}
  for (const [key, name, span] of WINDOWS) {
    const w = gauges[key]
    if (!object(w) || typeof w.usedFraction !== "number" || !Number.isFinite(w.usedFraction)) continue
    let used = Math.max(0, w.usedFraction * 100)
    if (w.state === "exhausted") used = Math.max(used, 100)
    const resetsAt = when(w.resetsAt)
    windows.push({ name, used, span, ...(resetsAt ? { resetsAt } : {}), ...(plan.exempt === true ? { aside: true } : {}) })
  }
  // the launch allowance (CNife's magpie-omp-pass): a grant with no gauge
  if (plan.launchGrantActive === true) windows.push({ name: "Launch allowance", used: 0, display: "Active", aside: true })
  const name = plan.status === "none" ? "No plan" : text(plan.name) || NAME
  const out = { plan: plan.status === "past_due" ? `${name} (past due)` : name, windows, ...(user ? { user } : {}) }
  if (plan.exempt === true) out.balance = "Not metered"
  const r = object(body.resets) ? body.resets : null
  const count = r && Number.isFinite(r.available) ? Math.max(0, Math.trunc(r.available)) : 0
  if (count) {
    const each = (Array.isArray(r.credits) ? r.credits : []).filter(object).map((c) => ({ ...(when(c.expiresAt) ? { until: when(c.expiresAt) } : {}) }))
    out.resets = { count, each }
  }
  if (cardActions && pickResetCredit(r)) out.actions = [RESET_ACTION]
  return out
}

// held is a fresh usage card with each window Cloud read as unused and
// undated, while the account's last card had it used and still running,
// put back as that last card had it (plugins#2778): a window doesn't reset
// before its own resetsAt, and right after the 5-hour window rolls over
// Cloud answers the weekly one as 0% with no reset until the next request.
// Spending a banked reset (fewer left), another plan, or the window's time
// passing takes the new reading as it is.
export function held(out, last, now) {
  if (!last || last.plan !== out.plan || (out.resets?.count ?? 0) < (last.resets?.count ?? 0)) return out
  let changed = false
  const windows = out.windows.map((w) => {
    if (w.used !== 0 || w.resetsAt || w.display) return w
    const was = last.windows.find((x) => x.name === w.name && !x.display)
    if (!was || !(was.used > 0) || !(was.resetsAt > now)) return w
    changed = true
    return { ...w, used: was.used, resetsAt: was.resetsAt }
  })
  return changed ? { ...out, windows } : out
}

// ---- the plugin --------------------------------------------------------------

// OmpPassAuthPlugin is the plugin as OpenCode and magpie call it: the
// host's input, then the user's options for the package (magpie.options in
// package.json: callbackPort, the browser sign-in's first port).
export async function OmpPassAuthPlugin(input = {}, options = {}) {
  const want = Number(options?.callbackPort)
  return createPlugin(input, Number.isInteger(want) && want > 0 && want < 65536 ? { port: want } : {})
}

// createPlugin is the plugin with its clock, fetch and port given (tests)
export async function createPlugin({ client, magpie } = {}, deps = {}) {
  const auth = createAuth(client, deps)
  const request = deps.request ?? ((...a) => fetch(...a))
  const now = deps.now ?? (() => Date.now())
  const cardActions = magpie?.cardActions === true
  // the last /v1/usage answer per credential, for If-None-Match
  const etags = new Map()
  // the last usage card per account, which held() reads a window back from
  const cards = new Map()
  // the reset per account whose answer never came: {creditId, requestId}.
  // It may have been spent, so the next press sends the same pair again,
  // which Cloud answers without spending a second one (omp does the same).
  const unanswered = new Map()

  const accountHash = (a) => sha(a.type === "oauth" ? text(a.accountId) || text(a.email) || bearerOf(a) : bearerOf(a))

  // Inference responses carry Stencil-Limit-{5h,7d}-{Used,Reset}; update
  // cached window gauges when a card already exists so the card stays fresh
  // between /v1/usage polls without inventing a card before the first read.
  function noteLimitHeaders(a, headers) {
    try {
      const who = accountHash(a)
      const prev = cards.get(who)
      if (!prev) return
      const updates = new Map()
      for (const [id, name] of [["5h", "5 Hour"], ["7d", "Weekly"]]) {
        const rawUsed = headers.get(`stencil-limit-${id}-used`)
        if (rawUsed === null || rawUsed.trim() === "") continue
        const usedFrac = Number(rawUsed)
        if (!Number.isFinite(usedFrac)) continue
        const rawReset = headers.get(`stencil-limit-${id}-reset`)
        const resetNum = rawReset && rawReset.trim() !== "" ? Number(rawReset) : NaN
        updates.set(name, { used: Math.max(0, usedFrac * 100), resetsAt: Number.isFinite(resetNum) ? when(resetNum) : undefined })
      }
      if (!updates.size) return
      const windows = prev.windows.map((w) => {
        const u = updates.get(w.name)
        if (!u || w.display) return w
        return { ...w, used: u.used, ...(u.resetsAt ? { resetsAt: u.resetsAt } : {}) }
      })
      const next = { ...prev, windows }
      cards.set(who, next)
      const k = sha(bearerOf(a))
      const cached = etags.get(k)
      if (cached) etags.set(k, { ...cached, usage: next })
    } catch {}
  }

  async function signedFetch(getAuth, input, init) {
    const req = new Request(input, init)
    const u = target(req.url) // a foreign destination is refused before anything is renewed
    req.signal.throwIfAborted()
    // JSON bodies, kept for at most one replay after a 401
    const body = req.body ? await req.arrayBuffer() : undefined
    const sessionID = SESSION_HEADERS.map((h) => text(req.headers.get(h))).find(Boolean) ?? ""
    let a = await abortable(() => auth.fresh(getAuth), req.signal)
    const send = (cur) => {
      req.signal.throwIfAborted()
      const headers = new Headers(req.headers)
      for (const name of [...headers.keys()]) if (DROP.has(name) || name.startsWith("x-magpie-")) headers.delete(name)
      headers.set("Authorization", "Bearer " + bearerOf(cur))
      headers.set("X-Stencil-Client", CLIENT)
      if (sessionID) {
        headers.set("X-Session-ID", sessionID)
        if (u.pathname === "/v1/messages") headers.set("X-Claude-Code-Session-Id", sessionID)
      }
      return request(CLOUD + u.pathname + u.search, { method: req.method, headers, body, signal: req.signal, redirect: "error" })
    }
    let renewed = a.signIn === "renewed"
    let res = await send(a)
    if (res.status === 401 && a.type === "oauth") {
      await res.body?.cancel()
      a = await abortable(() => auth.fresh(getAuth, a.access), req.signal)
      renewed ||= a.signIn === "renewed"
      res = await send(a)
    }
    if (res.status === 403) res = await restricted(res)
    noteLimitHeaders(a, res.headers)
    const headers = new Headers(res.headers)
    // fetch decoded the body: the wire's encoding and size no longer apply
    headers.delete("content-encoding")
    headers.delete("content-length")
    headers.set("X-Magpie-Sign-In", renewed && res.ok ? "renewed" : "kept")
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }

  async function usage(getAuth, _provider, { signal } = {}) {
    let a
    try { a = await abortable(() => auth.fresh(getAuth), signal) } catch (e) {
      if (signal?.aborted) return { error: `${NAME}: usage unavailable.`, windows: [] }
      return { error: e?.message, windows: [], ...(e?.signIn === "expired" ? { signIn: "expired" } : {}) }
    }
    const ask = async (cur) => {
      const k = sha(bearerOf(cur))
      const last = etags.get(k)
      const r = await request(BASE + "/usage", {
        headers: { Accept: "application/json", Authorization: "Bearer " + bearerOf(cur), "X-Stencil-Client": CLIENT,
          ...(last ? { "If-None-Match": last.etag } : {}) },
        redirect: "error", signal: withTimeout(signal, 20000),
      })
      return { r, k, last }
    }
    let renewed = a.signIn === "renewed"
    let got
    try {
      got = await ask(a)
      if (got.r.status === 401 && a.type === "oauth") {
        await got.r.body?.cancel()
        a = await abortable(() => auth.fresh(getAuth, a.access), signal)
        renewed ||= a.signIn === "renewed"
        got = await ask(a)
      }
    } catch (e) {
      if (signal?.aborted) return { error: `${NAME}: usage unavailable.`, windows: [] }
      return { error: e instanceof AuthError ? e.message : `${NAME}: usage unavailable.`, windows: [], ...(e?.signIn === "expired" ? { signIn: "expired" } : {}) }
    }
    const { r, k, last } = got
    const signIn = renewed ? { signIn: "renewed" } : {}
    if (r.status === 304 && last) return { ...last.usage, ...signIn }
    if (r.status === 401) {
      await r.body?.cancel()
      return a.type === "api"
        ? { error: `${NAME}: the API key was refused (HTTP 401). Check the sk-omp- key.`, windows: [] }
        : { error: `${NAME}: the sign-in was refused (HTTP 401). Sign in again.`, windows: [], signIn: "expired" }
    }
    if (!r.ok) {
      await r.body?.cancel()
      return { error: `${NAME}: usage unavailable (HTTP ${r.status}).`, windows: [], ...signIn }
    }
    let body
    try { body = await r.json() } catch { return { error: `${NAME}: usage unreadable.`, windows: [], ...signIn } }
    let out
    try { out = usageOf(body, text(a.email) || (a.type === "oauth" ? text(a.accountId) : ""), { cardActions: cardActions && a.type === "oauth" }) } catch (e) { return { error: e.message, windows: [], ...signIn } }
    // keyed by the account, not the token, which renewal changes
    const who = accountHash(a)
    out = held(out, cards.get(who), now())
    cards.set(who, out)
    const etag = r.headers.get("etag")
    if (etag) etags.set(k, { etag, usage: out })
    else etags.delete(k)
    return { ...out, ...signIn }
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: NAME, npm: CHAT, api: BASE, ...was,
        models: { ...Object.fromEntries(SEED.map((s) => [s.id, configModel(s)])), ...(was.models ?? {}) },
      }
    },
    provider: {
      id: ID,
      // the account's list from /v1/models, each model on its protocol; a
      // list Cloud didn't give is a failure, never an empty list
      async models(provider, { auth: saved, signal } = {}) {
        signal?.throwIfAborted()
        const bearer = bearerOf(saved)
        if (!bearer) return provider.models
        const headers = { Accept: "application/json", Authorization: "Bearer " + bearer, "X-Stencil-Client": CLIENT }
        // under the launch allowance a key reaches the included pool only
        // (CNife's magpie-omp-pass): its plan says whether it is on one
        const grant = saved?.type === "api"
          ? request(BASE + "/usage", { headers, redirect: "error", signal: withTimeout(signal, 15000) })
            .then(async (r) => (r.ok ? (await r.json())?.plan?.launchGrantActive === true : (await r.body?.cancel(), false)))
            .catch(() => false)
          : false
        let res
        try {
          res = await request(BASE + "/models", { headers, redirect: "error", signal: withTimeout(signal, 15000) })
        } catch (e) {
          if (signal?.aborted) throw e
          throw new AuthError("models_unavailable")
        }
        if (!res.ok) {
          await res.body?.cancel()
          throw new AuthError("models_unavailable", false, res.status)
        }
        let body
        try { body = await res.json() } catch { throw new AuthError("invalid_models_response") }
        if (!Array.isArray(body?.data)) throw new AuthError("invalid_models_response")
        let rows = body.data
        if (await grant) {
          const included = rows.filter((e) => e?.poolTier === "included")
          if (included.length) rows = included
        }
        signal?.throwIfAborted()
        const out = {}
        for (const e of rows) {
          const r = row(provider.id ?? ID, e)
          if (r) out[r.id] = r
        }
        return out
      },
    },
    auth: {
      provider: ID,
      refreshLead: LEAD,
      refresh: auth.refresh,
      usage,
      async action(getAuth, _provider, { id, signal } = {}) {
        if (id !== RESET_ACTION.id) throw new Error(`${NAME}'s card has no action ${JSON.stringify(String(id))}`)
        let a = await abortable(() => auth.fresh(getAuth), signal)
        if (a.type !== "oauth") throw new Error(`${NAME}: ${RESET_LOGIN}`)
        // ask sends one request, and once more with a renewed token on a 401
        const ask = async (path, init) => {
          const send = () => request(BASE + path, {
            ...init,
            headers: { Accept: "application/json", ...init?.headers, Authorization: "Bearer " + bearerOf(a), "X-Stencil-Client": CLIENT },
            redirect: "error", signal: withTimeout(signal, 20000),
          })
          let res = await send()
          if (res.status === 401) {
            await res.body?.cancel()
            a = await abortable(() => auth.fresh(getAuth, a.access), signal)
            res = await send()
          }
          if (res.status === 401) {
            await res.body?.cancel()
            throw new AuthError("not_signed_in", true, 401)
          }
          return res
        }
        const who = accountHash(a)
        let spend = unanswered.get(who)
        if (!spend) {
          const res = await ask("/usage")
          if (!res.ok) {
            await res.body?.cancel()
            throw new Error(`${NAME}: could not read resets (HTTP ${res.status}).`)
          }
          let usageBody
          try { usageBody = await res.json() } catch { throw new Error(`${NAME}: usage unreadable.`) }
          const creditId = pickResetCredit(usageBody?.resets)
          if (!creditId) throw new Error(`${NAME}: there is no banked reset to use.`)
          spend = { creditId, requestId: randomBytes(16).toString("hex") }
        }
        const unsure = () => new Error(`${NAME}: couldn't confirm whether the reset was used. Trying again won't use a second one.`)
        unanswered.set(who, spend)
        let res
        try {
          res = await ask("/usage/resets/consume", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ creditId: spend.creditId, redeemRequestId: spend.requestId }),
          })
        } catch (e) {
          throw e instanceof AuthError ? e : unsure()
        } finally {
          etags.delete(sha(bearerOf(a)))
          cards.delete(who)
        }
        let body
        try { body = await res.json() } catch { body = undefined }
        const code = text(body?.code) || text(body?.error?.code)
        // a 5xx, a 429 or an unreadable answer doesn't settle an earlier press
        if (res.status >= 500 || res.status === 429 || (res.ok && !code))
          throw RESET_CODES[code] || res.status === 429 ? new Error(resetErrorMessage(code, res.status)) : unsure()
        unanswered.delete(who)
        if (!res.ok || code !== "reset") throw new Error(resetErrorMessage(code, res.status))
        return { message: "Reset used. The 5-hour and weekly windows are clear." }
      },
      async loader(getAuth) {
        const a = await auth.read(getAuth)
        if (a?.type !== "oauth" && a?.type !== "api") return {}
        return { baseURL: BASE, apiKey: "omp-pass", fetch: (input, init) => signedFetch(getAuth, input, init) }
      },
      methods: [
        { type: "oauth", label: "Stencil account (browser)", authorize: auth.authorize },
        {
          type: "api",
          label: "OMP Pass API key (sk-omp-…)",
          placeholder: "sk-omp-…",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "OMP Pass API key (sk-omp-…)",
              placeholder: "sk-omp-…",
              validate: (v) => (text(v) ? undefined : "API key is required"),
            },
          ],
          async authorize(inputs, { signal } = {}) {
            const key = text(inputs?.apiKey)
            if (!key) return { type: "failed", error: `${NAME}: API key is required.` }
            let res
            try {
              res = await request(BASE + "/models", {
                headers: { Accept: "application/json", Authorization: "Bearer " + key, "X-Stencil-Client": CLIENT },
                redirect: "error", signal: withTimeout(signal, 15000),
              })
            } catch {
              return { type: "failed", error: `${NAME}: could not reach Stencil Cloud to verify the API key.` }
            }
            if (res.status === 401 || res.status === 403) {
              await res.body?.cancel()
              return { type: "failed", error: `${NAME}: Stencil refused this API key (HTTP ${res.status}).` }
            }
            if (!res.ok) {
              await res.body?.cancel()
              return { type: "failed", error: `${NAME}: could not verify the API key (HTTP ${res.status}).` }
            }
            let body
            try { body = await res.json() } catch { body = undefined }
            if (!Array.isArray(body?.data) || body.data.length === 0) {
              return { type: "failed", error: `${NAME}: Stencil returned no models for this API key.` }
            }
            return { type: "success", key }
          },
        },
      ],
    },
  }
}
