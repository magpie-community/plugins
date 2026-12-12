// A magpie provider for SureThing (surething.io), the general AI agency whose
// desktop client this machine already runs.
//
// SureThing sells model tiers, not models: the account picks Ultra, Smart,
// Standard or Lite and the platform routes that to a model of its own
// choosing (Claude Fable 5.2, Claude Opus 5.5, Claude Sonnet 5.5, GPT-6
// Luna). There is no public chat-completions API — the web app talks to
// `/api/assistant/stream-v2`, which accepts a message and a conversation id
// and answers `202 Accepted` with an assistant message id; the answer is then
// read back from `/api/assistant/messages/<id>/stream-state` until it says
// `finished`. This plugin puts an OpenAI-compatible `/chat/completions` in
// front of that, and serves the tiers as models.
//
// Because the platform, not the client, owns the conversation, every
// request's history is replayed into the message text (see promptOf), and a
// conversation of SureThing's own is kept per (account, history) so the
// platform's memory and its per-conversation cost stay sensible.
//
// Sign-in is SureThing's own RFC 8628 device flow, the one its CLI uses: the
// plugin asks for a code, opens the approval page, and polls for the token
// while the person approves. A session cookie copied from the desktop client
// or a token from `surething login` also work.

import { createHash, randomUUID } from "node:crypto"
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"

const SITE = {
  id: "surething",
  name: "SureThing",
  origin: "https://surething.io",
  // where the device flow's approval page is
  devicePage: "https://surething.io/device",
  // the CLI's own client id and version: the device flow and the
  // X-Surething-Client stamp are the CLI's, and a version it doesn't know
  // is refused
  cliClient: "surething-cli",
  cliVersion: "0.1.14177",
}

const NPM = "@ai-sdk/openai-compatible"
// the base the SDK posts /chat/completions to; the loader's fetch is what
// really answers, this only has to look like a URL
const API_BASE = `${SITE.origin}/api/assistant/v1`

// the answer is read back by asking this often; the platform writes the
// whole reply at once when the turn ends, so a shorter wait buys nothing
const CDP_TIMEOUT_MS = 4000
const POLL_MS = 700
const POLL_GIVE_UP_MS = 10 * 60 * 1000

// a kept conversation is reused for this long, then the next request with
// the same history opens a fresh one
const CONVERSATION_TTL_MS = 2 * 60 * 60 * 1000

// The tiers, as SureThing's own /api/feature-flags lists them. This copy is
// only for the moment before a sign-in answers (and if it can't be read):
// the live catalog replaces it, so a tier added later still shows up.
const TIERS = [
  { id: "ultra", label: "Ultra", model: "Claude Fable 5.2", multiplier: 2, description: "Top capability for demanding, high-stakes work." },
  { id: "smart", label: "Smart", model: "Claude Opus 5.5", multiplier: 1, description: "Strong reasoning for everyday work." },
  { id: "balanced", label: "Standard", model: "Claude Sonnet 5.5", multiplier: 0.5, description: "Fast and cost-efficient for routine work." },
  { id: "lite", label: "Lite", model: "GPT-6 Luna", multiplier: 0.05, description: "Lightweight model for inexpensive, high-volume routine work." },
]

const DEFAULT_TIER = "smart"

// ---- small helpers ------------------------------------------------------

const now = () => Date.now()
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t)
        reject(signal.reason ?? new DOMException("aborted", "AbortError"))
      },
      { once: true },
    )
  })

const json = (value, status = 200, headers = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })

// failure is an OpenAI-shaped error, which is what the SDK reads
const failure = (message, status = 400, code = "surething_error") =>
  json({ error: { message, type: code, code } }, status)

const timezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

// ---- the account's own state -------------------------------------------

// statePath is where the plugin keeps what magpie's own auth record has no
// field for: the session cookie, and the conversations. magpie rewrites
// plugin-auth.json from its own schema on every start, so a cookie kept
// there is lost; this file is the plugin's alone.
//
// It is the plugin's own directory, not magpie's: a magpie with
// XDG_CONFIG_HOME set, or a portable one, keeps its files somewhere else,
// and a fixed ~/.config/magpie would then be a folder it never reads. The
// config dir is the platform's own (APPDATA on Windows, XDG_CONFIG_HOME or
// ~/.config elsewhere), with a name of this plugin's. SURETHING_PLUGIN_STATE
// names the file outright.
function statePath() {
  const override = process.env.SURETHING_PLUGIN_STATE
  if (override && override.trim()) return override
  const base =
    process.env.XDG_CONFIG_HOME?.trim() ||
    (process.platform === "win32" ? process.env.APPDATA : "") ||
    join(homedir(), ".config")
  return join(base, "magpie-surething-plugin", "state.json")
}

