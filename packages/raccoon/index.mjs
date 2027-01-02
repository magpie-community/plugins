// OpenCode & Magpie provider plugin for SenseTime Raccoon (商汤小浣熊, xiaohuanxiong.com).
//
// Raccoon signs in through xiaohuanxiong.com's desktop authorization page
// (/code/authorize -> office-raccoon://auth/callback?code=...&state=...), or
// reads the live session Raccoon's desktop app keeps in its auth.json
// (read-only; desktopAuthCandidates lists where). Chats are OpenAI-compatible
// chat completions at /api/web/llm/v2/chat/completions.

import { createHash, createCipheriv, randomUUID, randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { homedir, release } from "node:os"
import { dirname, join } from "node:path"

const PROVIDER_ID = "raccoon"
// Exact short ids measured with magpie#7668's double-reasoning 400:
// the raccoon flash and flash-lite ids plus the issue's own -p spelling.
const FLASH68_RACCOON_IDS = new Set([
  "sn-sensenova-6-8-flash-lite", "sn-sensenova-6-8-flash", "sn-sensenova-6-8-flash-p",
])
const PROVIDER_NAME = "商汤小浣熊"
const NPM = "@ai-sdk/openai-compatible"

// www, not the bare domain: on some networks Volcengine's WAF in front of
// both turns away every request whose Host is the bare xiaohuanxiong.com
// (403, empty body) while www, the same service at the same address, is
// served (plugins#2429). RACCOON_MAIN_SITE_URL still overrides it.
const SITE = "https://www.xiaohuanxiong.com"
const mainOrigin = () => (process.env.RACCOON_MAIN_SITE_URL || SITE).replace(/\/+$/, "")
const authBase = () => (process.env.RACCOON_AUTH_API_BASE || `${mainOrigin()}/api/web/auth/v1`).replace(/\/+$/, "")
const llmBase = () => (process.env.RACCOON_LLM_BASE_URL || `${mainOrigin()}/api/web/llm/v2`).replace(/\/+$/, "")

const EARLY_MS = 60 * 1000
const LEAD_MS = 5 * 60 * 1000
const KEEP_RENEWED_MS = 60 * 1000
const CATALOG_TTL_MS = 10 * 60 * 1000

const desktopPlatform = (plat = process.platform) => (plat === "darwin" ? "desktop-mac" : "desktop-windows")
const desktopHeaders = () => ({
  "X-Client-Platform": desktopPlatform(),
  "X-Client-Version": "v1.0.0",
})

// ---- the desktop client's chat requests ---------------------------------------
//
// Raccoon's desktop client (1.3.0) sends its chats from its bundled agent
// (box-agent 1.0.7, Python 3.12.13 with openai-python 2.8.0's AsyncOpenAI):
// the SDK's own headers, and the host client's identity (box_agent.client_info
// headers_for_url, given by the app's buildBoxAgentClientInfo: its package
// name, desktop-<os>-<arch>, v<app version>, the system's version, channel
// "official"). A chat sent with an agent's User-Agent, or magpie's, names
// neither, while Raccoon's 200109 restriction ("非官方客户端访问", plugins#1839,
// plugins#2290) is about which client a request comes from. So a chat goes
// with these, and nothing else the host or the agent put on it.
const CLIENT_APP_VERSION = "1.3.0"
const CLIENT_PACKAGE = "@raccoon/office-desktop"
const OPENAI_PYTHON = "2.8.0"
const CPYTHON = "3.12.13"
// box_agent.config LLMConfig.timeout, which the SDK names in every request
const READ_TIMEOUT_S = "1200.0"

// clientPlatform is buildBoxAgentClientInfo's normalizeDesktopPlatform.
const clientPlatform = (plat = process.platform, arch = process.arch) => {
  const os = plat === "darwin" ? "macos" : plat === "win32" ? "windows" : plat === "linux" ? "linux" : "unknown"
  const a = arch === "ia32" ? "x86" : ["x64", "arm", "arm64"].includes(arch) ? arch : "unknown"
  return `desktop-${os}-${a}`
}

// systemVersion is Electron's process.getSystemVersion(): macOS's product
// version as major.minor.patch (not the Darwin kernel's, which os.release()
// gives), and the kernel's release elsewhere (10.0.26100 on Windows).
let systemVersionRead
function systemVersion(plat = process.platform) {
  if (plat !== "darwin") return release().trim()
  if (systemVersionRead === undefined) {
    systemVersionRead = ""
    try {
      const plist = readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8")
      const v = /<key>ProductVersion<\/key>\s*<string>([0-9.]+)<\/string>/.exec(plist)?.[1] ?? ""
      const parts = v.split(".").filter(Boolean)
      if (parts.length) systemVersionRead = [...parts, "0", "0"].slice(0, 3).join(".")
    } catch {}
  }
  return systemVersionRead
}

// stainlessOS and stainlessArch are openai-python's platform names.
const stainlessOS = (plat = process.platform) =>
  plat === "darwin" ? "MacOS" : plat === "win32" ? "Windows" : plat === "linux" ? "Linux" : `Other:${plat}`
const stainlessArch = (arch = process.arch) =>
  arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : arch === "ia32" ? "x32" : arch === "arm" ? "arm" : `other:${arch}`

// clientChatHeaders are the headers the desktop client's chat request goes
// with, before its sign-in and its conversation's.
function clientChatHeaders(plat = process.platform, arch = process.arch) {
  const h = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": `AsyncOpenAI/Python ${OPENAI_PYTHON}`,
    "X-Stainless-Lang": "python",
    "X-Stainless-Package-Version": OPENAI_PYTHON,
    "X-Stainless-OS": stainlessOS(plat),
    "X-Stainless-Arch": stainlessArch(arch),
    "X-Stainless-Runtime": "CPython",
    "X-Stainless-Runtime-Version": CPYTHON,
    "X-Stainless-Async": "async:asyncio",
    "x-stainless-retry-count": "0",
    "x-stainless-read-timeout": READ_TIMEOUT_S,
    "x-client-name": CLIENT_PACKAGE,
    "x-client-platform": clientPlatform(plat, arch),
    "x-client-version": `v${CLIENT_APP_VERSION}`,
    "x-client-channel": "official",
  }
  const os = systemVersion(plat)
  if (os) h["x-client-os-version"] = os
  return h
}

const FALLBACK_MODELS = [
  { id: "raccoon-8c4485", name: "Raccoon-Work", context: 1_000_000, output: 100_000, images: true, reasoning: true, rate: 1, free: false },
  { id: "raccoon-19b265", name: "Raccoon-Work-260817-A", context: 1_000_000, output: 100_000, images: false, reasoning: true, rate: 1, free: false },
  { id: "raccoon-405a1c", name: "Raccoon-Work-260817-B", context: 1_000_000, output: 100_000, images: false, reasoning: false, rate: 1, free: false },
  { id: "sn-sensenova-6-8-flash", name: "SenseNova-6.8-Flash", context: 256_000, output: 63_999, images: true, reasoning: true, rate: 0, rateWas: 0.5, free: true },
  { id: "sn-sensenova-6-8-flash-lite", name: "SenseNova-6.8-Flash-Lite", context: 256_000, output: 63_999, images: true, reasoning: true, rate: 0, rateWas: 0.5, free: true },
  { id: "sn-glm-5-3", name: "GLM-5-3", context: 1_000_000, output: 100_000, images: true, reasoning: true, rate: 0.75, free: false },
  { id: "sn-kimi-k3", name: "Kimi-K3", context: 1_000_000, output: 100_000, images: true, reasoning: true, rate: 1, free: false },
  { id: "sn-glm-5-3-flash", name: "GLM-5-3-Flash", context: 1_000_000, output: 100_000, images: false, reasoning: true, rate: 0.2, free: false },
  { id: "sn-deepseek-v4-1-flash", name: "DeepSeek-V4.1-Flash", context: 1_000_000, output: 100_000, images: false, reasoning: true, rate: 0.25, free: false },
  { id: "raccoon-chat-ml-5-5", name: "Raccoon Chat (默认)", context: 180_000, output: 80_000, images: false, reasoning: true, rate: 1, free: false },
]

// ---- JWT helpers ------------------------------------------------------------

function stripBearer(value) {
  return String(value ?? "").trim().replace(/^Bearer\s+/i, "").trim()
}

function decodeJwtClaims(token) {
  const raw = stripBearer(token)
  const parts = raw.split(".")
  if (parts.length < 2 || !parts[1]) return null
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8")
    const obj = JSON.parse(json)
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null
  } catch {
    return null
  }
}

