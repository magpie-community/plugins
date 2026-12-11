// Sign-in material for the WorkRally provider.
//
// The desktop app authenticates the LLM proxy with the login cookies that the
// `tviLoginCallback` response set on workrally.qq.com. There is no OAuth
// access/refresh token and no expiring credential: once set, the cookies are
// what the account consists of. This module stores them, parses them back and
// turns them into a Cookie header.
//
// Stored shape (what `auth.loader`'s getAuth() returns):
//   { type: "api", key: JSON.stringify({ cookie, accountId, ecell, userId, name, savedAt }) }

import { SIGNED_IN_COOKIE_NAMES } from "./config.mjs"

/** Cookie names that are structurally present on every request and prove nothing. */
const ANONYMOUS_COOKIE_NAMES = new Set([
  "_gcl_ls",
  "_ga",
  "_gid",
  "lang",
  "region",
  "gtraceid",
  "qyid",
  "device_id",
  // Tencent's anonymous visitor cookies: set before any sign-in.
  "pgv_pvid",
  "pgv_pvid_region",
  "pgv_pvi",
  "uq_rt",
  "tj_ver",
  "video_guid",
  // Anonymous visitor identifiers and the site's static visitor session:
  // seen on a signed-out browser during development.
  "koa:sess",
  "koa:sess.sig",
  "_qimei_uuid42",
  "_qimei_h38",
  "_qimei_fst",
  "_qimei_uuid101",
  "_qimei_i_3",
  "_qimei_q36",
  "_qimei_q39",
  "_qimei_q42",
  "_qimei_fingerprint",
  "_qimei_fingerprint_h38",
  "ssid",
])

const FIRST_TOKEN_ATTRIBUTE = /^(path|domain|expires|max-age|secure|httponly|samesite|partitioned|priority)\s*(=|$)/i

/**
 * Parse a `Set-Cookie` header or header array into cookie records.
 * Accepts: string ("a=1; Path=/; Domain=.qq.com"), string[] ,
 * or an object map { name: value }.
 */
export function parseSetCookie(input) {
  const list = Array.isArray(input) ? input : typeof input === "string" ? [input] : []
  const out = []
  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const parts = raw.split(";")
    const first = parts.shift() ?? ""
    const eq = first.indexOf("=")
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (!name) continue
    // "Path=/; Secure" is an attribute string, not a cookie.
    if (FIRST_TOKEN_ATTRIBUTE.test(name)) continue
    const record = { name, value, domain: "", path: "/", expires: 0, secure: false, httpOnly: false }
    for (const attr of parts) {
      const i = attr.indexOf("=")
      const k = (i < 0 ? attr : attr.slice(0, i)).trim().toLowerCase()
      const v = i < 0 ? "" : attr.slice(i + 1).trim()
      if (k === "domain") record.domain = v
      else if (k === "path") record.path = v || "/"
      else if (k === "expires") record.expires = Math.floor(Date.parse(v) / 1000) || 0
      else if (k === "max-age") record.expires = Math.floor(Date.now() / 1000) + (Number(v) || 0)
      else if (k === "secure") record.secure = true
      else if (k === "httponly") record.httpOnly = true
    }
    out.push(record)
  }
  return out
}

/**
 * Keep only cookies that are both for workrally.qq.com (or a parent of it) and
 * not expired, and collapse duplicates (later wins, as a browser would).
 */
export function selectSiteCookies(records, now = Date.now()) {
  const byName = new Map()
  for (const r of records) {
    if (!r || !r.name) continue
    const d = String(r.domain ?? "").trim().toLowerCase().replace(/^\./, "")
    if (d && !(d === "qq.com" || d.endsWith(".qq.com") || "workrally.qq.com" === d || "workrally.qq.com".endsWith(`.${d}`))) continue
    if (r.expires && r.expires * 1000 <= now) continue
    byName.set(r.name, r.value)
  }
  return byName
}

