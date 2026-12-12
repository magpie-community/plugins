// The Xiaomi sign-in the MiMo desktop app uses: account.xiaomi.com's
// long-poll page signs the account in, its passToken signs it on at the
// MiMo server, and the server's session cookies make the requests.
import { randomBytes } from "node:crypto"

export const ACCOUNT = "https://account.xiaomi.com"
export const BASE = "https://mimo-server-cn.xiaomimimo.com/api"
export const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) XiaomiMiMo/1.0 Chrome/144.0.0.0 Safari/537.36"

const RENEW_AFTER = 24 * 60 * 60 * 1000
export const LEAD_MS = 10 * 60 * 1000
const SIGN_IN_LIFE = 10 * 60 * 1000

export class Lapsed extends Error {}

const regionRefusal = () => new Error("Xiaomi MiMo doesn't serve this Xiaomi account (its region isn't served here)")
const serviceTokenAlias = (cookies) => cookies.serviceToken && !("mimopc_serviceToken" in cookies) ? cookies.serviceToken : ""

// A cookie jar, enough for the sign-on's redirects.
class Jar {
  constructor() {
    this.cookies = []
  }
  put(c) {
    this.cookies = this.cookies.filter((o) => !(o.name === c.name && o.domain === c.domain && o.path === c.path))
    if (!c.gone) this.cookies.push(c)
  }
  seed(url, name, value) {
    this.put({ name, value, domain: new URL(url).hostname.toLowerCase(), hostOnly: false, path: "/", secure: false })
  }
  take(res, url) {
    const u = new URL(url)
    const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
    for (const line of lines) {
      const [pair, ...attrs] = line.split(";")
      const eq = pair.indexOf("=")
      if (eq <= 0) continue
      const c = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: u.hostname.toLowerCase(), hostOnly: true, secure: false }
      const dir = u.pathname.lastIndexOf("/")
      c.path = dir > 0 ? u.pathname.slice(0, dir) : "/"
      for (const a of attrs) {
        const i = a.indexOf("=")
        const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase()
        const v = i < 0 ? "" : a.slice(i + 1).trim()
        if (k === "domain" && v) {
          const d = v.replace(/^\./, "").toLowerCase()
          if (c.domain === d || c.domain.endsWith("." + d)) Object.assign(c, { domain: d, hostOnly: false })
        } else if (k === "path" && v.startsWith("/")) c.path = v
        else if (k === "secure") c.secure = true
        else if (k === "max-age" && Number(v) <= 0) c.gone = true
        else if (k === "expires" && Date.parse(v) <= Date.now()) c.gone = true
      }
      this.put(c)
    }
  }
  for(url) {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    return this.cookies.filter((c) => {
      if (c.secure && u.protocol !== "https:") return false
      if (c.hostOnly ? host !== c.domain : host !== c.domain && !host.endsWith("." + c.domain)) return false
      return u.pathname === c.path || u.pathname.startsWith(c.path.endsWith("/") ? c.path : c.path + "/") || c.path === "/"
    })
  }
  header(url) {
    return this.for(url).map((c) => `${c.name}=${c.value}`).join("; ")
  }
}

const appHeaders = () => ({ "User-Agent": UA })

// session signs the account on at the MiMo server: /user/xiaomi/me sends
// the browser to account.xiaomi.com's serviceLogin, which (holding the
// passToken) sends it back through /sts, where the session cookies are set.
export async function session(creds, base) {
  const jar = new Jar()
  for (const [k, v] of [["userId", creds.userId], ["passToken", creds.passToken], ["cUserId", creds.cUserId],
    ["deviceId", creds.deviceId], ["pass_ua", "pc"], ["uLocale", "zh_CN"]]) {
    if (v) jar.seed(ACCOUNT, k, v)
  }
  const bu = new URL(base)
  const signal = AbortSignal.timeout(30_000)
  let url = base.replace(/\/+$/, "") + "/user/xiaomi/me"
  let res
  for (let hop = 0; ; hop++) {
    if (hop > 10) throw new Error("Xiaomi MiMo sign-in: too many redirects")
    const headers = appHeaders()
    const cookie = jar.header(url)
    if (cookie) headers.Cookie = cookie
    try {
      res = await fetch(url, { headers, redirect: "manual", signal })
    } catch (e) {
      throw new Error("Xiaomi MiMo sign-in: " + (e?.message ?? e))
    }
    jar.take(res, url)
    const loc = res.headers.get("location")
    if (res.status < 300 || res.status >= 400 || !loc) break
    await res.arrayBuffer().catch(() => {})
    const next = new URL(loc, url)
    if (next.protocol === "http:" && bu.protocol === "https:" && next.host.toLowerCase() === bu.host.toLowerCase()) next.protocol = "https:"
    url = next.href
  }
  const text = await res.text()
  if (res.status === 403) throw regionRefusal()
  let me
  try {
    me = JSON.parse(text)
  } catch {
    throw new Lapsed("Xiaomi MiMo: the Xiaomi sign-in has lapsed; sign in again")
  }
  if (me?.code === 403 || me?.code === 46109) throw regionRefusal()
  if (me?.code !== 0 || !String(me?.data?.userId ?? "")) throw new Lapsed("Xiaomi MiMo: the Xiaomi sign-in has lapsed; sign in again")
  const cookies = {}
  for (const c of jar.for(bu.href)) cookies[c.name] = c.value
  if (!Object.keys(cookies).length) throw new Error("Xiaomi MiMo sign-in: the server set no session")
  const alias = serviceTokenAlias(cookies)
  if (alias) cookies.mimopc_serviceToken = alias
  return { cookies, me: me.data }
}