function jwtExpiryMs(token) {
  const claims = decodeJwtClaims(token)
  const exp = Number(claims?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

function hexIdToDecimal(val) {
  const raw = String(val ?? "").trim().replace(/^0x/i, "")
  if (!raw || !/^[0-9a-fA-F]+$/.test(raw)) return ""
  try {
    return BigInt("0x" + raw).toString(10)
  } catch {
    return ""
  }
}

function extractUserId(claims) {
  if (!claims) return ""
  for (const k of ["sid", "iss"]) {
    const dec = hexIdToDecimal(claims[k])
    if (dec) return dec
  }
  for (const k of ["sub", "id", "user_id"]) {
    const s = String(claims[k] ?? "").trim()
    if (s) return s
  }
  return ""
}

function extractDisplayName(claims) {
  return String(claims?.name ?? "").trim()
}

// ---- the card's name --------------------------------------------------------

/**
 * A phone number as the cards show it: `86 13800138000` / `0086-…` / bare /
 * already masked → `138****8000`.
 */
function maskPhone(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "")
  if (digits.startsWith("0086") && digits.length - 4 >= 7) digits = digits.slice(4)
  else if (digits.startsWith("86") && digits.length - 2 >= 7) digits = digits.slice(2)
  // a phone is 11 digits; a shorter run is not a number to mask
  if (digits.length < 11) return ""
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`
}

// One read per token, re-read after PHONE_TTL_MS; stale entries are dropped
// when the map passes PHONE_CAP, so it does not grow for the life of the host.
const PHONE_CAP = 2048
const phoneByToken = new Map()
const PHONE_TTL_MS = 6 * 60 * 60 * 1000

/**
 * The account's own phone number, read from the web API with the token the
 * sign-in already holds (`GET /api/web/auth/v1/user_info` answers `data.phone`,
 * measured `13800138000` on an `sms`-registered account).
 *
 * The JWT names the signer only by `Raccoon-pu-<uuid>` — an id, not a name —
 * so the card used to show that string. Best effort: no token, a refusal or an
 * answer without a number leaves the JWT's name on the card, and never costs a
 * sign-in.
 */
async function accountPhoneOf(access) {
  const token = stripBearer(access)
  if (!token) return ""
  const hit = phoneByToken.get(token)
  if (hit && Date.now() - hit.at < PHONE_TTL_MS) return hit.phone
  try {
    const res = await fetch(`${mainOrigin()}/api/web/auth/v1/user_info`, {
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) return ""
    const payload = await res.json().catch(() => null)
    const phone = maskPhone(payload?.data?.phone)
    if (phone) {
      if (phoneByToken.size >= PHONE_CAP) {
        for (const [k, v] of phoneByToken) if (Date.now() - v.at >= PHONE_TTL_MS) phoneByToken.delete(k)
        if (phoneByToken.size >= PHONE_CAP * 2) phoneByToken.clear()
      }
      phoneByToken.set(token, { at: Date.now(), phone })
    }
    return phone
  } catch {
    return ""
  }
}

function vendorErrorText(payload, fallback) {
  for (const k of ["details", "message", "msg"]) {
    if (typeof payload?.[k] === "string" && payload[k].trim()) return payload[k].trim()
  }
  if (typeof payload?.error?.message === "string" && payload.error.message.trim()) {
    return payload.error.message.trim()
  }
  return fallback
}

// replySaid is what a reply's body says when vendorErrorText finds no message
// in its JSON: the first ~200 characters of a body that isn't JSON, an HTML
// page's tags dropped and whitespace collapsed, a token-like run masked. A
// failed check-in's card and magpie's log then say more than the status
// (plugins#2342). "" for an empty body and for one that is JSON, which read
// as before.
const SAID_MAX = 200
const HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  plus: "+",
  sol: "/",
  equals: "=",
  bsol: "\\",
  percnt: "%",
  colon: ":",
  semi: ";",
  comma: ",",
  period: ".",
  lowbar: "_",
  hyphen: "-",
  dash: "-",
  tilde: "~",
  quest: "?",
  num: "#",
}

function decodeHtmlOnce(text) {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (full, dec, hex, named) => {
    if (dec !== undefined) {
      const cp = Number(dec)
      return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16)
      return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    return HTML_ENTITIES[named.toLowerCase()] ?? full
  })
}

function decodeHtmlEntities(text) {
  const s = String(text ?? "")
  if (!s.includes("&")) return s
  const once = decodeHtmlOnce(s)
  return once.includes("&") ? decodeHtmlOnce(once) : once
}

function secretForms(secret) {
  const bases = new Set()
  const s = String(secret ?? "").trim()
  if (s.length >= 8) bases.add(s)
  if (/%[0-9a-f]{2}/i.test(s)) {
    try {
      const dec = decodeURIComponent(s).trim()
      if (dec.length >= 8) bases.add(dec)
    } catch {}
  }
  const forms = new Set()
  for (const base of bases) {
    const jsonEsc = JSON.stringify(base).slice(1, -1)
    const uriComp = encodeURIComponent(base)
    const uri = encodeURI(base)
    for (const f of [
      base,
      base.replaceAll("/", "\\/"),
      jsonEsc,
      jsonEsc.replaceAll("/", "\\/"),
      uriComp,
      uriComp.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
      uriComp.replaceAll("%20", "+"),
      uri,
      uri.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
    ]) {
      if (f.length >= 8) forms.add(f)
    }
  }
  return [...forms].sort((a, b) => b.length - a.length)
}

function maskSaid(text, secret, max = SAID_MAX) {
  let said = decodeHtmlEntities(text).replace(/\s+/g, " ").trim()
  if (!said) return ""
  for (const form of secretForms(secret)) said = said.replaceAll(form, "…")
  said = said
    .replace(/eyJ[A-Za-z0-9_-]{6,}(?:\.|%2[eE])[A-Za-z0-9_-]{6,}(?:(?:\.|%2[eE])[A-Za-z0-9_-]*)?/g, "…")
    .replace(/\b(bearer)(?:\s|%20)+[^\s"'\\,<>;）)]+/gi, "$1 …")
  return said.length > max ? `${said.slice(0, max).trimEnd()}…` : said
}

function replySaid(text, secret) {
  const raw = String(text ?? "").trim()
  if (!raw) return ""
  try {
    JSON.parse(raw)
    return ""
  } catch {}
  const head = raw.slice(0, 16384) // a page's start is enough for its first words
  const plain = /^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : head
  return maskSaid(plain, secret)
}

// vendorSaid is vendorErrorText's words, and what the reply's body says when
// it has none of them.
function vendorSaid(payload, fallback, text, secret) {
  const fromJson = vendorErrorText(payload, "")
  const said = fromJson ? maskSaid(fromJson, secret) : fallback
  const more = replySaid(text, secret)
  return more ? `${said}：${more}` : said
}

// ---- Upstream 403 classification & per-account cooldowns --------------------
//
// An empty HTTP 403 is an edge/WAF refusal, not Raccoon's model-service denial
// (200114), and neither is an expired sign-in. They stay 403 and never refresh
// or retry. The account is rested here so a host that asks again at once does
// not turn one refusal into a burst; the first truly concurrent batch can still
// get through before the refusal has been recorded.
const NO_SERVICE_CODE = 200114
const DENIED_CATEGORY = Object.freeze({
  EDGE: "upstream_edge_denied",
  MODEL_SERVICE: "upstream_model_service_denied",
  BODY_UNREADABLE: "upstream_body_unreadable",
})
const DENIED_COOLDOWN_MS = Object.freeze({
  [DENIED_CATEGORY.EDGE]: 60_000,
  [DENIED_CATEGORY.MODEL_SERVICE]: 5 * 60_000,
})
const DENIED_MAX_ACCOUNTS = 32
const deniedCooldowns = new Map()

// Only short opaque trace ids are copied. Upstream headers are never logged,
// and values that could be a token or URL are not echoed.
function requestIdOf(res) {
  for (const name of ["x-request-id", "x-correlation-id", "x-amzn-requestid"]) {
    const value = String(res?.headers?.get?.(name) ?? "").trim()
    if (/^[A-Za-z0-9_-]{8,128}$/.test(value) && !/^eyJ/i.test(value)) return value
  }
  return undefined
}

function plainSaid(text) {
  const head = String(text ?? "").trim().slice(0, 16384)
  return head
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function safeVendorSaid(payload, fallback, text, secret) {
  const fromJson = vendorErrorText(payload, "")
  const raw = decodeHtmlEntities(fromJson || replySaid(text, secret) || fallback)
  const said = maskSaid(plainSaid(raw), secret)
  return plainSaid(said) || fallback
}

function unreadableDenied(res) {
  return {
    category: DENIED_CATEGORY.BODY_UNREADABLE,
    message: `HTTP 403 [${DENIED_CATEGORY.BODY_UNREADABLE}] 无法读取上游响应正文`,
    requestId: requestIdOf(res),
  }
}

// classify403 reads only a clone, and only for a 403. A successful stream is
// never touched. null means an ordinary 403 that keeps Raccoon's original answer.
async function classify403(res, secret = "", textOverride) {
  if (res?.status !== 403) return null
  let text = ""
  if (textOverride !== undefined) {
    text = String(textOverride ?? "")
  } else {
    try {
      text = await res.clone().text()
    } catch {
      return unreadableDenied(res)
    }
  }
  const requestId = requestIdOf(res)
  if (!text.trim()) {
    return {
      category: DENIED_CATEGORY.EDGE,
      message: `HTTP 403 [${DENIED_CATEGORY.EDGE}] 上游边缘节点拒绝请求（空响应）`,
      requestId,
    }
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  const modelService = [payload?.code, payload?.error?.code].some(
    (code) => code != null && String(code).trim() === String(NO_SERVICE_CODE),
  )
  if (!modelService) return null
  const said = safeVendorSaid(payload, "当前请求无权访问模型服务", text, secret)
  return {
    category: DENIED_CATEGORY.MODEL_SERVICE,
    upstreamCode: NO_SERVICE_CODE,
    message: `HTTP ${res.status} [${NO_SERVICE_CODE}] 上游拒绝模型服务：${said}`,
    requestId,
  }
}

function deniedError(denied, extra = {}) {
  const err = new Error(denied.message)
  err.status = 403
  err.category = denied.category
  err.code = denied.upstreamCode ?? denied.category
  if (denied.requestId) err.requestId = denied.requestId
  return Object.assign(err, extra)
}

function deniedResponse(denied, signInState, extra = {}) {
  const remaining = Math.max(0, Number(extra.cooldownRemainingMs) || 0)
  const message = remaining > 0 ? `${denied.message}（账号冷却中，约 ${Math.ceil(remaining / 1000)} 秒后可探测）` : denied.message
  const error = {
    message,
    type: denied.category,
    code: denied.upstreamCode ?? denied.category,
    category: denied.category,
  }
  if (denied.upstreamCode != null) error.upstream_code = denied.upstreamCode
  if (denied.requestId) error.request_id = denied.requestId
  if (extra.cooldownUntil) error.cooldown_until = new Date(extra.cooldownUntil).toISOString()
  if (remaining > 0) error.cooldown_remaining_ms = remaining
  return new Response(JSON.stringify({ error }), {
    status: 403,
    headers: {
      "Content-Type": "application/json",
      "X-Magpie-Sign-In": signInState,
    },
  })
}

function activeDenied(accountKey, now = Date.now()) {
  if (!accountKey) return null
  const kept = deniedCooldowns.get(accountKey)
  if (!kept) return null
  if (kept.until <= now) {
    if (deniedCooldowns.get(accountKey) === kept) deniedCooldowns.delete(accountKey)
    return null
  }
  return kept
}

function noteDenied(accountKey, denied, now = Date.now()) {
  if (!accountKey) return null
  const cooldownMs = DENIED_COOLDOWN_MS[denied.category]
  if (!cooldownMs) return null
  const previous = deniedCooldowns.get(accountKey)
  if (previous && previous.until > now + cooldownMs) return previous
  const kept = { ...denied, cooldownMs, until: now + cooldownMs }
  deniedCooldowns.delete(accountKey)
  deniedCooldowns.set(accountKey, kept)
  while (deniedCooldowns.size > DENIED_MAX_ACCOUNTS) deniedCooldowns.delete(deniedCooldowns.keys().next().value)
  return kept
}

function clearDenied(accountKey) {
  if (accountKey) deniedCooldowns.delete(accountKey)
}

// ---- Desktop auth.json (read-only) ------------------------------------------
//
// The desktop app has moved this file between releases. Builds that keep a
// client profile (1.1.x) put the box-agent home inside it and write
// <profile>/agent/config/auth.json, with the profile at
//   Windows: %USERPROFILE%\.office-raccoon (moved there from %APPDATA%)
//   macOS:   ~/Library/Application Support/office-raccoon
// (clientProfile.ts: openDefaultClientProfile, app.getPath("appData")).
// Older installs, and a profile the app still treats as legacy user data,
// keep ~/.box-agent/config/auth.json. Every layout is read, the profile ones
// first, so either build is picked up without an env override.

// The arguments are for tests: Bun reads homedir() once, at start.
function appDataDir(home, platform, env) {
  if (platform === "win32") return String(env.APPDATA ?? "").trim() || join(home, "AppData", "Roaming")
  if (platform === "darwin") return join(home, "Library", "Application Support")
  return String(env.XDG_CONFIG_HOME ?? "").trim() || join(home, ".config")
}

function desktopAuthCandidates(home = homedir(), platform = process.platform, env = process.env) {
  for (const envKey of ["RACCOON_BOX_AGENT_CONFIG_DIR", "BOX_AGENT_CONFIG_DIR"]) {
    const v = String(env[envKey] ?? "").trim()
    if (v) return [join(v, "auth.json")]
  }
  const profiles = [join(appDataDir(home, platform, env), "office-raccoon")]
  if (platform === "win32") profiles.unshift(join(home, ".office-raccoon"))
  return [
    ...profiles.map((p) => join(p, "agent", "config", "auth.json")),
    join(home, ".box-agent", "config", "auth.json"),
  ]
}

// The first candidate that is a file, else the first (which then reads as
// not signed in).
function desktopAuthPath(candidates = desktopAuthCandidates()) {
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return candidates[0]
}

function readDesktopAuth() {
  const p = desktopAuthPath()
  try {
    const st = statSync(p)
    if (!st.isFile() || st.size <= 0 || st.size > 256 * 1024) return null
    const raw = JSON.parse(readFileSync(p, "utf8"))
    const access = stripBearer(raw?.access_token)
    if (!access) return null
    const claims = decodeJwtClaims(access)
    const uid = extractUserId(claims)
    const name = extractDisplayName(claims)
    const expires = jwtExpiryMs(access)
    return {
      access,
      refresh: "",
      expires,
      uid,
      name: name || (uid ? `Raccoon-${uid}` : PROVIDER_NAME),
      source: "desktop",
    }
  } catch {
    return null
  }
}

// ---- Token refresh (single-flight) ------------------------------------------

const renewing = new Map()
const renewed = new Map()

async function callRefreshApi(refreshToken) {
  const res = await fetch(`${authBase()}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let payload = {}
  try {
    payload = JSON.parse(text) ?? {}
  } catch {}
  if (!res.ok) {
    const msg = vendorSaid(payload, `HTTP ${res.status}`, text, refreshToken)
    const err = new Error(`商汤小浣熊刷新 Token 失败: ${msg}`)
    if (res.status >= 400 && res.status < 500) err.signIn = "expired"
    throw err
  }
  const data = payload?.data ?? {}
  const access = stripBearer(data?.access_token)
  if (!access) {
    const fromJson = vendorErrorText(payload, "")
    const msg = (fromJson ? maskSaid(fromJson, refreshToken) : "") || "未返回新 Token"
    const err = new Error(`商汤小浣熊刷新 Token 失败: ${msg}`)
    err.signIn = "expired"
    throw err
  }
  const refresh = stripBearer(data?.refresh_token) || refreshToken
  const expires = jwtExpiryMs(access)
  const claims = decodeJwtClaims(access)
  const uid = extractUserId(claims)
  const name = extractDisplayName(claims)
  return { access, refresh, expires, ...(uid ? { uid } : {}), ...(name ? { name } : {}) }
}

async function renewToken(a, save) {
  const key = a.refresh
  // a browser sign-in's refresh token is its access token, and Raccoon hands
  // the same one back (plugins#2827): nothing to save
  const keep = async (next) => {
    const merged = { ...a, ...next }
    if (next.access !== a.access || next.refresh !== a.refresh) await save?.(merged)
    return merged
  }
  const done = renewed.get(key)
  if (done && Date.now() - done.at < KEEP_RENEWED_MS) return keep(done.next)
  let r = renewing.get(key)
  if (!r) {
    r = (async () => {
      const next = await callRefreshApi(a.refresh)
      renewed.set(key, { next, at: Date.now() })
      return next
    })().finally(() => renewing.delete(key))
    renewing.set(key, r)
  }
  return keep(await r)
}

// SETTLE_MS are the waits, one after another, for a save another process
// of magpie's may be making when Raccoon turned a refresh token away: the
// two spent it at once, and the one Raccoon answered saves what it got a
// moment after. The sign-in is expired only once the store still holds the
// token turned away after them (plugins#1909).
const SETTLE_MS = [250, 500, 750]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// storedNewer is the sign-in as stored now when it holds a refresh token
// other than those named (spent ones), waiting SETTLE_MS for one; else
// undefined.
async function storedNewer(getAuth, ...spent) {
  for (const ms of [0, ..._internal.settleMs]) {
    if (ms) await sleep(ms)
    const now = await getAuth().catch(() => undefined)
    if (now?.type === "oauth" && now.refresh && now.source !== "desktop" && !spent.includes(now.refresh)) return now
  }
}

// unsaved is the renewals whose save failed, by the refresh token the store
// held (the one each spent): while the store still holds it, the renewal is
// used and saved again. Another renewal saved meanwhile stands.
const unsaved = new Map()

// saveRenewed keeps a renewed sign-in, tried three times: Raccoon has spent
// the refresh token it replaces, so one that never reaches the store signs
// the account out at the next start (plugins#1909). One that fails is said
// in magpie's log and kept in unsaved. true when saved, false when not,
// undefined with no store.
async function saveRenewed(client, body, spent) {
  if (typeof client?.auth?.set !== "function") return undefined
  let why
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(100 * i)
    try {
      await client.auth.set({ path: { id: PROVIDER_ID }, body })
      return true
    } catch (e) {
      why = e
    }
  }
  try {
    await client.app?.log?.({ body: { service: PROVIDER_ID, level: "error", message: `saving the renewed Raccoon sign-in: ${why?.message ?? why}; tried again at its next use` } })
  } catch {}
  if (spent) {
    // a renewal of an unsaved one: the store holds the token the first spent
    for (const [k, v] of unsaved) if (v.refresh === spent) unsaved.set(k, body)
    unsaved.set(spent, body)
    while (unsaved.size > 32) unsaved.delete(unsaved.keys().next().value)
  }
  return false
}

function isStale(a, marginMs = EARLY_MS) {
  const exp = Number(a?.expires) || jwtExpiryMs(a?.access)
  return exp > 0 && Date.now() >= exp - marginMs
}

// Desktop sign-in is strictly read-only: never write the app's auth.json
// and never spend the desktop app's refresh token. The app holds one account
// at a time, so a seat keeps the token it was signed in with, saved on its own
// record through the client (as kiro does), and reads the app only to take a
// newer token for that same account. The app's current account never stands in
// for a seat it does not name: a seat answered with another account's token
// was billed to the wrong account and reported that account's credits, with
// nothing anywhere saying so (plugins #166).
//
// sameAccount says whether a seat names the account the app holds now. A uid
// the read token does not carry never agrees: the seat's own token is used, or
// the seat asks to be signed in again, rather than being answered with
// credentials it cannot be shown to own. A seat that names no account at all
// has nothing to protect and means the app's own account.
function sameAccount(seat, read) {
  if (!read) return false
  if (seat?.uid) return !!read.uid && String(seat.uid) === String(read.uid)
  // accountId is the identity, as on main: the seat's own name is what the
  // app's read carries for the same account.
  if (seat?.accountId) return !!read.name && String(seat.accountId) === String(read.name)
  return true
}

// ---- Phone + password sign-in ------------------------------------------------
// The login page encrypts phone and password with AES-CFB using config.publicKey
// (senseraccoon2023) and base64(IV + ciphertext), no padding.
const PASSWORD_PUBLIC_KEY = "senseraccoon2023"

function encryptCredential(value, key = PASSWORD_PUBLIC_KEY) {
  const raw = Buffer.from(String(key), "utf8")
  if (![16, 24, 32].includes(raw.length)) throw new Error("INVALID_ENCRYPTION_CONFIG")
  const iv = randomBytes(16)
  const cipher = createCipheriv(`aes-${raw.length * 8}-cfb`, raw, iv)
  return Buffer.concat([iv, cipher.update(String(value), "utf8"), cipher.final()]).toString("base64")
}

// The nation codes the password endpoint takes: the login page's own
// regions list (中国大陆 / 中国香港 / 中国澳门 / 日本), and nothing else —
// every other code answers COMMON_NATION_CODE_UNSUPPORTED. Longest first,
// so +852 is read as +852 and not +85.
const NATION_CODES = ["+852", "+853", "+86", "+81"]
const DEFAULT_NATION = "+86"

// Splits what a person types into the code the vendor wants and the number
// after it. A listed code is taken as a whole; a number with no + is the
// mainland's. Any other code is reported rather than truncated to its first
// digit — "+44…" used to split as +4 and "+886…" as +8, which the endpoint
// then refused as an unsupported nation code while naming a code the person
// never typed.
function splitPhone(raw) {
  const text = String(raw ?? "").trim().replace(/[\s-]/g, "")
  if (!text.startsWith("+")) {
    if (!/^\d{6,15}$/.test(text)) throw new Error("手机号格式不正确")
    return { nation: DEFAULT_NATION, phone: text }
  }
  for (const code of NATION_CODES) {
    if (!text.startsWith(code)) continue
    const phone = text.slice(code.length)
    if (!/^\d{6,15}$/.test(phone)) throw new Error("手机号格式不正确")
    return { nation: code, phone }
  }
  // The typed code is not guessed: a greedy +\d{1,3} would read +16505551234
  // as +165. The number as typed is what the message shows.
  throw new Error(`商汤小浣熊的密码登录只支持 ${NATION_CODES.join(" / ")}，不支持 ${text}`)
}

async function passwordSignIn(rawPhone, password) {
  const { nation, phone } = splitPhone(rawPhone)
  if (!password) throw new Error("密码不能为空")
  const res = await fetch(`${mainOrigin()}/api/iam/v1/auth/login/password/phone`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: mainOrigin(), Referer: `${mainOrigin()}/login` },
    body: JSON.stringify({ nation_code: nation, phone: encryptCredential(phone), password: encryptCredential(password) }),
    signal: AbortSignal.timeout(30_000),
  })
  const payload = await res.json().catch(() => ({}))
  const data = payload?.data ?? {}
  const access = stripBearer(data?.access_token)
  if (!res.ok || !access) throw new Error(vendorErrorText(payload, `手机号密码登录失败 (HTTP ${res.status})`))
  return toSuccessAuth(access, stripBearer(data?.refresh_token))
}


