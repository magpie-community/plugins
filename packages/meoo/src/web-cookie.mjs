// src/web-cookie.mjs —— 从本机浏览器的 Cookie 库找回 meoo.com 网页会话
//
// 为什么需要它：Meoo 的「每日登录积分」只认网页 Cookie（`/api/mc/entitlement/init`），
// 设备授权拿不到它。用户已经在系统浏览器里登录过 meoo.com 时，再让他 F12 复制
// 整段 Cookie 是多余的一步 —— 这里只读地扫本机浏览器的 Cookie 库，把**属于这个
// 账号（严格校验 user_id === uid）**的会话取出来，交给 checkin 使用。
//
// 安全边界（和「复用本机登录态」同一套纪律）：
//   · 只读：Cookie 库先复制到临时目录再查询，绝不写回浏览器文件；
//   · 只认登录态：候选 Cookie 必须含 oneday_sid / login_oneday_ticket，且经
//     GET /api/v1/user/me 返回的 user_id **严格等于**当前账号的 uid；
//   · 失配即丢弃：绝不把 A 账号的 Cookie 写进 B 账号（多账号场景下这是最危险的错误）；
//   · 不解密拿不到的（Windows Chrome 127+ 的 App-Bound v20、缺少钥匙串权限）
//     直接跳过，回退到「手动粘贴 Cookie」，不猜、不硬塞。
//
// 实现思路来自 makise2060/magpie-meoo-auth 与 Fish-under-sea/opencode-meoo-auth
// （均 MIT，见 NOTICE.md），按本仓库的模块边界重写。

import { existsSync, readFileSync, readdirSync, mkdtempSync, copyFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { homeDir } from "./home.mjs"
import { tmpdir } from "node:os"
import { createDecipheriv, pbkdf2Sync } from "node:crypto"
import { execFileSync } from "node:child_process"

export const REQUIRED_WEB_COOKIES = ["oneday_sid", "login_oneday_ticket"]
export const PREFERRED_WEB_COOKIES = [
  "oneday_sid",
  "oneday_sid.sig",
  "login_oneday_ticket",
  "login_oneday_ticket.sig",
  "lang",
  "lang.sig",
]

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36"

// ── Cookie 头 ─────────────────────────────────────────────────────────

/** "a=1; b=2" → Map。值里允许出现 '='，只在第一个 '=' 处切。 */
export function parseCookiePairs(header) {
  const out = new Map()
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    out.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
  }
  return out
}

export function hasRequiredWebCookies(header) {
  const pairs = parseCookiePairs(header)
  return REQUIRED_WEB_COOKIES.every((k) => Boolean(pairs.get(k)))
}

/**
 * 把浏览器 Cookie 行拼成请求头，只收 meoo.com 及其子域。
 *
 * @param {Array<{name?:string,value?:string,domain?:string,host?:string,host_key?:string,expires_utc?:number,expiry?:number}>} cookies
 * @param {string} [siteHost]
 * @returns {string} 缺少必需 Cookie 时返回空串
 */
export function formatMeooCookieHeader(cookies, siteHost = "meoo.com") {
  const nowMs = Date.now()
  const chromeEpochOffsetSec = 11_644_473_600 // 1601-01-01 → 1970-01-01
  const byName = new Map()

  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c?.name || c?.value == null || c?.value === "") continue
    const domain = String(c.domain ?? c.host ?? c.host_key ?? "")
      .replace(/^\./, "")
      .toLowerCase()
    if (domain && domain !== siteHost && !domain.endsWith(`.${siteHost}`)) continue

    // 过期判断：Chrome 用 1601 纪元的微秒；Firefox 用 1970 秒。0 表示会话 Cookie。
    let expiresMs = 0
    if (Number(c.expires_utc) > 0) expiresMs = Number(c.expires_utc) / 1000 - chromeEpochOffsetSec * 1000
    else if (Number(c.expiry) > 0) expiresMs = Number(c.expiry) * 1000
    if (expiresMs && expiresMs < nowMs) continue

    // 同名 Cookie：主域优先，其次保留到期更晚的那条
    const score = (domain === siteHost ? 2 : 1) * 1e16 + (expiresMs || 0)
    const prev = byName.get(c.name)
    if (!prev || score >= prev.score) byName.set(c.name, { value: String(c.value), score })
  }

  if (!REQUIRED_WEB_COOKIES.every((k) => byName.has(k))) return ""

  const ordered = []
  for (const k of PREFERRED_WEB_COOKIES) {
    if (byName.has(k)) {
      ordered.push(`${k}=${byName.get(k).value}`)
      byName.delete(k)
    }
  }
  for (const [k, v] of byName) ordered.push(`${k}=${v.value}`)
  return ordered.join("; ")
}