function readState() {
  try {
    const parsed = JSON.parse(readFileSync(statePath(), "utf8"))
    if (parsed && typeof parsed === "object") return { conversations: {}, cookie: "", cookies: {}, ...parsed }
  } catch {}
  return { conversations: {}, cookie: "", cookies: {} }
}

// writeState writes the file 0600: it holds the session cookie, so it is a
// credential, and the mode goes on the temp file before the rename so the
// file is never briefly readable by others.
function writeState(state) {
  const path = statePath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    // Windows ignores the mode, so it is set again on the file; chmod is a
    // no-op there, where the folder is what protects it
    try {
      chmodSync(tmp, 0o600)
    } catch {}
    renameSync(tmp, path)
  } catch {
    // a state that can't be written only costs a fresh conversation
  }
}

// patchState changes one field without clobbering what another call wrote
function patchState(patch) {
  writeState({ ...readState(), ...patch })
}

const historyKey = (account, prompt) =>
  createHash("sha256").update(`${account}\n${prompt}`).digest("hex").slice(0, 32)

// ---- the credential ----------------------------------------------------

// credentialOf is the account's credential, for the account magpie asks
// about. SureThing's session cookies are per account — a machine signed in
// to two of them has two — so they are kept by user id, never shared. A
// record whose cookies are missing is not signed in, and says so, rather
// than borrowing another account's.
//
// `cookie` is the single slot earlier versions kept. It is adopted for the
// account it actually belongs to, once, and only after the account is asked
// who it is.
async function credentialOf(stored) {
  const userId = stored?.userId ?? ""
  const email = stored?.email ?? ""
  const state = readState()
  const cookies = state.cookies ?? {}
  if (userId && cookies[userId]) return { cookie: cookies[userId], userId, email }

  const legacy = state.cookie
  if (legacy) {
    const owner = await ownerOf(legacy)
    if (owner && (!userId || owner === userId)) {
      patchState({ cookies: { ...cookies, [owner]: legacy } })
      return { cookie: legacy, userId: owner || userId, email }
    }
  }

  // a CLI token is a real credential for the CLI's own routes; the
  // `cookie:` marker is not a token at all, so it is never sent as one
  if (stored?.access && !stored.access.startsWith("cookie:")) return { access: stored.access, userId, email }
  return null
}

// owners remembers who a cookie belongs to, so the account is asked once
// per cookie rather than on every request
const owners = new Map()

async function ownerOf(cookie) {
  if (owners.has(cookie)) return owners.get(cookie)
  let owner = ""
  try {
    const me = await readJSON(await call({ cookie }, "/api/auth/get-session"))
    owner = me?.user?.id ?? ""
  } catch {
    owner = ""
  }
  owners.set(cookie, owner)
  return owner
}

// readDesktopCookies reads the session cookies out of the running desktop
// client, so a rotated session is picked up without pasting again.
//
// Two ways in, tried in order: the client's DevTools endpoint (when it was
// started with --remote-debugging-port=9222), which always has the live
// pair; then its cookie store on disk, which lags behind and may hold only
// the legacy token name. A closed app, a missing file and a locked one all
// just mean no cookies.
async function readDesktopCookies() {
  const live = await readLiveCookies()
  if (live) return live
  return readStoredCookies()
}

// desktopCache keeps the client's cookie for a moment: the usage card asks
// on a timer, and a DevTools round trip on every ask is wasted work. Short
// enough that a rotated cookie is picked up on the next ask after it.
const DESKTOP_CACHE_MS = 20 * 1000
let desktopCached = { cookie: "", at: 0 }

async function desktopCookie() {
  if (desktopCached.cookie && now() - desktopCached.at < DESKTOP_CACHE_MS) return desktopCached.cookie
  const cookie = await readDesktopCookies()
  desktopCached = { cookie, at: now() }
  return cookie
}

