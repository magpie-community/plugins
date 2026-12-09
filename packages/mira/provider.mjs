// Mira → Magpie provider plugin.
//
// Mira (MIRASIM) is an Electron app that rents upstream models (Claude, GPT,
// Kimi, DeepSeek) behind one account. Its relay speaks the Anthropic Messages
// protocol at https://relay.mirasim.ai/v1/messages for every model it serves,
// so this provider asks them all through @ai-sdk/anthropic.
//
// Each Mira install keeps its own account: an `mrs1:` sealed token in
// <home>/setting.json plus the DPAPI-wrapped master key in <home>/secret.key.
// One account is imported per data directory, and every import becomes a
// separate Magpie account (`mira`, `mira#xxxxxx`) with its own token and its
// own refresh, so several Mira logins can be served side by side.
//
// Import a directory (`~/mira-client/h1`), a creds JSON, or a bare
// access token. Nothing here needs the Mira app to be running once the
// account is imported.

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, readdirSync } from "node:fs"
import { createDecipheriv, createHash, generateKeyPairSync } from "node:crypto"
import { execFileSync, spawn } from "node:child_process"
import http from "node:http"
import { Readable } from "node:stream"
import { homedir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { deviceFromHome, deviceFromPem, sealHeaders, signHeaders } from "./crypto.mjs"
import { configure as configureEgress, readAll, send as egressSend } from "./egress.mjs"

const PROVIDER = "mira"
// MIRA_RELAY points the provider at a local echo server while testing what
// actually leaves this process.
const RELAY = (process.env.MIRA_RELAY || "https://relay.mirasim.ai").replace(/\/+$/, "")
const AUTH_BASE = "https://auth.mirasim.ai"
const ANTHROPIC = "@ai-sdk/anthropic"

configureEgress({ relay: RELAY })

const HOME = process.env.MIRASIM_HOME || join(homedir(), ".mirasim")
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const SETTING = process.env.MIRASIM_CONFIG || join(HOME, "setting.json")
const CREDS = process.env.MIRA_CREDS || join(HOME, "mira-creds.json")
const ACCOUNT_DIR = process.env.MIRA_ACCOUNTS || join(homedir(), ".mirasim", "mira-accounts")
const DEVICE_DIR = process.env.MIRA_DEVICES || join(homedir(), ".mirasim", "devices")
// Written by hand from a live claude/codex child process, if you want the bridge path.
// Mira's /g/ bridge only exists while an agent session is running, so this is
// read fresh on every request instead of being cached.
const ENDPOINT = process.env.MIRA_ENDPOINT || join(homedir(), ".mirasim", "mira-endpoint.json")

// Request tracing is opt-in: while <home>/mira-debug.on exists, every proxied
// call appends one line to <home>/mira-requests.log. It records the shape of
// the request (model, limits, tool count, body size) and what came back, never
// message text or credentials. A file switch rather than an env var, because
// the plugin host inherits Magpie's environment and cannot be changed from here.
const DEBUG_FLAG = join(HOME, "mira-debug.on")
const DEBUG_LOG = join(HOME, "mira-requests.log")

function traceRequest(entry) {
  try {
    if (!existsSync(DEBUG_FLAG)) return
    appendFileSync(DEBUG_LOG, `${JSON.stringify(entry)}\n`, "utf8")
  } catch {}
}

// shapeOf describes a Messages request without echoing its content.
function shapeOf(text) {
  try {
    const j = JSON.parse(text)
    return {
      model: j.model,
      max_tokens: j.max_tokens,
      stream: j.stream === true,
      thinking: j.thinking ?? null,
      effort: j.effort ?? j.reasoning_effort ?? null,
      tools: Array.isArray(j.tools) ? j.tools.length : 0,
      tool_choice: j.tool_choice ?? null,
      messages: Array.isArray(j.messages) ? j.messages.length : 0,
      system: typeof j.system === "string" ? j.system.length : Array.isArray(j.system) ? j.system.length : 0,
      temperature: j.temperature ?? null,
      metadata: j.metadata ? Object.keys(j.metadata) : null,
    }
  } catch {
    return { unparsed: text.slice(0, 120) }
  }
}

// Last resort only. This is the relay's served list as of 2026-12-09; the real
// menu comes from /v1/models and /v1/model-roster, cached on disk.
const FALLBACK_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-astra",
  "gpt-6-luna",
  "deepseek-flash",
  "deepseek-v4.1-flash-1017",
  "kimi-k3.1-pro",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-4-argon",
  "gemini-4-hydrogen",
  "glm-5.4",
  "glm-5.3-flash",
  "grok-4.7",
  "minimax-m4",
  "mimo-v2.6-pro",
  "mimo-v2.6-flash",
]

// ---- credentials ---------------------------------------------------------

const inflight = new Map()

function unseal(key, value) {
  if (typeof value !== "string" || !value.startsWith("mrs1:")) return null
  const raw = Buffer.from(value.slice(5), "base64")
  if (raw.length <= 28) return null
  try {
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")
  } catch {
    return null
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""))
  } catch {
    return null
  }
}

function endpoint() {
  try {
    const e = JSON.parse(readFileSync(ENDPOINT, "utf8").replace(/^\uFEFF/, ""))
    if (!e?.baseURL || !/\/g\/[^/]+\/u\//.test(e.baseURL)) return null
    return { ...e, baseURL: e.baseURL.replace(/\/+$/, "") }
  } catch {
    return null
  }
}

// browserLogin runs tools/login.py: it opens https://mira.pro/signin in a
// Camoufox window, waits for the page to hold a session, and writes the token
// JSON (~/.mirasim/logins/<userId>.json). The result is that JSON's summary,
// so the caller can import it like any other exported token file.
function browserLogin(email, signal) {
  const python = process.env.MIRA_PYTHON || (process.platform === "win32" ? "python" : "python3")
  const script = join(PLUGIN_DIR, "tools", "login.py")
  if (!existsSync(script)) return Promise.resolve({ ok: false, error: `the sign-in script is missing: ${script}` })
  return new Promise((resolve) => {
    const args = [script]
    if (email) args.push("--email", email)
    // A shorter window is handy while testing the flow end to end.
    if (process.env.MIRA_LOGIN_TIMEOUT) args.push("--timeout", String(Number(process.env.MIRA_LOGIN_TIMEOUT) || 900))
    if (process.env.MIRA_LOGIN_HEADLESS === "1") args.push("--headless", "1")
    let out = ""
    let err = ""
    let done = false
    const finish = (r) => {
      if (done) return
      done = true
      signal?.removeEventListener?.("abort", onAbort)
      resolve(r)
    }
    let child
    try {
      child = spawn(python, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: false })
    } catch (e) {
      return finish({ ok: false, error: `could not start ${python}: ${e?.message ?? e}` })
    }
    const onAbort = () => {
      try {
        child.kill()
      } catch {}
      finish({ ok: false, error: "the sign-in was cancelled" })
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    child.stdout.on("data", (c) => {
      out = (out + c.toString("utf8")).slice(-40000)
    })
    child.stderr.on("data", (c) => {
      err = (err + c.toString("utf8")).slice(-4000)
    })
    child.on("error", (e) => finish({ ok: false, error: `could not start ${python}: ${e?.message ?? e}` }))
    child.on("close", () => {
      const line = out
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.startsWith("RESULT "))
      if (!line) {
        const why = err.trim().split(/\r?\n/).slice(-2).join(" ")
        return finish({ ok: false, error: why || "the sign-in printed no result" })
      }
      try {
        finish(JSON.parse(line.slice(7)))
      } catch (e) {
        finish({ ok: false, error: `unreadable sign-in result: ${e?.message ?? e}` })
      }
    })
  })
}