/** Cookie header value from a name→value map, an array of records, or a header string. */
export function cookieHeaderOf(source) {
  if (typeof source === "string") {
    // Already a `a=1; b=2` header (what the stored account holds).
    return source
      .split(";")
      .map((p) => p.trim())
      .filter((p) => p && p.includes("=") && !p.startsWith("="))
      .join("; ")
  }
  const pairs =
    source instanceof Map
      ? [...source.entries()]
      : Array.isArray(source)
        ? source.map((r) => [r?.name, r?.value])
        : Object.entries(source ?? {})
  return pairs
    .filter(([k, v]) => k && v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("; ")
}

/**
 * Does this cookie set look like a signed-in WorkRally session?
 * Returns { ok, matched }.
 *
 * `callbackSeen` is the signal the login flow can trust on its own: the login
 * route only sets cookies on success. Without it, the header must carry a
 * named sign-in cookie, or a non-empty cookie that is not one of the
 * anonymous visitor cookies the site sets before any sign-in.
 *
 * `strict` skips the unnamed-cookie fallback: the login flow uses it so a
 * visitor tracking cookie (Qimei and friends) can never pass for a session.
 */
export function looksSignedIn(cookieHeader, { callbackSeen = false, strict = false } = {}) {
  if (callbackSeen && !strict) return { ok: true, matched: "login-callback" }
  const pairs = String(cookieHeader ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("="))
    .map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()])
    .filter(([name]) => name)
  if (!pairs.length) return { ok: false, matched: "" }

  // A signed-in cookie counts when it is the name itself or one of its
  // tenants (`zw.ticket`, `zaccesstoken.sig`). A `.sig` signature alone must
  // never be reported as the match. A name that already ends in "." or "."
  // style prefix matches as a plain prefix.
  for (const [name] of pairs) {
    for (const wanted of SIGNED_IN_COOKIE_NAMES) {
      if (name === wanted) return { ok: true, matched: name }
      const tenant = wanted.endsWith(".") ? name.startsWith(wanted) : name.startsWith(`${wanted}.`)
      if (tenant && !/\.sig$/.test(name)) return { ok: true, matched: name }
    }
  }
  if (strict) return { ok: false, matched: "" }
  for (const [name, value] of pairs) {
    if (ANONYMOUS_COOKIE_NAMES.has(name) || ANONYMOUS_COOKIE_NAMES.has(name.replace(/^_+/, ""))) continue
    if (name.startsWith("_qimei")) continue
    // A lone signature proves nothing on its own.
    if (/\.sig$/.test(name)) continue
    if (value.length >= 8) return { ok: true, matched: name }
  }
  return { ok: false, matched: "" }
}

export function cookieValueOf(cookieHeader, name) {
  for (const part of String(cookieHeader ?? "").split(";")) {
    const i = part.indexOf("=")
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return ""
}

/** Build the stored `key` string for one account. */
export function encodeAccount({ cookie, accountId, ecell, userId, name }) {
  return JSON.stringify({
    cookie: String(cookie ?? "").trim(),
    accountId: accountId || ecell || userId || "",
    ecell: ecell || "",
    userId: userId || "",
    name: name || ecell || "",
    savedAt: new Date().toISOString(),
  })
}

/** Read a stored `key` back; never throws. */
export function decodeAccount(auth) {
  const raw = auth?.key
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return null
    const cookie = typeof parsed.cookie === "string" ? parsed.cookie.trim() : ""
    if (!cookie || !cookie.includes("=")) return null
    return {
      cookie,
      accountId: String(parsed.accountId ?? parsed.ecell ?? parsed.userId ?? ""),
      ecell: String(parsed.ecell ?? ""),
      userId: String(parsed.userId ?? ""),
      name: String(parsed.name ?? parsed.ecell ?? ""),
      savedAt: String(parsed.savedAt ?? ""),
    }
  } catch {
    return null
  }
}