// ── SQLite 只读查询 ───────────────────────────────────────────────────

let sqliteLoader = null

/** 先试 bun:sqlite（magpie 宿主），再试 node:sqlite（Node 22+），都不行返回 null。 */
async function openReadonlySqlite(file) {
  if (!sqliteLoader) {
    sqliteLoader = (async () => {
      try {
        const { Database } = await import("bun:sqlite")
        return (f) => {
          const db = new Database(f, { readonly: true })
          return { all: (sql) => db.query(sql).all(), close: () => db.close() }
        }
      } catch {}
      try {
        const { DatabaseSync } = await import("node:sqlite")
        return (f) => {
          const db = new DatabaseSync(f, { readOnly: true })
          return { all: (sql) => db.prepare(sql).all(), close: () => db.close() }
        }
      } catch {}
      return null
    })()
  }
  const open = await sqliteLoader
  return open ? open(file) : null
}

/** 复制到临时目录再查（浏览器运行时库可能被锁），copy 失败就退回直接打开。 */
async function querySqlite(file, sql) {
  let db = null
  let dir = null
  try {
    dir = mkdtempSync(join(tmpdir(), "meoo-cookies-"))
    const copy = join(dir, "db.sqlite")
    copyFileSync(file, copy)
    for (const ext of ["-wal", "-shm"]) {
      if (existsSync(file + ext)) copyFileSync(file + ext, copy + ext)
    }
    db = await openReadonlySqlite(copy)
    return db ? db.all(sql) : []
  } catch {
    return []
  } finally {
    try {
      db?.close?.()
    } catch {}
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {}
    }
  }
}

// ── Chromium 系解密 ───────────────────────────────────────────────────

function execText(file, args, timeout = 4000) {
  try {
    return String(
      execFileSync(file, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "ignore"] }),
    ).trim()
  } catch {
    return ""
  }
}

