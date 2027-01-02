// magpie-bailucode — BAILU AI（白鹿）Open Platform as a magpie / OpenCode provider.
//
// API keys: https://bailucode.com/api_platform/#api-keys
// Gateway:  https://bailucode.com/openapi/v1
//
// One base, one Bearer key, three protocol faces (all verified against the
// live gateway with an invalid key — each answered 401 "invalid_api_key"
// instead of 404, so the route exists):
//
//   POST /openapi/v1/chat/completions   OpenAI Chat Completions
//   POST /openapi/v1/messages           Anthropic Messages
//   POST /openapi/v1/responses          OpenAI Responses
//   POST /openapi/v1/embeddings         OpenAI Embeddings
//   GET  /openapi/v1/models             the key's model list
//
// There is no per-key quota route on the gateway (every /usage, /billing,
// /key path answers 404 — the model faces are the whole surface). The quota
// the dashboard shows is account-scoped and lives behind the 白鹿通行证 session
// at https://bailucode.com/auth/, where the page carries it as `var S = {...}`.
// This plugin reads that page with a session you keep on disk, and reports the
// key's state when it has none.

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { browserCandidates, connectCDP, openBrowser, openIsolatedTab, throwawayProfile } from "./browser-runtime.mjs"

const PROVIDER = "bailucode"
const PROVIDER_NAME = "BAILU（白鹿）"
const BASE = "https://bailucode.com/openapi/v1"
const KEY_PAGE = "https://bailucode.com/api_platform/#api-keys"
const PORTAL = "https://bailucode.com/auth/"
const LOGIN = `${PORTAL}login?return_url=%2Fauth%2F`
// The UA and the package's version are the same number.
const VERSION = (() => {
  try {
    const { version } = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
    return typeof version === "string" ? version : "0.0.0"
  } catch {
    return "0.0.0"
  }
})()

// Where a 白鹿通行证 cookie may be kept. First one found wins.
const SESSION_CANDIDATES = [
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "magpie-bailucode", "session.txt") : null,
  path.join(os.homedir(), ".config", "magpie-bailucode", "session"),
  path.join(os.homedir(), ".magpie-bailucode", "session"),
].filter(Boolean)

// The SDK each protocol face is spoken with, as magpie names packages.
const PROTOCOLS = {
  openai: "@ai-sdk/openai-compatible",
  anthropic: "@ai-sdk/anthropic",
}

// Models the platform advertises publicly. They keep the provider usable
// before the key is added; GET /models replaces them once it answers.
const SEED_MODELS = [
  { id: "bailu-2.9-preview", name: "BAILU 2.9 Preview", context: 1048576, output: 131072 },
  { id: "bailu-2.8", name: "BAILU 2.8", context: 262144, output: 65536, vision: true },
  { id: "bailu-2.7", name: "BAILU 2.7", context: 262144, output: 65536 },
  { id: "bailu-apex-2.7", name: "BAILU APEX 2.7", context: 1048576, output: 65536 },
  { id: "yuyu-air", name: "Yuyu Air", context: 262144, output: 65536 },
]

const TIMEOUT = 20_000
const USAGE_TTL = 60_000
// A 403 here is not the key: Cloudflare answers an HTML challenge on exits it
// mistrusts (a foreign proxy, a datacenter IP) before the gateway sees the key.
const CLOUDFLARE_HINT = "BAILU 网关返回了 Cloudflare 验证页（不是 key 的问题）：让 bailucode.com 走直连，或换一个出口 IP"

// ---- helpers -----------------------------------------------------------------

function protocolOf(value) {
  return value === "anthropic" ? "anthropic" : "openai"
}

// A pasted address may be the bare host, /openapi, or the full /openapi/v1.
function normalizeBase(raw) {
  let value = typeof raw === "string" ? raw.trim() : ""
  if (!value) return BASE
  if (!/^https?:\/\//i.test(value)) value = "https://" + value
  value = value.replace(/\/+$/, "")
  if (/\/openapi\/v1$/i.test(value) || /\/v1$/i.test(value)) return value
  if (/\/openapi$/i.test(value)) return value + "/v1"
  try {
    const url = new URL(value)
    if (url.pathname === "" || url.pathname === "/") return url.origin + "/openapi/v1"
  } catch {
    return BASE
  }
  return value
}

function modelEntry(model, base, npm) {
  const id = typeof model === "string" ? model : String(model?.id ?? model?.name ?? "")
  const name = (typeof model === "object" && (model.name || model.display_name)) || id
  const context =
    Number(typeof model === "object" && (model.context_length || model.context_window || model.context || model.max_context_tokens)) || 262144
  const output =
    Number(typeof model === "object" && (model.max_output_tokens || model.max_completion_tokens || model.max_tokens)) || 65536
  const vision =
    (typeof model === "object" &&
      (model.vision === true || (Array.isArray(model.modalities?.input) && model.modalities.input.includes("image")))) ||
    // BAILU 2.8 / 2.9 are natively multimodal; older families are text-only unless told.
    /vision|vl\b|omni|2\.(?:8|9)/i.test(id)
  return [
    id,
    {
      id,
      name,
      provider: { npm, api: base },
      limit: { context, output },
      reasoning: true,
      tool_call: true,
      attachment: vision,
      modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    },
  ]
}

function seedEntries(base, npm) {
  return SEED_MODELS.map((model) => modelEntry(model, base, npm))
}

function modelIds(body) {
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  return list.filter((item) => item && (typeof item === "string" || typeof item.id === "string" || typeof item.name === "string"))
}

function authError(status, body) {
  const said = typeof body?.error?.message === "string" ? body.error.message : typeof body?.message === "string" ? body.message : ""
  const error = new Error(said || (status === 403 ? CLOUDFLARE_HINT : `HTTP ${status}`))
  error.status = status
  return error
}

// bodySaid is what a failed reply's body says, short and safe to show: its
// JSON message/error fields when it has any, else the first ~200 characters
// of its text, whitespace collapsed and an HTML page's tags dropped. Before,
// a failed claim or a portal error showed only the status (plugins#2342). It
// is the reply alone: the session's own values, a JWT and a Bearer value in
// it are masked.
const SAID_MAX = 200
function bodySaid(text, ...secrets) {
  const raw = typeof text === "string" ? text.trim() : ""
  if (!raw) return ""
  let parsed = false
  let body = null
  try {
    body = JSON.parse(raw)
    parsed = true
  } catch {}
  let said = ""
  if (parsed) {
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const err = body.error
      said = [body.message, body.msg, body.error_description, typeof err === "string" ? err : err?.message ?? err?.msg]
        .find((v) => typeof v === "string" && v.trim()) ?? ""
    }
  } else {
    const head = raw.slice(0, 16384) // a page's start is enough for its first words
    said = /^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : head
  }
  said = said.replace(/\s+/g, " ").trim()
  for (const secret of secrets) {
    for (const part of String(secret ?? "").split(";")) {
      const value = part.includes("=") ? part.slice(part.indexOf("=") + 1).trim() : part.trim()
      if (value.length >= 8) said = said.split(value).join("…")
    }
  }
  said = said.replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…").replace(/\b(bearer)\s+[^\s"',;）)]+/gi, "$1 …")
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + "…" : said
}