// withFreshCookie runs a read with the account's credential, and when
// SureThing refuses it, reads the desktop client again and retries once.
//
// SureThing ends a web session on its own schedule — the client rotates the
// cookies as it runs, and a session that is signed out or revoked leaves a
// stored cookie that no longer works. On a machine that runs the client its
// live cookie is the one that works, so a 401 there is recovered rather
// than reported; the client's cookie is adopted only when it belongs to the
// same account, since the client is signed in to one.
async function withFreshCookie(auth, run) {
  try {
    return await run(auth)
  } catch (e) {
    if (e?.status !== 401 || !auth?.cookie) throw e
    const fresh = await desktopCookie()
    if (!fresh || fresh === auth.cookie) throw e
    const owner = await ownerOf(fresh)
    if (!owner || (auth.userId && owner !== auth.userId)) throw e
    patchState({ cookies: { ...readState().cookies, [owner]: fresh } })
    return await run({ ...auth, cookie: fresh })
  }
}

// cookieHeader is a Cookie header from the cookie rows or objects given.
// The session token is the credential; the session data beside it is sent
// when it is there, but the token alone answers every route, so a store
// that has lost the data still signs in.
function cookieHeader(cookies) {
  const value = (name) => cookies.find((c) => c.name === name)?.value ?? ""
  const token = value(SESSION_COOKIE) || value(LEGACY_SESSION_COOKIE)
  if (!token) return ""
  const data = value(SESSION_DATA_COOKIE)
  return data ? `${SESSION_COOKIE}=${token}; ${SESSION_DATA_COOKIE}=${data}` : `${SESSION_COOKIE}=${token}`
}

// readLiveCookies asks the running client over CDP. Both better-auth cookies
// are needed: the session token alone answers get-session and is refused by
// every other route.
async function readLiveCookies() {
  const port = process.env.SURETHING_CDP_PORT || "9222"
  try {
    // 9222 is Chrome's default too, so the endpoint is identified before it
    // is used: SureThing is Electron and says so in its user agent. A
    // browser debugging there is left alone.
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })).json()
    // the Browser field is plain Chrome even for Electron; the app names
    // itself in the user agent, so that is what is read
    if (!isSureThing(version?.["User-Agent"] ?? "")) return ""
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json()
    // and the target is one of SureThing's own pages, never another app's
    const page = targets.find((t) => t?.type === "page" && t.webSocketDebuggerUrl && onSite(t.url))
    if (!page) return ""
    return await cookiesOverSocket(page.webSocketDebuggerUrl)
  } catch {
    return ""
  }
}

// cookiesOverSocket asks a target for its surething.io cookies. Every wait
// is bounded — an endpoint that names itself SureThing and then never
// answers must not hang a sign-in or a chat's 401 retry — and the socket is
// closed on every path, including a throw.
function cookiesOverSocket(url) {
  return new Promise((resolve) => {
    let socket
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        socket?.close()
      } catch {}
      resolve(value)
    }
    const timer = setTimeout(() => finish(""), CDP_TIMEOUT_MS)
    try {
      socket = new WebSocket(url)
    } catch {
      return finish("")
    }
    const answered = new Map()
    let seq = 0
    socket.onmessage = (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      const settle = answered.get(message.id)
      if (!settle) return
      answered.delete(message.id)
      settle(message)
    }
    socket.onerror = () => finish("")
    socket.onclose = () => finish("")
    socket.onopen = () => {
      const askTimer = setTimeout(() => finish(""), CDP_TIMEOUT_MS)
      answered.set(1, (message) => {
        clearTimeout(askTimer)
        finish(cookieHeader(message?.result?.cookies ?? []))
      })
      try {
        socket.send(JSON.stringify({ id: 1, method: "Network.getCookies", params: { urls: [SITE.origin] } }))
      } catch {
        finish("")
      }
    }
  })
}

// isSureThing is whether a DevTools browser string is the desktop client's.
// SureThing is Electron, so its string carries the app's name and version
// ("SureThing/1.0.6") beside Chrome's; a plain Chrome, Edge or another
// Electron app doesn't.
function isSureThing(browser) {
  return /\bSureThing\//i.test(browser)
}

// onSite is whether a target's URL is on surething.io
function onSite(url) {
  try {
    const { hostname, protocol } = new URL(url)
    return protocol === "https:" && (hostname === "surething.io" || hostname.endsWith(".surething.io"))
  } catch {
    return false
  }
}