// ---- account store -------------------------------------------------------

function accountIdOf(c) {
  const named = c?.userId || c?.accountId || c?.name
  if (named) return String(named)
  return createHash("sha256").update(String(c?.access ?? "")).digest("hex").slice(0, 12)
}

function accountPath(id) {
  return join(ACCOUNT_DIR, `${id}.json`)
}

function loadAccount(id) {
  if (!id) return null
  const c = readJson(accountPath(id))
  return c?.access ? c : null
}

function saveAccount(c) {
  const id = accountIdOf(c)
  mkdirSync(ACCOUNT_DIR, { recursive: true })
  const kept = { ...c, accountId: id, savedAt: new Date().toISOString() }
  writeFileSync(accountPath(id), JSON.stringify(kept, null, 2), "utf8")
  return kept
}

// listAccounts is every imported account, read from the store. It used to
// answer file names, which made a token lookup compare against `undefined`
// and a "newest account" pick return a string instead of an account.
function listAccounts() {
  let names
  try {
    names = readdirSync(ACCOUNT_DIR).filter((n) => n.endsWith(".json"))
  } catch {
    return []
  }
  const out = []
  for (const n of names) {
    const c = loadAccount(n.replace(/\.json$/, ""))
    if (c) out.push(c)
  }
  return out
}

// dpapiHex unwraps the ConvertFrom-SecureString blob Mira leaves in
// <home>/secret.key. Only the user who wrote it can read it back, which is
// the point: the plugin runs as that user.
function dpapiHex(keyFile) {
  const lit = keyFile.replace(/'/g, "''")
  // Mira writes the DPAPI blob as hex text, wrapped across lines, so it is
  // unwrapped directly rather than through ConvertTo-SecureString (which
  // wants base64).
  const cmd =
    `Add-Type -AssemblyName System.Security; ` +
    `$raw = Get-Content -LiteralPath '${lit}' -Raw; ` +
    `$hex = ($raw -replace '\\s',''); ` +
    `$bytes = [byte[]]::new($hex.Length/2); ` +
    `for ($i=0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($hex.Substring($i*2,2),16) }; ` +
    `$plain = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    `[Text.Encoding]::UTF8.GetString($plain)`
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  })
  // The plaintext comes back UTF-16LE on some installs and UTF-8 on others,
  // so the NUL padding is stripped before the hex is read.
  return out.replace(/\0/g, "").trim()
}

// unsealHome reads one Mira data directory: setting.json plus secret.key.
function unsealHome(home) {
  const cfg = readJson(join(home, "setting.json"))
  if (!cfg) throw new Error(`no setting.json under ${home}`)
  const keyFile = join(home, "secret.key")
  const hex = existsSync(keyFile) ? dpapiHex(keyFile) : (process.env.MIRASIM_APP_SECRET_KEY || "").trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error(`${home} has no readable master key (secret.key missing or not this user's)`)
  }
  const key = Buffer.from(hex, "hex")
  const access = unseal(key, cfg.auth?.token)
  if (!access) throw new Error(`${home}/setting.json has no sealed token`)
  return {
    userId: cfg.auth?.userId ?? null,
    name: cfg.auth?.name ?? null,
    access,
    refresh: unseal(key, cfg.auth?.refreshToken),
    exp: Number(cfg.auth?.exp) || 0,
    source: home,
  }
}

function normalizeCreds(c, source) {
  if (!c || typeof c !== "object") return null
  const pick = (...names) => {
    for (const n of names) {
      const v = c[n]
      if (typeof v === "string" && v) return v
    }
    return null
  }
  const access = pick("access", "access_token", "accessToken", "token")
  if (!access) return null
  const expRaw = c.exp ?? c.expires_at ?? c.expiresAt
  return {
    userId: pick("userId", "user_id", "accountId") ?? c.user?.id ?? null,
    name: pick("name", "email", "label"),
    access,
    refresh: pick("refresh", "refresh_token", "refreshToken"),
    exp: Number(expRaw) || 0,
    plan: pick("plan"),
    source: source || c.source || "import",
  }
}

// expandJson turns one parsed JSON value into every account it carries, so a
// creds file, an array of them, an {accounts:[…]} wrapper and Mira's own
// device-accounts.json all import without hand-editing.
function expandJson(value, origin) {
  const out = []
  if (!value || typeof value !== "object") return out
  if (Array.isArray(value)) {
    for (const item of value) out.push(...expandJson(item, origin))
    return out
  }
  const single = normalizeCreds(value, origin)
  if (single) return [single]
  for (const key of ["accounts", "creds", "credentials", "list", "items", "tokens"]) {
    if (Array.isArray(value[key])) {
      for (const item of value[key]) out.push(...expandJson(item, origin))
      return out
    }
  }
  // device-accounts.json: {"v":1,"devices":{"<deviceId>":{"<userId>":<ts>}}}
  // carries no token, only which userIds this device signed in, so resolve each
  // one against the data directories that are actually on disk.
  if (value.devices && typeof value.devices === "object") {
    const ids = new Set()
    for (const perDevice of Object.values(value.devices)) {
      if (perDevice && typeof perDevice === "object") {
        for (const userId of Object.keys(perDevice)) ids.add(userId)
      }
    }
    const homes = discover()
    let seen = 0
    for (const userId of ids) {
      const home = homes.find((h) => readJson(join(h, "setting.json"))?.auth?.userId === userId)
      if (!home) continue
      seen += 1
      try {
        const c = normalizeCreds(unsealHome(home), home)
        if (c) out.push(c)
      } catch {}
    }
    if (ids.size && !out.length) {
      throw new Error(
        `this file lists ${ids.size} account id(s) but carries no token; ` +
          `none of their Mira data directories (setting.json + secret.key) are readable here` +
          (seen ? ` — found ${seen} but the master key would not open` : ""),
      )
    }
    return out
  }
  return out
}

// importMany takes whatever the user handed over and returns every account it
// can find in it: a directory, a JSON file, a JSON blob, or the token itself.
function importMany(text) {
  const s = String(text ?? "").trim()
  if (!s) return []
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      const list = expandJson(JSON.parse(s), "json")
      if (list.length) return list
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e
    }
  }
  try {
    if (existsSync(s)) {
      if (statSync(s).isDirectory()) {
        // A data directory itself, or a parent such as ~/mira-client
        // that holds h1, h2, … — take every profile that unseals.
        if (existsSync(join(s, "setting.json"))) {
          const c = normalizeCreds(unsealHome(s), s)
          return c ? [c] : []
        }
        const out = []
        let names = []
        try {
          names = readdirSync(s)
        } catch {
          return out
        }
        for (const n of names) {
          const p = join(s, n)
          try {
            if (!statSync(p).isDirectory() || !existsSync(join(p, "setting.json"))) continue
            const one = normalizeCreds(unsealHome(p), p)
            if (one) out.push(one)
          } catch {}
        }
        return out
      }
      const raw = readFileSync(s, "utf8").replace(/^\uFEFF/, "")
      try {
        const list = expandJson(JSON.parse(raw), s)
        if (list.length) return list
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e
      }
      const c = normalizeCreds(readJson(s), s)
      if (c) return [c]
      return []
    }
  } catch (e) {
    throw e
  }
  if (s.length >= 40 && !/\s/.test(s)) {
    const c = normalizeCreds({ access: s }, "token")
    return c ? [c] : []
  }
  return []
}