export function cookieHeader(cookies) {
  const first = ["serviceToken", "userId", "cUserId"]
  const parts = first.filter((k) => k in cookies).map((k) => `${k}=${cookies[k]}`)
  const alias = serviceTokenAlias(cookies)
  if (alias) parts.push(`mimopc_serviceToken=${alias}`)
  for (const [k, v] of Object.entries(cookies)) if (!first.includes(k)) parts.push(`${k}=${v}`)
  return parts.join("; ")
}

export function toAuth(creds, cookies, issued) {
  return {
    type: "oauth",
    refresh: JSON.stringify(creds),
    access: JSON.stringify(cookies),
    expires: issued + RENEW_AFTER,
    accountId: creds.userId,
  }
}

export function fromAuth(auth) {
  if (auth?.type !== "oauth") return null
  try {
    const creds = JSON.parse(auth.refresh)
    let cookies = {}
    try {
      cookies = JSON.parse(auth.access || "{}") ?? {}
    } catch {}
    if (!creds?.passToken || !creds?.userId) return null
    creds.base ||= BASE
    return { creds, cookies, expires: Number(auth.expires) || 0 }
  } catch {
    return null
  }
}

function accountJSON(text) {
  try {
    return JSON.parse(text.trim().replace(/^&&&START&&&/, ""))
  } catch {
    return null
  }
}

const deviceId = () => "pc_" + randomBytes(16).toString("hex")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function accountGet(url, device, signal) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Cookie: `deviceId=${device}; pass_ua=pc; uLocale=zh_CN` }, signal })
  return { status: res.status, text: await res.text() }
}

// serviceOf is the sid and callback the MiMo server sends a browser with
// no session to account.xiaomi.com with.
export async function serviceOf(base) {
  let sid = "mimopc"
  let callback = base.replace(/\/+$/, "") + "/sts"
  try {
    const res = await fetch(base.replace(/\/+$/, "") + "/user/xiaomi/me", { headers: appHeaders(), redirect: "manual", signal: AbortSignal.timeout(15_000) })
    await res.arrayBuffer().catch(() => {})
    const loc = res.headers.get("location")
    if (loc) {
      const q = new URL(loc, base).searchParams
      sid = q.get("sid") || sid
      callback = q.get("callback") || callback
    }
  } catch {}
  return { sid, callback }
}

export async function startSignIn() {
  const device = deviceId()
  const { sid, callback } = await serviceOf(BASE)
  const q = new URLSearchParams({
    _group: "DEFAULT",
    _qrsize: "240",
    qs: "%3Fsid%3D" + encodeURIComponent(sid) + "%26_json%3Dtrue",
    callback,
    _hasLogo: "false",
    sid,
    serviceParam: "",
    _locale: "en_US",
  })
  const { status, text } = await accountGet(`${ACCOUNT}/longPolling/loginUrl?${q}`, device, AbortSignal.timeout(20_000))
  const lp = accountJSON(text)
  if (!lp || lp.code !== 0 || !lp.loginUrl || !lp.lp) {
    throw new Error(`Xiaomi MiMo sign-in: account.xiaomi.com answered ${status} ${lp?.desc || text.trim().slice(0, 200)}`)
  }
  const life = lp.timeout > 0 ? Math.min(lp.timeout * 1000, SIGN_IN_LIFE) : SIGN_IN_LIFE
  return { url: lp.loginUrl, lp: lp.lp, device, until: Date.now() + life }
}

export async function waitPoll(t) {
  while (Date.now() < t.until) {
    try {
      const left = t.until - Date.now()
      const { status, text } = await accountGet(t.lp, t.device, AbortSignal.timeout(Math.min(70_000, Math.max(left, 1))))
      const p = status === 200 ? accountJSON(text) : null
      if (p?.passToken && String(p.userId ?? "")) return p
    } catch {}
    await sleep(1000)
  }
  throw new Error("the Xiaomi sign-in page expired before the sign-in finished; start it again")
}

export async function signedInWith(p, device) {
  const creds = { userId: String(p.userId), cUserId: p.cUserId ?? "", passToken: p.passToken, deviceId: device, base: BASE }
  const s = await session(creds, BASE)
  return { creds: { ...creds, userId: String(s.me?.userId ?? "") || creds.userId }, cookies: s.cookies }
}