// opts.getAuth reads the store again (the request path, usage, checkin): a
// refresh token Raccoon turned away is then waited on for another process's
// save. opts.host is magpie's auth.refresh, which saves what it gives itself.
async function currentAuth(client, auth, force = false, opts = {}) {
  if (auth?.source === "desktop") {
    const d = readDesktopAuth()
    // the app holds this seat's account: its token is the newest there is,
    // and a seat asked again after a refusal takes it
    if (sameAccount(auth, d) && !isStale(d, EARLY_MS)) {
      let next = { ...auth, ...d }
      if (d.access && d.access !== auth.access) {
        // A desktop seat stored by an earlier version is named `Raccoon-pu-…`:
        // when the app's token changes, read the phone and keep it on the
        // record (magpie replaces an account only at sign-in, merging fields
        // on renewal).
        const phone = await accountPhoneOf(d.access)
        if (phone) next = { ...next, phone, cardName: phone }
        try {
          await client?.auth?.set?.({ path: { id: PROVIDER_ID }, body: next })
        } catch {}
      }
      return { a: next, didRenew: false }
    }
    // the app holds another account, or none: this seat goes on with the
    // token it was signed in with until that token ends
    if (!force && auth.access && !isStale(auth, EARLY_MS)) return { a: { ...auth }, didRenew: false }
    if (sameAccount(auth, d)) {
      const err = new Error("商汤小浣熊桌面端登录态已过期，请打开商汤小浣熊客户端重新登录")
      err.signIn = "expired"
      throw err
    }
    const err = new Error(
      d ? "商汤小浣熊桌面端已切换为其他账号，请重新登录" : "商汤小浣熊桌面端未登录，请打开商汤小浣熊客户端登录",
    )
    err.signIn = "expired"
    throw err
  }

  const save = opts.host
    ? async (body) => {
        try {
          await client?.auth?.set?.({ path: { id: PROVIDER_ID }, body })
        } catch {}
      }
    : (body) => saveRenewed(client, body, auth.refresh)
  // a renewal whose save failed: saved now, the store still holding the
  // token it spent; magpie's auth.refresh (host) is given it to save
  let base = auth
  const left = auth.refresh ? unsaved.get(auth.refresh) : undefined
  if (left) {
    base = { ...auth, ...left }
    if (!opts.host && (await saveRenewed(client, base, auth.refresh))) unsaved.delete(auth.refresh)
  }
  let a = { ...base }
  for (let i = 0; i < 8 && a.refresh; i++) {
    const d = renewed.get(a.refresh)
    if (!d || Date.now() - d.at >= KEEP_RENEWED_MS) break
    a = { ...a, ...d.next }
  }
  if (!a.expires && a.access) a.expires = jwtExpiryMs(a.access)
  const alreadyRenewed = a.access !== auth.access || a.refresh !== auth.refresh
  if ((alreadyRenewed || !force) && !isStale(a, EARLY_MS)) {
    if (a.access !== base.access || a.refresh !== base.refresh) await save(a)
    return { a, didRenew: alreadyRenewed }
  }
  if (!a.refresh) {
    if (!force && a.access && (!a.expires || Date.now() < a.expires)) return { a, didRenew: alreadyRenewed }
    const err = new Error("商汤小浣熊登录态已过期且无 refresh_token，请重新登录")
    err.signIn = "expired"
    throw err
  }
  let next
  try {
    next = await renewToken(a, save)
    // handed back what has ended: Raccoon has no newer one to give (#2827)
    if (isStale(next, 0)) {
      const err = new Error("商汤小浣熊登录已到期，小浣熊没有签发新 Token，无法自动续期，请重新登录")
      err.signIn = "expired"
      throw err
    }
  } catch (e) {
    // spent by someone else (another process of magpie's), who saved the
    // new one, or is saving it: that one is used. Expired only when the
    // store still holds the one turned away (plugins#1909).
    const again = opts.again ?? 0
    const now = e?.signIn === "expired" && opts.getAuth && again < 3 ? await storedNewer(opts.getAuth, a.refresh, auth.refresh) : undefined
    if (!now) throw e
    const theirs = await currentAuth(client, now, false, { ...opts, again: again + 1 })
    return { a: theirs.a, didRenew: true }
  }
  // the same token back is no renewal: it is used to its end, and magpie
  // isn't told the sign-in was renewed (plugins#2827)
  return { a: next, didRenew: alreadyRenewed || next.access !== a.access }
}

// ---- Models catalog ---------------------------------------------------------

//
// The catalog is the account's own. Raccoon lists a paid account's models with
// a "-p" suffix on every id (`sn-qwen4-max-p`) and a free account's without one
// (`sn-kimi-k3-1-pro`), and a paid account is listed models a free one is not
// (`sn-qwen4-max`). magpie asks each account's list with that account's own
// sign-in (host.js: `ph.models(given, { auth: authCopy(k) })`) and tries the
// accounts that list a model first, so one account's list must never answer for
// another: a cache shared by every account gave the free account's bare ids to
// the paid ones, and the paid ones' `-p` ids to it, for as long as the entry
// was fresh.
const CATALOG_MAX_ACCOUNTS = 32
// catalogs keeps each account's list: `${base}\n${accountKey}` → { models, at }.
const catalogs = new Map()
// catalogPending is the read under way for a key, so two asks share one fetch.
const catalogPending = new Map()
// kinds are the spellings of catalog this host has read: "paid" for one that
// puts "-p" on its ids, "free" for one that does not. A model is listed once,
// without the suffix, only once both have been read: with one kind alone the
// vendor's own ids say everything, and nothing a user picked changes.
const kinds = new Set()
// kindsWait is how long a listing waits for the other kind to be read. The host
// asks every account side by side, so a second account's catalog lands within a
// moment of the first; the wait keeps a listing from depending on which was read
// first. A host with one kind alone waits it out, once a listing.
const kindsWait = { ms: 150 }

// accountKeyOf names the account a sign-in belongs to without keeping its
// token: the account's own id or uid when the record has one, the JWT's user id
// when only the token names it, else a digest of the access token. A renewed
// token therefore does not lose the account's cooldown or catalog.
function accountKeyOf(a) {
  const id = String(a?.accountId ?? a?.uid ?? "").trim()
  if (id) return id
  const access = stripBearer(a?.access ?? "")
  const claimsId = extractUserId(decodeJwtClaims(access))
  if (claimsId) return claimsId
  return access ? createHash("sha256").update(access).digest("hex").slice(0, 16) : ""
}

const catalogKey = (base, accountKey) => `${base}\n${accountKey}`

function keepCatalog(key, models) {
  catalogs.delete(key)
  catalogs.set(key, { models, at: Date.now() })
  // the least recently read accounts go first when the map is full
  while (catalogs.size > CATALOG_MAX_ACCOUNTS) catalogs.delete(catalogs.keys().next().value)
}

// catalogOf is the account's own list as last read, or null when none was.
function catalogOf(accountKey) {
  return catalogs.get(catalogKey(llmBase(), accountKey))?.models ?? null
}

// outputsNamed remembers the models whose output limit the vendor's catalog
// names, as apart from the 64,000 a catalog that names none is given.
const outputsNamed = new WeakSet()

function numOf(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.trim()) : NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

// ---- thinking levels --------------------------------------------------------
//
// The vendor does not take OpenAI's reasoning_effort: it takes a private field,
// raccoon_thinking_level, whose values are level_1 ... level_5 and whose valid set
// differs per model (a model may publish level_1/level_3/level_5 or
// level_1/level_2/level_4/level_5). The catalog publishes both in
// params.raccoon_thinking, so the levels are read from it rather than guessed.

// EFFORT_LEVEL is the level each effort name means, straight off the vendor's own
// labels: level_1 Minimal, level_2 Low, level_3 Medium, level_4 High, level_5 Max.
// A model that publishes all five gets a one-to-one mapping.
const EFFORT_NAMES = ["minimal", "low", "medium", "high", "max"]
const EFFORT_LEVEL = { minimal: 1, low: 2, medium: 3, high: 4, max: 5, xhigh: 5 }

function normalizeRaccoonThinking(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const levels = (Array.isArray(raw.display_levels) ? raw.display_levels : [])
    .map((l) => {
      const value = String(l?.value ?? l?.level ?? "").trim()
      const label = String(l?.label ?? "").trim()
      return value ? { value, label } : null
    })
    .filter(Boolean)
  const supported = raw.supported === true
  const canDisable = raw.can_disable === true
  const defaultLevel = String(raw.default_level ?? "").trim()
  if (!supported && !levels.length) return null
  return { supported, canDisable, defaultLevel, levels }
}

// levelNumber reads the N of level_N, so a model that skips a level still sorts.
function levelNumber(value) {
  const m = /^level[_-]?(\d+)$/i.exec(String(value ?? "").trim())
  return m ? Number(m[1]) : NaN
}

function levelsOf(thinking) {
  return [...(thinking?.levels ?? [])].sort(
    (a, b) => (levelNumber(a.value) || 0) - (levelNumber(b.value) || 0),
  )
}

// levelForEffort turns an effort name into one of the levels this model
// publishes, or null when the model publishes none. A model missing the level an
// effort names (qwen4 has level_1/3/5, not 2 or 4) takes the next level up; when
// it publishes nothing above, the highest it has.
function levelForEffort(effort, thinking) {
  if (!thinking || !levelsOf(thinking).length) return null
  const name = String(effort ?? "").trim().toLowerCase()
  if (!name) return null
  if (name === "off" || name === "none") return thinking.canDisable ? "off" : null
  const ordered = levelsOf(thinking)
  // the name itself may be a level ("level_3"), its number ("3"), or a label ("Medium")
  const byName = ordered.find(
    (l) =>
      l.value.toLowerCase() === name ||
      (l.label && l.label.toLowerCase() === name) ||
      levelNumber(l.value) === Number(name),
  )
  if (byName) return byName.value
  const target = EFFORT_LEVEL[name]
  if (target === undefined) return null
  const numbers = ordered.map((l) => levelNumber(l.value))
  if (numbers.every((n) => Number.isFinite(n))) {
    const above = ordered.find((l) => levelNumber(l.value) >= target)
    if (above) return above.value
    return ordered[ordered.length - 1].value
  }
  // levels that are not level_N: fall back to their place in the sorted list
  const index = Math.round(((ordered.length - 1) * (target - 1)) / 4)
  return ordered[index]?.value ?? null
}

// objectParams gives every Chat Completions function tool whose parameters
// schema says no type the type a tool's arguments always have, an object, and
// an empty properties map when it has none. SenseTime answers a tool with
// `"parameters": {}` (what dsh sends for list_agents) with 400 "tools.N.
// function.parameters must be a JSON Schema of type object" (plugins#2768),
// so one argument-less tool fails the whole turn. A schema that names a type
// goes as given, and nothing below the root is touched. Returns whether the
// body changed.
function objectParams(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.tools)) return false
  let changed = false
  for (const tool of body.tools) {
    const fn = tool && typeof tool === "object" ? tool.function : null
    const p = fn && typeof fn === "object" ? fn.parameters : undefined
    if (!p || typeof p !== "object" || Array.isArray(p) || "type" in p) continue
    fn.parameters = { type: "object", ...p, ...(p.properties ? {} : { properties: {} }) }
    changed = true
  }
  return changed
}

// A tool whose schema's $refs lead back into themselves is refused before
// generation: 400 "tools[60].***.parameters contains cyclic $ref"
// (plugins#3066, a Gmail draft tool's recursive MIME parts). One such tool
// fails the whole turn though every other tool is usable, so a refused
// request is asked once more with the recursion cut. Only a tool that
// carries a cycle is rewritten; the others go out as they came. CYCLELESS
// are the models that refused one, whose later requests go that way from the
// start: a conversation sends its tools with every turn.
const CYCLELESS = new Set()
const CYCLIC_REF = /\bcyclic \$ref/i
// CYCLE_DEPTH is how many definitions of a cycle may stand inside each
// other. Four levels of MIME parts were taken (measured in #3066).
// DEEP_NODES is how much one tool may come to at more than a single level,
// for every turn pays for it: definitions that name each other many times over (an editor's 20 kinds
// of block, each holding any of them) would come to millions at four, so a
// tool past it is cut a level sooner. REF_NODES bounds the single level.
const CYCLE_DEPTH = 4
const DEEP_NODES = 1_000
const REF_NODES = 20_000

const isSchema = (v) => !!v && typeof v === "object" && !Array.isArray(v)
// a property may itself be named $ref: its value is a schema, no string
const refOf = (node) => (typeof node.$ref === "string" ? node.$ref : "")

// refTarget is what a pointer names inside the tool's own schema ("#",
// "#/$defs/X", "#/properties/parts/items"), undefined for anything else.
function refTarget(root, ref) {
  if (ref === "#") return root
  if (!ref.startsWith("#/")) return undefined
  let at = root
  for (const raw of ref.slice(2).split("/")) {
    let key = raw
    try {
      key = decodeURIComponent(raw)
    } catch {}
    key = key.replaceAll("~1", "/").replaceAll("~0", "~")
    if (!at || typeof at !== "object" || !Object.hasOwn(at, key)) return undefined
    at = at[key]
  }
  return isSchema(at) ? at : undefined
}

// cyclicRefs are a schema's pointers that lead back to themselves: a
// definition naming itself, or several naming each other.
function cyclicRefs(root) {
  const named = (node, into = new Set()) => {
    if (Array.isArray(node)) for (const v of node) named(v, into)
    else if (isSchema(node)) {
      if (refOf(node)) into.add(refOf(node))
      for (const v of Object.values(node)) named(v, into)
    }
    return into
  }
  const leads = new Map() // a pointer to those in what it names
  for (const todo = [...named(root)]; todo.length; ) {
    const ref = todo.pop()
    if (leads.has(ref)) continue
    leads.set(ref, named(refTarget(root, ref)))
    todo.push(...leads.get(ref))
  }
  const back = (ref) => {
    const been = new Set()
    for (const todo = [...leads.get(ref)]; todo.length; ) {
      const next = todo.pop()
      if (next === ref) return true
      if (been.has(next)) continue
      been.add(next)
      todo.push(...leads.get(next))
    }
    return false
  }
  return new Set([...leads.keys()].filter(back))
}

// uncycled is a tool's schema with what its pointers name written where they
// stood, the words beside a pointer kept over it, and no $ref left that could
// lead back. Past depth definitions of the cycle inside each other only the
// next one's type is said, and nothing where it has none, which allows
// anything there. The single level stops writing definitions out at REF_NODES.
function uncycled(schema, cyclic = cyclicRefs(schema)) {
  const { $defs, definitions, ...rest } = schema // nothing points at them after
  for (let depth = CYCLE_DEPTH; depth > 0; depth--) {
    let left = depth > 1 ? DEEP_NODES : REF_NODES
    const walk = (node, inside) => {
      if (Array.isArray(node)) return node.map((v) => walk(v, inside))
      if (!isSchema(node)) return node
      left--
      if (left < 0 && depth > 1) return {}
      const ref = refOf(node)
      const own = {}
      for (const [k, v] of Object.entries(node)) if (k !== "$ref" || !ref) own[k] = walk(v, inside)
      if (!ref) return own
      const at = ref === "#" ? rest : refTarget(schema, ref)
      if (!at) return own
      const turns = cyclic.has(ref)
      if (left < 0 || (turns && inside >= depth)) {
        const end = typeof at.type === "string" ? { type: at.type } : {}
        if (end.type === "array") end.items = {}
        return { ...end, ...own }
      }
      return { ...walk(at, turns ? inside + 1 : inside), ...own }
    }
    const out = walk(rest, 0)
    if (left >= 0 || depth === 1) return out
  }
}

// uncycledTools is a request body with the recursion of its tools cut, null
// when none recurses.
function uncycledTools(bodyText) {
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  if (!Array.isArray(body?.tools)) return null
  let changed = false
  for (const tool of body.tools) {
    const p = tool?.function?.parameters
    const cyclic = isSchema(p) ? cyclicRefs(p) : null
    if (!cyclic?.size) continue
    tool.function.parameters = uncycled(p, cyclic)
    changed = true
  }
  return changed ? JSON.stringify(body) : null
}

// applyThinkingLevel rewrites a request body for the vendor: the level is set for
// the effort asked for, and the effort name never goes out — the vendor reads it
// as a different knob and thinks measurably less when it sees one, so once the
// model's levels are known the field is dropped even when no level matches.
// Returns null when there is nothing to change.
function applyThinkingLevel(bodyText, thinking) {
  if (typeof bodyText !== "string" || !bodyText.trim()) return null
  if (!thinking || !levelsOf(thinking).length) return null
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null
  let changed = false
  const level = levelForEffort(body.reasoning_effort, thinking)
  if (level === "off") {
    // the vendor's "off" value does not stop a model that thinks by default
    // (measured on sn-deepseek-v4-1-flash-1017: "off" 452 tokens, no field 409),
    // so the best this can do is fall back to the model's own default.
    if ("raccoon_thinking_level" in body) {
      delete body.raccoon_thinking_level
      changed = true
    }
  } else if (level && body.raccoon_thinking_level !== level) {
    body.raccoon_thinking_level = level
    changed = true
  }
  if ("reasoning_effort" in body) {
    delete body.reasoning_effort
    changed = true
  }
  return changed ? JSON.stringify(body) : null
}