function importOne(text) {
  return importMany(text)[0] ?? null
}

// candidateHomes are where Mira keeps a login: the one it was told to use,
// the default, and the folders an install or a second profile lands in.
function candidateHomes() {
  const out = []
  const push = (p) => {
    if (p && !out.includes(p)) out.push(p)
  }
  push(process.env.MIRASIM_HOME)
  push(join(homedir(), ".mirasim"))
  push(join(homedir(), "mira-client"))
  // MIRA_DATA_ROOT names a folder holding h1, h2, … somewhere else (an
  // external drive, a second install).
  push(process.env.MIRA_DATA_ROOT)
  if (process.env.LOCALAPPDATA) push(join(process.env.LOCALAPPDATA, "Programs", "Mira"))
  if (process.env.APPDATA) push(join(process.env.APPDATA, "Mira"))
  return out
}

// discover lists every Mira data directory that holds a setting.json: the
// roots themselves and their immediate children, so `h1`, `h2`, … are all
// found beside the default.
function discover() {
  const found = []
  for (const root of candidateHomes()) {
    if (!existsSync(root)) continue
    if (existsSync(join(root, "setting.json"))) {
      found.push(root)
      continue
    }
    let names = []
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const n of names) {
      const p = join(root, n)
      try {
        if (statSync(p).isDirectory() && existsSync(join(p, "setting.json"))) found.push(p)
      } catch {}
    }
  }
  return found
}

// pending lists the discovered directories whose account is not imported yet.
function pending() {
  return discover().filter((home) => {
    const cfg = readJson(join(home, "setting.json"))
    const id = cfg?.auth?.userId
    return id ? !loadAccount(id) : true
  })
}

// fromFile keeps the single-account files working: creds.json written by
// a creds JSON, or setting.json plus MIRASIM_APP_SECRET_KEY.
function fromFile() {
  for (const path of [CREDS, join(HOME, "creds.json")]) {
    const c = readJson(path)
    if (c?.access) return normalizeCreds(c, path)
  }
  return null
}

function fromEnv() {
  const access = (process.env.MIRA_ACCESS_TOKEN || "").trim()
  if (!access) return null
  return normalizeCreds({
    access,
    refresh: (process.env.MIRA_REFRESH_TOKEN || "").trim() || null,
    exp: Number(process.env.MIRA_EXP) || 0,
  }, "env")
}

function fromSetting() {
  const keyHex = (process.env.MIRASIM_APP_SECRET_KEY || "").trim()
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) return null
  const cfg = readJson(SETTING)
  if (!cfg) return null
  const key = Buffer.from(keyHex, "hex")
  const access = unseal(key, cfg.auth?.token)
  if (!access) return null
  return normalizeCreds({
    userId: cfg.auth?.userId ?? null,
    name: cfg.auth?.name ?? null,
    access,
    refresh: unseal(key, cfg.auth?.refreshToken),
    exp: Number(cfg.auth?.exp) || 0,
  }, SETTING)
}

// credentialsFor is the account a request runs as: the imported one the
// scope names, else whatever single-account source exists.
function credentialsFor(auth) {
  // The host stores `metadata.userId` for every account it signs in, but not
  // `accountId`; without the userId branch the lookup misses the imported
  // account and falls through to a stale single-account file.
  const id = auth?.accountId || auth?.metadata?.accountId || auth?.metadata?.userId
  const stored = loadAccount(id)
  if (stored) return stored
  // Once accounts have been imported, never resolve through the legacy
  // single-account files: they belong to whichever profile wrote them and
  // would silently authenticate as the wrong user.
  if (listAccounts().length) return null
  return fromFile() || fromEnv() || fromSetting()
}

// The relay's access tokens live one hour and every refresh rotates the
// refresh token, so renew well before the hour is out. A token that expires
// between two requests — or between a host restart and the next request — is
// what made Magpie read the account as signed out.
const REFRESH_LEAD_MS = 20 * 60_000

function fresh(c) {
  return !c?.exp || c.exp * 1000 - Date.now() > REFRESH_LEAD_MS
}

// sourceCreds reads the token file an account was imported from. It keeps the
// login's own pair, which still works after a rotation the store missed.
function sourceCreds(account) {
  const src = account?.source
  if (!src || !/\.json$/i.test(src)) return null
  const j = readJson(src)
  const access = j?.access_token || j?.access || j?.token
  const refresh = j?.refresh_token || j?.refresh
  if (!access && !refresh) return null
  return {
    ...(access ? { access } : {}),
    ...(refresh ? { refresh } : {}),
    ...(j?.user_id || j?.userId ? { userId: j.user_id ?? j.userId } : {}),
    exp: 0,
  }
}

async function refreshOnce(c) {
  const body = JSON.stringify({ refresh_token: c.refresh })
  const res = await egressSend(`${AUTH_BASE}/auth/refresh`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": wireProfile().userAgent,
    },
    body: Buffer.from(body, "utf8"),
    accountId: accountIdOf(c),
  })
  const text = await readAll(res.body)
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`mira: token refresh failed (${res.status})`)
  }
  let parsed = {}
  try {
    parsed = JSON.parse(text)
  } catch {}
  const access = parsed.token ?? parsed.access_token ?? parsed.accessToken ?? parsed.key
  if (typeof access !== "string" || !access) {
    throw new Error("mira: token refresh returned no access token")
  }
  return saveAccount({
    ...c,
    access,
    refresh: parsed.refresh_token ?? parsed.refreshToken ?? c.refresh,
    exp: Number(parsed.exp ?? parsed.expires_at ?? parsed.expiresAt) || Math.floor(Date.now() / 1000) + 3600,
    userId: parsed.userId ?? parsed.user_id ?? c.userId ?? null,
  })
}