// readStoredCookies reads the client's cookie store. Electron keeps it in a
// SQLite file whose values are plain text for these cookies; the file is
// held open while the app runs, so it is copied first, into the temp
// directory so a read-only app folder can't fail the copy.
async function readStoredCookies() {
  const store = storedCookiesPath()
  if (!store) return ""
  const copy = join(tmpdir(), `surething-cookies-${process.pid}-${Date.now()}`)
  try {
    copyFileSync(store, copy)
  } catch {
    return ""
  }
  let db
  try {
    const { DatabaseSync } = await import("node:sqlite")
    db = new DatabaseSync(copy, { readOnly: true })
    const rows = db
      .prepare("select name, value from cookies where name in (?, ?, ?) and host_key like '%surething.io'")
      .all(SESSION_COOKIE, LEGACY_SESSION_COOKIE, SESSION_DATA_COOKIE)
    return cookieHeader(rows)
  } catch {
    return ""
  } finally {
    // the copy goes on every path, whether the query threw or not
    try {
      db?.close()
    } catch {}
    try {
      rmSync(copy, { force: true })
    } catch {}
  }
}

// storedCookiesPath is the desktop client's cookie store, per platform:
// Electron's user data folder, then its Network folder.
function storedCookiesPath() {
  const base = process.env.APPDATA
  if (base) return join(base, "SureThing", "Network", "Cookies")
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "SureThing", "Network", "Cookies")
  const config = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config")
  return join(config, "SureThing", "Network", "Cookies")
}

// ---- talking to SureThing ----------------------------------------------

// headers are the web app's own, minus the cookie: the account's credential
// goes on as a cookie or a bearer by credentialHeaders
function baseHeaders() {
  return {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": `surething-plugin/${SITE.cliVersion}`,
    "x-surething-client": `${SITE.cliClient}/${SITE.cliVersion}`,
    "x-request-id": randomUUID().slice(0, 8),
    "x-timezone": timezone(),
    origin: SITE.origin,
    referer: `${SITE.origin}/`,
  }
}

// credentialHeaders puts the credential on the way its kind is read: a
// pasted cookie goes back as a cookie, a token as a bearer. A cookie wins
// when both are there — the chat API reads only cookies, and it prefers a
// bearer when one is sent, so a token beside a cookie would shadow it.
function credentialHeaders(auth, headers) {
  if (auth?.cookie) headers.cookie = auth.cookie
  else if (auth?.access) headers.authorization = `Bearer ${auth.access}`
  return headers
}

async function call(auth, path, { method = "GET", body, signal } = {}) {
  const headers = credentialHeaders(auth, baseHeaders())
  let res
  try {
    res = await fetch(`${SITE.origin}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new Error(`${SITE.name} didn't answer: ${e?.message ?? e}`)
  }
  return res
}

// readJSON reads a response, turning SureThing's error envelope into a throw
async function readJSON(res) {
  const text = await res.text().catch(() => "")
  let parsed
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const message = parsed?.error?.message ?? parsed?.error ?? text.slice(0, 200) ?? `HTTP ${res.status}`
    const error = new Error(typeof message === "string" ? message : `HTTP ${res.status}`)
    error.status = res.status
    error.code = parsed?.error?.code
    throw error
  }
  return parsed
}

// ---- sign-in ------------------------------------------------------------

// desktopSignIn takes the running desktop client's sign-in: the cookies are
// read from the app itself (see readDesktopCookies), so nothing is pasted and
// nothing has to be started a particular way. The device flow's token is the
// CLI's and the chat API refuses it, so on a machine where SureThing desktop
// is installed this is the shortest way in.
async function desktopSignIn() {
  return {
    instructions: `SureThing desktop is read for its sign-in; it has to be running and signed in.`,
    method: "auto",
    async callback() {
      const cookie = await readDesktopCookies()
      if (!cookie) {
        return {
          type: "failed",
          error: `no sign-in found: start SureThing desktop and sign in there, or paste the ${SESSION_COOKIE} cookie instead`,
        }
      }
      return finishCookie(cookie)
    },
  }
}

// finishCookie checks a Cookie header against the account's own routes and
// keeps it. get-session answers a session token alone, so the billing route
// is what proves the cookies work everywhere.
async function finishCookie(cookie) {
  try {
    const me = await readJSON(await call({ cookie }, "/api/auth/get-session"))
    if (!me?.user?.id) return { type: "failed", error: "that isn't a signed-in session" }
    const status = await readJSON(await call({ cookie }, "/api/billing/status")).catch(() => null)
    if (!status) return { type: "failed", error: "the session is signed in but the API refused it; sign in again" }
    // by account, never one slot: two accounts on a machine are two cookies
    patchState({ cookies: { ...readState().cookies, [me.user.id]: cookie } })
    owners.set(cookie, me.user.id)
    return {
      type: "success",
      // the record still needs a non-empty access to count as signed in
      access: `cookie:${me.user.id}`,
      refresh: "",
      expires: 0,
      accountId: me.user.email ?? me.user.id,
      userId: me.user.id,
      email: me.user.email ?? "",
    }
  } catch (e) {
    return { type: "failed", error: e?.message ?? "the cookie was refused" }
  }
}