// variantsFor is the level picker a client reads: an effort name, or off, mapped
// to the field the vendor wants.
function variantsFor(thinking) {
  if (!thinking || !levelsOf(thinking).length) return {}
  const out = {}
  if (thinking.canDisable) out.off = {}
  for (const name of EFFORT_NAMES) {
    const level = levelForEffort(name, thinking)
    if (level && level !== "off") out[name] = { raccoon_thinking_level: level }
  }
  return out
}

// thinkingOf finds a model's levels in the cached catalog. Three spellings of the
// same model have to meet: the id the catalog carries (which some builds suffix
// with "-p"), the bare id a client asks for, and the id the gateway prefixes with
// its provider.
function thinkingOf(modelId, models) {
  const id = String(modelId ?? "").trim()
  if (!id) return null
  const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/-p$/, "")
  const wanted = norm(bare)
  if (!wanted) return null
  const hit = (models ?? []).find((m) => norm(m.id) === wanted)
  return hit?.thinking ?? null
}

// modelFor names the model an account's own catalog gives a request: the id as
// asked when the account lists it, the account's own spelling of it when it
// lists the other one (a paid account's "-p" id for a bare one, a free
// account's bare id for a "-p" one), and null when it lists neither. A
// gateway's provider prefix (`raccoon/…`) is not part of a vendor's id.
function modelFor(requestedModel, models) {
  const asked = String(requestedModel ?? "").trim()
  if (!asked) return null
  const bare = asked.includes("/") ? asked.slice(asked.lastIndexOf("/") + 1) : asked
  const ids = new Set((models ?? []).map((m) => String(m?.id ?? "")))
  if (ids.has(bare)) return asked
  const other = bare.endsWith("-p") ? bare.slice(0, -2) : `${bare}-p`
  return ids.has(other) ? other : null
}

// capOutput lowers a request's output limit to what the model takes. Raccoon
// refuses a chat whose `max_completion_tokens` is above the model's own
// `params.max_tokens` ("model[MiniMax-M4] does not support max tokens > 262144
// (2013)", measured; `max_tokens` is not checked, 4,194,304 was served), and an
// agent that asks for the window it was told — a routing group's 1M, pi-ai's 4M
// default — is then refused outright, with no other member tried. Only a limit
// the catalog names caps: the 64,000 a catalog that names none is given is a
// guess, and a guess never shortens a request. Returns true when the body changed.
function capOutput(body, model) {
  const limit = model?.output
  if (!body || typeof body !== "object" || !outputsNamed.has(model) || !Number.isFinite(limit) || limit <= 0) return false
  let changed = false
  for (const field of ["max_tokens", "max_completion_tokens"]) {
    if (typeof body[field] === "number" && body[field] > limit) {
      body[field] = limit
      changed = true
    }
  }
  return changed
}

// unservedAnswer says an account does not serve a model, in the words magpie
// reads as the model's own refusal (provider.ModelUnserved): a 403 or 404 that
// names the model, with nothing of a quota, a balance or a rate limit, fails the
// request over to the provider's next account and leaves the sign-in alone. A
// 401 for a model marked every account as needing a new sign-in (plugins#468).
function unservedAnswer(requestedModel, signInState) {
  const named = String(requestedModel ?? "").slice(0, 120)
  return new Response(
    JSON.stringify({
      error: {
        message: `商汤小浣熊: this account does not serve model ${named} (model_not_found)`,
        type: "invalid_request_error",
        code: "model_not_found",
        param: "model",
      },
    }),
    { status: 404, headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": signInState } },
  )
}

function parseCatalog(payload) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload
  const categories = Array.isArray(data?.categories) ? data.categories : []
  const seen = new Set()
  const out = []
  for (const cat of categories) {
    for (const entry of Array.isArray(cat?.models) ? cat.models : []) {
      const id = String(entry?.name || entry?.model_name || "").trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const codename = String(entry?.description ?? "").trim()
      const displayName = String(entry?.display_name ?? "").trim() || (codename && codename.length <= 64 ? codename : id)
      const tags = (Array.isArray(entry?.tags) ? entry.tags : []).map((t) => String(t ?? "").trim().toLowerCase()).filter(Boolean)
      const images = tags.some((t) => t === "vision" || t === "image" || t === "image-understanding")
      const context = Math.floor(numOf(entry?.context_window ?? entry?.contextWindow ?? entry?.params?.context_window ?? entry?.params?.contextWindow) || 200_000)
      const listedOutput = numOf(entry?.max_tokens ?? entry?.maxTokens ?? entry?.params?.max_tokens ?? entry?.params?.maxTokens)
      const output = Math.floor(listedOutput || 64_000)
      const baseRate = numOf(entry?.billing_multiplier)
      const effRate = numOf(entry?.billing_effective_multiplier)
      const rate = effRate ?? baseRate
      const free = rate === 0
      const rateWas = baseRate !== undefined && effRate !== undefined && effRate < baseRate ? baseRate : undefined
      // The catalog already says whether a model thinks and at which levels;
      // claiming thinking for every model is what #598 opened about. A catalog
      // that names no raccoon_thinking at all keeps the old claim, so nothing
      // regresses before the vendor serves the field.
      const rawThinking = entry?.params?.raccoon_thinking
      const thinking = normalizeRaccoonThinking(rawThinking)
      const declaresThinking = !!rawThinking && typeof rawThinking === "object" && !Array.isArray(rawThinking)
      const model = {
        id,
        name: displayName,
        context,
        output,
        images,
        reasoning: declaresThinking ? thinking?.supported === true : true,
        ...(thinking ? { thinking } : {}),
        free,
        ...(rate !== undefined ? { rate } : {}),
        ...(rateWas !== undefined ? { rateWas } : {}),
      }
      if (Number.isFinite(listedOutput)) outputsNamed.add(model)
      out.push(model)
    }
  }
  if (!seen.has("raccoon-chat-ml-5-5")) {
    out.push({ id: "raccoon-chat-ml-5-5", name: "Raccoon Chat (默认)", context: 180_000, output: 80_000, images: false, reasoning: true, rate: 1, free: false })
  }
  return out
}

// Raccoon refuses the model service itself with code 200114, HTTP 403
// "当前请求无权访问模型服务": on 2026-12-23 six accounts and Raccoon's own
// desktop client stopped getting a catalog while the balance, the sign-in and
// the account's other routes all answered 200 (plugins#2917). It is not the
// 429 family (200108 a rate limit, 200109 a restriction). The shared classifier
// above keeps its wording and rests only this account; an empty 403 is the
// separate edge refusal.

// catalogSaid is the refusal last logged, so a listing refreshed every few
// minutes doesn't repeat one line each time (plugins#2917).
let catalogSaid = ""

// refusedCatalog is the error for an answer that is no catalog. Classified 403s
// carry their category and per-account cooldown; every other failure keeps the
// catalog's existing status-only wording.
async function refusedCatalog(res, token = "", accountKey = "") {
  if (res.status === 403) {
    const denied = await classify403(res, token)
    if (denied) return deniedError(noteDenied(accountKey, denied) || denied)
  }
  const err = new Error(`HTTP ${res.status}`)
  err.category = "upstream_catalog_failed"
  return err
}

async function fetchLiveModels(token, accountKey = "", { refresh = false } = {}) {
  const base = llmBase()
  const key = catalogKey(base, accountKey)
  const denied = activeDenied(accountKey)
  if (denied) {
    throw deniedError(denied, {
      cooldownMs: denied.cooldownMs,
      cooldownUntil: denied.until,
      cooldownRemainingMs: Math.max(0, denied.until - Date.now()),
    })
  }
  const kept = catalogs.get(key)
  if (!refresh && kept && Date.now() - kept.at < CATALOG_TTL_MS) {
    noteKind(kept.models)
    return kept.models
  }
  const running = catalogPending.get(key)
  if (running) return running
  const read = (async () => {
    const headers = { Accept: "application/json" }
    if (token) headers.Authorization = "Bearer " + stripBearer(token)
    const res = await fetch(`${base}/model_catalog`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      const refused = await refusedCatalog(res, token, accountKey)
      if (refused.message !== catalogSaid) {
        catalogSaid = refused.message
        console.warn(`raccoon: the account's model list was refused (${refused.message}); serving the built-in list until it reads`)
      }
      throw refused
    }
    const payload = await res.json()
    const models = parseCatalog(payload)
    if (!models.length) throw new Error("empty catalog")
    catalogSaid = ""
    clearDenied(accountKey)
    noteKind(models)
    keepCatalog(key, models)
    return models
  })()
  catalogPending.set(key, read)
  try {
    return await read
  } finally {
    if (catalogPending.get(key) === read) catalogPending.delete(key)
  }
}

// noteKind records which spelling of catalog models is: the kind this host has
// now read.
function noteKind(models) {
  kinds.add((models ?? []).some((m) => /-p$/.test(String(m?.id ?? ""))) ? "paid" : "free")
}

// settled says whether both kinds have been read, waiting kindsWait.ms for the
// other one when only one has been: a listing that has read one kind alone keeps
// the vendor's ids, so it must not answer before the account asked beside it has
// had its moment to be read.
async function settled() {
  const until = Date.now() + kindsWait.ms
  while (kinds.size < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 10))
  return kinds.size >= 2
}

// warmCatalog reads the catalog for a chat request that arrives before any model
// listing. It waits at most WARM_WAIT_MS, and a read that failed is not tried
// again for WARM_RETRY_MS, so a slow or failing catalog never holds every
// request up for fetchLiveModels' 10s.
const WARM_WAIT_MS = 2_000
const WARM_RETRY_MS = 60_000
// catalogWarm keeps, per account, the read a chat is waiting for and when a read
// that failed may be tried again.
const catalogWarm = new Map()

async function warmCatalog(token, accountKey = "") {
  const key = catalogKey(llmBase(), accountKey)
  if (catalogs.has(key)) return
  let w = catalogWarm.get(key)
  if (!w) {
    w = { retryAt: 0, pending: null }
    catalogWarm.set(key, w)
    while (catalogWarm.size > CATALOG_MAX_ACCOUNTS) catalogWarm.delete(catalogWarm.keys().next().value)
  }
  if (!w.pending) {
    if (Date.now() < w.retryAt) return
    w.pending = fetchLiveModels(token, accountKey)
      .catch((e) => {
        w.retryAt = Date.now() + (Number(e?.cooldownMs) || WARM_RETRY_MS)
      })
      .finally(() => {
        w.pending = null
      })
  }
  let timer
  await Promise.race([w.pending, new Promise((r) => (timer = setTimeout(r, WARM_WAIT_MS)))])
  clearTimeout(timer)
}

// fellBack marks a list that isn't the account's own: magpie's plugin host
// reads Symbol.for("magpie.fellBack"), and never routes by such a list as
// if it were the account's plan (bitssly on X: a paid account left out of
// sn-kimi-k3-1-pro, which the defaults lack).
function fellBack(models) {
  return Object.assign({ ...(models ?? {}) }, { [Symbol.for("magpie.fellBack")]: true })
}

function configModels() {
  return Object.fromEntries(
    FALLBACK_MODELS.map((m) => [
      m.id,
      {
        name: m.name,
        limit: { context: m.context, output: m.output },
        tool_call: true,
        reasoning: !!m.reasoning,
        attachment: !!m.images,
        modalities: { input: m.images ? ["text", "image"] : ["text"], output: ["text"] },
        free: !!m.free,
        ...(m.rate !== undefined ? { rate: m.rate } : {}),
        ...(m.rateWas !== undefined ? { rateWas: m.rateWas } : {}),
      },
    ]),
  )
}