async function refresh(c, force = false) {
  if (!c?.refresh) return c
  if (!force && fresh(c)) return c
  const id = accountIdOf(c)
  const running = inflight.get(id)
  if (running) return running

  // Magpie restarts plugin hosts freely, so two of them can renew at once and
  // the second call spends a refresh token the first one already rotated.
  // Whatever is on disk with a live access token wins over the stale pair.
  const disk = loadAccount(id)
  if (disk && disk.refresh && disk.refresh !== c.refresh && disk.access && fresh(disk)) return disk

  const p = (async () => {
    try {
      return await refreshOnce(c)
    } catch (e) {
      const fromSource = sourceCreds(c)
      if (fromSource?.refresh && fromSource.refresh !== c.refresh) {
        return await refreshOnce({ ...c, ...fromSource })
      }
      throw e
    }
  })().finally(() => {
    inflight.delete(id)
  })

  inflight.set(id, p)
  return p
}

// ---- relay device proof --------------------------------------------------

const devices = new Map()
const tickets = new Map()

// ---- wire profile --------------------------------------------------------
//
// What leaves this process is a whitelist, never a passthrough. Magpie hands
// over whatever its own client assembled — x-mira-account, sec-fetch-*, an
// accept-language, its user-agent — and every one of those is a header the
// Mira client never sends, i.e. a fingerprint that says "not the app". The
// profile below is the complete outbound set: `{slot}` is filled per request
// and a slot that resolves empty drops its header entirely.
//
// The values are data, not code. ~/.mirasim/mira-client-profile.json replaces
// any of them without touching this file, which is how a capture taken from
// the real client becomes the new baseline.
const PROFILE_FILE = join(HOME, "mira-client-profile.json")

const DEFAULT_PROFILE = {
  headers: [
    ["authorization", "Bearer {auth}"],
    ["content-type", "{contentType}"],
    ["accept", "{accept}"],
    ["accept-encoding", "{acceptEncoding}"],
    ["user-agent", "{userAgent}"],
    ["anthropic-version", "{anthropicVersion}"],
    ["anthropic-beta", "{anthropicBeta}"],
    ["x-mirasim-client", "{clientVersion}"],
  ],
  acceptEncoding: "gzip, deflate, br, zstd",
  // The relay answers Mira's own client and the Claude Code CLI; of those two,
  // this is the one a third-party relay user plausibly runs.
  userAgent: "claude-cli/2.0.1 (external, cli)",
}

function wireProfile() {
  const custom = readJson(PROFILE_FILE)
  if (!custom || !Array.isArray(custom.headers) || !custom.headers.length) return DEFAULT_PROFILE
  return { ...DEFAULT_PROFILE, ...custom }
}

// wireHeaders builds the ordered outbound set for one relay call and seals the
// proof headers into the single x-mirasim-enc blob the relay expects.
function wireHeaders(account, { method, path, body, auth, inbound = {}, seal = true }) {
  const profile = wireProfile()
  const device = deviceFor(account)
  const signed = device ? signHeaders(device, { method, path, body, credential: auth }) : {}
  const slots = {
    auth,
    contentType: inbound["content-type"] || (body.length ? "application/json" : ""),
    accept: inbound.accept || "application/json",
    acceptEncoding: profile.acceptEncoding,
    userAgent: profile.userAgent,
    anthropicVersion: inbound["anthropic-version"] || "2023-06-01",
    anthropicBeta: inbound["anthropic-beta"] || "",
    clientVersion: signed["x-mirasim-client"] || "",
  }
  const out = {}
  for (const [name, tpl] of profile.headers) {
    const value = String(tpl).replace(/\{(\w+)\}/g, (_, key) => slots[key] ?? "")
    if (value) out[name] = value
  }
  for (const [name, value] of Object.entries(signed)) if (!(name in out)) out[name] = value
  // The session endpoint reads the proof headers in the clear ("device session
  // must be signed" if they arrive sealed); everything else wants the blob.
  if (device && seal) sealHeaders(out, method, path)
  return out
}

// limitsFor asks the relay how much of the account's quota window is used.
// `/v1/limits` is the same endpoint the Mira client reads for its usage panel.
async function limitsFor(account) {
  const device = deviceFor(account)
  if (!device) return null
  const ticket = await ticketFor(device, account)
  const path = "/v1/limits"
  const headers = wireHeaders(account, { method: "GET", path, body: Buffer.alloc(0), auth: ticket })
  const res = await egressSend(`${RELAY}${path}`, {
    method: "GET",
    headers,
    accountId: accountIdOf(account),
  })
  if (res.status < 200 || res.status >= 300) {
    res.body.resume()
    return null
  }
  const text = await readAll(res.body)
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// homeFor maps an account back to the Mira data directory that holds its
// setting.json + secret.key. The stored `source` may be a creds json rather
// than a directory, so fall back to matching auth.userId across discovered homes.
function homeFor(account) {
  const uid = account?.userId || account?.accountId
  const src = account?.source
  const cands = []
  if (src) {
    cands.push(src, dirname(src))
    if (/setting\.json$/i.test(src)) cands.push(dirname(src))
  }
  for (const h of cands) {
    if (existsSync(join(h, "secret.key")) && existsSync(join(h, "setting.json"))) return h
  }
  if (!uid) return null
  for (const h of discover()) {
    if (!existsSync(join(h, "secret.key"))) continue
    try {
      if (readJson(join(h, "setting.json"))?.auth?.userId === uid) return h
    } catch {}
  }
  return null
}

// deviceFor rebuilds the Ed25519 device key from the account's Mira data dir.
// Accounts imported from a bare token file have no data dir, so they get a
// device identity of their own, kept under ~/.mirasim/devices/<userId>.pem —
// /v1/device/session accepts a fresh public key for any valid token.
function deviceFor(account) {
  const id = accountIdOf(account)
  if (devices.has(id)) return devices.get(id)
  const home = homeFor(account)
  if (home) {
    const keyFile = join(home, "secret.key")
    if (existsSync(keyFile) && existsSync(join(home, "setting.json"))) {
      try {
        const masterKey = Buffer.from(dpapiHex(keyFile), "hex")
        if (masterKey.length === 32) {
          const { device } = deviceFromHome(home, masterKey)
          devices.set(id, device)
          return device
        }
      } catch {}
    }
  }
  const file = join(DEVICE_DIR, `${id}.pem`)
  try {
    let pem
    if (existsSync(file)) pem = readFileSync(file, "utf8")
    else {
      mkdirSync(DEVICE_DIR, { recursive: true })
      const { privateKey } = generateKeyPairSync("ed25519")
      pem = privateKey.export({ type: "pkcs8", format: "pem" })
      writeFileSync(file, pem, { mode: 0o600 })
    }
    const device = deviceFromPem(pem)
    devices.set(id, device)
    return device
  } catch {
    return null
  }
}

// ticketFor mints the 15-minute device session the relay wants as credential.
async function ticketFor(device, account) {
  const id = accountIdOf(account)
  const now = Math.floor(Date.now() / 1000)
  const cached = tickets.get(id)
  if (cached && cached.exp - 60 > now) return cached.ticket

  const body = JSON.stringify({ publicKey: device.publicKeyB64, deviceId: device.deviceId })
  const headers = wireHeaders(account, {
    method: "POST",
    path: "/v1/device/session",
    body: Buffer.from(body),
    auth: account.access,
    inbound: { "content-type": "application/json", accept: "application/json" },
    seal: false,
  })
  const res = await egressSend(`${RELAY}/v1/device/session`, {
    method: "POST",
    headers,
    body: Buffer.from(body),
    accountId: id,
  })
  const text = await readAll(res.body)
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`mira: device session failed (${res.status}): ${text.slice(0, 200)}`)
  }
  const out = JSON.parse(text)
  if (!out?.ticket) throw new Error("mira: device session returned no ticket")
  tickets.set(id, { ticket: out.ticket, exp: Number(out.expiresAt) || now + 900 })
  return out.ticket
}