function windowsDpapiUnprotect(encryptedKeyB64) {
  if (process.platform !== "win32" || !encryptedKeyB64) return null
  const raw = Buffer.from(encryptedKeyB64, "base64")
  if (raw.subarray(0, 5).toString("latin1") !== "DPAPI") return null
  const enc = raw.subarray(5).toString("base64")
  const ps =
    `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String('${enc}'); ` +
    `$d=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'); ` +
    `[Convert]::ToBase64String($d)`
  const out = execText("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], 6000)
  return out ? Buffer.from(out, "base64") : null
}

/** 每浏览器一份 Safe Storage 密码（macOS Keychain / Windows DPAPI / Linux "peanuts"）。 */
const masterKeyCache = new Map()

function chromiumMasterKey(root, safeStorageName) {
  const cacheKey = `${root}\n${safeStorageName}`
  if (masterKeyCache.has(cacheKey)) return masterKeyCache.get(cacheKey) || null
  const key = computeChromiumMasterKey(root, safeStorageName)
  masterKeyCache.set(cacheKey, key)
  return key
}

function computeChromiumMasterKey(root, safeStorageName) {
  if (process.platform === "win32") {
    let localState = null
    try {
      localState = JSON.parse(readFileSync(join(root, "Local State"), "utf8"))
    } catch {}
    return windowsDpapiUnprotect(localState?.os_crypt?.encrypted_key)
  }
  if (process.platform === "darwin" && safeStorageName) {
    const pw = execText("security", ["find-generic-password", "-w", "-s", safeStorageName])
    return pw ? pbkdf2Sync(pw, "saltysalt", 1003, 16, "sha1") : null
  }
  if (process.platform === "linux") {
    // 未接 libsecret 的 Chrome/Chromium 用固定密码；接了的解出来是乱码，验身份会失败。
    return pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1")
  }
  return null
}

/**
 * 解一条 Chromium Cookie。v10/v11 是 AES-128-CBC（mac/Linux）或 AES-256-GCM（Win）；
 * v20 是 Windows App-Bound Encryption，进程外无法解密，直接放弃。
 *
 * @returns {string} 明文；解不出返回空串
 */
export function decryptChromiumValue(masterKey, rawValue, plainValue, platform = process.platform) {
  if (typeof plainValue === "string" && plainValue) return plainValue
  if (!rawValue || !rawValue.length || !masterKey) return ""
  const buf = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(rawValue)
  const head = buf.subarray(0, 3).toString("latin1")
  if (head === "v20") return ""
  if (head !== "v10" && head !== "v11") return buf.toString("utf8")

  try {
    if (platform === "win32") {
      if (buf.length < 31) return ""
      const nonce = buf.subarray(3, 15)
      const tag = buf.subarray(buf.length - 16)
      const cipher = buf.subarray(15, buf.length - 16)
      const d = createDecipheriv("aes-256-gcm", masterKey, nonce)
      d.setAuthTag(tag)
      return Buffer.concat([d.update(cipher), d.final()]).toString("utf8")
    }
    const iv = Buffer.alloc(16, 0x20) // 16 个空格
    const cipher = buf.subarray(3)
    const d = createDecipheriv("aes-128-cbc", masterKey, iv)
    return Buffer.concat([d.update(cipher), d.final()]).toString("utf8")
  } catch {
    return ""
  }
}

// ── 浏览器 Cookie 库位置 ──────────────────────────────────────────────

const appData = () => process.env.LOCALAPPDATA || join(homeDir(), "AppData", "Roaming")

/** @returns {Array<{dir:string,safeStorage:string,label:string}>} */
export function chromiumRoots() {
  const out = []
  const explicit = process.env.MEOO_WEB_PROFILE
  if (explicit) out.push({ dir: explicit, safeStorage: "", label: "MEOO_WEB_PROFILE" })

  if (process.platform === "darwin") {
    const a = join(homeDir(), "Library", "Application Support")
    out.push({ dir: join(a, "Google", "Chrome"), safeStorage: "Chrome Safe Storage", label: "Chrome" })
    out.push({ dir: join(a, "Microsoft Edge"), safeStorage: "Microsoft Edge Safe Storage", label: "Edge" })
    out.push({ dir: join(a, "BraveSoftware", "Brave-Browser"), safeStorage: "Brave Safe Storage", label: "Brave" })
    out.push({ dir: join(a, "Chromium"), safeStorage: "Chromium Safe Storage", label: "Chromium" })
    out.push({ dir: join(a, "Vivaldi"), safeStorage: "Vivaldi Safe Storage", label: "Vivaldi" })
  } else if (process.platform === "win32") {
    out.push({ dir: join(appData(), "Google", "Chrome", "User Data"), safeStorage: "", label: "Chrome" })
    out.push({ dir: join(appData(), "Microsoft", "Edge", "User Data"), safeStorage: "", label: "Edge" })
    out.push({ dir: join(appData(), "BraveSoftware", "Brave-Browser", "User Data"), safeStorage: "", label: "Brave" })
  } else {
    const c = join(homeDir(), ".config")
    out.push({ dir: join(c, "google-chrome"), safeStorage: "", label: "Chrome" })
    out.push({ dir: join(c, "chromium"), safeStorage: "", label: "Chromium" })
    out.push({ dir: join(c, "microsoft-edge"), safeStorage: "", label: "Edge" })
    out.push({ dir: join(c, "BraveSoftware", "Brave-Browser"), safeStorage: "", label: "Brave" })
  }
  return out
}

function profilesOf(root) {
  const dirs = []
  // 环境变量可能直接指向某个 profile（含 Network/Cookies）
  if (existsSync(join(root, "Network", "Cookies")) || existsSync(join(root, "Cookies"))) {
    return [root]
  }
  try {
    for (const ent of readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      if (ent.name === "Default" || /^Profile \d+$/.test(ent.name)) dirs.push(join(root, ent.name))
    }
  } catch {}
  return dirs
}

function firefoxProfiles() {
  const roots = []
  if (process.platform === "win32") roots.push(join(appData(), "Mozilla", "Firefox", "Profiles"))
  else if (process.platform === "darwin") roots.push(join(homeDir(), "Library", "Application Support", "Firefox", "Profiles"))
  else roots.push(join(homeDir(), ".mozilla", "firefox"))
  const out = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    try {
      for (const ent of readdirSync(root, { withFileTypes: true })) {
        if (ent.isDirectory()) out.push(join(root, ent.name))
      }
    } catch {}
  }
  return out
}