// sessionSignIn takes the desktop client's session cookies: the one thing
// that reaches the chat API, which the CLI token doesn't. Two cookies are
// needed — the session token and the session data beside it, which
// better-auth reads to answer without a database round trip. A session
// token alone answers get-session and is refused by every other route.
async function sessionSignIn() {
  return {
    instructions:
      `Paste the ${SESSION_COOKIE} cookie from surething.io (DevTools → Application → Cookies, ` +
      `or the desktop client's own store). The ${SESSION_DATA_COOKIE} cookie beside it helps but isn't required.`,
    method: "code",
    async callback(code) {
      const cookie = cookieOf(String(code ?? ""))
      if (!cookie) return { type: "failed", error: `paste the ${SESSION_COOKIE} cookie` }
      return finishCookie(cookie)
    },
  }
}

// cookieOf is the pasted text as a Cookie header: name=value pairs, one per
// line or already joined, with or without the "name=" on each.
function cookieOf(text) {
  const pairs = []
  for (const raw of text.split(/[\n;]+/)) {
    const line = raw.trim().replace(/^cookie:\s*/i, "")
    if (!line) continue
    const at = line.indexOf("=")
    if (at > 0) pairs.push([line.slice(0, at).trim(), line.slice(at + 1).trim()])
  }
  const named = (name) => pairs.find(([n]) => n === name)?.[1]
  const token = named(SESSION_COOKIE) ?? (pairs.length === 1 ? pairs[0][1] : "")
  if (!token) return ""
  const data = named(SESSION_DATA_COOKIE) ?? ""
  return data ? `${SESSION_COOKIE}=${token}; ${SESSION_DATA_COOKIE}=${data}` : `${SESSION_COOKIE}=${token}`
}

const SESSION_COOKIE = "__Secure-better-auth.session_token"
const SESSION_DATA_COOKIE = "__Secure-better-auth.session_data"
// the name the session token carried before better-auth
const LEGACY_SESSION_COOKIE = "__Secure-st.session_token"

// ---- the catalog --------------------------------------------------------

// catalog reads the account's tiers and the plan's default from
// /api/feature-flags, and falls back to the copy above.
// CATALOG_TTL_MS is how long a tier list is kept: SureThing changes it
// rarely, and the chat path asks before every turn.
const CATALOG_TTL_MS = 5 * 60 * 1000
const catalogs = new Map()

async function catalog(auth) {
  const key = auth.userId || auth.email || "account"
  const kept = catalogs.get(key)
  if (kept && now() - kept.at < CATALOG_TTL_MS) return kept.value
  const value = await readCatalog(auth)
  catalogs.set(key, { at: now(), value })
  return value
}

async function readCatalog(auth) {
  try {
    const flags = await readJSON(await call(auth, "/api/feature-flags"))
    const list = Array.isArray(flags?.model_tier_catalog) ? flags.model_tier_catalog : []
    const tiers = list
      .filter((t) => t?.id && t.enabled !== false)
      .map((t) => ({
        id: String(t.id),
        label: String(t.label ?? t.id),
        model: String(t.model_name ?? ""),
        multiplier: typeof t.credit_multiplier === "number" ? t.credit_multiplier : 1,
        description: String(t.description ?? ""),
      }))
    if (!tiers.length) return { tiers: TIERS, defaultTier: DEFAULT_TIER }
    const wanted = String(flags.default_model_tier ?? "")
    return { tiers, defaultTier: tiers.some((t) => t.id === wanted) ? wanted : tiers[0].id }
  } catch {
    return { tiers: TIERS, defaultTier: DEFAULT_TIER }
  }
}