// normalizeBody rewrites the claude-* request shape the relay insists on:
// `system` must be a plain string, not an array of text blocks.
const CLAUDE_SYSTEM = "You are Claude Code, Anthropic's official CLI for Claude."
function normalizeBody(raw) {
  if (typeof raw !== "string") return raw
  let j
  try {
    j = JSON.parse(raw)
  } catch {
    return raw
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return raw
  if (!/^claude/i.test(String(j.model ?? ""))) return raw
  const s = j.system
  if (Array.isArray(s)) {
    j.system = s
      .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
      .filter(Boolean)
      .join("\n\n")
  }
  if (typeof j.system !== "string" || !j.system.trim()) j.system = CLAUDE_SYSTEM
  return JSON.stringify(j)
}

// ---- signing proxy -------------------------------------------------------
//
// The relay refuses anything that is not signed by the install's device key
// ("this request must be signed" / "this client version must upgrade to a
// signed session"). Magpie reaches a provider two ways: through the loader's
// fetch, and straight at the loader's baseURL — its model probe does the
// latter. A bare baseURL cannot sign, so the loader hands out a loopback URL
// instead: this proxy signs whatever arrives, whichever way it came, and
// forwards it to the relay. That is also why the probe stopped marking the
// account as signed out.

const HOP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "accept-encoding",
  "content-encoding",
  "x-mira-account",
])

let proxyPort = 0
let proxyStarting = null

// userIdFromToken reads the account out of a JWT-shaped credential. Mira's access
// tokens carry the tenant as `psn-usr_…`, which is the same id the account store
// is keyed by, so a caller that only holds a stale key still routes correctly.
function userIdFromToken(token) {
  const parts = String(token || "").split(".")
  if (parts.length !== 3) return null
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    for (const v of [claims.tenant, claims.sub, claims.userId, claims.sid]) {
      const hit = typeof v === "string" ? /usr_[0-9a-f]{8,}/i.exec(v) : null
      if (hit) return hit[0]
    }
    return null
  } catch {
    return null
  }
}

function accountFromToken(token) {
  if (!token) return null
  for (const a of listAccounts()) if (a.access === token || a.apiKey === token) return a
  const uid = userIdFromToken(token)
  if (!uid) return null
  for (const a of listAccounts()) if (a.userId === uid) return a
  return null
}

// pickAccount is the account a request with no recognisable credential runs
// as: the newest one whose access token has not aged out, so a dead import
// left beside a live one never answers for it.
function pickAccount() {
  const all = listAccounts()
  if (!all.length) return credentialsFor(undefined)
  const newest = [...all].sort((a, b) =>
    String(b.savedAt ?? "").localeCompare(String(a.savedAt ?? "")),
  )
  return newest.find((a) => fresh(a)) || newest[0]
}