/** 扫一遍本机浏览器，返回可拼成 Cookie 头的候选（未验身份）。缓存 60 秒。 */
let jarCache = { at: 0, jars: [] }
// 找不到的 uid 短期记住，避免一天内反复读浏览器库 / 反复触达钥匙串。
const notFoundUntil = new Map()

/** 自动找回总开关：MEOO_COOKIE_AUTOLOAD=0 关闭（例如不想让插件读浏览器库）。 */
function autoLoadEnabled() {
  return process.env.MEOO_COOKIE_AUTOLOAD !== "0"
}

export async function listCandidateJars({ fresh = false } = {}) {
  if (!fresh && Date.now() - jarCache.at < 60_000) return jarCache.jars
  const jars = []

  for (const root of chromiumRoots()) {
    if (!existsSync(root.dir)) continue
    for (const prof of profilesOf(root.dir)) {
      const dbFile = [join(prof, "Network", "Cookies"), join(prof, "Cookies")].find((f) => existsSync(f))
      if (!dbFile) continue
      const rows = await querySqlite(
        dbFile,
        "SELECT host_key, name, value, encrypted_value, expires_utc FROM cookies WHERE host_key LIKE '%meoo%'",
      )
      if (!rows.length) continue

      // 有密文才需要钥匙串；纯明文列（少见）直接可用。
      const needsKey = rows.some((r) => r?.encrypted_value && !r?.value)
      const key = needsKey ? chromiumMasterKey(root.dir, root.safeStorage) : null
      const decoded = []
      for (const r of rows) {
        const val = decryptChromiumValue(key, r?.encrypted_value, r?.value)
        if (val) decoded.push({ host_key: r.host_key, name: r.name, value: val, expires_utc: r.expires_utc })
      }
      const header = formatMeooCookieHeader(decoded)
      if (header) jars.push({ header, source: `${root.label}/${prof.split(/[\\/]/).pop()}` })
    }
  }

  for (const prof of firefoxProfiles()) {
    const dbFile = join(prof, "cookies.sqlite")
    if (!existsSync(dbFile)) continue
    const rows = await querySqlite(dbFile, "SELECT host, name, value, expiry FROM moz_cookies WHERE host LIKE '%meoo%'")
    const header = formatMeooCookieHeader(rows)
    if (header) jars.push({ header, source: `Firefox/${prof.split(/[\\/]/).pop()}` })
  }

  jarCache = { at: Date.now(), jars }
  return jars
}

// ── 验身份并挑选 ──────────────────────────────────────────────────────

/**
 * 用候选 Cookie 打 /api/v1/user/me，返回该 Cookie 实际归属的 uid（未登录返回 ""）。
 * 上游未登录时也回 200 + data:null + redirectUrl，所以必须看 data。
 */
export async function cookieUidOf(cookie, { origin = "https://meoo.com", fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${origin}/api/v1/user/me`, {
      headers: { Cookie: cookie, Referer: `${origin}/`, Accept: "application/json", "User-Agent": UA },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) return ""
    const body = await res.json()
    const me = body?.data ?? null
    if (!me) return ""
    return String(me.userId || me.user_id || me.id || "").trim()
  } catch {
    return ""
  }
}

/**
 * 找出本机浏览器里属于 uid 的 meoo.com 网页会话。
 *
 * @param {{uid:string, origin?:string, fetchImpl?:Function, jars?:Array<{header:string,source:string}>}} opts
 * @returns {Promise<{cookie:string, source:string}|null>}
 */
export async function discoverWebCookie({ uid, origin, fetchImpl, jars } = {}) {
  const want = String(uid || "").trim()
  if (!want || !autoLoadEnabled()) return null
  if ((notFoundUntil.get(want) || 0) > Date.now()) return null

  const candidates = jars ?? (await listCandidateJars())
  for (const jar of candidates) {
    if (!hasRequiredWebCookies(jar.header)) continue
    const got = await cookieUidOf(jar.header, { origin, fetchImpl })
    if (got === want) {
      notFoundUntil.delete(want)
      return { cookie: jar.header, source: jar.source }
    }
  }
  notFoundUntil.set(want, Date.now() + 10 * 60_000)
  return null
}

/** 测试用：清缓存。 */
export function resetJarCache() {
  jarCache = { at: 0, jars: [] }
  notFoundUntil.clear()
}