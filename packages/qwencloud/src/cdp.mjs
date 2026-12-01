// Takes the console sign-in from a browser the plugin opens. Each account
// keeps its own persistent Chromium profile (profiles/<accountId>); the
// sign-in prompt lists them, and re-authing an account reuses its profile
// (already logged in → instant cookie refresh). A new account gets a fresh
// profile, kept under its accountId after login. CDP reads the cookies
// (HttpOnly included) and ALIYUN_CONSOLE_CONFIG; magpie keeps accounts apart
// by accountId (CURRENT_PK).
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { join } from "node:path"
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, renameSync, readFileSync, writeFileSync } from "node:fs"
import { safeAccountName } from "./account.mjs"

const CONSOLE_URL = "https://home.qwencloud.com/analytics/token-plan/individual?region=ap-southeast-1"
const BROWSERS = ["chromium", "chromium-browser", "vivaldi", "vivaldi-stable", "google-chrome", "google-chrome-stable"]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function findBrowser(which = Bun.which) {
  for (const name of BROWSERS) {
    const p = which(name)
    if (p) return p
  }
  return null
}

const matchesDomain = (c, domain) => {
  const d = String(c.domain || "").replace(/^\./, "")
  return d && (domain === d || domain.endsWith("." + d))
}

export function cookieHeader(cookies, domain) {
  return cookies.filter((c) => matchesDomain(c, domain)).map((c) => `${c.name}=${c.value}`).join("; ")
}

const consoleCookies = (cookies) => (cookies || []).filter((c) => matchesDomain(c, "home.qwencloud.com"))

// the console's auth cookies are session-scoped: they die when the browser
// closes and never reach the profile's disk. Keep them per account and inject
// them on reuse, so a re-auth opens already logged in.
const COOKIES_FILE = "qw-cookies.json"
function saveCookies(dir, cookies) {
  try { writeFileSync(join(dir, COOKIES_FILE), JSON.stringify(cookies)) } catch { /* best effort */ }
}
function loadCookies(dir) {
  try { return JSON.parse(readFileSync(join(dir, COOKIES_FILE), "utf8")) } catch { return [] }
}
async function injectCookies(cdp, cookies) {
  const future = Math.floor(Date.now() / 1000) + 30 * 86400
  for (const ck of cookies) {
    try {
      await cdp.send("Network.setCookie", { name: ck.name, value: ck.value, domain: ck.domain, path: ck.path || "/", secure: !!ck.secure, httpOnly: !!ck.httpOnly, sameSite: ck.sameSite, expires: future })
    } catch { /* one cookie refused is not fatal */ }
  }
}

export function isAuthed(config) {
  return !!config && !!config.CURRENT_PK && !!config.SEC_TOKEN && config.SEC_TOKEN !== "0"
}

// the account's stable id (CURRENT_PK) and its display name
export function accountOf(config) {
  const pk = String(config?.CURRENT_PK ?? "")
  return { accountId: pk, account: config?.ACCOUNT_NAME || pk }
}

const profilesDir = (storageDir) => join(storageDir, "profiles")

// the sign-in prompt's choices: the accounts that have a kept profile, plus New
export function accountOptions(storageDir) {
  let ids = []
  try {
    ids = readdirSync(profilesDir(storageDir), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch { /* none yet */ }
  return [...ids.map((id) => ({ label: id, value: id })), { label: "➕ New account", value: "new" }]
}

// reuse the account's kept profile (instant re-auth), or a fresh one for a new account
export function chooseProfile(storageDir, account) {
  mkdirSync(storageDir, { recursive: true })
  const kept = account && account !== "new" ? join(profilesDir(storageDir), account) : null
  if (kept && existsSync(kept)) return { profile: kept, reuse: true }
  return { profile: mkdtempSync(join(storageDir, "login-")), reuse: false }
}

// keep the profile under the account actually logged in, so the next sign-in reuses it
export function persistProfile(profile, storageDir, accountId) {
  const dir = profilesDir(storageDir)
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, accountId)
  if (profile !== dest) {
    rmSync(dest, { recursive: true, force: true })
    renameSync(profile, dest)
  }
  return dest
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

export class CDP {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    const fail = () => {
      for (const p of this.pending.values()) p.reject(Object.assign(new Error("CDP connection closed"), { cancelled: true }))
      this.pending.clear()
    }
    ws.addEventListener("close", fail)
    ws.addEventListener("error", fail)
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString())
      const p = this.pending.get(msg.id)
      if (p) {
        this.pending.delete(msg.id)
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
}

const wsOpen = (ws) =>
  new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true })
    ws.addEventListener("error", () => reject(new Error("CDP websocket failed")), { once: true })
  })