// relayCall is the one place a signed request goes on the wire: it picks the
// credential (a device ticket, or the bare access token when the account has no
// device key), builds the profile-limited header set, and hands the bytes to
// the egress layer. Nothing Magpie's own HTTP client assembled survives this.
async function relayCall(account, method, path, inbound, body) {
  const text = body.length ? normalizeBody(body.toString("utf8")) : null
  const bytes = text ? Buffer.from(text, "utf8") : Buffer.alloc(0)
  const device = deviceFor(account)
  const auth = device ? await ticketFor(device, account) : account.access
  const headers = wireHeaders(account, { method, path, body: bytes, auth, inbound })
  return egressSend(`${RELAY}${path}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? null : bytes,
    accountId: accountIdOf(account),
  })
}

// relayFetch is relayCall wearing a Response, for the loader path Magpie calls
// with fetch() semantics.
async function relayFetch(account, method, path, inbound, body) {
  const res = await relayCall(account, method, path, inbound, body)
  return new Response(Readable.toWeb(res.body), { status: res.status, headers: res.headers })
}

function handleProxy(req, res) {
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", async () => {
    const started = Date.now()
    const body = Buffer.concat(chunks)
    const method = String(req.method ?? "POST").toUpperCase()
    const path = req.url || "/v1/messages"
    const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "")
    const named = req.headers["x-mira-account"]
    let account =
      accountFromToken(bearer) ||
      (typeof named === "string" ? loadAccount(named) : null) ||
      pickAccount()
    const trace = {
      t: new Date().toISOString(),
      account: account ? accountIdOf(account) : null,
      method,
      path,
      bytes: body.length,
      ...shapeOf(body.toString("utf8")),
    }

    const fail = (status, message) => {
      trace.status = status
      trace.error = String(message).slice(0, 300)
      trace.ms = Date.now() - started
      traceRequest(trace)
      if (res.headersSent) return res.end()
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message, type: "mira_proxy" } }))
    }

    if (!account) return fail(503, "mira: no account is imported")

    const send = async (c) => {
      const live = loadAccount(accountIdOf(c)) || c
      let usable = live
      try {
        usable = (await refresh(live)) || live
      } catch {}
      return relayCall(usable, method, path, req.headers, body)
    }

    let out
    try {
      out = await send(account)
    } catch (e) {
      return fail(502, String(e?.message ?? e))
    }

    // A 401 here is the relay turning the session away. Renew once before the
    // caller sees it: this is the difference between a token that aged out and
    // an account that really needs a new sign-in.
    if (out.status === 401 || out.status === 403) {
      out.body.resume()
      let renewed = null
      try {
        renewed = await refresh(loadAccount(accountIdOf(account)) || account, true)
      } catch {}
      if (renewed?.access && renewed.access !== account.access) {
        account = renewed
        try {
          out = await send(renewed)
        } catch {}
      }
    }

    const headers = {}
    for (const [k, v] of Object.entries(out.headers || {})) {
      if (HOP_HEADERS.has(k.toLowerCase()) || v === undefined) continue
      headers[k] = Array.isArray(v) ? v.join(", ") : String(v)
    }
    res.writeHead(out.status, headers)
    trace.status = out.status
    trace.ms = Date.now() - started
    if (!out.body) {
      trace.body = "none"
      traceRequest(trace)
      return res.end()
    }
    // While tracing, keep the head of the answer: an empty reply and a refusal
    // look identical from the outside, so record which frames actually arrived.
    let head = ""
    out.body.on("data", (c) => {
      if (head.length < 4000) head += c.toString("utf8")
    })
    out.body.on("end", () => {
      trace.ms = Date.now() - started
      if (head) {
        const text = /text_delta/.test(head)
        trace.answer = {
          frames: (head.match(/^data: /gm) || []).length,
          text,
          tool: /tool_use|input_json_delta/.test(head),
          thinking: /thinking_delta/.test(head),
          stop: /"stop_reason":"([a-z_]+)"/.exec(head)?.[1] ?? null,
          head: text || /"type":"error"/.test(head) ? null : head.slice(0, 300),
        }
      }
      traceRequest(trace)
    })
    out.body.on("error", () => res.destroy())
    out.body.pipe(res)
  })
}

function startProxy() {
  if (proxyPort) return Promise.resolve(proxyPort)
  if (proxyStarting) return proxyStarting
  proxyStarting = new Promise((resolve, reject) => {
    const server = http.createServer(handleProxy)
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      proxyPort = server.address().port
      try {
        writeFileSync(join(HOME, "mira-proxy.port"), String(proxyPort), "utf8")
      } catch {}
      resolve(proxyPort)
    })
  }).finally(() => {
    proxyStarting = null
  })
  return proxyStarting
}

// ---- models --------------------------------------------------------------

// The relay owns the truth and splits it across two endpoints: /v1/models is
// the served list the router advertises, /v1/model-roster carries the metadata
// Mira's own app renders (labels, context windows, output caps, prices, and
// which CLI agent an id belongs to). Both are fetched with a signed request,
// cached on disk, and re-read on a TTL. If the relay is unreachable the cache
// still renders, then the app's own roster cache, then FALLBACK_MODELS.
const CATALOG_CACHE = join(HOME, "mira-catalog.json")
const CATALOG_TTL_MS = 30 * 60_000
const CATALOG_RETRY_MS = 2 * 60_000

// The roster only groups claude/codex/dsh/kimi under an agent; everything else
// on the served list is router-side, so grouping comes from the id prefix.
const AGENT_PREFIX = [
  [/^claude[-.]/, "claude"],
  [/^gpt-|^o[134](?:-|$)/, "codex"],
  [/^deepseek/, "dsh"],
  [/^kimi/, "kimi"],
  [/^gemini/, "gemini"],
  [/^qwen/, "qwen"],
  [/^glm/, "zcode"],
  [/^grok/, "grok"],
]

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0)

function agentOf(id, grouped) {
  const known = grouped?.get(id)
  if (known) return known
  for (const [re, agent] of AGENT_PREFIX) if (re.test(id)) return agent
  return String(id).split(/[-./]/)[0] || "mira"
}

function indexRoster(roster) {
  const meta = roster?.models && typeof roster.models === "object" ? roster.models : {}
  const grouped = new Map()
  const agentMeta = new Map()
  for (const [agent, list] of Object.entries(roster?.agents ?? {})) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const id = typeof item === "string" ? item : item?.id
      if (typeof id !== "string" || !id || id === "__proto__") continue
      grouped.set(id, agent)
      if (item && typeof item === "object") agentMeta.set(id, item)
    }
  }
  const withdrawn = new Set(Array.isArray(roster?.withdrawn) ? roster.withdrawn : [])
  return { meta, grouped, agentMeta, withdrawn }
}

// Turn the two payloads into one ordered list. Served ids come first in the
// router's own order; ids the roster still lists for an agent are appended
// (claude-opus-5 is served but absent from /v1/models), and withdrawn or
// probe-rejected ids are dropped from both.
function catalogFrom(roster, served, unserved) {
  const { meta, grouped, agentMeta, withdrawn } = indexRoster(roster)
  const dead = new Set(Array.isArray(unserved) ? unserved : [])
  const out = []
  const seen = new Set()
  const add = (id) => {
    if (typeof id !== "string" || !id || id === "__proto__") return
    if (withdrawn.has(id) || dead.has(id) || seen.has(id)) return
    seen.add(id)
    out.push(id)
  }
  for (const id of Array.isArray(served) && served.length ? served : roster?.served ?? []) add(id)
  for (const id of grouped.keys()) add(id)

  const ids = out.length ? out : FALLBACK_MODELS
  return ids.map((id) => {
    const m = meta[id] ?? {}
    const a = agentMeta.get(id) ?? {}
    const context = num(m.contextWindow) || num(a.contextWindow)
    const output = num(m.maxOutput) || num(a.maxOutput)
    const pricing = m.pricing ?? a.pricing ?? null
    const label = String(m.label ?? a.label ?? "")
    const effort = m.effort ?? a.effort
    const modalities = m.inputModalities ?? a.inputModalities
    return {
      id,
      agent: agentOf(id, grouped),
      name: label && label.toLowerCase() !== id.toLowerCase() ? label : id,
      context: context || 200_000,
      output: output || 32_000,
      pricing,
      // The relay bills list price x 100 (1 credit = $0.01) x this factor.
      quotaFactor: num(m.quotaFactor ?? a.quotaFactor) || 1,
      reasoning: Array.isArray(effort) && effort.length > 0,
      image: Array.isArray(modalities) && modalities.includes("image"),
    }
  })
}

function readCatalog() {
  const c = readJson(CATALOG_CACHE)
  if (!c || typeof c !== "object") return null
  if (!c.roster && !Array.isArray(c.served)) return null
  return c
}

let catalogTriedAt = 0
let catalogInflight = null

async function relayJson(account, path) {
  const res = await relayCall(account, "GET", path, {}, Buffer.alloc(0))
  const text = await readAll(res.body)
  if (res.status !== 200) throw new Error(`mira: ${path} answered ${res.status}`)
  return JSON.parse(text)
}

// The roster keeps ids the router no longer serves (gpt-5.6-*, kimi-code/k3),
// so an id that /v1/models does not advertise has to prove itself once. A 404
// model_unavailable retires it; anything else leaves it alone.
async function modelServed(account, id) {
  const body = Buffer.from(
    JSON.stringify({ model: id, max_tokens: 1, messages: [{ role: "user", content: "." }] }),
  )
  try {
    const res = await Promise.race([
      relayCall(account, "POST", "/v1/messages", { "content-type": "application/json" }, body),
      new Promise((resolve) => setTimeout(() => resolve(null), 20_000)),
    ])
    if (!res) return null
    const text = await readAll(res.body)
    if (res.status === 404 && text.includes("model_unavailable")) return false
    return res.status === 200 ? true : null
  } catch {
    return null
  }
}

async function refreshCatalog(account) {
  const c = account || pickAccount()
  if (!c) return false
  const [roster, models] = await Promise.all([
    relayJson(c, "/v1/model-roster").catch(() => null),
    relayJson(c, "/v1/models").catch(() => null),
  ])
  const served = Array.isArray(models?.data)
    ? models.data.map((m) => m?.id).filter((id) => typeof id === "string")
    : null
  if (!roster && !served) return false

  // Only ids the router does not advertise get probed, and only a handful.
  const { grouped, withdrawn } = indexRoster(roster)
  const advertised = new Set(served ?? roster?.served ?? [])
  const extra = [...grouped.keys()].filter((id) => !advertised.has(id) && !withdrawn.has(id)).slice(0, 8)
  const unserved = []
  for (const id of extra) {
    if ((await modelServed(c, id)) === false) unserved.push(id)
  }

  const prev = readCatalog() ?? {}
  const at = Date.now()
  try {
    writeFileSync(
      CATALOG_CACHE,
      JSON.stringify(
        {
          roster: roster ?? prev.roster ?? null,
          served: served ?? prev.served ?? null,
          unserved,
          fetchedAt: at,
        },
        null,
        2,
      ),
      "utf8",
    )
  } catch {}
  catalogTriedAt = at
  return true
}

async function catalog() {
  const cached = readCatalog()
  const stale = !cached || Date.now() - num(cached.fetchedAt) > CATALOG_TTL_MS
  if (stale && Date.now() - catalogTriedAt > CATALOG_RETRY_MS) {
    catalogTriedAt = Date.now()
    catalogInflight = refreshCatalog()
      .catch(() => false)
      .finally(() => {
        catalogInflight = null
      })
    // The first run with nothing on disk has to wait; after that the cache
    // renders instantly and the refresh lands for the next call.
    if (!cached) await catalogInflight
  }
  const live = readCatalog() ?? cached
  const roster = live?.roster ?? readJson(SETTING)?.modelRosterCache ?? null
  return catalogFrom(roster, live?.served ?? null, live?.unserved ?? null)
}

function modelTable(entries) {
  const models = {}
  for (const e of entries) {
    const p = e.pricing
    models[e.id] = {
      id: e.id,
      providerID: PROVIDER,
      name: e.name,
      api: { id: e.id, url: RELAY, npm: ANTHROPIC },
      limit: { output: e.output, context: e.context },
      capabilities: {
        temperature: true,
        reasoning: e.reasoning,
        attachment: e.image,
        toolcall: true,
        input: { text: true, image: e.image, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: p
        ? {
            input: num(p.input),
            output: num(p.output),
            cache: { read: num(p.cacheRead), write: num(p.cacheWrite5m ?? p.cacheWrite1h) },
          }
        : { input: 0, output: 0, cache: { read: 0, write: 0 } },
      variants: {},
      options: { agent: e.agent },
      headers: {},
      status: "active",
      release_date: "",
      free: !p,
    }
  }
  return models
}

// ---- plugin --------------------------------------------------------------

async function server(_input, _options = {}) {
  return {
    async config(cfg) {
      cfg.provider ??= {}
      const models = modelTable(await catalog())
      const prev = cfg.provider[PROVIDER]
      if (prev) {
        // Magpie keeps the object it was handed, so a later call only has to
        // swap the menu; the api base already points at the signing proxy.
        prev.models = models
        return
      }
      // The provider `api` is a second way Magpie reaches Mira without going
      // through our fetch — point it at the signing proxy too, so a probe
      // that skips the loader still gets a signed request.
      let port = 0
      try {
        port = await startProxy()
      } catch {}
      cfg.provider[PROVIDER] = {
        name: "Mira",
        npm: ANTHROPIC,
        api: port ? `http://127.0.0.1:${port}` : RELAY,
        models,
      }
    },

    auth: {
      provider: PROVIDER,
      icon: "https://mira.pro/favicon.ico",
      maxConcurrency: 4,
      maxAccounts: 8,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "Mira account",
          placeholder: "~/mira-client/h1 · a creds JSON · or an access token",
          prompts: [
            {
              key: "source",
              type: "text",
              label: "Mira 数据目录 / creds JSON / access token",
              placeholder: "留空自动发现，或填 ~/mira-client/h1",
            },
          ],
          async authorize(inputs) {
            const ep = endpoint()
            const source = String(inputs?.source ?? "").trim()
            if (ep && !source) {
              return { type: "success", key: ep.apiKey || "mira-bridge" }
            }
            let c
            try {
              if (source) {
                const many = importMany(source)
                if (many.length > 1) {
                  for (const one of many) saveAccount(one)
                }
                c = many[0]
              } else {
                // No source named: take the next Mira data directory whose
                // account is not imported yet, skipping ones that cannot be
                // unsealed (an old profile whose secret.key is gone).
                let lastErr = null
                for (const home of pending()) {
                  try {
                    const cand = importOne(home)
                    if (cand) {
                      c = cand
                      break
                    }
                  } catch (e) {
                    lastErr = e
                  }
                }
                if (!c) {
                  return {
                    type: "failed",
                    error:
                      lastErr?.message ||
                      "No new Mira account found. Give the data directory holding setting.json and secret.key, a creds JSON, or an access token.",
                  }
                }
              }
            } catch (e) {
              return { type: "failed", error: e?.message || String(e) }
            }
            if (!c) {
              return {
                type: "failed",
                error:
                  "Not a Mira account: give the data directory holding setting.json and secret.key, a creds JSON, or an access token.",
              }
            }
            const kept = saveAccount(c)
            return {
              type: "success",
              key: kept.access,
              accountId: kept.accountId,
              metadata: { userId: kept.userId, name: kept.name, exp: kept.exp, source: kept.source },
            }
          },
        },
        {
          // The sign-in the vendor's own page offers: a Camoufox window opens on
          // https://mira.pro/signin, the user logs in there, and the token the
          // page ends up holding is imported as an account. No API key is typed
          // and no mailbox is read here — the browser does the whole flow.
          type: "api",
          keyless: true,
          label: "Sign in on mira.pro",
          placeholder: "you@example.com",
          prompts: [
            {
              key: "email",
              type: "text",
              label: "Mira 邮箱（只用来命名浏览器配置文件，可留空）",
              placeholder: "you@example.com",
            },
          ],
          async authorize(inputs, { signal } = {}) {
            const email = String(inputs?.email ?? "").trim()
            const got = await browserLogin(email, signal)
            if (!got?.ok) return { type: "failed", error: got?.error || "the sign-in did not finish" }
            const fromToken = importMany(got.path)[0]
            if (!fromToken) return { type: "failed", error: `${got.path}: no access token in it` }
            let kept = saveAccount({ ...fromToken, userId: fromToken.userId, source: got.path })
            try {
              const renewed = await refresh(kept, true)
              if (renewed?.access) kept = renewed
            } catch {}
            return {
              type: "success",
              key: kept.access,
              accountId: kept.userId,
              metadata: { userId: kept.userId, name: kept.name, exp: kept.exp, source: got.path },
            }
          },
        },
      ],

      // import is what Settings › Accounts › Import files calls: every text is
      // one account (a directory, a creds file, a JSON blob or a token), and
      // the answer is one row per text.
      async import(texts) {
        const given = Array.isArray(texts) ? texts.filter((t) => typeof t === "string" && t.trim()) : []
        const list = given.length ? given : discover()
        const out = []
        for (const text of list) {
          let accounts = []
          try {
            accounts = importMany(text)
          } catch (e) {
            out.push({ type: "failed", error: e?.message || String(e) })
            continue
          }
          if (!accounts.length) {
            out.push({ type: "failed", error: `not a Mira account: ${String(text).slice(0, 80)}` })
            continue
          }
          for (const c of accounts) {
            try {
              const kept = saveAccount(c)
              out.push({
                type: "success",
                key: kept.access,
                accountId: kept.accountId,
                metadata: { userId: kept.userId, name: kept.name, exp: kept.exp, source: kept.source },
              })
            } catch (e) {
              out.push({ type: "failed", error: e?.message || String(e) })
            }
          }
        }
        return out
      },

      async loader(getAuth) {
        const auth = await getAuth()

        // Live bridge: forward straight into the running Mira agent session.
        const ep = endpoint()
        if (ep) {
          return {
            baseURL: `${ep.baseURL}/v1`,
            apiKey: ep.apiKey || auth?.key || "mira-bridge",
            async fetch(input, init) {
              const cur = endpoint() || ep
              const headers = new Headers(
                init?.headers ?? (typeof input === "string" ? undefined : input?.headers),
              )
              if (cur.apiKey) {
                headers.set("x-api-key", cur.apiKey)
                headers.set("authorization", `Bearer ${cur.apiKey}`)
              }
              if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01")
              return fetch(input, { ...init, headers })
            },
          }
        }

        let c = credentialsFor(auth)
        if (!c) c = pickAccount()
        if (c?.refresh) {
          try {
            c = await refresh(c)
          } catch {}
        }
        const token = c?.access || auth?.key
        if (!token) return {}

        let port = 0
        try {
          port = await startProxy()
        } catch {}

        const accountId = c ? accountIdOf(c) : ""

        // The proxy could not start: speak to the relay here instead. Probes
        // that reach baseURL still miss the signature, but real traffic works.
        if (!port) {
          return {
            baseURL: `${RELAY}/v1`,
            apiKey: token,
            async fetch(input, init) {
              const target = typeof input === "string" ? input : input.url
              const u = new URL(target, RELAY)
              const method = String(
                init?.method ?? (typeof input === "string" ? "POST" : input?.method) ?? "POST",
              ).toUpperCase()
              const h = new Headers(init?.headers ?? (typeof input === "string" ? undefined : input?.headers))
              const body = init?.body
              const buf =
                typeof body === "string"
                  ? Buffer.from(body, "utf8")
                  : Buffer.isBuffer(body) || body instanceof Uint8Array
                    ? Buffer.from(body)
                    : Buffer.alloc(0)
              return relayFetch(
                c || { access: token },
                method,
                `${u.pathname}${u.search}`,
                {
                  "content-type": h.get("content-type"),
                  accept: h.get("accept"),
                  "anthropic-version": h.get("anthropic-version"),
                },
                buf,
              )
            },
          }
        }

        const localURL = (raw) => {
          const u = new URL(raw, `http://127.0.0.1:${port}`)
          return `http://127.0.0.1:${port}${u.pathname}${u.search}`
        }

        // Both ways Magpie reaches this provider — its fetch and its probe's
        // bare baseURL — land on the proxy, which signs and forwards.
        return {
          baseURL: `http://127.0.0.1:${port}/v1`,
          apiKey: token,
          async fetch(input, init) {
            const asRequest = typeof input !== "string" && input?.url
            const headers = new Headers(init?.headers ?? (asRequest ? input.headers : undefined))
            if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01")
            if (accountId) headers.set("x-mira-account", accountId)
            if (asRequest) return fetch(new Request(localURL(input.url), input), { headers })
            return fetch(localURL(String(input)), { ...init, headers })
          },
        }
      },

      async usage(_auth) {
        const accounts = listAccounts()
        // The host does not hand usage an auth object: it hands a getAuth
        // closure that reads the entry for the account whose row is being
        // drawn. Without awaiting it every row resolved through pickAccount()
        // and showed the credits of whichever account was imported last.
        let auth = _auth
        if (typeof auth === "function") {
          try {
            auth = await auth()
          } catch {
            auth = undefined
          }
        }
        let c = credentialsFor(auth) || (auth ? null : pickAccount())
        let windows = []
        try {
          if (c?.refresh) c = (await refresh(c)) || c
          if (c?.access) {
            const lim = await limitsFor(c)
            // The relay reports absolute credits (used / budget); Magpie's
            // window bar wants a percentage, so convert and keep the raw
            // numbers beside it.
            windows = (lim?.windows ?? []).map((w) => {
              const budget = typeof w.budget === "number" && w.budget > 0 ? w.budget : 0
              const used = typeof w.used === "number" ? w.used : 0
              return {
                name: w.name || "quota",
                ...(budget ? { used: (used / budget) * 100 } : {}),
                amount: used,
                limit: budget,
                unit: "credits",
              }
            })
          }
        } catch {}
        return {
          plan: c ? `Mira · ${c.plan || c.name || c.userId}` : `Mira · ${accounts.length} account(s)`,
          windows,
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider) {
        return provider?.models ?? modelTable(await catalog())
      },
    },
  }
}

export default { id: PROVIDER, server }

// The relay plumbing behind one name, for tools/ scripts and for comparing the
// current wire shape against a captured one.
export const internals = { accountFromToken, catalog, catalogFrom, deviceFor, importMany, limitsFor, listAccounts, loadAccount, modelTable, pickAccount, refresh, refreshCatalog, relayCall, saveAccount, ticketFor, wireHeaders }