// modelOf is a tier as a provider model
function modelOf(provider, tier) {
  return {
    id: tier.id,
    providerID: provider.id,
    name: tier.model ? `${tier.label} (${tier.model})` : tier.label,
    api: { id: tier.id, url: API_BASE, npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 200000, output: 32000 },
    capabilities: {
      temperature: false,
      reasoning: false,
      attachment: false,
      toolcall: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
  }
}

function configModels() {
  return Object.fromEntries(
    TIERS.map((t) => [
      t.id,
      {
        name: t.model ? `${t.label} (${t.model})` : t.label,
        limit: { context: 200000, output: 32000 },
        tool_call: false,
        attachment: false,
        modalities: { input: ["text"], output: ["text"] },
      },
    ]),
  )
}

// ---- the request's text -------------------------------------------------

// promptOf is the request's messages as one message: SureThing's endpoint
// takes text, and the platform keeps the conversation, so the whole history
// is replayed into it. The system prompts go first as a preamble; user and
// assistant turns follow as a transcript, and a turn that carries tool
// traffic says so inline.
function promptOf(messages) {
  const systems = []
  const turns = []
  for (const m of messages ?? []) {
    const text = textOf(m?.content)
    if (!text) continue
    if (m.role === "system" || m.role === "developer") systems.push(text)
    else if (m.role === "assistant") turns.push(`Assistant: ${text}`)
    else if (m.role === "tool") turns.push(`Tool result: ${text}`)
    else turns.push(`User: ${text}`)
  }
  if (!turns.length) return systems.join("\n\n")
  if (!systems.length) return turns.join("\n\n")
  return `${systems.join("\n\n")}\n\n---\n\n${turns.join("\n\n")}`
}

function textOf(content) {
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (typeof part === "string") return part
      if (part?.type === "text" || part?.type === "input_text") return part.text ?? ""
      if (part?.type === "tool-call") return `[called ${part.toolName ?? "a tool"} ${JSON.stringify(part.args ?? part.input ?? {})}]`
      if (part?.type === "tool-result") return `[tool result ${typeof part.output === "string" ? part.output : JSON.stringify(part.output ?? "")}]`
      return ""
    })
    .filter(Boolean)
    .join("\n")
    .trim()
}

// answerOf is the reply's text, without the render protocol's wrappers
function answerOf(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : []
  const text = parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("")
  return text
    .replace(/<\/?bubble>/g, "")
    .replace(/<\/?[a-z-]+-card>/g, "")
    .trim()
}

// ---- conversations ------------------------------------------------------

// turnOf splits a request into the conversation it belongs to and the turn
// that is new.
//
// A conversation is named by what it started with — the system preamble and
// the first thing the person asked — so the same exchange keeps its name
// across turns, while the turn is everything after the last answer the
// client already has. Turn 2 therefore sends "User: …" alone into the
// conversation turn 1 opened, which is what the platform's own memory
// expects, and a conversation is opened once rather than per turn.
function turnOf(messages) {
  const list = Array.isArray(messages) ? messages : []
  let start = 0
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.role === "assistant" || list[i]?.role === "tool") {
      start = i + 1
      break
    }
  }
  const systems = list.filter((m) => m.role === "system" || m.role === "developer")
  const firstUser = list.find((m) => m.role === "user")
  const opening = [promptOf(systems), promptOf(firstUser ? [firstUser] : [])].join("\n\n")
  return { opening, turn: list.slice(start), full: list }
}

// conversationFor is the conversation this exchange already has, opened if it
// has none yet. `opening` names it; a conversation is created once per
// exchange, not once per turn.
async function conversationFor(auth, account, opening, signal) {
  const key = historyKey(account, opening)
  const state = readState()
  const kept = state.conversations[key]
  if (kept?.id && now() - (kept.at ?? 0) < CONVERSATION_TTL_MS) return { id: kept.id, key, kept }

  const project = await readJSON(
    await call(auth, "/api/projects", { method: "POST", body: { name: "magpie", icon: "Rocket" }, signal }),
  )
  const id = project?.conversation_id
  if (!id) throw new Error(`${SITE.name} opened no conversation for the project`)

  // keep the map small: drop the oldest beyond 40
  const entries = Object.entries(state.conversations).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, 39)
  const record = { id, at: now(), lastTurn: "", lastAnswer: "" }
  patchState({ conversations: { ...Object.fromEntries(entries), [key]: record } })
  return { id, key, kept: null }
}

// remember writes what a conversation last answered, so a retry of the same
// turn is answered from here: sending it again would put the same words in
// the conversation twice, which the reviewer saw happen.
function remember(key, turn, answer) {
  const state = readState()
  const kept = state.conversations[key]
  if (!kept) return
  patchState({ conversations: { ...state.conversations, [key]: { ...kept, at: now(), lastTurn: turn, lastAnswer: answer } } })
}

// ---- the chat itself ----------------------------------------------------