// emailFromPage asks the console page itself for the account's security email:
// same origin, its own cookie, no request from this process (the plugin host
// may sit behind a proxy that cannot reach the console).
const EMAIL_EXPR = `(async () => {
  try {
    const token = window.ALIYUN_CONSOLE_CONFIG?.SEC_TOKEN ?? ""
    const body = "product=AccountCenter&action=QueryBasicSettings&sec_token=" + encodeURIComponent(token)
    const r = await fetch("/data/api.json?product=AccountCenter&action=QueryBasicSettings", {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json, text/plain, */*" },
      body,
    })
    const j = await r.json()
    const email = j?.data?.Data?.SecurityEmail
    return typeof email === "string" && email.includes("@") ? email : null
  } catch { return null }
})()`

const EMAIL_TIMEOUT_MS = 15000

async function emailFromPage(cdp) {
  try {
    let timer
    const res = await Promise.race([
      cdp.send("Runtime.evaluate", { expression: EMAIL_EXPR, awaitPromise: true, returnByValue: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("the console did not answer")), EMAIL_TIMEOUT_MS)
        timer.unref?.()
      }),
    ]).finally(() => clearTimeout(timer))
    const v = res?.result?.value
    return typeof v === "string" && v.includes("@") ? v : null
  } catch {
    return null
  }
}

export async function cdpSignIn({ storageDir, account, timeoutMs = 300000, headless = false, spawnImpl = spawn, fetchImpl = fetch, which = Bun.which } = {}) {
  const bin = findBrowser(which)
  if (!bin) throw new Error("no Chromium-based browser found (chromium/vivaldi/google-chrome)")
  if (!storageDir) throw new Error("storageDir is required")
  const port = await freePort()
  const wanted = account && account !== "new" ? safeAccountName(account) : undefined
  const { profile, reuse } = chooseProfile(storageDir, wanted)
  let persisted = false
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run", "--no-default-browser-check", "--no-proxy-server",
    ...(headless ? ["--headless=new"] : []),
    "--new-window", CONSOLE_URL,
  ]
  const proc = spawnImpl(bin, args, { stdio: "ignore" })
  let exited = false
  proc.once?.("exit", () => { exited = true })
  proc.once?.("error", () => { exited = true })
  const deadline = Date.now() + timeoutMs
  const list = async () => {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
      return await r.json()
    } catch {
      return []
    }
  }
  try {
    let page
    while (Date.now() < deadline) {
      if (exited) throw Object.assign(new Error("the browser was closed"), { cancelled: true })
      const targets = await list()
      page = targets.find((t) => t.type === "page" && /qwencloud\.com/.test(t.url || "")) || targets.find((t) => t.type === "page")
      if (page?.webSocketDebuggerUrl) break
      await sleep(500)
    }
    if (!page?.webSocketDebuggerUrl) throw Object.assign(new Error("the console page did not open"), { cancelled: true })
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await wsOpen(ws)
    const cdp = new CDP(ws)
    if (reuse) {
      const stored = loadCookies(profile)
      if (stored.length) {
        await injectCookies(cdp, stored)
        try { await cdp.send("Page.navigate", { url: CONSOLE_URL }) } catch { /* navigating */ }
      }
    }
    let config = null
    while (Date.now() < deadline) {
      if (exited) throw Object.assign(new Error("the browser was closed"), { cancelled: true })
      try {
        const res = await cdp.send("Runtime.evaluate", { expression: "window.ALIYUN_CONSOLE_CONFIG", returnByValue: true })
        config = res?.result?.value ?? null
      } catch { /* page navigating */ }
      if (isAuthed(config)) break
      await sleep(1500)
    }
    if (!isAuthed(config)) throw Object.assign(new Error("sign-in timed out or was cancelled"), { cancelled: true })
    const { cookies } = await cdp.send("Storage.getCookies", {})
    const cookie = cookieHeader(cookies || [], "home.qwencloud.com")
    if (!cookie) { try { ws.close() } catch { /* already closed */ } throw new Error("logged in but no console cookies were read") }
    const secToken = config.SEC_TOKEN
    const email = await emailFromPage(cdp)
    try { ws.close() } catch { /* already closed */ }
    const named = email ?? accountOf(config).accountId
    const dest = persistProfile(profile, storageDir, safeAccountName(named))
    saveCookies(dest, consoleCookies(cookies))
    persisted = true
    return { cookie, secToken, accountId: named, account: named, region: "ap-southeast-1" }
  } finally {
    try { proc.kill("SIGTERM") } catch { /* already gone */ }
    if (!persisted && !reuse) { try { rmSync(profile, { recursive: true, force: true }) } catch { /* best-effort cleanup */ } }
  }
}