function runtimeModel(provider, m) {
  return {
    id: m.id,
    providerID: provider.id,
    name: m.name,
    api: { id: m.id, url: llmBase(), npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context ?? 0, output: m.output ?? 0 },
    capabilities: {
      temperature: true,
      reasoning: !!m.reasoning,
      attachment: !!m.images,
      toolcall: true,
      input: { text: true, image: !!m.images, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: variantsFor(m.thinking),
    free: !!m.free,
    ...(m.rate !== undefined ? { rate: m.rate } : {}),
    ...(m.rateWas !== undefined ? { rateWas: m.rateWas } : {}),
  }
}

// listedModels is an account's catalog as magpie lists it.
//
// With both kinds of account on this host (mixed), each model is listed once,
// under the id without the "-p" a paid account's catalog puts on every model.
// Raccoon gives a paid account `sn-kimi-k3-1-pro-p` and a free one
// `sn-kimi-k3-1-pro`; listed as the vendor spells them, one model is two in
// every picker, and a routing group has to be told which accounts may serve
// which. A request goes out as the serving account's own catalog spells it
// (modelFor), and a model only a paid account is given is listed by that
// account alone. Each model says it was listed by `<id>-p` before (`former`):
// a pick, a group member, a fallback or an agent's setting naming that id stays
// this model's, and the request reaches the loader under it. The host takes a
// model's entry from the first account that lists it, so an account whose own
// catalog never carried the `-p` says it too; an id no account lists is one no
// picker offers.
//
// With one kind alone, the vendor's ids are listed as they are: they say
// everything already, and nothing a user picked changes. A paid account's model
// then says the id without the suffix was its model's (`former`), the id a host
// that comes to hold both kinds lists it under. An account whose catalog carries
// both spellings of one model keeps the first of each kind.
function listedModels(provider, models, mixed) {
  const out = {}
  for (const m of models ?? []) {
    const vendorId = String(m?.id ?? "")
    const id = vendorId.replace(/-p$/, "")
    if (!id) continue
    if (mixed) {
      if (out[id]) continue
      out[id] = { ...runtimeModel(provider, { ...m, id }), former: [`${id}-p`] }
    } else {
      if (out[vendorId]) continue
      out[vendorId] = { ...runtimeModel(provider, m), ...(vendorId !== id ? { former: [id] } : {}) }
    }
  }
  return out
}

// ---- An account Raccoon restricted ------------------------------------------
//
// Raccoon answers a chat on an account its risk control flagged with code
// 200109, HTTP 429: "检测到异常调用或非官方客户端访问，账号已临时限制使用，限制将
// 在几小时后自动解除，期间不支持提前恢复" (plugins#1839). The account is out
// for "a few hours" and can't be let back sooner. Passed on bare, the 429
// named no time, so it read as a rate limit: the account was asked again a
// minute later, then every few minutes, each ask refused, and each one more
// "abnormal call" on an account already flagged for them.
//
// Answered instead as a 429 that says when it is back: resets_at (unix
// seconds) in the error, which magpie believes for hours (a Retry-After
// alone it holds to an hour), and Retry-After, for OpenCode and any agent
// that waits on it. Three hours: "几小时" is more than one or two, and with no
// early recovery a rest that ends too soon only adds refused asks; one more
// ask every three hours costs the account little, and magpie's Routing page
// lifts a rest at once for a user who knows it is back.
const RESTRICTED_CODE = 200109
const RESTRICTED_REST_S = 3 * 60 * 60

// restrictedSaid says a refusal's body is Raccoon's 200109: as its code, at
// the top or under error, or written in its words ("… [200109]").
function restrictedSaid(payload, text) {
  if ([payload?.code, payload?.error?.code].some((c) => c != null && String(c).trim() === String(RESTRICTED_CODE))) return true
  return text.includes(`[${RESTRICTED_CODE}]`)
}

// restrictedAnswer is the answer for res when it is Raccoon's 429 with code
// 200109, and null for any other answer, which goes on as it came. Only a
// 429's body is read here: it is the status the restriction comes with,
// and any other answer, a stream above all, is left unread.
async function restrictedAnswer(res, signInState, secret) {
  if (res.status !== 429) return null
  let text = ""
  try {
    text = await res.clone().text()
  } catch {
    return null
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  if (!restrictedSaid(payload, text)) return null
  res.body?.cancel().catch(() => {})
  const fromJson = vendorErrorText(payload, "")
  const said = (fromJson ? maskSaid(fromJson, secret) : replySaid(text, secret)) || "商汤小浣熊已临时限制这个账号"
  const message = `${said}${said.includes(String(RESTRICTED_CODE)) ? "" : ` [${RESTRICTED_CODE}]`}（这个账号暂停使用 3 小时）`
  const resetsAt = Math.ceil(Date.now() / 1000) + RESTRICTED_REST_S
  return new Response(
    JSON.stringify({ error: { message, type: "raccoon_restricted", code: RESTRICTED_CODE, resets_at: resetsAt } }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(RESTRICTED_REST_S),
        "X-Magpie-Sign-In": signInState,
      },
    },
  )
}

// ---- Credits short -----------------------------------------------------------
//
// CREDITS_CODE is Raccoon's 1000007 ("积分余额不足，请充值后重试"): the account's
// credits do not cover the request. It is the vendor's own code for a short
// balance, and it says nothing about the sign-in: the account is neither
// signed out nor banned (plugins#2792).
//
// The catalog may call the model free (billing_effective_multiplier 0, a
// promo), and the vendor refuses it all the same on an account whose balance
// is short: the reporter was refused on sn-sensenova-6-9-flash, a model the
// catalog marks free, with 85 credits on the account. So the refusal is about
// the balance, not about what the model costs.
const CREDITS_CODE = 1000007

// creditsSaid says a refusal's body is Raccoon's 1000007: as its code, at the
// top or under error, or written in its words ("… [1000007]").
function creditsSaid(payload, text) {
  if ([payload?.code, payload?.error?.code].some((c) => c != null && String(c).trim() === String(CREDITS_CODE))) return true
  return text.includes(`[${CREDITS_CODE}]`)
}

// creditsAnswer is the answer for res when Raccoon's 400 carries code
// 1000007, and null for any other answer, which goes on as it came. Only a
// 400's body is read here: it is the status the refusal comes with, and any
// other answer, a stream above all, is left unread.
//
// Raccoon's own words are kept, and the plugin's are added beside them: the
// account's credits are short, and a model the catalog marks free may be
// refused as well unless the account holds a balance (plugins#2792). A user
// on a free model is told what the refusal means instead of reading a bare
// "insufficient credits". The sign-in is left alone.
async function creditsAnswer(res, signInState, secret) {
  if (res.status !== 400) return null
  let text = ""
  try {
    text = await res.clone().text()
  } catch {
    return null
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  if (!creditsSaid(payload, text)) return null
  res.body?.cancel().catch(() => {})
  const fromJson = vendorErrorText(payload, "")
  const said = (fromJson ? maskSaid(fromJson, secret) : replySaid(text, secret)) || "积分余额不足，请充值后重试"
  const message = `${said}${said.includes(String(CREDITS_CODE)) ? "" : ` [${CREDITS_CODE}]`}（这个账号的积分不够这次请求；目录里标为限免（免费）的模型，也可能需要账户里有余额才会放行）`
  return new Response(
    JSON.stringify({ error: { message, type: "insufficient_quota", code: CREDITS_CODE } }),
    {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "X-Magpie-Sign-In": signInState,
      },
    },
  )
}

// ---- SSE model rewrite ------------------------------------------------------

function rewriteSseModel(res, requestedModel, signInHeader) {
  const headers = new Headers(res.headers)
  headers.set("X-Magpie-Sign-In", signInHeader)
  if (!requestedModel || !res.body) {
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }
  const ct = (headers.get("content-type") || "").toLowerCase()
  if (ct.includes("application/json")) {
    return (async () => {
      const text = await res.text()
      try {
        const obj = JSON.parse(text)
        if (obj && typeof obj === "object" && "model" in obj) {
          obj.model = requestedModel
          headers.delete("content-length")
          return new Response(JSON.stringify(obj), { status: res.status, statusText: res.statusText, headers })
        }
      } catch {}
      return new Response(text, { status: res.status, statusText: res.statusText, headers })
    })()
  }
  if (!ct.includes("text/event-stream")) {
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  let buf = ""
  const rewriteLine = (line) => {
    if (!line.startsWith("data:")) return line
    const dataStr = line.slice(5).trim()
    if (!dataStr || dataStr === "[DONE]") return line
    try {
      const obj = JSON.parse(dataStr)
      if (obj && typeof obj === "object" && "model" in obj && obj.model !== requestedModel) {
        obj.model = requestedModel
        return "data: " + JSON.stringify(obj)
      }
    } catch {}
    return line
  }
  const stream = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buf += dec.decode(chunk, { stream: true })
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ""
        if (lines.length) {
          controller.enqueue(enc.encode(lines.map(rewriteLine).join("\n") + "\n"))
        }
      },
      flush(controller) {
        buf += dec.decode()
        if (buf) controller.enqueue(enc.encode(rewriteLine(buf.replace(/\r$/, ""))))
      },
    }),
  )
  headers.delete("content-length")
  return new Response(stream, { status: res.status, statusText: res.statusText, headers })
}

// ---- Usage, Check-in & Onboarding -------------------------------------------