async function chat(auth, body, signal) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const { opening, turn, full } = turnOf(messages)
  const whole = promptOf(full)
  // an image with no words is nothing this endpoint can answer, and saying
  // so beats answering with an empty message
  if (hasImage(messages) && !whole) {
    return failure(`${SITE.name} takes text only: this request is images without words, which it cannot read`, 400, "images_unsupported")
  }
  if (!whole) return failure("the request has no messages")

  const { tiers, defaultTier } = await catalog(auth)
  const wanted = String(body?.model ?? "").trim()
  const tier = tiers.some((t) => t.id === wanted) ? wanted : defaultTier

  const account = auth.userId || auth.email || "account"
  const { id: conversationId, key, kept } = await conversationFor(auth, account, opening, signal)

  const turnText = promptOf(turn) || promptOf(full)
  // a conversation that already holds this exact turn answered it before
  if (kept?.lastTurn && kept.lastTurn === turnText && kept.lastAnswer) {
    return { text: kept.lastAnswer, model: tier, conversationId }
  }
  // a conversation that already holds the earlier turns gets only the new
  // one; a fresh one is given the whole history, since it holds nothing
  const message = kept ? turnText : promptOf(full)

  const accepted = await readJSON(
    await call(auth, "/api/assistant/stream-v2", {
      method: "POST",
      signal,
      body: {
        message,
        conversation_id: conversationId,
        client_message_id: `magpie-${randomUUID()}`,
        model_tier: tier,
        client_state: { client_platform: "desktop" },
      },
    }),
  )
  const messageId = accepted?.assistant_message_id
  if (!messageId) throw new Error(`${SITE.name} accepted the message but named no answer`)

  const text = await waitForAnswer(auth, messageId, signal)
  remember(key, turnText, text)
  return { text, model: tier, conversationId }
}

// hasImage is whether any message carries an image part, which SureThing's
// endpoint has no field for
function hasImage(messages) {
  return (messages ?? []).some((m) =>
    Array.isArray(m?.content) && m.content.some((p) => p?.type === "image_url" || p?.type === "input_image" || p?.type === "image"),
  )
}

// waitForAnswer reads the answer back until the turn ends. The platform
// writes the reply whole when it does, so this is a wait, not a stream.
async function waitForAnswer(auth, messageId, signal) {
  const deadline = now() + POLL_GIVE_UP_MS
  let missed = 0
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError")
    if (now() > deadline) throw new Error(`${SITE.name} didn't finish the answer in ${Math.round(POLL_GIVE_UP_MS / 60000)} minutes`)
    await sleep(POLL_MS, signal)
    let state
    try {
      state = await readJSON(await call(auth, `/api/assistant/messages/${encodeURIComponent(messageId)}/stream-state`, { signal }))
      missed = 0
    } catch (e) {
      if (signal?.aborted) throw e
      if (++missed >= 8) throw e
      continue
    }
    if (state?.streamStatus === "finished") return answerOf(state.message)
    if (state?.streamStatus === "failed" || state?.streamStatus === "aborted") {
      throw new Error(`${SITE.name} ended the turn as ${state.streamStatus}`)
    }
  }
}

// ---- the answer as an OpenAI response ----------------------------------

function pieces(text) {
  const out = []
  for (let i = 0; i < text.length; i += 48) out.push(text.slice(i, i + 48))
  return out.length ? out : [""]
}