// ---- 白鹿通行证 quota (portal) --------------------------------------------------

// The portal embeds its wallet in the dashboard as `var S = {...}`. Find the
// object that follows the marker and take it whole: it is plain JSON, so a
// balanced-brace scan that respects strings is enough.
function extractJson(text, marker) {
  const at = typeof text === "string" ? text.indexOf(marker) : -1
  if (at < 0) return null
  const start = text.indexOf("{", at + marker.length - 1)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

const fmtNum = (value) => (Number(value) || 0).toLocaleString("en-US")
// Matches welcome.js credits(): round to 0.1, omit .0 on integers.
const fmtCredits = (value) => {
  const rounded = Math.round((Number(value) || 0) * 10) / 10
  return rounded.toLocaleString("en-US", {
    minimumFractionDigits: Math.abs(rounded % 1) >= 0.05 ? 1 : 0,
    maximumFractionDigits: 1,
  })
}

// Since 2026-12-14 (v=202612140002), /auth/ embeds its boot JSON inside
// <script id="wl-boot-data" type="application/json"> with { version,
// tokensPerCredit, state }. Older pages embedded `var S = {...}` inline
// with a fixed 1,000 tokens/credit rate. Accept both.
function extractBoot(html) {
  if (typeof html === "string") {
    const match = html.match(/<script\b[^>]*\bid=(["'])wl-boot-data\1[^>]*>([\s\S]*?)<\/script>/i)
    if (match) {
      try {
        const boot = JSON.parse(match[2].trim())
        if (boot && typeof boot === "object" && boot.state && typeof boot.state === "object" && !Array.isArray(boot.state)) {
          const rate = numberOr(boot.tokensPerCredit)
          return { wallet: boot.state, tokensPerCredit: rate > 0 ? rate : 1000 }
        }
      } catch {}
    }
  }
  const legacy = extractJson(html, "var S = ")
  return legacy ? { wallet: legacy, tokensPerCredit: 1000 } : null
}
const fmtCN = (value) => {
  const n = Number(value) || 0
  // the portal truncates: 318,500,000 reads "3.18 亿", not "3.19"
  if (n >= 1e8) return `${(Math.floor(n / 1e6) / 100).toFixed(2).replace(/\.?0+$/, "")} 亿`
  if (n >= 1e4) return `${(Math.floor(n / 1e3) / 10).toFixed(1).replace(/\.0$/, "")} 万`
  return fmtNum(n)
}

// "12月3日" on the dashboard is the API quota's reset day.
function resetsAtFrom(html, now = new Date()) {
  const match = typeof html === "string" ? html.match(/用量重置<\/dt>\s*<dd[^>]*>\s*(\d{1,2})月(\d{1,2})日/) : null
  if (!match) return undefined
  // the portal's day is Asia/Shanghai whatever this machine's clock is set to
  const shifted = new Date(now.getTime() + 8 * 3600_000)
  const month = Number(match[1])
  const day = Number(match[2])
  const build = (year) => Date.UTC(year, month - 1, day) - 8 * 3600_000
  let at = build(shifted.getUTCFullYear())
  if (at < now.getTime() - 24 * 3600_000) at = build(shifted.getUTCFullYear() + 1)
  return new Date(at).toISOString()
}

const PACK_LABELS = { anthropic: "Anthropic 协议 定向" }

// A number the page actually said, or nothing. `Number(x) || 0` turned a
// field that had been renamed into a confident "0 Credits, used 100%".
const numberOr = (value) => {
  if (value === null || value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

// windows, as magpie draws them: used is a percentage, display is the line.
// A row whose source fields are absent is left out: an unknown balance must
// not read as an empty one.
function quotaWindows(S, html, now = new Date(), tokensPerCredit) {
  const windows = []
  const code = S?.code ?? {}
  const api = S?.api ?? {}
  const perCredit = numberOr(tokensPerCredit ?? S?.tokensPerCredit)
  const divisor = perCredit > 0 ? perCredit : 1000

  const planRemain = numberOr(code.planRemain)
  const planQuota = numberOr(code.planQuota)
  const addonTokens = numberOr(code.addonTokens)
  if (planRemain !== undefined && planQuota !== undefined) {
    const addonCredits = (addonTokens ?? 0) / divisor
    const creditsLeft = planRemain + addonCredits
    windows.push({
      name: "白鹿编码",
      used: planQuota > 0 ? Math.max(0, Math.min(100, ((planQuota - planRemain) / planQuota) * 100)) : 0,
      amount: creditsLeft,
      limit: planQuota + addonCredits,
      display: `${fmtCredits(creditsLeft)} Credits`,
      unit: "credits",
    })
  }

  const usedEff = numberOr(api.usedEff ?? api.used)
  const rawQuota = numberOr(api.quota)
  const addonRem = numberOr(api.addonRem) ?? 0
  const quotaEff = numberOr(api.quotaEff) ?? (rawQuota !== undefined && usedEff !== undefined ? Math.max(rawQuota, usedEff) + addonRem : rawQuota)
  if (usedEff !== undefined && quotaEff !== undefined && quotaEff > 0) {
    const reset = resetsAtFrom(html, now)
    windows.push({
      name: "API 平台",
      used: Math.max(0, Math.min(100, (usedEff / quotaEff) * 100)),
      amount: usedEff,
      limit: quotaEff,
      display: `${fmtNum(usedEff)} / ${fmtCN(quotaEff)} Tokens`,
      unit: "tokens",
      ...(reset ? { resetsAt: reset } : {}),
    })
  }

  for (const pack of Array.isArray(S?.packs) ? S.packs : []) {
    const total = numberOr(pack?.q)
    const used = numberOr(pack?.u)
    if (total === undefined || used === undefined || total <= 0) continue
    windows.push({
      name: PACK_LABELS[pack?.id] ?? `${pack?.id} 定向`,
      used: Math.max(0, Math.min(100, (used / total) * 100)),
      amount: used,
      limit: total,
      display: `剩 ${fmtCN(Math.max(0, total - used))} / 共 ${fmtCN(total)} Tokens`,
      unit: "tokens",
      aside: true,
    })
  }
  return windows
}
// ---- signing in through a browser ----------------------------------------------

// Only bailucode.com's own cookies; the string is what the portal expects.
const cookieHeader = (cookies) =>
  (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c && c.name && c.value && /(^|\.)bailucode\.com$/i.test(c.domain))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ")

const NO_BROWSER = "找不到 Chrome 或 Edge。便携版或装在别处的浏览器：在插件页 BAILU（白鹿）的「选项」里填 {\"browser\": \"chrome.exe 的完整路径\"}，或设环境变量 BAILUCODE_CHROME_PATH，再登录一次"

const statOf = (file) => {
  try {
    const st = fs.statSync(file)
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : null
  } catch {
    return null
  }
}

async function browserExecutables({ browser, platform = process.platform, env = process.env, stat = statOf, defaultBrowser } = {}) {
  const explicit = [browser, env.BAILUCODE_CHROME_PATH]
    .map(v => typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1").trim() : "")
    .find(Boolean)
  const paths = browserCandidates({
    explicit, platform, env, askSystem: true, exists: file => stat(file) === "file",
    defaultBrowser: !explicit && platform === "win32" ? await defaultBrowser?.() : undefined,
  })
  if (!explicit || paths.length) return paths
  if (stat(explicit) === "dir") throw new Error(`设置的浏览器文件夹里没有 chrome.exe 或 msedge.exe：${explicit}`)
  throw new Error(`设置的浏览器路径不存在：${explicit}`)
}

const fetchImplGlobal = (...args) => globalThis.fetch(...args)

// The signed-in dashboard page, read-only. Reads <script id="wl-boot-data">
// (since v=202612140002) or legacy `var S = {...}`.
async function portalWallet(cookie, fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl(PORTAL, {
    method: "GET",
    headers: {
      cookie,
      "user-agent": `magpie-bailucode/${VERSION}`,
      accept: "text/html,application/xhtml+xml",
      "accept-language": "zh-CN,zh;q=0.9",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (res.status >= 300 && res.status < 400) {
    const error = new Error("白鹿通行证会话已过期")
    error.expired = true
    throw error
  }
  if (!res.ok) {
    if (res.status === 403) {
      const error = new Error(CLOUDFLARE_HINT)
      error.cloudflare = true
      throw error
    }
    let text = ""
    try {
      text = await res.text()
    } catch {}
    const said = bodySaid(text, cookie)
    throw new Error(`门户返回 HTTP ${res.status}${said ? `：${said}` : ""}`)
  }
  const html = await res.text()
  const parsed = extractBoot(html)
  if (!parsed) {
    const error = new Error("门户页面里没有额度数据（页面可能改版，或会话只读到了登录页）")
    error.expired = /id="email"|发送验证码/.test(html)
    throw error
  }
  const { wallet, tokensPerCredit } = parsed
  const email = [wallet.seed, wallet?.pw?.email, wallet?.profile?.email].find((v) => typeof v === "string" && v.includes("@"))
  return { wallet, html, email, tokensPerCredit }
}

const CHROMIUM_EPOCH_OFFSET_MS = 11644473600000
const requireFromHere = createRequire(import.meta.url)

function readSqlite(dbPath, sql) {
  try {
    const { Database } = requireFromHere("bun:sqlite")
    const db = new Database(dbPath, { readonly: true })
    try {
      return db.query(sql).all()
    } finally {
      db.close()
    }
  } catch {}
  try {
    const { DatabaseSync } = requireFromHere("node:sqlite")
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      return db.prepare(sql).all()
    } finally {
      db.close()
    }
  } catch {}
  return []
}

const readSqliteCookies = (dbPath) => readSqlite(dbPath, "SELECT host_key, name, expires_utc FROM cookies")

// Copies a live Chrome database (and its -wal, if any) inside the profile and
// reads the copy, so Chrome's own lock is never taken. A plain read, not
// copyFileSync: on Windows the copy call asks for a share mode a file Chrome
// holds open for writing refuses. Any failure reads as nothing found.
function readProfileDb(db, read) {
  const tmp = path.join(path.dirname(db), `.bailu-probe-${process.pid}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    fs.writeFileSync(tmp, fs.readFileSync(db))
    if (statOf(db + "-wal") === "file") {
      try { fs.writeFileSync(tmp + "-wal", fs.readFileSync(db + "-wal")) } catch {}
    }
    const rows = read(tmp)
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  } finally {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      try { fs.rmSync(tmp + suffix, { force: true }) } catch {}
    }
  }
}

// Inspects the throwaway profile's Cookies SQLite for a non-expired
// bailucode.com session_token row. On Windows Chrome opens this file with no
// sharing at all (exclusive cookie locking, no switch turns it off), so there
// the read fails and profileShowsPortal below is what sees the sign-in.
function profileHasSessionCookie(profile, { sqliteOpen = readSqliteCookies, nowMs = Date.now() } = {}) {
  const candidates = [path.join(profile, "Default", "Network", "Cookies"), path.join(profile, "Default", "Cookies")]
  const db = candidates.find((p) => statOf(p) === "file")
  if (!db) return false
  return readProfileDb(db, sqliteOpen).some((r) => {
    if (!/(^|\.)bailucode\.com$/i.test(String(r?.host_key ?? ""))) return false
    if (!/^(__Host-|__Secure-)?session_token$/i.test(String(r?.name ?? ""))) return false
    const expires = Number(r?.expires_utc ?? 0)
    return !expires || expires / 1000 - CHROMIUM_EPOCH_OFFSET_MS > nowMs
  })
}

// ui::PageTransition's CHAIN_END: the page a navigation (and its redirects)
// ended on.
const CHAIN_END = 0x20000000
const CHALLENGE_TITLE = /just a moment|attention required|请稍候|请稍等/i
const readSqliteVisits = (dbPath) =>
  readSqlite(dbPath, "SELECT urls.url AS url, urls.title AS title, visits.transition AS transition FROM visits JOIN urls ON urls.id = visits.url")

const sameAddress = (a, b) => {
  try {
    const x = new URL(a), y = new URL(b)
    return x.host === y.host && x.pathname === y.pathname
  } catch {
    return false
  }
}

// Whether the sign-in window has shown the signed-in account page: Chrome's
// History in the throwaway profile has a navigation that ended on /auth/.
// Signed out, /auth/ answers 302 to the login page, so a visit ending there
// means the portal took the session. Chrome commits History every 10s and,
// unlike Cookies and the Sessions files, never locks it against reading, so
// this works on Windows too (plugins#2529: the window stayed open there).
function profileShowsPortal(profile, { portal = PORTAL, sqliteOpen = readSqliteVisits } = {}) {
  const db = path.join(profile, "Default", "History")
  if (statOf(db) !== "file") return false
  return readProfileDb(db, sqliteOpen).some((r) =>
    sameAddress(String(r?.url ?? ""), portal)
    && (Number(r?.transition) & CHAIN_END) !== 0
    && !CHALLENGE_TITLE.test(String(r?.title ?? "")))
}

async function closeWindowsLogin(child) {
  if (process.platform !== "win32" || !child?.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `(Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue).CloseMainWindow()`],
      { stdio: "ignore", windowsHide: true, timeout: 10_000 },
    )
  } catch {}
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return
    await new Promise((r) => setTimeout(r, 250))
  }
}

// Opens the portal in a throwaway Chrome profile with NO debugging port so Cap
// human verification passes in ordinary Chrome (plugins#2529): Chrome turns
// navigator.webdriver on for --remote-debugging-port=0 and for a pipe. Once the
// profile shows the sign-in finished (the account page in History, or
// session_token on disk), the window is closed for the user; then a brief
// headless pass on the same profile reads the HttpOnly cookies and verifies
// them against /auth/.
async function browserSignIn({
  log,
  timeoutMs = 5 * 60_000,
  profileDir,
  browser,
  url = LOGIN,
  fetchImpl = fetchImplGlobal,
  signal,
  launchArgs = [],
  headlessArgs = [],
  portal = PORTAL,
  cookieProbe = (dir) => profileShowsPortal(dir, { portal }) || profileHasSessionCookie(dir),
  pollMs = 500,
  settleMs = 1500,
} = {}) {
  const executables = await browserExecutables({ browser })
  if (!executables.length) throw new Error(NO_BROWSER)
  // A shared profile would silently sign the next account in as the last one.
  const dir = profileDir ?? await throwawayProfile("magpie-bailucode-browser-")
  let loginHandle
  let readerHandle
  try {
    log(`用这个浏览器登录（无调试端口模式，以通过人机验证）：${executables[0]}`)
    loginHandle = await openBrowser({
      browser: executables[0],
      profile: dir,
      throwaway: !profileDir,
      url,
      transport: "none",
      args: ["--disable-features=Translate", "--start-maximized", ...launchArgs],
    })
    const until = Date.now() + timeoutMs
    let finishedBy = ""
    let lastLogBucket = 0
    while (Date.now() < until) {
      if (signal?.aborted) throw new Error("登录已取消")
      if (loginHandle.exited) {
        finishedBy = "closed"
        break
      }
      if (typeof cookieProbe === "function" && cookieProbe(dir)) {
        finishedBy = "cookie"
        log("检测到已登录白鹿通行证，正在关闭登录窗口并读取 Cookie")
        if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs))
        break
      }
      const waited = Math.round((timeoutMs - (until - Date.now())) / 1000)
      const bucket = Math.floor(waited / 20)
      if (bucket > lastLogBucket) {
        lastLogBucket = bucket
        log(`等了 ${waited}s，请在浏览器里完成登录，登录后窗口会自动关闭`)
      }
      await new Promise((r) => setTimeout(r, pollMs))
    }
    if (!finishedBy) throw new Error("等待登录超时（5 分钟）")
    try {
      if (!loginHandle.exited && process.platform === "win32") await closeWindowsLogin(loginHandle.child)
    } finally {
      await loginHandle.close().catch(() => {})
      loginHandle = null
    }
    if (signal?.aborted) throw new Error("登录已取消")

    let lastError
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        readerHandle = await openBrowser({
          throwaway: !profileDir,
          browser: executables[0],
          profile: dir,
          url: "about:blank",
          headless: true,
          transport: "port",
          args: ["--disable-background-networking", "--disable-component-update", ...headlessArgs],
        })
        const header = cookieHeader(await readerHandle.cookies())
        await readerHandle.close()
        readerHandle = null
        if (!header) {
          const err = new Error("登录窗口已关闭，未获取到白鹿通行证 Cookie（请先完成登录再关闭窗口）")
          err.noCookie = true
          throw err
        }
        const reachable = await portalWallet(header, fetchImpl)
        log("浏览器登录完成，已拿到通行证会话")
        return { cookie: header, wallet: reachable.wallet, html: reachable.html, tokensPerCredit: reachable.tokensPerCredit }
      } catch (error) {
        lastError = error
        await readerHandle?.close().catch(() => {})
        readerHandle = null
        if (attempt === 1 && !error?.expired && !error?.cloudflare && !error?.noCookie) {
          log(`读取登录 Cookie 失败，准备重试：${error?.message || error}`)
          await new Promise((r) => setTimeout(r, 1200))
          continue
        }
        if (error?.expired) {
          throw new Error("登录窗口已关闭，但未检测到已登录的白鹿通行证会话（请先完成登录看到账户页后再关闭窗口）")
        }
        throw error
      }
    }
    throw lastError
  } finally {
    await loginHandle?.close().catch(() => {})
    await readerHandle?.close().catch(() => {})
    if (!profileDir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      } catch {}
    }
  }
}

function portalCookies(cookies) {
  return cookies.filter(c => /^\.?bailucode\.com$/i.test(c.domain) && c.name && c.value && !c.partitionKey)
    .map(({ name, value, domain, path, secure, httpOnly, sameSite, expires }) => ({
      name, value, domain, path, secure, httpOnly, sameSite, ...(expires > 0 ? { expires } : {}),
    }))
}

const emailOf = email => typeof email === "string" && /^[^\s@]+@[^\s@]+$/.test(email) ? email.toLowerCase() : ""
const keyOf = auth => auth?.type === "api" ? auth.key : auth?.type === "oauth" ? auth.access : null

const cdpScope = auth => createHash("sha256").update(JSON.stringify([
  auth.metadata?.browserContextId, auth.accountId, auth.access, auth.refresh,
])).digest("hex")

async function cdpSignIn(endpoint, timeoutMs, fetchImpl, takeKey) {
  const conn = await connectCDP(endpoint, { timeout: 5000 })
  let tab, keepContext = false
  try {
    tab = await openIsolatedTab(conn, { url: LOGIN, createContext: true })
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise(r => setTimeout(r, 500))) {
      if (!(await tab.pages()).length) throw new Error("登录窗口已关闭")
      const cookies = portalCookies(await tab.cookies())
      if (!cookies.length) continue
      const jar = cookieHeader(cookies)
      const page = await portalWallet(jar, fetchImpl).catch(() => null)
      if (!page) continue
      const accountId = emailOf(page.email)
      if (!accountId) throw new Error("白鹿通行证没有返回账号邮箱")
      if (!(await tab.pages()).length) throw new Error("登录窗口已关闭")
      const access = await takeKey(jar).catch(() => { throw new Error("无法从白鹿门户获取 API key，请检查账号权限后重试。") })
      if (!(await tab.pages()).length) throw new Error("登录窗口已关闭")
      keepContext = true
      return { type: "success", access, refresh: JSON.stringify(cookies), expires: 0, accountId,
        metadata: { browserContextId: tab.browserContextId } }
    }
    throw new Error("等待白鹿通行证登录超时")
  } finally {
    try { await tab?.close({ keepContext }) } finally { await conn.close() }
  }
}

async function cdpWallet(endpoint, auth, getAuth, fetchImpl, client) {
  const id = auth.metadata?.browserContextId
  const expected = emailOf(auth.accountId)
  if (!endpoint || !id || !expected) throw new Error("缺少 CDP 登录信息")
  const conn = await connectCDP(endpoint, { timeout: 5000 })
  let tab, keepContext = false
  try {
    const { browserContextIds } = await conn.send("Target.getBrowserContexts")
    if (!browserContextIds.includes(id)) {
      const saved = portalCookies(JSON.parse(auth.refresh))
      if (!saved.length || !client?.auth?.set) throw new Error("无法恢复通行证会话")
      tab = await openIsolatedTab(conn, { url: "about:blank", createContext: true })
      await conn.send("Storage.setCookies", {
        browserContextId: tab.browserContextId,
        // A Domain attribute turns a host-only cookie into a domain cookie and invalidates __Host- cookies.
        cookies: saved.map(({ domain, ...c }) => domain.startsWith(".") ? { ...c, domain } : { ...c, url: PORTAL }),
      })
      await tab.goto(PORTAL)
    }
    const browserContextId = tab?.browserContextId ?? id
    const cookies = portalCookies((await conn.send("Storage.getCookies", { browserContextId })).cookies)
    const jar = cookieHeader(cookies)
    if (!jar) throw new Error("通行证会话已过期")
    const page = await portalWallet(jar, fetchImpl)
    if (emailOf(page.email) !== expected) throw new Error("白鹿通行证账号不匹配")
    if (tab) {
      const current = await getAuth()
      if (current?.metadata?.browserContextId !== id || current.accountId !== auth.accountId ||
          current.access !== auth.access || current.refresh !== auth.refresh) throw new Error("白鹿通行证账号已切换")
      const body = { ...auth, refresh: JSON.stringify(cookies), metadata: { ...auth.metadata, browserContextId } }
      const result = await client.auth.set({ path: { id: PROVIDER }, body })
      if (result?.error || result?.data === false) throw new Error("无法保存通行证会话")
      keepContext = true
    }
    return { ...page, jar }
  } finally {
    try { await tab?.close({ keepContext }) } finally { await conn.close() }
  }
}

// The portal's own key API: full keys for the signed-in account, and creating
// one when the account has none.
async function portalKeys(cookie, fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl("https://bailucode.com/api/api_keys", {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ action: "get_keys" }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok || !body?.success) {
    const error = new Error(body?.message || `读取密钥失败（HTTP ${res.status}）`)
    error.status = res.status
    return { error }
  }
  return { keys: Array.isArray(body.keys) ? body.keys : [] }
}

// A disabled key is not a key: the account has none, and one gets created.
const keyUsable = (k) =>
  !!k && typeof k.api_key_full === "string" && k.api_key_full.startsWith("sk-") && (k.is_active === 1 || k.is_active === true)
const workingKey = (keys) => (Array.isArray(keys) ? keys : []).find(keyUsable) ?? null

async function portalCreateKey(cookie, name = "magpie", fetchImpl = fetchImplGlobal) {
  const res = await fetchImpl("https://bailucode.com/api/api_keys", {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ action: "create_key", key_name: name }),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok || !body?.success) throw new Error(body?.message || `创建密钥失败（HTTP ${res.status}）`)
  const full = body?.key?.api_key_full ?? body?.api_key_full ?? body?.keys?.[0]?.api_key_full
  if (!full) throw new Error("创建成功但没有拿到密钥原文")
  return String(full)
}

// 门户的「今日可领」：签到 + 两项定向额度。每一项都要 Cap 人机验证的 ticket，
// 没有 ticket 服务端直接回「请先完成人机验证」，所以这里只在有 ticket（或已经领过）时才动手。
const CLAIMS = {
  checkin: { url: "https://bailucode.com/api/auth", action: "claim_daily_checkin", label: "白鹿编码签到" },
  anthropic: { url: "https://bailucode.com/api/api_keys", action: "claim_anthropic_promo", label: "Anthropic 协议定向" },
  openclaw: { url: "https://bailucode.com/api/api_keys", action: "claim_openclaw_promo", label: "白鹿 API 总额度补充" },
}

// 门户按北京时间的自然日发这份额度。
function nextPortalMidnight(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 3600_000)
  const day = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + 1))
  return new Date(day.getTime() - 8 * 3600_000).toISOString()
}

async function claimOne(cookie, target, ticket, fetchImpl = fetchImplGlobal) {
  const body = { action: target.action, ...(ticket ? { captcha_ticket: ticket } : {}) }
  const res = await fetchImpl(target.url, {
    method: "POST",
    headers: { cookie, "user-agent": `magpie-bailucode/${VERSION}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { status: res.status, text, data }
}
// ---- the plugin --------------------------------------------------------------

export async function BailucodeAuthPlugin({ client, magpie } = {}, options = {}) {
  const log = (message) => {
    try {
      client?.app?.log?.({ body: { service: "bailucode", level: "info", message } })
    } catch {}
  }
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : (...args) => globalThis.fetch(...args)
  const signInWithBrowser = typeof options.browserSignIn === "function" ? options.browserSignIn : browserSignIn
  const usageCache = new Map()
  const pendingWallets = new Map()
  const cdp = (process.env.BAILUCODE_BROWSER_CDP || "").trim()

  async function takeKey(jar) {
    const found = await portalKeys(jar, fetchImpl)
    if (found.error) throw found.error
    const key = workingKey(found.keys)?.api_key_full
    if (key) {
      log("门户里已有可用 key，直接复用")
      return key
    }
    const created = await portalCreateKey(jar, "magpie", fetchImpl)
    log("门户里没有可用 key，已新建一枚 magpie key")
    return created
  }

  const metaOf = (auth) => auth?.metadata ?? {}
  const baseOf = (auth) => normalizeBase(metaOf(auth).baseURL || options.baseURL || auth?.baseURL || BASE)
  const protocolOfAuth = (auth) => protocolOf(metaOf(auth).protocol || options.protocol)
  const npmOf = (auth) => PROTOCOLS[protocolOfAuth(auth)]
  const headersOf = (auth) => ({
    accept: "application/json",
    "user-agent": `magpie-bailucode/${VERSION}`,
    ...(options.headers ?? {}),
    ...(metaOf(auth).headers ?? {}),
  })

  async function listModels(base, key, headers) {
    const res = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: { ...headers, authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const text = await res.text()
    let body = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    if (!res.ok) {
      const error = authError(res.status, body)
      if (typeof body === "string" && body.trimStart().startsWith("<") && res.status === 403) error.cloudflare = true
      throw error
    }
    return modelIds(body)
  }

  async function walletFor(auth, getAuth, session) {
    if (auth.type !== "oauth") return { ...await portalWallet(session, fetchImpl), jar: session }
    const scope = cdpScope(auth)
    if (!pendingWallets.has(scope)) {
      const pending = cdpWallet(cdp, auth, getAuth, fetchImpl, client)
        .catch(() => { throw new Error("无法验证白鹿通行证会话，请检查 BAILUCODE_BROWSER_CDP 并重新登录。") })
        .finally(() => pendingWallets.delete(scope))
      pendingWallets.set(scope, pending)
    }
    return pendingWallets.get(scope)
  }

  function readSession(auth) {
    if (options.session === false) return null
    if (auth.type === "oauth") return auth.refresh
    const kept = auth?.metadata?.session
    if (typeof kept === "string" && kept.trim()) return kept.trim()
    if (typeof options.session === "string" && options.session.trim()) return options.session.trim()
    if (typeof process.env.BAILUCODE_SESSION === "string" && process.env.BAILUCODE_SESSION.trim()) {
      return process.env.BAILUCODE_SESSION.trim()
    }
    if (typeof options.sessionFile === "string" && options.sessionFile.trim()) {
      try {
        const text = fs.readFileSync(options.sessionFile, "utf8").trim()
        if (text) return text
      } catch {}
    }
    return null
  }

  // A default session file would make unrelated accounts share a wallet.
  function saveSession(cookie) {
    if (typeof options.sessionFile !== "string" || !options.sessionFile.trim()) return
    const file = options.sessionFile
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, cookie + "\n", { mode: 0o600 })
      fs.chmodSync(file, 0o600)
      log(`通行证会话已写入 ${file}（0600）`)
    } catch (error) {
      log(`会话没能落盘：${error?.message || error}`)
    }
  }
  const authHook = {
    provider: PROVIDER,
    async loader(getAuth) {
      const auth = await getAuth()
      const apiKey = keyOf(auth)
      if (!apiKey) return {}
      return { baseURL: baseOf(auth), apiKey, headers: headersOf(auth) }
    },
    methods: [
      {
        type: "api",
        label: "BAILU API key（https://bailucode.com/api_platform/#api-keys）",
        placeholder: "sk-…",
        // 只要 key：地址默认就是官网网关，不再多问一次。
        // 要换网关（镜像/自建）用插件选项：magpie plugin options magpie-bailucode '{"baseURL":"…"}'
        prompts: [],
      },
      {
        // 贴 Cookie 的登录方式：额度与签到都靠它，key 仍然是必填的那一枚。
        type: "api",
        label: "API key + 通行证 Cookie（显示额度、可签到）",
        placeholder: "sk-…",
        prompts: [
          {
            type: "password",
            key: "session",
            message: "粘贴通行证 Cookie: 打开 https://bailucode.com/auth/ → 浏览器 F12 → Network → 刷新 → 第一条 auth/ 请求 → Request Headers 的 Cookie 整行",
            placeholder: "session_token=…; PHPSESSID=…",
          },
        ],
      },
      {
        type: "oauth",
        label: "浏览器登录白鹿通行证（自动取 key + 显示额度）",
        authorize: async () => ({
          url: cdp ? "" : LOGIN,
          instructions: cdp
            ? "请在外部 Chromium 的独立标签页中登录白鹿通行证。"
            : "在打开的浏览器里完成人机验证并登录白鹿通行证；登录后窗口会自动关闭，插件会自动取回 API key",
          method: "auto",
          opened: true,
          callback: async (_code, { signal } = {}) => {
            const timeoutMs = Number(options.loginTimeoutMs) || 5 * 60_000
            if (cdp) {
              try { return await cdpSignIn(cdp, timeoutMs, fetchImpl, takeKey) }
              catch (error) { return { type: "failed", error: `BAILUCODE_BROWSER_CDP 登录失败：${error.message}` } }
            }
            const { cookie: jar } = await signInWithBrowser({ log, browser: options.browser, timeoutMs, fetchImpl, signal })
            const key = await takeKey(jar)
            saveSession(jar)
            return { type: "success", key, metadata: { browser: "chrome", session: jar } }
          },
        }),
      },
    ],
    // magpie 的卡片：有通行证会话就报额度，没有就只报 key 是否被网关接受。
    async usage(getAuth) {
      const auth = await getAuth()
      const key = keyOf(auth)
      if (!key) return null
      const base = baseOf(auth)
      const session = readSession(auth)
      const scope = `${base}|${auth.type === "oauth" ? cdpScope(auth) : key.slice(-8)}|${session ? "session" : "key"}`
      const hit = usageCache.get(scope)
      if (hit && Date.now() - hit.at < USAGE_TTL) return hit.value

      let value
      if (session) {
        try {
          const { wallet, html, email, tokensPerCredit } = await walletFor(auth, getAuth, session)
          const windows = quotaWindows(wallet, html, new Date(), tokensPerCredit)
          value = {
            plan: "白鹿通行证",
            windows,
            ...(email ? { user: String(email) } : {}),
            // 「额度未开通」比「字段读不到」更具体，先报它；只有它不成立时
            // 才说页面可能改版。
            ...(wallet?.api?.ok === false
              ? { error: "API 额度当前不可用（门户显示未开通或已停用）" }
              : windows.length
                ? {}
                : { error: "门户的额度字段读不到（页面可能改版），不敢当成 0 显示" }),
          }
          log(`BAILU: quota read — ${windows.length} window(s)`)
        } catch (error) {
          value = error?.expired
            ? {
                plan: "白鹿通行证",
                error: `通行证会话已过期：重新跑一次「浏览器登录白鹿通行证」即可（会话按账号保存，不写全局文件）`,
              }
            : error?.cloudflare
              ? { plan: "白鹿通行证", error: CLOUDFLARE_HINT }
              : { plan: "白鹿通行证", error: error?.message || "读不到门户额度" }
          log(`BAILU: quota failed — ${error?.message || error}`)
          if (auth.type === "oauth") return value
        }
      } else {
        try {
          const ids = await listModels(base, key, headersOf(auth))
          value = { plan: "BAILU Open Platform", windows: [], ...(ids.length ? {} : { error: "key 看不到任何模型" }) }
          log(`BAILU: key accepted, ${ids.length} model(s) visible`)
        } catch (error) {
          value =
            error?.cloudflare
              ? { plan: "BAILU Open Platform", error: CLOUDFLARE_HINT }
              : error?.status === 401 || error?.status === 403
                ? { plan: "BAILU Open Platform", error: `API key 无效或已过期，去 ${KEY_PAGE} 重新生成` }
                : { plan: "BAILU Open Platform", error: error?.message || "无法访问 BAILU 网关" }
        }
      }
      usageCache.set(scope, { at: Date.now(), value })
      return value
    },
    // magpie 的签到钩子（契约抄自 host 源码）：
    // outcome: claimed | done | ineligible | inactive | captcha | failed,
    // 另有 credit / streak / message / until（厂商自己的一天什么时候翻）。
    async checkin(getAuth) {
      const auth = await getAuth()
      if (!keyOf(auth)) return { outcome: "ineligible", message: "还没有登录" }
      const session = readSession(auth)
      if (!session) return { outcome: "ineligible", message: "没有通行证会话：先走一次「浏览器登录」" }
      const midnight = nextPortalMidnight()
      let wallet, jar
      try {
        ;({ wallet, jar } = await walletFor(auth, getAuth, session))
      } catch (error) {
        return { outcome: "failed", message: error?.message || "读不到门户", until: midnight }
      }
      // An empty claims list is the portal's answer, not a broken request:
      // it says there is nothing to claim today (the promo is over, the
      // account is not eligible, or it was already taken and dropped from
      // the list). Reporting "failed" made a healthy account look broken
      // and had the check-in tried again for nothing.
      // A wallet whose claims is no list (missing, null) is a different case:
      // the page changed shape, and that stays a failure to look into.
      const listed = Array.isArray(wallet?.claims)
      const claims = listed ? wallet.claims : []
      if (!claims.length) {
        return listed
          ? { outcome: "done", message: "门户今天没有可领取的项目", until: midnight }
          : { outcome: "failed", message: "门户没有给出今日可领项", until: midnight }
      }
      const pending = claims.filter((c) => !c.claimed && CLAIMS[c.id])
      if (!pending.length) return { outcome: "done", message: "今天三项都已领取", until: midnight }
      const ticket = String(options.captchaTicket || process.env.BAILUCODE_CAPTCHA || "").trim()
      const done = []
      const refused = [] // the portal would not take it from here; a person can
      const failed = [] // the request itself broke
      let credit = 0
      for (const claim of pending) {
        const target = CLAIMS[claim.id]
        let data
        let text = ""
        let status = 0
        try {
          ;({ status, text, data } = await claimOne(jar, target, ticket, fetchImpl))
        } catch (error) {
          failed.push(target.label + "（" + (error?.message || error) + "）")
          continue
        }
        // 门户挂了 / 限流 / 回了空 body：这是「下次再试」，不是「要人去点」
        if (status >= 500 || status === 429 || data == null) {
          const said = bodySaid(text, jar)
          failed.push(target.label + "（HTTP " + status + (said ? "：" + said : "") + "）")
          continue
        }
        if (data?.success || data?.already_claimed) {
          done.push(target.label + (data?.already_claimed ? "已领" : "+" + (claim.reward || 0)))
          credit += Number(claim.reward) || 0
          continue
        }
        // 门户既可能要求人机验证，也可能直接回「不认这个 action」——两种都不该
        // 被插件替它解释成「已领」或「关闭」；只记下原话，让人到门户去点。
        refused.push(target.label + "：" + String(data?.message || "领取被拒").trim())
      }
      usageCache.clear()
      const tail = [
        refused.length ? "其余需要在门户点一次（" + PORTAL + "）：" + refused.join("；") : "",
        failed.length ? "失败：" + failed.join("；") : "",
      ]
        .filter(Boolean)
        .join("；")
      if (done.length) {
        return { outcome: "claimed", message: tail ? done.join(" · ") + "；" + tail : done.join(" · "), credit, until: midnight }
      }
      if (refused.length) {
        return { outcome: "captcha", message: "门户没有接受这次领取（" + refused.join("；") + "）。到 " + PORTAL + " 点一次对应项，magpie 随后会读到结果", until: midnight }
      }
      return { outcome: "failed", message: tail || "领取没有结果", until: midnight }
    },
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const was = cfg.provider[PROVIDER] ?? {}
      const npm = PROTOCOLS[protocolOf(options.protocol)]
      const base = normalizeBase(options.baseURL || was.api || BASE)
      cfg.provider[PROVIDER] = {
        name: PROVIDER_NAME,
        npm,
        api: base,
        ...was,
        models: {
          ...Object.fromEntries(seedEntries(base, npm)),
          ...(was.models ?? {}),
        },
      }
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const base = baseOf(auth) || provider?.api || BASE
        const npm = npmOf(auth)
        const key = keyOf(auth)
        if (key) {
          try {
            const found = await listModels(base, key, headersOf(auth))
            if (found.length) return Object.fromEntries(found.map((model) => modelEntry(model, base, npm)))
            log("BAILU: the key's model list came back empty; keeping the known list")
          } catch (error) {
            log(`BAILU: model list failed — ${error?.message || error}`)
          }
        }
        const known = Array.isArray(metaOf(auth).models) ? metaOf(auth).models : []
        if (known.length) return Object.fromEntries(known.map((model) => modelEntry(model, base, npm)))
        return provider?.models ?? Object.fromEntries(seedEntries(base, npm))
      },
    },

    auth: authHook,

    // Cloudflare challenges clients that lie about being a browser: a
    // "Chrome/131" UA over a non-browser TLS stack gets an HTML 403, while an
    // honest client UA reaches the gateway (verified against the live site).
    // Keep every request carrying this UA, whatever the SDK would send.
    "chat.headers": async (input, output) => {
      // magpie calls every plugin's chat.headers for every provider's request:
      // without this guard, Cursor/Kiro/Qoder requests would go out with this
      // plugin's user agent and accept header.
      const owner = input?.model?.providerID ?? input?.provider?.info?.id ?? input?.provider?.id
      if (owner !== PROVIDER) return
      try {
        output.headers ??= {}
        output.headers["user-agent"] = `magpie-bailucode/${VERSION}`
        output.headers.accept ??= "application/json"
        Object.assign(output.headers, options.headers ?? {})
      } catch {}
    },
  }
}

// for tests
export const _internal = {
  PROVIDER,
  PROVIDER_NAME,
  BASE,
  KEY_PAGE,
  PROTOCOLS,
  SEED_MODELS,
  normalizeBase,
  modelEntry,
  seedEntries,
  modelIds,
  protocolOf,
  extractJson,
  extractBoot,
  quotaWindows,
  resetsAtFrom,
  fmtCN,
  fmtCredits,
  cookieHeader,
  profileHasSessionCookie,
  profileShowsPortal,
  workingKey,
  browserSignIn,
  browserExecutables,
  NO_BROWSER,
  SESSION_CANDIDATES,
}
