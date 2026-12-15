import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  browserArgs as runtimeArgs,
  browserInstallations,
  browserName,
  isExecutableFile,
  browserCandidatePaths as runtimeCandidatePaths,
  browserCandidates as runtimeCandidates,
  connectCDP,
  openBrowser,
  openIsolatedTab,
} from "./browser-runtime.mjs"

export { connectCDP }
export const AUTO_BROWSER = "__gemini_auto__"
export const SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent("https://gemini.google.com/app")
const GEMINI = "https://gemini.google.com/app", NEED = ["__Secure-1PSID", "__Secure-1PSIDTS"]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The prompt's automatic choice is a sentinel, never an executable path.
export const autoOption = { label: "自动选择", value: AUTO_BROWSER, hint: "" }
const hasSession = (c) => NEED.every((n) => c?.[n])

export function profileRoot(env = process.env, platform = process.platform) {
  if (env.GEMINI_WEB_PROFILE) return env.GEMINI_WEB_PROFILE
  const base = platform === "win32" ? (env.LOCALAPPDATA || env.APPDATA || tmpdir()) : (env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"))
  return join(base, "magpie", "gemini-web-browser")
}

export const browserCandidatePaths = (platform = process.platform, env = process.env) =>
  runtimeCandidatePaths({ platform, env })

export const browserCandidates = (platform = process.platform, env = process.env, { exists, defaultBrowser } = {}) =>
  runtimeCandidates({ explicit: env.GEMINI_WEB_BROWSER, platform, env, ...(exists ? { exists } : {}), ...(defaultBrowser !== undefined ? { defaultBrowser } : {}) })

export const findBrowser = (platform = process.platform, env = process.env, options) =>
  browserCandidates(platform, env, options)[0] ?? ""

export { browserName }
export function browserSelectEntries(paths) {
  return browserInstallations(paths.filter(path => isExecutableFile(path))).map(({ path, label }) => ({ value: path, hint: path, label }))
}

export const browserArgs = (profile, _port, url, { headless = false, browser = "chromium" } = {}) =>
  runtimeArgs({ browser, profile, transport: "port", headless, url })

export { isExecutableFile }

export function validateBrowserExecutable(path, platform = process.platform) {
  if (isExecutableFile(path, platform)) return path
  throw Object.assign(new Error(`你选择的浏览器不存在或不可执行：${path}。请重新登录并选择一个本机可用的浏览器。`), { code: "browser_missing" })
}

export function googleCookies(list) {
  const out = {}
  for (const c of list ?? []) {
    const d = String(c?.domain ?? "").replace(/^\./, "")
    if ((d === "google.com" || d === "gemini.google.com") && (c.path ?? "/") === "/" && typeof c.name === "string" && typeof c.value === "string") out[c.name] = c.value
  }
  return out
}

async function connectReady(endpoint, timeout = 5000) {
  const deadline = Date.now() + timeout
  for (;;) {
    try {
      return await connectCDP(endpoint, { timeout: Math.min(3000, Math.max(500, deadline - Date.now())) })
    } catch (e) {
      if (Date.now() >= deadline || /Expected an HTTP/.test(e?.message ?? "")) throw e
      await sleep(250)
    }
  }
}

// Per-account isolated BrowserContext and target-scoped tracking via browser-runtime's openIsolatedTab().
async function connectCdpSession(endpoint, url, { browserContextId = "", createContext = false, timeout = 5000 } = {}) {
  const conn = await connectReady(endpoint, timeout)
  let tab
  try {
    tab = await openIsolatedTab(conn, { url, createContext, browserContextId })
  } catch (e) {
    await conn.close()
    throw e
  }
  if (!tab) { await conn.close(); return null }
  const cookies = async () => googleCookies(await tab.cookies())
  return {
    browserContextId: tab.browserContextId,
    get exited() { return tab.exited },
    startupError: "",
    cookies,
    setCookies: (list) => conn.send("Storage.setCookies", { browserContextId: tab.browserContextId, cookies: list }),
    pages: () => tab.pages(),
    async close({ keepContext = false } = {}) {
      try { await tab.close({ keepContext }) } finally { await conn.close() }
    },
  }
}

export async function open(profile, url, { headless = false, browser = findBrowser(), args = [] } = {}) {
  if (!browser) {
    const configured = process.env.GEMINI_WEB_BROWSER?.trim()
    const msg = configured
      ? `GEMINI_WEB_BROWSER 指定的路径无效：${configured}。请检查路径是否正确，或取消设置该环境变量以自动查找浏览器。`
      : "没有找到 Chrome、Edge、Chromium 或 Brave。容器或共享内核部署请配置 GEMINI_WEB_BROWSER_CDP（参考 docker/compose.yaml），本机可安装浏览器或用 GEMINI_WEB_BROWSER 指定路径。"
    throw Object.assign(new Error(msg), { code: "browser_missing" })
  }
  const handle = await openBrowser({ browser, profile, transport: "port", headless, url, args })
  return {
    get exited() { return handle.exited },
    get startupError() { return handle.startupError },
    cookies: async () => googleCookies(await handle.cookies()),
    pages: () => handle.pages(),
    page: (options) => handle.page(options),
    close: () => handle.close(),
  }
}

export const onGemini = (urls) => (urls ?? []).some((u) => { try { const x = new URL(u); return x.protocol === "https:" && x.hostname === "gemini.google.com" } catch { return false } })

// Wait for both Gemini tab arrival and ready(cookies) because Google sets session cookies on intermediate pages (#1837).
export async function signIn(profile, { timeout = 5 * 60_000, poll = 1000, settle = 2500, recheck = 5000, ready = async () => true, opener = open, browser, cdpURL = "" } = {}) {
  const b = cdpURL ? await connectCdpSession(cdpURL, SIGN_IN, { createContext: true }) : await opener(profile, SIGN_IN, { browser })
  let session = null, gemini = false, url = "", error = "", checkedAt = -Infinity, seenPage = false, empty = 0, succeeded = false
  const readCookies = () => b.cookies().catch(() => null)
  const check = async (c) => {
    checkedAt = Date.now()
    let result
    try { result = await ready(c); error = "" }
    catch (e) { error = String(e?.message ?? e) }
    // An external sign-in tab may close while the account validation request is in flight.
    if (cdpURL && !(await b.pages()).length) return { state: "none", closed: true }
    if (!result) return null
    succeeded = true
    return { cookies: c, ready: result, ...(b.browserContextId ? { browserContextId: b.browserContextId } : {}) }
  }
  try {
    for (const end = Date.now() + timeout; Date.now() < end && !b.exited; await sleep(poll)) {
      const c = await readCookies(), pages = b.pages ? await b.pages().catch(() => null) : undefined
      if (pages) {
        // Chrome on macOS stays alive after closing its last window; two empty polls indicate closure.
        if (pages.length) { seenPage = true; empty = 0 } else if (seenPage && ++empty >= 2) break
        const away = pages.find((u) => !onGemini([u])); if (away) url = away
      }
      if (b.exited) break
      if (!hasSession(c)) continue
      session = c
      if (pages === undefined || onGemini(pages)) {
        if (!gemini) { gemini = true; await sleep(settle) }
        if (Date.now() - checkedAt >= recheck) {
          const now = await readCookies(); if (hasSession(now)) session = now
          const result = await check(session)
          if (result) return result
        }
      }
    }
    if (!session && b.startupError) throw new Error(b.startupError)
    if (!session || (cdpURL && b.exited)) return { state: "none", closed: b.exited || (seenPage && empty >= 2) }
    if (!b.exited) {
      const last = await readCookies()
      if (hasSession(last)) session = last
    }
    const result = await check(session)
    if (result) return result
    return gemini ? { state: "refused", error } : { state: "away", url, error }
  } finally { await b.close({ keepContext: succeeded }) }
}

// Saved cookies have no attributes, so reconstruct them as Google sets them
// for a signed-in gemini.google.com session. __Secure-*/__Host-* cookies
// require the Secure attribute; the rest of Google's session cookies are
// httpOnly on the google.com domain.
const savedCookiesToCdp = (saved) => Object.entries(saved)
  .filter(([name, value]) => typeof name === "string" && typeof value === "string" && name)
  .map(([name, value]) => ({
    name, value,
    domain: ".google.com", path: "/",
    secure: name.startsWith("__Secure-") || name.startsWith("__Host-"),
    httpOnly: true, sameSite: "Lax",
    expires: Math.floor(Date.now() / 1000) + 400 * 86400,
  }))

// Run after an external Chromium restart, which loses its in-memory
// BrowserContexts. A fresh isolated context gets the account's saved cookies
// injected and the app reloaded so Google can rotate __Secure-1PSIDTS; the
// result is accepted only when the context's effective session still belongs
// to this account (a complete session whose __Secure-1PSID matches the saved
// one). Anything else disposes the context, so renewal falls back to today's
// sign-in-again. This guard is the single enforcement point: recovery never
// falls back to the default context, and never adopts a foreign or partial
// saved session.
async function recoverRestart(cdpURL, saved, { timeout = 20_000, poll = 700 } = {}) {
  if (!saved || typeof saved["__Secure-1PSID"] !== "string") return null
  let b
  try { b = await connectCdpSession(cdpURL, GEMINI, { createContext: true }) } catch { return null }
  if (!b) return null
  const dispose = async () => { try { await b.close() } catch {} return null }
  try {
    await b.setCookies(savedCookiesToCdp(saved))
    let read = null
    // Bounded wait for the app to take the injected session (Google rotates __Secure-1PSIDTS).
    for (const end = Date.now() + timeout; Date.now() < end && !b.exited; await sleep(poll)) {
      read = await b.cookies().catch(() => null)
      if (hasSession(read) && read["__Secure-1PSID"] === saved["__Secure-1PSID"] && read["__Secure-1PSIDTS"] !== saved["__Secure-1PSIDTS"]) break
    }
    read = read ?? (await b.cookies().catch(() => null))
    if (!hasSession(read) || read["__Secure-1PSID"] !== saved["__Secure-1PSID"]) return dispose()
    await b.close({ keepContext: true })
    return buildRecovery({ contextId: b.browserContextId, cookies: read })
  } catch { return dispose() }
}

// Carries the replacement BrowserContext on the recovered cookie bundle. The
// property is non-enumerable so a `{ ...cookies, ...fresh }` merge in
// gemini.mjs never leaks it into the cookie set.
export const recoveredContext = Symbol("gemini-web.recoveredBrowserContextId")
function buildRecovery({ contextId, cookies }) {
  const result = { ...cookies }
  Object.defineProperty(result, recoveredContext, { value: contextId })
  return result
}

export async function renew(profile, { before = {}, timeout = 20_000, poll = 700, opener = open, browser, cdpURL = "", browserContextId = "" } = {}) {
  if (!cdpURL && (!profile || !existsSync(profile))) return null
  const b = cdpURL ? await connectCdpSession(cdpURL, GEMINI, { browserContextId }) : await opener(profile, GEMINI, { headless: true, browser })
  // A context that no longer exists (external Chromium restarted) is recovered
  // in a fresh isolated context carrying this account's saved cookies.
  if (!b && cdpURL && browserContextId) return recoverRestart(cdpURL, before, { timeout, poll })
  if (!b) return null
  const sameAccount = (c) => !before["__Secure-1PSID"] || c["__Secure-1PSID"] === before["__Secure-1PSID"]
  try {
    let last = null
    for (const end = Date.now() + timeout; Date.now() < end && !b.exited; await sleep(poll)) {
      const c = await b.cookies().catch(() => null)
      if (!hasSession(c) || !sameAccount(c)) continue
      last = c
      if (c["__Secure-1PSIDTS"] !== before["__Secure-1PSIDTS"]) return c
    }
    return last
  } finally { await b.close({ keepContext: true }) }
}