function streamResponse({ text, model, includeUsage }) {
  const id = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(now() / 1000)
  const encoder = new TextEncoder()
  const base = { id, object: "chat.completion.chunk", created, model }
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (payload) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })
        for (const piece of pieces(text)) send({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
        if (includeUsage) {
          send({ ...base, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" } },
  )
}

function jsonResponse({ text, model }) {
  return json({
    id: `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    object: "chat.completion",
    created: Math.floor(now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  })
}

// ---- the plugin ---------------------------------------------------------

export const SureThingAuthPlugin = async () => {
  return {
    config: async (config) => {
      config.provider ??= {}
      config.provider[SITE.id] ??= {}
      const p = config.provider[SITE.id]
      p.name ??= SITE.name
      p.npm ??= NPM
      p.api ??= API_BASE
      p.models = { ...configModels(), ...(p.models ?? {}) }
    },

    // the account's own tier list, which is where magpie's host reads a
    // provider's models from (host.js's provider.models branch, and
    // scripts/opencode2.mjs): a tier SureThing adds later shows up without
    // a release of this package
    provider: {
      id: SITE.id,
      async models(provider, { auth } = {}) {
        const credential = await credentialOf(auth)
        if (!credential) return provider.models
        const { tiers } = await catalog(credential)
        return Object.fromEntries(tiers.map((t) => [t.id, modelOf(provider, t)]))
      },
    },

    auth: {
      provider: SITE.id,
      methods: [
        {
          // first, because it is the one that works without pasting
          // anything and keeps working as the client rotates its session
          type: "oauth",
          label: `${SITE.name} desktop client's sign-in`,
          authorize: () => desktopSignIn(),
        },
        {
          type: "oauth",
          label: `${SITE.name} session cookie`,
          authorize: () => sessionSignIn(),
        },
      ],

      async usage(getAuth) {
        const credential = await credentialOf(await getAuth())
        if (!credential) return { error: "not signed in", signIn: "kept" }
        try {
          // a refused session is recovered from the desktop client when it
          // is this account's, so a rotated cookie doesn't read as signed out
          const status = await withFreshCookie(credential, async (c) => readJSON(await call(c, "/api/billing/status")))
          const c = status?.credits ?? {}
          const round = (n) => Math.round(n * 100) / 100
          const granted = round(Number(c.daily_monthly_granted ?? 0))
          const left = round(Number(c.daily_balance ?? 0))
          const total = round(Number(c.total_balance ?? 0))
          const windows = []
          if (granted > 0) {
            const used = round(Math.max(0, granted - left))
            windows.push({
              name: "Daily credits",
              used: (100 * used) / granted,
              display: `${used} / ${granted}`,
              amount: used,
              limit: granted,
              unit: "credits",
            })
          }
          windows.push({ name: "Balance", balance: total, display: `${total} credits`, unit: "credits" })
          return { plan: status?.plan_id ?? "free", windows, signIn: "kept" }
        } catch (e) {
          return { error: e?.message ?? "the balance couldn't be read", signIn: e?.status === 401 ? "expired" : "kept" }
        }
      },

      async loader(getAuth) {
        // a cookie alone is a sign-in too, and magpie's record may be empty
        // of one (see credentialOf)
        if (!(await credentialOf(await getAuth()))) return {}
        return {
          baseURL: "",
          apiKey: "surething",
          async fetch(input, init = {}) {
            const auth = await credentialOf(await getAuth())
            if (!auth) return failure("not signed in to SureThing", 401, "unauthorized")

            const req = input instanceof Request ? input : null
            const url = new URL(req ? req.url : String(input))
            const signal = init?.signal ?? req?.signal ?? undefined

            if (url.pathname.endsWith("/models")) {
              const { tiers } = await catalog(auth)
              return json({
                object: "list",
                data: tiers.map((t) => ({ id: t.id, object: "model", owned_by: SITE.id, name: t.label })),
              })
            }
            if (!url.pathname.endsWith("/chat/completions")) {
              return failure(`unhandled path ${url.pathname}`, 404, "not_found")
            }

            let body = init?.body
            if (body === undefined && req) body = await req.clone().text()
            let parsed
            try {
              parsed = typeof body === "string" ? JSON.parse(body) : body
            } catch {
              return failure("the request body isn't JSON")
            }

            try {
              // a session SureThing ended (rotated, or signed out
              // elsewhere) is recovered from the desktop client once, when
              // it is this account's, before the person is told to sign in
              const answer = await withFreshCookie(auth, (c) => chat(c, parsed, signal))
              return parsed?.stream
                ? streamResponse({ ...answer, includeUsage: !!parsed?.stream_options?.include_usage })
                : jsonResponse(answer)
            } catch (e) {
              if (signal?.aborted) throw e
              const status = e?.status === 401 ? 401 : 502
              // the chat API reads cookies only: a CLI token gets this far
              // and is turned away here, so say which sign-in to use
              const message =
                status === 401 && /API tokens/i.test(e?.message ?? "")
                  ? `${e.message} — the chat API reads only a session cookie; sign in with "${SITE.name} session cookie" instead of a CLI token`
                  : (e?.message ?? String(e))
              return failure(message, status, status === 401 ? "unauthorized" : "upstream_error")
            }
          },
        }
      },
    },
  }
}

export default SureThingAuthPlugin

// for tests
export const _internal = { promptOf, answerOf, textOf, pieces, historyKey, cookieOf, credentialOf, turnOf, hasImage, readDesktopCookies, readLiveCookies, readStoredCookies, isSureThing, onSite, statePath, SITE, TIERS, SESSION_COOKIE, SESSION_DATA_COOKIE }