async function apiGetJson(path, token, extraHeaders = {}, method = "GET") {
  const res = await fetch(`${mainOrigin()}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + stripBearer(token),
      ...extraHeaders,
    },
    signal: AbortSignal.timeout(20_000),
  })
  let text = ""
  try {
    text = await res.text()
  } catch (e) {
    if (res.status === 403) throw deniedError(unreadableDenied(res))
    throw e
  }
  let payload = {}
  try {
    payload = JSON.parse(text) ?? {}
  } catch {}
  if (res.status === 403) {
    const denied = await classify403(res, stripBearer(token), text)
    if (denied) throw deniedError(denied)
  }
  if (res.status === 401) {
    const err = new Error(vendorSaid(payload, "登录态已过期", text, stripBearer(token)))
    err.status = 401
    err.signIn = "expired"
    throw err
  }
  if (!res.ok) throw new Error(vendorSaid(payload, `HTTP ${res.status}`, text, stripBearer(token)))
  if (typeof payload?.code === "number" && payload.code !== 0) {
    const err = new Error(vendorErrorText(payload, `code=${payload.code}`))
    if (payload.code === 200001 || payload.code === 200003) {
      err.status = 401
      err.signIn = "expired"
    }
    throw err
  }
  return payload?.data ?? payload
}

function beijingTodayKey(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10)
}

async function claimDesktopOnboardingGrant(token) {
  try {
    const d = await apiGetJson("/api/web/desktop/v1/login/points/grant", token, desktopHeaders(), "POST")
    if (d?.granted === true) {
      const pts = Number(d?.popup?.points)
      return { points: Number.isFinite(pts) && pts > 0 ? Math.floor(pts) : 3000, settled: true }
    }
    if (d?.granted === false) {
      return { points: 0, settled: true }
    }
  } catch {}
  return { points: 0, settled: false }
}

// BILLS_V2_LIMIT and BILLS_V2_PAGES bound a read of /points/v2/bills: a page
// of 100 rows (v1's cap), and at most 5 pages (500 grants, over a year of
// daily grants). A read cut off there is marked full, as v1's one page was.
const BILLS_V2_LIMIT = 100
const BILLS_V2_PAGES = 5

// incomeBillsV2 is the account's income bills from /points/v2/bills, the
// endpoint the vendor's desktop client reads them from: paging.limit, type
// and cursor in, items and next_cursor out, read page by page until no
// next_cursor comes back. /points/v1/bills answers 403 to every oauth
// sign-in (plugins #1833: 42 of 42, with or without a device id or the
// desktop headers) while v2 lists the same day's daily_grant. A cursor that
// comes back a second time (the vendor ignoring it) or a read cut off at
// BILLS_V2_PAGES is marked full: what it lists may leave grants out.
async function incomeBillsV2(token) {
  const items = []
  const keys = new Set()
  const cursors = new Set()
  let cursor = ""
  for (let page = 0; page < BILLS_V2_PAGES; page++) {
    const q = new URLSearchParams({ type: "income", "paging.limit": String(BILLS_V2_LIMIT) })
    if (cursor) q.set("cursor", cursor)
    const d = await apiGetJson(`/api/web/points/v2/bills?${q}`, token)
    if (!Array.isArray(d?.items)) throw new Error("v2 积分账单没有 items")
    for (const item of d.items) {
      const k = billKey(item)
      if (keys.has(k)) continue
      keys.add(k)
      items.push(item)
    }
    const next = d.next_cursor ?? d.paging?.next_cursor
    const nextCursor = next == null ? "" : String(next)
    if (!nextCursor || d.items.length === 0) return { items, full: false }
    if (cursors.has(nextCursor)) return { items, full: true }
    cursors.add(nextCursor)
    cursor = nextCursor
  }
  return { items, full: true }
}

// allBills is the account's grant (income) bills, from /points/v2/bills
// first (incomeBillsV2). v1 stays behind it for a sign-in v2 refuses: on v1
// the endpoint caps a page at 100 rows and ignores paging.offset; on a busy
// account the newest rows are all spends, so the grants a balance is made
// of fall out of view and the Credits window disappears. "type=income" asks
// the vendor for grants only (daily/reward/topup), which is what the window
// is built from. A vendor that refuses the filter keeps the old paged read.
// A v1 page that comes back full may have left grants out (offset is
// ignored, so there is no next page to read), so it is marked full: what it
// lists is then a floor, not every grant (plugins #1807).
// An expired sign-in is said at once; when every read fails, the error is
// v2's, the endpoint the vendor's own client reads.
async function allBills(token) {
  let first
  try {
    return await incomeBillsV2(token)
  } catch (e) {
    if (e?.signIn === "expired") throw e
    first = e
  }
  try {
    const income = await apiGetJson(`/api/web/points/v1/bills?type=income&paging.limit=200&paging.offset=0`, token)
    if (Array.isArray(income?.items)) return { ...income, full: income.items.length >= 200 }
  } catch (e) {
    if (e?.signIn === "expired") throw e
  }
  let bills = null
  try {
    for (const limit of [1000, 5000]) {
      bills = await apiGetJson(`/api/web/points/v1/bills?paging.limit=${limit}&paging.offset=0`, token)
      if (!Array.isArray(bills?.items)) break
      if (bills.items.length < limit) return bills
    }
  } catch (e) {
    if (e?.signIn === "expired") throw e
    throw first
  }
  if (Array.isArray(bills?.items)) return { ...bills, full: true }
  throw first
}

// availablePoints is the account's balance. /points/v1/balance answers 403,
// to the vendor's own web page too (plugins #520), so a failure there reads
// the same number from /office/v3/setting_info. Balance stays first while it may come back:
// setting_info is the call the clients make on opening, and it can hand out
// the day's credits. An expired sign-in is said as such, not read again.
async function availablePoints(token) {
  let first
  try {
    const points = await apiGetJson("/api/web/points/v1/balance", token)
    const n = Number(points?.available_points)
    if (Number.isFinite(n)) {
      // daily_points is the daily-grant pool the vendor keeps itself (300/day,
      // each grant lasting 7 days). It includes remainders of grants already
      // past expire_at but not swept yet, so it is the authoritative "free
      // credits still left"; the bills only say when the next slice expires.
      const d = Number(points?.daily_points)
      return { avail: Math.floor(n), daily: Number.isFinite(d) ? Math.floor(d) : null, claim: "" }
    }
    first = new Error("balance has no available_points")
  } catch (e) {
    if (e?.signIn === "expired") throw e
    first = e
  }
  let info
  try {
    info = await apiGetJson("/api/web/office/v3/setting_info", token)
  } catch (e) {
    if (e?.signIn === "expired") throw e
    throw first
  }
  const n = Number(info?.available_points)
  if (!Number.isFinite(n)) throw first
  return { avail: Math.floor(n), daily: null, claim: dailyClaimOf(info) }
}

// topBalance holds, per account and per set of grants, the highest balance
// a read has seen. A balance over every listed grant (plugins #936) has no
// grant total to measure spending against, so the window's total is that
// highest balance and what was spent since is what it has gone down by
// (plugins #1030: 9,965 then 9,964 read 0 / 9,965 then 0 / 9,964). A new
// or expired grant changes the set and starts it again. It is kept on disk
// too (plugins #1182: what was spent read 0 again after every restart), one
// entry per account, so a restarted host goes on from the same top.
const topBalance = new Map()

const topBalanceFile = () =>
  process.env.RACCOON_TOP_BALANCE_FILE ||
  join(process.env.MAGPIE_CONFIG_DIR || join(homedir(), ".config", "magpie"), "raccoon-top-balance.json")

function readTops() {
  try {
    const raw = JSON.parse(readFileSync(topBalanceFile(), "utf8"))
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

// savedTop is the top a past host saw for this account and set of grants,
// or 0 when it saw none (or the file can't be read).
function savedTop(account, grants) {
  const e = readTops()[account]
  const n = Number(e?.top)
  return e?.grants === grants && Number.isFinite(n) && n > 0 ? n : 0
}

// saveTop writes through a temp file and a rename, so a host reading it
// mid-write never sees half of it. A failed write keeps the memory copy.
function saveTop(account, grants, top) {
  try {
    const file = topBalanceFile()
    const all = readTops()
    if (all[account]?.grants === grants && all[account]?.top === top) return
    all[account] = { grants, top }
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(all))
    renameSync(tmp, file)
  } catch {}
}

// The daily pool: 300 credits granted per day, each slice lasting 7 days, so
// the ceiling the vendor's own rule implies is 2,100. The pool's limit is the
// unexpired daily grants the bills list (dailyPoolLimit); this ceiling is only
// what it falls back to when the bills can't say. The remaining side always
// comes from the vendor's daily_points, never from this arithmetic.
const DAILY_POOL_CAP = 2100

// dailyPoolLimit is what the daily pool holds when nothing of it is spent:
// the face value of its unexpired daily grants. On a day whose grant isn't
// claimed yet that is six grants (1,800), not seven, and a fixed 2,100 read
// the unclaimed 300 as spent (plugins #1807: 634 / 2100 where the vendor's
// bills say 334 / 1800). When the bills can't account for the pool - they
// weren't read, the page came back full and may have left grants out, or
// daily_points is over every unexpired grant they list (a grant past
// expire_at not swept yet) - the grants are unknown, not 0, and the limit
// falls back to the vendor's 2,100, never under what daily_points says is
// left.
function dailyPoolLimit(bills, dailyRemain, dailyUnexpired) {
  const known = Array.isArray(bills?.items) && !bills.full && dailyUnexpired >= dailyRemain
  return known ? dailyUnexpired : Math.max(DAILY_POOL_CAP, dailyRemain, dailyUnexpired)
}

async function queryUsage(token, account = "") {
  const [pool, entitlement, bills] = await Promise.all([
    availablePoints(token),
    apiGetJson("/api/web/auth/v1/entitlement_info", token).catch(() => null),
    allBills(token).catch(() => null),
  ])

  const avail = pool.avail
  const today = beijingTodayKey()
  const checkedAt = new Date().toISOString()

  // The claim state reuses the bills and the persisted check-in observation.
  // setting_info is used only when the balance read already had to call it.
  const dailyGrantToday = Array.isArray(bills?.items) && bills.items.some(
    (item) => String(item?.biz_type ?? "") === "daily_grant" && isCheckinGrantBill(item, today),
  )
  if (dailyGrantToday && claimWaitsToday(account)) setClaimWait(account, "")
  const settingClaim = pool.claim || ""
  if (!dailyGrantToday && settingClaim === "claimable") setClaimWait(account, today)
  else if (settingClaim === "claimed") setClaimWait(account, "")
  const waiting = claimWaitsToday(account)
  const claimStatus = dailyGrantToday || settingClaim === "claimed"
    ? "claimed"
    : waiting || settingClaim === "claimable" ? "claimable" : "unknown"
  const claimSource = dailyGrantToday
    ? "bills"
    : settingClaim ? "setting_info" : waiting ? "claimWaiting" : "unknown"
  const dailyClaim = {
    status: claimStatus,
    date: today,
    deadline: new Date(`${today}T15:59:59.999Z`).toISOString(),
    url: CLAIM_PAGE,
    source: claimSource,
    checkedAt,
  }

  // entitlement_info answers 403 too (plugins #520): an unread plan is
  // left unsaid, not read as Free.
  const office = entitlement?.office ?? entitlement?.code ?? {}
  const proEnable = office?.pro_enable === true || entitlement?.code?.pro_enable === true
  const planType = office?.active_plan?.type || office?.plan_type || ""
  const plan = !entitlement ? undefined : proEnable ? (planType && planType !== "none" ? planType : "Pro") : "Free"
  const expireAt = office?.pro_expired_time || office?.active_plan?.subscription_expired_at || null

  // Sum only what the vendor actually reports as granted in bills.
  // If bills don't account for the current balance, report the balance with no window.
  let grantedFromBills = 0
  // The daily pool's unexpired grants are summed apart from the aggregate so
  // the window's limit can cover a larger grant schedule (300/day, 7 days).
  let dailyUnexpired = 0
  // Unexpired grants, for what each still holds (heldByGrants): daily ones
  // apart, since the vendor reports the daily pool's balance on its own.
  const live = []
  const expired = []
  const grantKeys = []
  const now = Date.now()
  for (const item of Array.isArray(bills?.items) ? bills.items : []) {
    const pts = Math.floor(Number(item?.points) || 0)
    if (pts <= 0) continue
    grantKeys.push(billKey(item))
    const expStr = typeof item?.expire_at === "string" ? item.expire_at : ""
    const expMs = expStr ? Date.parse(expStr) : 0
    if (expMs > 0 && expMs <= now) {
      expired.push({ pts, expMs })
      continue
    }
    grantedFromBills += pts
    const daily = String(item?.biz_type ?? "") === "daily_grant" && expMs > now
    if (daily) dailyUnexpired += pts
    live.push({ pts, expMs: expMs > now ? expMs : Infinity, daily })
  }
  // A grant past its expire_at can still be in the balance: the vendor takes
  // what is left of it some time later, not at expire_at (plugins #936: a
  // 9,623 balance against 9,600 of unexpired grants). Until then the balance
  // is made of it too, so the latest expired grants are counted back in, the
  // newest first, only as far as the balance needs them.
  expired.sort((a, b) => b.expMs - a.expMs)
  for (const g of expired) {
    if (grantedFromBills >= avail) break
    grantedFromBills += g.pts
  }
  // A balance a little over every grant the bills list (plugins #936: 9,623
  // against 9,600 of grants, none expired) holds credits that come back
  // outside income bills. That remainder is counted into the window, so
  // the card still shows one. A balance far over the bills is left
  // balance-only: the bills don't explain it.
  if (grantedFromBills > 0 && avail > grantedFromBills && avail - grantedFromBills <= avail / 10) {
    const grants = createHash("sha256").update(grantKeys.sort().join("\n")).digest("hex")
    const key = `${account}\n${grants}`
    if (!topBalance.has(key)) topBalance.set(key, savedTop(account, grants))
    const top = Math.max(avail, topBalance.get(key))
    topBalance.set(key, top)
    saveTop(account, grants, top)
    grantedFromBills = top
  }
  // What runs out next is what the soonest grant still holding credits
  // holds, not its face value (plugins #1776: a daily grant spent to 0 read
  // "300 即将过期" and weighed in routing). With the daily pool's balance
  // known, daily grants share daily_points and the rest share what is left
  // of the balance; without it, every grant shares the balance.
  const dailyKnown = typeof pool.daily === "number"
  const held = dailyKnown
    ? [
        ...heldByGrants(live.filter((g) => g.daily), pool.daily),
        ...heldByGrants(live.filter((g) => !g.daily), Math.max(0, avail - pool.daily)),
      ]
    : heldByGrants(live, avail)
  const next = nextToRunOut(held)
  const runsOutAt = next ? new Date(next.at).toISOString() : null
  const runsOut = next ? next.left : 0

  // The daily pool comes first when the vendor reports it: 300 credits a day,
  // each slice good for 7 days, read used / limit like the aggregate. It is
  // a detail (aside): the account goes on spending its other credits once
  // the pool is used up, so the aggregate Credits window is what routing
  // judges the account by (plugins #2152: 1,623 / 1,800 of the pool read the
  // account as 90% used while it had 9,259 of 12,300 credits left). What
  // lapses first still reaches routing: Credits carries runsOutAt / runsOut
  // for the soonest grant still holding credits (the daily pool's, as daily
  // grants share daily_points), which is what Use before expiry and Free
  // quota by expiry spend first (plugins #1178). The aside pool keeps its
  // own runsOutAt / runsOut for the card and the lapse reminder.
  const windows = []
  // A pool of 0 shows nothing: the account may have no daily grants at all,
  // and a "2,100 / 2,100 used" line would read the whole account as spent.
  // Credits then keeps its routing weight.
  const dailyRemain = typeof pool.daily === "number" && pool.daily > 0 ? Math.floor(pool.daily) : null
  if (dailyRemain !== null) {
    // The limit is what the unexpired daily grants add up to, so what is used
    // is those grants less what the vendor says is left (dailyPoolLimit).
    const limit = dailyPoolLimit(bills, dailyRemain, dailyUnexpired)
    const usedPts = Math.max(0, limit - dailyRemain)
    const dailyNext = nextToRunOut(heldByGrants(live.filter((g) => g.daily), dailyRemain))
    windows.push({
      name: "Daily pool",
      used: limit > 0 ? (100 * usedPts) / limit : 0,
      display: `${usedPts} / ${limit}`,
      amount: usedPts,
      limit,
      unit: "credits",
      aside: true,
      ...(dailyNext ? { runsOutAt: new Date(dailyNext.at).toISOString(), runsOut: dailyNext.left } : {}),
    })
  }

  if (grantedFromBills > 0 && grantedFromBills >= avail) {
    const used = grantedFromBills - avail
    windows.push({
      name: "Credits",
      used: (100 * used) / grantedFromBills,
      display: `${used} / ${grantedFromBills}`,
      amount: used,
      limit: grantedFromBills,
      unit: "credits",
      ...(runsOutAt ? { runsOutAt, runsOut } : {}),
    })
  } else if (dailyRemain !== null) {
    // The bills can't settle the total (unread, or a balance far over every
    // grant they list), yet the pool, aside, can't be all routing reads:
    // Credits is then the balance itself, a wallet's reading with no share.
    windows.push({
      name: "Credits",
      balance: avail,
      unit: "credits",
      ...(runsOutAt ? { runsOutAt, runsOut } : {}),
    })
  }

  if (windows.length === 0) {
    return {
      ...(plan ? { plan } : {}),
      ...(proEnable && expireAt ? { until: new Date(expireAt).toISOString() } : {}),
      balance: `${avail} credits`,
      windows,
      dailyClaim,
    }
  }
  return {
    ...(plan ? { plan } : {}),
    ...(proEnable && expireAt ? { until: new Date(expireAt).toISOString() } : {}),
    windows,
    dailyClaim,
  }
}

// heldByGrants says what each grant still holds of a balance. The bills give
// only a grant's face value (points), never what is left of it, and a busy
// account's spend bills can't all be read to settle them: a page holds at
// most 100 rows and paging.offset is ignored (see allBills). So spending is taken to draw on the grant that expires first (the
// vendor doesn't document its order; this is the order that wastes the
// least): the balance then sits in the grants that expire last. It is handed
// out from the grant that expires last backwards (one that never expires
// first), each holding at most its face value; what the grants can't hold
// (a remainder of a grant past expire_at not swept yet, or credits that came
// back outside income bills) is left out.
function heldByGrants(grants, balance) {
  let left = Math.max(0, Math.floor(Number(balance) || 0))
  return [...grants]
    .sort((a, b) => b.expMs - a.expMs)
    .map((g) => {
      const held = Math.min(g.pts, left)
      left -= held
      return { expMs: g.expMs, held }
    })
}

// nextToRunOut is when the soonest grant that still holds credits expires,
// and how much the grants expiring then hold, or null when none that
// expires holds any. A grant spent to 0 is passed over: nothing of it is
// lost, and RunsOutAt is when the soonest of what is left is lost.
function nextToRunOut(held) {
  let at = 0
  let left = 0
  for (const g of held) {
    if (g.held <= 0 || !Number.isFinite(g.expMs)) continue
    if (!at || g.expMs < at) {
      at = g.expMs
      left = g.held
    } else if (g.expMs === at) {
      left += g.held
    }
  }
  return at ? { at, left } : null
}

function usageAccount(a) {
  return String(a?.accountId || a?.uid || a?.phone || a?.name || "")
}

function billKey(item) {
  return String(item?.bill_id || item?.biz_id || `${item?.created_at ?? ""}:${item?.points ?? 0}:${item?.event_name ?? ""}`)
}

function isCheckinGrantBill(item, today) {
  const pts = Math.floor(Number(item?.points) || 0)
  if (pts <= 0) return false
  const createdAt = String(item?.created_at ?? "")
  if (createdAt.slice(0, 10) !== today) return false
  const biz = String(item?.biz_type ?? "")
  return !biz || biz === "daily_grant" || biz === "reward_grant"
}

const desktopOnboardingSettled = new Set()

// CHECKIN_RECHECK_MS is when a check-in that found no daily grant today is
// asked again (its until): the grant can come later in the day, and a
// plugin's inactive is otherwise settled for the Beijing day from noon on.
const CHECKIN_RECHECK_MS = 30 * 60_000

// grantBillsToday are the income bills granted today (isCheckinGrantBill),
// read as the usage read reads them (allBills: the income filter first, so
// a busy account's spends don't push the day's grant out of view, as the
// newest 20 bills of every kind did). A read that fails throws.
async function grantBillsToday(token, today) {
  const bills = await allBills(token)
  if (!Array.isArray(bills?.items)) throw new Error("积分账单没有 items")
  return bills.items.filter((x) => isCheckinGrantBill(x, today))
}

// DAILY_CLAIM_HINT is where the day's credits are claimed by hand (plugins
// #2211). From 2026-12-09 Raccoon no longer grants them on its own: the
// user presses 「领取积分」 in the day's popup or 「每日积分领取」 under
// 资源用量 › 积分明细, before 24:00 Beijing time. The press is
// POST /api/web/points/v2/daily-claim/prepare, then an Aliyun captcha, then
// POST /api/web/points/v2/daily-claim with the claim token and the
// captcha's answer (captcha_param), as client 1.3.0 does it. A claim
// needs a human to answer that captcha, so the plugin never claims: it
// says the credits wait, and where.
const DAILY_CLAIM_HINT =
  "今日每日积分待领取：请在今天 24:00 前到小浣熊客户端或网页版（https://www.xiaohuanxiong.com/work）「资源用量 › 积分明细」点「每日积分领取」，完成验证后到账"

// CLAIM_PAGE is where the day's credits are claimed: Raccoon's web app,
// whose sidebar opens the day's claim card on its own while they wait.
const CLAIM_PAGE = `${SITE}/work`

// CLAIM_ACTION is the card's button while the day's credits wait (plugins
// #2290): a click opens CLAIM_PAGE in the user's own browser, where
// Raccoon's page asks prepare, runs its own captcha and claims, under the
// user's own sign-in there. The plugin sends nothing for it: no prepare, no
// captcha, no claim.
const CLAIM_ACTION = {
  id: "daily-claim",
  label: "Claim daily credits",
  labels: { zh: "领取每日积分", "zh-TW": "領取每日積分", ja: "デイリーポイントを受け取る", de: "Tagespunkte abholen" },
}

// CLAIM_OPENED is what the card says after the click.
const CLAIM_OPENED = {
  message:
    "Raccoon's web app is open in your browser. Signed in there as this account, press 「领取积分」 on the daily credits card, or 「每日积分领取」 under 「资源用量 › 积分明细」.",
  messages: {
    zh: "已在浏览器打开小浣熊网页版。确认登录的是这个账号，在每日积分卡片上点「领取积分」，或到「资源用量 › 积分明细」点「每日积分领取」。",
    "zh-TW": "已在瀏覽器打開小浣熊網頁版。確認登入的是這個帳號，在每日積分卡片上點「领取积分」，或到「资源用量 › 积分明细」點「每日积分领取」。",
    ja: "ブラウザで小浣熊のウェブ版を開きました。このアカウントでログインしていることを確かめて、デイリーポイントのカードの「领取积分」か、「资源用量 › 积分明细」の「每日积分领取」を押してください。",
    de: "Raccoons Web-App ist im Browser geöffnet. Dort mit diesem Konto angemeldet, drücke 「领取积分」 auf der Karte der Tagespunkte oder 「每日积分领取」 unter 「资源用量 › 积分明细」.",
  },
}

// A claim click must say which plugin account to match in the browser without
// exposing a full phone, name or account id. It reads only the auth record.
function accountHintOf(a) {
  const phone = String(a?.phone || a?.cardName || "").trim()
  if (/^\d{3}\*{4}\d{4}$/.test(phone)) return phone
  const masked = maskPhone(phone)
  if (masked) return masked
  const raw = String(a?.accountId || a?.name || a?.uid || "").trim()
  if (!raw) return "当前账号"
  if (/^Raccoon-/i.test(raw)) return `Raccoon-…${raw.slice(-4)}`
  const chars = [...raw]
  return chars.length === 1 ? `${chars[0]}…` : `${chars[0]}…${chars.at(-1)}`
}

function claimOpenedFor(a) {
  const account = accountHintOf(a)
  return {
    message: `${CLAIM_OPENED.message} Plugin account: ${account}.`,
    messages: Object.fromEntries(
      Object.entries(CLAIM_OPENED.messages).map(([locale, message]) => [locale, `${message}（插件账号：${account}）`]),
    ),
    account,
    accountHint: account,
  }
}

// claimWaiting is the Beijing day each account's credits were last seen
// waiting to be claimed (the check-in's claimable), "" when not, by
// usageAccount. It is kept on disk beside the top balances, so a restarted
// host still shows the button: magpie asks a captcha's check-in no more
// that day.
const claimWaiting = new Map()

const claimWaitFile = () => join(dirname(topBalanceFile()), "raccoon-daily-claim.json")

function readClaimWaits() {
  try {
    const raw = JSON.parse(readFileSync(claimWaitFile(), "utf8"))
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

// claimWaitsToday: the account's credits wait to be claimed today.
function claimWaitsToday(account) {
  if (!account) return false
  if (!claimWaiting.has(account)) {
    const day = readClaimWaits()[account]
    claimWaiting.set(account, typeof day === "string" ? day : "")
  }
  return claimWaiting.get(account) === beijingTodayKey()
}

// setClaimWait records the day the account's credits wait ("" for none),
// written through a temp file and a rename; a failed write keeps the
// memory copy.
function setClaimWait(account, day) {
  if (!account) return
  claimWaiting.set(account, day)
  try {
    const file = claimWaitFile()
    const all = readClaimWaits()
    if ((all[account] ?? "") === day) return
    if (day) all[account] = day
    else delete all[account]
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(all))
    renameSync(tmp, file)
  } catch {}
}

// dailyClaimOf is the day's claim as setting_info says it
// (daily_point_claim, which client 1.3.0 reads to open its claim popup):
// "claimable" (waits to be claimed), "claimed", or "" when the account's
// credits aren't claimed by hand or the answer says neither (the bills
// then decide, as before).
function dailyClaimOf(info) {
  const c = info?.daily_point_claim
  if (!c || typeof c !== "object" || c.enabled !== true) return ""
  return c.status === "claimable" || c.status === "claimed" ? c.status : ""
}

function checkinReason(category) {
  if (category === DENIED_CATEGORY.EDGE) return "upstream_edge_403"
  if (category === DENIED_CATEGORY.MODEL_SERVICE) return "upstream_model_service_denied"
  if (category === DENIED_CATEGORY.BODY_UNREADABLE) return "upstream_body_unreadable"
  if (category === "upstream_catalog_failed") return "upstream_error"
  return ""
}

// performCheckIn calls setting_info, which the vendor's clients call on
// opening and which handed out the day's credits until Raccoon made them
// claimed by hand (plugins #2211), and claims the desktop onboarding grant
// once. Where setting_info says the day's credits are claimed by hand
// (dailyClaimOf), that decides the day: claimable is a captcha (the user
// claims them in Raccoon, the plugin never does), claimed is done.
// Otherwise setting_info answering is no proof of a grant (plugins #1809:
// accounts with no daily_grant today read "今日已签到"), so what it comes
// to is read from the income bills:
//   - a grant bill not there before the call: claimed, with its points;
//   - a daily_grant created today (Beijing day) already there: done;
//   - none today: inactive, said so, and asked again in 30 minutes (until);
//   - bills that can't be read after the call: failed, tried again later.
// A before-read that fails leaves only claimed from done untold: a grant
// today then reads done, never claimed.
async function performCheckIn(a, save) {
  const token = a.access
  const today = beijingTodayKey()

  // Snapshot today's grant bills before triggering setting_info so a second
  // check-in on the same day reports "done" rather than "claimed" again.
  let beforeKeys = null
  try {
    beforeKeys = new Set((await grantBillsToday(token, today)).map(billKey))
  } catch {}

  const claim = dailyClaimOf(
    await apiGetJson("/api/web/office/v3/setting_info", token, {
      ...desktopHeaders(),
      "X-Raccoon-Language": "zh",
    }),
  )
  // the card's claim button (CLAIM_ACTION) shows while they wait
  setClaimWait(usageAccount(a), claim === "claimable" ? today : "")

  let onboardingPts = 0
  const accountKey = a?.uid || a?.accountId || a?.access
  const alreadySettled = a?.onboardingSettled || (a?.source === "desktop" && desktopOnboardingSettled.has(accountKey))
  if (!alreadySettled) {
    const grant = await claimDesktopOnboardingGrant(token)
    onboardingPts = grant.points
    if (grant.settled) {
      if (a?.source === "desktop") {
        desktopOnboardingSettled.add(accountKey)
      } else if (save) {
        await save({ ...a, onboardingSettled: true }).catch(() => {})
      }
    }
  }

  let after
  try {
    after = await grantBillsToday(token, today)
  } catch (e) {
    if (e?.status === 401) throw e
    // the onboarding grant answered for itself; the day's grant is unknown
    if (onboardingPts > 0) {
      return {
        // the day's credits still wait for their captcha, so the check-in
        // reads captcha (with the credit it did claim): a claimed row keeps
        // the message in its tooltip alone (plugins #2226)
        outcome: claim === "claimable" ? "captcha" : "claimed",
        credit: onboardingPts,
        reason: claim === "claimable" ? "captcha_required" : claim === "claimed" ? "daily_claim_done" : "bills_unavailable",
        message: `桌面端首次登录奖励 +${onboardingPts}` + (claim === "claimable" ? `；${DAILY_CLAIM_HINT}` : ""),
      }
    }
    if (claim === "claimable") return { outcome: "captcha", reason: "captcha_required", message: DAILY_CLAIM_HINT }
    if (claim === "claimed") return { outcome: "done", reason: "daily_claim_done", message: "今日每日积分已领取" }
    return {
      outcome: "failed",
      reason: e?.signIn === "expired" ? "auth_expired" : checkinReason(e?.category) || "bills_unavailable",
      message: `读不到积分账单，无法确认今日是否已签到：${e?.message ?? String(e)}`,
    }
  }

  let newlyGranted = 0
  let hasNewRewardBill = false
  const names = []
  if (beforeKeys) {
    after.forEach((item) => {
      if (beforeKeys.has(billKey(item))) return
      const pts = Math.floor(Number(item?.points) || 0)
      newlyGranted += pts
      if (String(item?.biz_type ?? "") === "reward_grant") hasNewRewardBill = true
      const ev = String(item?.event_name || "积分发放")
      if (!names.includes(ev)) names.push(ev)
    })
  }

  // Sum daily check-in bills and the one-time onboarding grant when both land
  // in one call, unless the onboarding grant is already present as a new
  // reward_grant bill in the income bills (which would double-count it).
  if (onboardingPts > 0 && !hasNewRewardBill) {
    newlyGranted += onboardingPts
    if (!names.includes("桌面端首次登录奖励")) names.push("桌面端首次登录奖励")
  }

  const totalCredit = newlyGranted
  if (totalCredit > 0) {
    return {
      // the day's credits still wait for their captcha, so the check-in reads
      // captcha (with the credit it did claim): a claimed row keeps the
      // message in its tooltip alone (plugins #2226)
      outcome: claim === "claimable" ? "captcha" : "claimed",
      credit: totalCredit,
      reason: claim === "claimable" ? "captcha_required" : "daily_grant_present",
      // the onboarding grant came, and the day's credits still wait
      message: `${names.join(" + ") || "今日积分"} +${totalCredit}` + (claim === "claimable" ? `；${DAILY_CLAIM_HINT}` : ""),
    }
  }
  if (claim === "claimable") return { outcome: "captcha", reason: "captcha_required", message: DAILY_CLAIM_HINT }
  if (claim === "claimed") return { outcome: "done", reason: "daily_claim_done", message: "今日每日积分已领取" }
  if (after.some((item) => String(item?.biz_type ?? "") === "daily_grant")) {
    return {
      outcome: "done",
      reason: "daily_grant_present",
      message: "今日已签到",
    }
  }
  return {
    outcome: "inactive",
    reason: "daily_grant_missing",
    message: "今日每日积分未入账：收入账单里还没有今天的每日发放（daily_grant）",
    until: new Date(Date.now() + CHECKIN_RECHECK_MS).toISOString(),
  }
}

// ---- Sign-in flows ----------------------------------------------------------

function buildAuthorizeUrl(state) {
  const u = new URL("/code/authorize", mainOrigin())
  u.searchParams.set("login_source", "desktop")
  u.searchParams.set("appname", "办公小浣熊客户端")
  u.searchParams.set("state", state)
  return u.toString()
}

function parseCallbackInput(raw, expectedState) {
  const text = String(raw ?? "").trim()
  if (!text) throw new Error("请输入回调链接或 Token")
  if (text.startsWith("{")) {
    const obj = JSON.parse(text)
    const access = stripBearer(obj?.access_token ?? obj?.accessToken)
    const refresh = stripBearer(obj?.refresh_token ?? obj?.refreshToken)
    if (!access) throw new Error("JSON 中缺少 access_token")
    return { direct: { access, refresh } }
  }
  if (text.split(".").length === 3 && !text.includes("://")) {
    return { direct: { access: stripBearer(text), refresh: "" } }
  }
  let u
  try {
    u = new URL(text)
  } catch {
    throw new Error("无效的回调链接或 Token 格式")
  }
  const code = (u.searchParams.get("code") || "").trim()
  const state = (u.searchParams.get("state") || "").trim()
  if (!code) throw new Error("回调链接中缺少授权码 code")
  if (expectedState && state && state !== expectedState) {
    throw new Error("回调链接 state 不匹配，请使用本次打开页面产生的回调链接")
  }
  return { code }
}

async function exchangeAuthCode(code) {
  const res = await fetch(`${authBase()}/login_with_authorization_code`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ authorization_code: code }),
    signal: AbortSignal.timeout(30_000),
  })
  const payload = await res.json().catch(() => ({}))
  if (payload?.code === 200035) {
    throw new Error("授权码已失效，请重新发起网页登录")
  }
  const data = payload?.data ?? {}
  const access = stripBearer(data?.access_token)
  const refresh = stripBearer(data?.refresh_token)
  if (!res.ok || !access || !refresh) {
    throw new Error(vendorErrorText(payload, `换取凭证失败 (HTTP ${res.status})`))
  }
  return { access, refresh }
}

async function toSuccessAuth(access, refresh, extra = {}) {
  const claims = decodeJwtClaims(access)
  const uid = extractUserId(claims)
  const name = extractDisplayName(claims)
  const expires = jwtExpiryMs(access)
  const phone = await accountPhoneOf(access)
  return {
    type: "success",
    access,
    refresh: refresh || "",
    expires,
    // accountId is the account's identity in magpie (its user-set name, proxy,
    // model picks and a gateway key's list hang off it), so it stays what main
    // computes; the phone is a separate field (`phone`, `cardName`) that usage
    // shows as the card's name.
    accountId: name || (uid ? `Raccoon-${uid}` : PROVIDER_NAME),
    ...(phone ? { phone, cardName: phone } : {}),
    uid: uid || "",
    ...(name ? { name } : {}),
    ...extra,
  }
}

async function browserSignIn(timeoutMs = 10 * 60 * 1000) {
  // The current authorize page accepts desktop loopback callbacks only with
  // a 64-character hex state and a 127.0.0.1 /auth/callback URL.
  const state = randomBytes(32).toString("hex")
  const url = new URL(buildAuthorizeUrl(state))
  url.searchParams.set("desktop_callback", "loopback")
  let complete, timer, origin, received = false, settled = false
  const done = new Promise((resolve) => { complete = resolve })
  const finish = (result) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    complete(result)
    server.close()
    server.closeIdleConnections?.()
  }
  const server = createServer(async (req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'",
      })
      res.end(text)
    }
    const url = new URL(req.url || "/", "http://127.0.0.1")
    if (req.headers.host !== origin || url.pathname !== "/auth/callback") return reply(404, "Not found")
    if (req.method !== "GET") return reply(405, "Method not allowed")
    const q = url.searchParams
    if (q.getAll("state").length !== 1 || q.get("state") !== state) return reply(400, "回调不属于本次登录，请回到原授权页重试。")
    if (settled || received) return reply(409, "本次回调已经处理，请回到 Magpie 查看结果。")
    if (q.get("error")) {
      reply(400, "登录未获授权，请回到 Magpie 重新登录。")
      finish({ type: "failed", error: "商汤小浣熊授权被拒绝，请重新登录" })
      return
    }
    const code = q.get("code") || ""
    if (q.getAll("code").length !== 1 || !code || code.length > 4096) return reply(400, "回调缺少有效授权码，请回到原授权页重试。")
    received = true
    try {
      const tokens = await exchangeAuthCode(code)
      if (settled) return reply(408, "登录已超时，请回到 Magpie 重新登录。")
      reply(200, "商汤小浣熊登录成功，可以关闭此页并返回 Magpie。")
      finish(await toSuccessAuth(tokens.access, tokens.refresh))
    } catch (e) {
      reply(502, "登录未完成，请返回 Magpie 查看错误并重新登录。")
      finish({ type: "failed", error: e?.message ?? String(e) })
    }
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  origin = `127.0.0.1:${server.address().port}`
  url.searchParams.set("redirect", `http://${origin}/auth/callback`)
  timer = setTimeout(() => finish({ type: "failed", error: "商汤小浣熊登录超时，请重新登录" }), timeoutMs)
  timer.unref?.()
  return {
    url: url.toString(),
    instructions: "在浏览器完成商汤小浣熊登录并确认授权后，会自动返回此处；无需填写短信验证码或复制网页地址。",
    method: "auto",
    async callback() { return await done },
  }
}

function manualSignIn() {
  const state = randomUUID()
  const url = buildAuthorizeUrl(state)
  return {
    url,
    instructions:
      "在浏览器完成商汤小浣熊登录后，复制地址栏或弹窗跳转的 office-raccoon://auth/callback?code=... 链接粘贴到下方（也支持直接粘贴 JWT access_token）：",
    method: "code",
    async callback(input) {
      try {
        const parsed = parseCallbackInput(input, state)
        const tokens = parsed.direct ? parsed.direct : await exchangeAuthCode(parsed.code)
        return await toSuccessAuth(tokens.access, tokens.refresh)
      } catch (e) {
        return { type: "failed", error: e?.message ?? String(e) }
      }
    },
  }
}

function desktopSignIn() {
  return {
    url: "",
    instructions: "直接复用本机商汤小浣熊客户端的实时登录态（只读，不写入桌面端文件）。",
    method: "auto",
    async callback() {
      // A new seat takes the account the app holds now, and its token, and
      // keeps them on its own record: the app is signed in to one account at
      // a time and drops the previous one's token as soon as it rotates off
      // disk. Only the app's own account is offered here, so a seat is never
      // quietly handed some other account's credentials.
      const d = readDesktopAuth()
      if (!d) {
        return {
          type: "failed",
          error: `未检测到本机商汤小浣熊登录态（已查找 ${desktopAuthCandidates().join("、")}）`,
        }
      }
      if (isStale(d, EARLY_MS)) {
        return { type: "failed", error: "商汤小浣熊桌面端登录态已过期，请先打开商汤小浣熊客户端重新登录" }
      }
      // the app's own token reads the phone too, so a seat added here is named
      // like one signed in through the browser
      const phone = await accountPhoneOf(d.access)
      return {
        type: "success",
        access: d.access,
        refresh: "",
        expires: d.expires,
        source: "desktop",
        accountId: d.name || PROVIDER_NAME,
        ...(phone ? { phone, cardName: phone } : {}),
        uid: d.uid || "",
      }
    },
  }
}

// ---- conversation identity --------------------------------------------------
//
// Raccoon's own desktop client names every chat request by its conversation and
// its turn: X-RACCOON-Session-ID stays the same across a conversation, and
// X-RACCOON-Turn-ID is new for each message the user sends. The session comes
// from the host through the chat.headers hook (magpie and OpenCode 1.x) or a
// session header magpie already sends; when the host names none, it is derived
// from the account and the conversation's first user message, which later turns
// repeat.

const RACCOON_SESSION_HEADER = "x-magpie-raccoon-session"
const INBOUND_SESSION_HEADERS = [
  RACCOON_SESSION_HEADER,
  "x-magpie-session",
  "x-opencode-session",
  "x-session-id",
  "session_id",
  "session-id",
  "x-session-affinity",
  "x-conversation-id",
]

// uuidish is a version 4 UUID made of a hash's first 16 bytes, the shape the
// desktop client's ids have.
function uuidish(seed) {
  const b = Buffer.from(createHash("sha256").update(seed).digest().subarray(0, 16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = b.toString("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function textOfContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
}

function sessionFromHeaders(headers) {
  try {
    const h = new Headers(headers ?? {})
    for (const name of INBOUND_SESSION_HEADERS) {
      const value = String(h.get(name) ?? "").trim()
      // magpie's synthetic session (a hash of the first user message) names no
      // conversation: it is skipped, as the built-in clients skip it.
      if (value && !/^magpie-[0-9a-f]{24}$/.test(value)) return value.slice(0, 128)
    }
  } catch {}
  return ""
}

function firstUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  return textOfContent(messages.find((message) => message?.role === "user")?.content).trim()
}

// sessionFor is the conversation id one request goes out under: the session the
// host names, or, when it names none, one derived from the account and the
// conversation's first user message so every turn of that conversation reuses
// the same id.
function sessionFor(headers, body, account) {
  const host = sessionFromHeaders(headers)
  if (host) return host
  const stamp = conversationStamp(body, account)
  return stamp ? derivedSessionOf(stamp) : ""
}

// derivedSessionOf names a conversation the host gave no session for, in the
// plain UUID shape the desktop client's fallback session id has.
function derivedSessionOf(stamp) {
  return uuidish(`raccoon-session|${stamp}`)
}

// conversationStamp is what a conversation's session id is derived from when
// the host names none: the account and the first user message every later turn
// repeats.
function conversationStamp(body, account) {
  const first = firstUserText(body)
  if (!account || !first) return ""
  return `${account}\0${first}`
}

// turnOf is the message a request answers: the user messages count, so the
// tool-call steps of one turn share an id and the next message the user sends
// gets a new one. The shape is the desktop client's fallback,
// <session>-turn-<n>, used when the host sends no turn id.
function turnOf(session, body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const users = messages.filter((message) => message?.role === "user")
  if (!users.length) return ""
  return `${session}-turn-${users.length}`
}

// ---- Plugin export ----------------------------------------------------------

export const RaccoonAuthPlugin = async ({ client, magpie } = {}) => {
  const saveAuth = async (next) => {
    try {
      await client?.auth?.set?.({ path: { id: PROVIDER_ID }, body: next })
    } catch {}
  }

  return {
    // the conversation a request belongs to, for the loader's fetch to name
    // its session and turn with
    "chat.headers": async (input, output) => {
      const id = input?.model?.providerID ?? input?.provider?.info?.id
      if (id !== PROVIDER_ID || !input?.sessionID || !output?.headers) return
      const session = String(input.sessionID).trim()
      if (!session || /^magpie-[0-9a-f]{24}$/.test(session)) return
      output.headers[RACCOON_SESSION_HEADER] = session.slice(0, 128)
    },
    config: async (config) => {
      config.provider ??= {}
      const was = config.provider[PROVIDER_ID] ?? {}
      config.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        npm: NPM,
        api: llmBase(),
        ...was,
        models: { ...configModels(), ...(was.models ?? {}) },
      }
    },
    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth, refresh } = {}) {
        try {
          const beforeAuth = activeDenied(accountKeyOf(auth))
          if (beforeAuth) throw deniedError(beforeAuth)
          let token = ""
          let accountKey = ""
          if (auth?.type === "oauth" && (auth.access || auth.source === "desktop")) {
            const { a } = await currentAuth(client, auth)
            token = a.access
            accountKey = accountKeyOf(a)
          }
          // the user's own refresh asks the vendor again, as it does of every
          // plugin that reads it (`refresh: true` beside `auth`)
          const ms = await fetchLiveModels(token, accountKey, { refresh: refresh === true })
          if (!ms.length) return fellBack(provider.models)
          return listedModels(provider, ms, await settled())
        } catch {
          // the defaults aren't this account's list: magpie keeps the one
          // it read last, or takes the account to serve every model
          return fellBack(provider.models)
        }
      },
    },
    auth: {
      provider: PROVIDER_ID,
      refreshLead: LEAD_MS,
      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.access || auth.source === "desktop") return undefined
        if (!auth.refresh) return undefined
        const { a, didRenew } = await currentAuth(client, auth, true, { host: true })
        // handed to magpie, which saves what this gives (plugins#1909)
        unsaved.delete(auth.refresh)
        if (!didRenew) return undefined
        // An account stored by an older version was named by `Raccoon-pu-…`;
        // its renewal is where the phone can still be read and put on the card.
        const phone = await accountPhoneOf(a.access)
        return {
          access: a.access,
          refresh: a.refresh,
          expires: a.expires,
          ...(a.uid ? { uid: a.uid } : {}),
          ...(a.name ? { name: a.name } : {}),
          ...(phone ? { phone, cardName: phone } : {}),
        }
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth") return {}
        return {
          baseURL: llmBase(),
          apiKey: "raccoon",
          async fetch(input, init = {}) {
            const req = input instanceof Request ? input : null
            let bodyText = init?.body
            if (bodyText === undefined && req) bodyText = await req.clone().text()
            let parsedBody = null
            try {
              parsedBody = typeof bodyText === "string" ? JSON.parse(bodyText) : null
            } catch {}
            const requestedModel = typeof parsedBody?.model === "string" ? parsedBody.model : ""
            // magpie#7668: direct probes saw SenseNova 6.8 Flash reject
            // a replayed `reasoning` alias on stream and non-stream chat, with
            // equal/different values, and on any message role — but that is
            // what the probes saw, not what this code does. Only an assistant
            // turn carrying both `reasoning` and `reasoning_content` is
            // rewritten below; a lone `reasoning` is real reasoning text and
            // is left intact, and user/tool turns are never touched. Magpie
            // core keeps `reasoning_content` and drops only `reasoning`, so
            // the reasoning text survives. Exact ids measured with that 400;
            // an id-parts test would also match never-measured ids.
            const modelName = String(requestedModel).split("/").pop() || ""
            const inScope = FLASH68_RACCOON_IDS.has(modelName.toLowerCase())
            let chatPath = false
            try {
              chatPath = new URL(req?.url ?? String(input), "http://localhost").pathname.endsWith("/chat/completions")
            } catch {}
            if (inScope && Array.isArray(parsedBody.messages) && chatPath) {
              let changed = false
              for (const message of parsedBody.messages) {
                // A lone `reasoning` carries real thinking (pi sends it that
                // way); only drop the replayed alias when reasoning_content
                // is present too, as magpie#7668 measured.
                if (message && typeof message === "object" && message.role === "assistant" && Object.hasOwn(message, "reasoning") && Object.hasOwn(message, "reasoning_content")) {
                  delete message.reasoning
                  changed = true
                }
              }
              if (changed) {
                bodyText = JSON.stringify(parsedBody)
                parsedBody = JSON.parse(bodyText)
              }
            }
            if (chatPath && objectParams(parsedBody)) {
              bodyText = JSON.stringify(parsedBody)
              parsedBody = JSON.parse(bodyText)
            }

            let a
            let didRenew = false
            try {
              const latestAuth = await getAuth()
              const beforeAuth = activeDenied(accountKeyOf(latestAuth))
              if (beforeAuth) {
                return deniedResponse(beforeAuth, "kept", {
                  cooldownUntil: beforeAuth.until,
                  cooldownRemainingMs: Math.max(0, beforeAuth.until - Date.now()),
                })
              }
              ;({ a, didRenew } = await currentAuth(client, latestAuth, false, { getAuth }))
            } catch (e) {
              const expired = e?.signIn === "expired"
              return new Response(
                JSON.stringify({
                  error: {
                    message: e?.message ?? String(e),
                    type: expired ? "authentication_error" : "api_error",
                  },
                }),
                {
                  status: expired ? 401 : 502,
                  headers: {
                    "Content-Type": "application/json",
                    "X-Magpie-Sign-In": expired ? "expired" : "kept",
                  },
                },
              )
            }
            // The levels a model takes come from the catalog. Warm it here, and
            // again when the base URL changed, so a request that arrives before
            // any model listing still gets levelled.
            const accountKey = accountKeyOf(a)
            const deniedBeforeCatalog = activeDenied(accountKey)
            if (deniedBeforeCatalog) {
              return deniedResponse(deniedBeforeCatalog, didRenew ? "renewed" : "kept", {
                cooldownUntil: deniedBeforeCatalog.until,
                cooldownRemainingMs: Math.max(0, deniedBeforeCatalog.until - Date.now()),
              })
            }
            await warmCatalog(a.access, accountKey)
            const deniedAfterCatalog = activeDenied(accountKey)
            if (deniedAfterCatalog) {
              return deniedResponse(deniedAfterCatalog, didRenew ? "renewed" : "kept", {
                cooldownUntil: deniedAfterCatalog.until,
                cooldownRemainingMs: Math.max(0, deniedAfterCatalog.until - Date.now()),
              })
            }
            const accountModels = catalogOf(accountKey)
            const thinking = thinkingOf(requestedModel, accountModels)
            if (thinking) {
              const levelled = applyThinkingLevel(bodyText, thinking)
              if (levelled) bodyText = levelled
            }
            // What the account's own catalog says of the model asked for. Its own
            // spelling goes out in place of the other one, and a model it lists
            // neither way is not sent at all: on a paid account Raccoon answers an
            // id it does not know with the account's default model (measured:
            // `sn-does-not-exist` came back as `raccoon-090dd3-p`), which bills a
            // request for one model as another.
            if (chatPath && requestedModel && accountModels) {
              let models = accountModels
              let sent = modelFor(requestedModel, models)
              if (sent === null) {
                // the list may be from before the account was given the model:
                // one past its time is read again first, and when that fails
                // nothing is known, so the request goes as it came
                models = await fetchLiveModels(a.access, accountKey).catch(() => null)
                sent = models ? modelFor(requestedModel, models) : requestedModel
              }
              const deniedBeforeSend = activeDenied(accountKey)
              if (deniedBeforeSend) {
                return deniedResponse(deniedBeforeSend, didRenew ? "renewed" : "kept", {
                  cooldownUntil: deniedBeforeSend.until,
                  cooldownRemainingMs: Math.max(0, deniedBeforeSend.until - Date.now()),
                })
              }
              if (sent === null) return unservedAnswer(requestedModel, didRenew ? "renewed" : "kept")
              // changed on what goes out, its thinking level included:
              // parsedBody is what the host sent
              const out = JSON.parse(bodyText)
              let changed = sent !== requestedModel
              if (changed) out.model = sent
              const vendorId = sent.slice(sent.lastIndexOf("/") + 1)
              if (capOutput(out, models?.find((m) => m.id === vendorId))) changed = true
              if (changed) bodyText = JSON.stringify(out)
            }

            const sendOnce = (cred) => {
              // the conversation is read from what the host sent; what goes
              // to Raccoon is the desktop client's own headers, never the
              // host's or the agent's (an agent's User-Agent, a stray x-api-key)
              const session = sessionFor(new Headers(init?.headers ?? req?.headers), parsedBody, cred?.uid || cred?.accountId || "")
              const headers = new Headers(clientChatHeaders())
              headers.set("Authorization", "Bearer " + cred.access)
              headers.set("X-RACCOON-Call-Kind", "session_turn")
              if (session) {
                headers.set("X-RACCOON-Session-ID", session)
                const turn = turnOf(session, parsedBody)
                if (turn) headers.set("X-RACCOON-Turn-ID", turn)
              }
              return fetch(req ? req.url : input, {
                ...init,
                method: init?.method ?? req?.method ?? "POST",
                headers,
                body: bodyText,
              })
            }

            // One tool whose schema recurses fails the turn before it is
            // generated: the recursion is cut in what was sent (the model,
            // level and output limit it was given stay) and asked once more.
            const send = async (cred) => {
              const res = await sendOnce(cred)
              if (!chatPath || res.status !== 400) return res
              const said = await res.clone().text().catch(() => "")
              const cut = CYCLIC_REF.test(said) ? uncycledTools(bodyText) : null
              if (cut === null) return res
              CYCLELESS.add(requestedModel)
              bodyText = cut
              return sendOnce(cred)
            }
            if (chatPath && CYCLELESS.has(requestedModel)) bodyText = uncycledTools(bodyText) ?? bodyText

            let res = await send(a)
            if (res.status === 401 && a.refresh && a.source !== "desktop") {
              try {
                const retryAuth = await currentAuth(client, a, true, { getAuth })
                a = retryAuth.a
                didRenew = true
                res = await send(a)
              } catch {}
            }
            const signInState = res.status === 401 ? "expired" : didRenew && res.ok ? "renewed" : "kept"
            if (res.ok) clearDenied(accountKey)
            if (res.status === 403) {
              const denied = await classify403(res, a?.access)
              if (denied) {
                res.body?.cancel().catch(() => {})
                const kept = noteDenied(accountKey, denied)
                return deniedResponse(kept || denied, signInState, kept ? {
                  cooldownUntil: kept.until,
                  cooldownRemainingMs: Math.max(0, kept.until - Date.now()),
                } : {})
              }
            }
            const restricted = await restrictedAnswer(res, signInState, a?.access)
            if (restricted) return restricted
            const short = await creditsAnswer(res, signInState, a?.access)
            if (short) return short
            return rewriteSseModel(res, requestedModel, signInState)
          },
        }
      },
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !(auth.access || auth.source === "desktop")) {
          return { error: "not signed in", signIn: "kept" }
        }
        try {
          let { a, didRenew } = await currentAuth(client, auth, false, { getAuth })
          let result
          try {
            result = await queryUsage(a.access, usageAccount(a))
          } catch (e) {
            if (e?.status === 401 && a.refresh && a.source !== "desktop") {
              const retryAuth = await currentAuth(client, a, true, { getAuth })
              a = retryAuth.a
              didRenew = true
              result = await queryUsage(a.access, usageAccount(a))
            } else {
              throw e
            }
          }
          return {
            ...result,
            // The card's name: the phone when the record has one, else what
            // the account is called (an older record has no phone).
            user: a.cardName || a.accountId || a.name || a.uid,
            // while the day's credits wait, a button that opens Raccoon's
            // own claim page (plugins #2290); a magpie that shows card
            // buttons says so, an older one and OpenCode ignore the field
            ...(magpie?.cardActions && claimWaitsToday(usageAccount(a)) ? { actions: [CLAIM_ACTION] } : {}),
            // the balance was just read with the token requests use (a 401 or
            // 200001/200003 throws), so this sign-in works now: "renewed"
            // takes off a lapse magpie marked before (a request's 401, a
            // refresh that failed), as agy-cli (plugins#2309) and agy-tui
            // (0.1.96) do. "kept" unless it had just refreshed left the
            // account signed out in magpie while its credits read fine. A
            // failed read below still says "kept", or "expired".
            signIn: "renewed",
          }
        } catch (e) {
          return {
            error: e?.message ?? String(e),
            signIn: e?.signIn === "expired" ? "expired" : "kept",
          }
        }
      },
      // the card's button (CLAIM_ACTION), on the user's click alone: it
      // opens Raccoon's web app in the user's browser, where Raccoon's own
      // page runs its captcha and claims; nothing is sent from here
      async action(getAuth, provider, { id } = {}) {
        if (id !== CLAIM_ACTION.id) throw new Error(`Raccoon's card has no action ${JSON.stringify(String(id))}`)
        let auth
        try {
          auth = await getAuth()
        } catch {}
        return { url: CLAIM_PAGE, ...claimOpenedFor(auth) }
      },
      async checkin(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !(auth.access || auth.source === "desktop")) {
          return { outcome: "failed", reason: "auth_expired", message: "not signed in" }
        }
        try {
          let { a } = await currentAuth(client, auth, false, { getAuth })
          try {
            return await performCheckIn(a, saveAuth)
          } catch (e) {
            if (e?.status === 401 && a.refresh && a.source !== "desktop") {
              ;({ a } = await currentAuth(client, a, true, { getAuth }))
              return await performCheckIn(a, saveAuth)
            }
            throw e
          }
        } catch (e) {
          return {
            outcome: "failed",
            reason: e?.signIn === "expired" ? "auth_expired" : checkinReason(e?.category) || "upstream_error",
            message: e?.message ?? String(e),
          }
        }
      },
      methods: [
        {
          type: "oauth",
          label: "商汤小浣熊账号 (浏览器登录 / 自动返回)",
          authorize: async () => browserSignIn(),
        },
        {
          type: "oauth",
          label: "商汤小浣熊桌面端登录态（读取本机客户端）",
          authorize: async () => desktopSignIn(),
        },
        {
          type: "oauth",
          label: "手动粘贴回调链接或 Token（非短信验证码）",
          authorize: async () => manualSignIn(),
        },
        {
          type: "oauth",
          label: "商汤小浣熊手机号 + 密码（仅本次登录，不保存密码）",
          prompts: [
            { type: "text", key: "phone", message: "手机号（可带国家码，如 +86 138...）", placeholder: "+86 13800138000" },
            { type: "password", key: "password", message: "密码" },
          ],
          authorize: async (inputs) => {
            const phone = String(inputs?.phone ?? "").trim()
            const password = String(inputs?.password ?? "")
            return {
              url: "",
              instructions: "正在用手机号和密码登录商汤小浣熊…",
              method: "auto",
              opened: true,
              callback: async () => {
                try {
                  return await passwordSignIn(phone, password)
                } catch (e) {
                  return { type: "failed", error: e?.message ?? String(e) }
                }
              },
            }
          },
        },
      ],
    },
  }
}

export const _internal = {
  settleMs: SETTLE_MS,
  unsaved,
  topBalance,
  browserSignIn,
  desktopAuthPath,
  desktopAuthCandidates,
  sameAccount,
  stripBearer,
  decodeJwtClaims,
  passwordSignIn,
  encryptCredential,
  splitPhone,
  jwtExpiryMs,
  hexIdToDecimal,
  extractUserId,
  extractDisplayName,
  parseCatalog,
  accountKeyOf,
  modelFor,
  listedModels,
  kinds,
  kindsWait,
  capOutput,
  catalogs,
  catalogPending,
  catalogWarm,
  normalizeRaccoonThinking,
  levelForEffort,
  applyThinkingLevel,
  objectParams,
  CYCLELESS,
  uncycled,
  cyclicRefs,
  variantsFor,
  thinkingOf,
  parseCallbackInput,
  rewriteSseModel,
  beijingTodayKey,
  billKey,
  dailyClaimOf,
  claimWaiting,
  CLAIM_ACTION,
  CLAIM_PAGE,
  renewToken,
  desktopPlatform,
  clientChatHeaders,
  clientPlatform,
  desktopOnboardingSettled,
  maskSaid,
  replySaid,
  classify403,
  deniedCooldowns,
  activeDenied,
  noteDenied,
  clearDenied,
  accountHintOf,
  checkinReason,
  renewed,
  renewing,
}
