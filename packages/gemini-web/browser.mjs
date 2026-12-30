import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  browserArgs as runtimeArgs,
  browserInstallations,
  browserName,
  isExecutableFile,
  browserCandidatePaths as runtimeCandidatePaths,
  browserCandidates as runtimeCandidates,
  connectCDP,
  lockProfile,
  openBrowser,
  openIsolatedTab,
} from "./browser-runtime.mjs"

export { connectCDP }
export const AUTO_BROWSER = "__gemini_auto__"
export const SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent("https://gemini.google.com/app")
const GEMINI = "https://gemini.google.com/app", NEED = ["__Secure-1PSID", "__Secure-1PSIDTS"]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function cdpConfig(address) {
  if (!address) return { cdp: "", instructions: "请在打开的专用浏览器窗口中登录 Google 账号，按提示继续，直到 Gemini 显示已登录。然后完全退出这个浏览器实例（macOS 按 Cmd+Q，仅关闭窗口不够）。退出后，插件会在后台验证此会话。" }
  const u = URL.canParse(address) ? new URL(address) : null
  if (!u || u.username || u.password || !["http:", "https:", "ws:", "wss:"].includes(u.protocol)) {
    const error = "GEMINI_WEB_BROWSER_CDP 需要使用 http(s):// 或 ws(s)://，且不能包含用户名或密码。"
    return { cdp: "", instructions: error, error }
  }
  return { cdp: u.href, instructions: "将在已连接的专用 Chromium 浏览器中打开隔离登录标签页。请在该浏览器中完成 Google 账号登录，进入 Gemini 后登录标签页会自动关闭。" }
}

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

async function connectReady(endpoint) {
  // A socket-activated Chromium can take longer to start than one CDP attempt.
  // Keep the short per-attempt timeout for browsers that are already running.
  const ms = Number(process.env.GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS)
  const timeout = Number.isInteger(ms) && ms >= 500 && ms <= 60_000 ? ms : 5000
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
async function connectCdpSession(endpoint, url, { browserContextId = "", createContext = false } = {}) {
  const conn = await connectReady(endpoint)
  let tab
  try {
    tab = await openIsolatedTab(conn, { url, createContext, browserContextId })
  } catch (e) {
    await conn.close()
    throw e
  }
  if (!tab) { await conn.close(); return null }
  return {
    browserContextId: tab.browserContextId,
    get exited() { return tab.exited },
    startupError: "",
    cookies: async () => googleCookies(await tab.cookies()),
    goto: tab.goto,
    setCookies: (list) => conn.send("Storage.setCookies", { browserContextId: tab.browserContextId, cookies: list }),
    pages: () => tab.pages(),
    async close({ keepContext = false } = {}) {
      try { await tab.close({ keepContext }) } finally { await conn.close() }
    },
  }
}

function requireBrowser(browser) {
  if (!browser) {
    const configured = process.env.GEMINI_WEB_BROWSER?.trim()
    const msg = configured
      ? `GEMINI_WEB_BROWSER 指定的路径无效：${configured}。请检查路径是否正确，或取消设置该环境变量以自动查找浏览器。`
      : "没有找到 Chrome、Edge、Chromium、Brave 或 Thorium。容器或共享内核部署请配置 GEMINI_WEB_BROWSER_CDP（参考 docker/compose.yaml），本机可安装浏览器或用 GEMINI_WEB_BROWSER 指定路径。"
    throw Object.assign(new Error(msg), { code: "browser_missing" })
  }
}

export async function open(profile, url, { headless = false, browser = findBrowser(), args = [] } = {}) {
  requireBrowser(browser)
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

async function waitForManualExit(window, timeout, signal) {
  const { child } = window
  if (!window.exited) {
    const deadline = AbortSignal.timeout(timeout)
    try { await once(child, "exit", { signal: signal ? AbortSignal.any([deadline, signal]) : deadline }) }
    catch (error) {
      if (signal?.aborted) return { state: "local_canceled" }
      if (deadline.aborted) return { state: "local_timeout" }
      throw error
    }
  }
  if (window.startupError) throw new Error(window.startupError)
  if (child.exitCode !== 0 || child.signalCode) return { state: "local_crash" }
  return null
}

async function signInLocal(profile, { browser = findBrowser(), launch, timeout, ready, signal }) {
  const canceled = { state: "local_canceled" }
  if (signal?.aborted) return canceled
  requireBrowser(browser)
  await mkdir(dirname(profile), { recursive: true, mode: 0o700 })
  // Own a fresh profile before launching, so failure cleanup can never remove an existing profile.
  await mkdir(profile, { mode: 0o700 })
  let keep = false
  try {
    if (signal?.aborted) return canceled
    const window = await launch({ browser, profile, transport: "none", headless: false, url: SIGN_IN })
    let failure
    try { failure = await waitForManualExit(window, timeout, signal) }
    finally {
      // On a clean exit close() releases the runtime's lock without signaling Chrome.
      await window.close()
    }
    if (failure) return failure
    if (signal?.aborted) return canceled
    const reader = await launch({
      browser, profile, transport: "port", headless: true, url: "about:blank",
      args: ["--no-startup-window"], // Suppress restored tabs, including unfinished sign-in pages.
    })
    let cookies
    try {
      if (signal?.aborted) return canceled
      cookies = googleCookies(await reader.cookies())
      if (reader.exited) return { state: "local_crash" }
    } finally { await reader.close() }
    if (signal?.aborted) return canceled
    if (!hasSession(cookies)) return { state: "local_no_session" }

    let result
    try { result = await ready(cookies, signal) }
    catch (e) { return signal?.aborted ? canceled : { state: "local_refused", error: String(e?.message ?? e) } }
    if (signal?.aborted) return canceled
    if (!result) return { state: "local_refused" }
    keep = true
    return { cookies, ready: result }
  } finally {
    if (!keep) {
      // The runtime retains its lock if it cannot stop a process. Preserve that profile.
      const release = await lockProfile(profile).catch(error => {
        if (error.code !== "profile_busy") throw error
        return null
      })
      if (release) {
        try { await rm(profile, { recursive: true, force: true }) } finally { await release() }
      }
    }
  }
}

export async function signIn(profile, { timeout = 8 * 60_000, poll = 1000, settle = 2500, recheck = 5000, ready = async () => true, launch = openBrowser, browser, cdpURL = "", signal } = {}) {
  if (!cdpURL) return signInLocal(profile, { browser, launch, timeout, ready, signal })

  // Wait for both Gemini tab arrival and ready(cookies) because Google sets cookies on intermediate pages (#1837).
  const b = await connectCdpSession(cdpURL, SIGN_IN, { createContext: true })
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

// Gemini needs the API cookies in document.cookie to compute SAPISIDHASH.
const scriptCookies = new Set(["APISID", "SAPISID", "SID", "SIDCC", "__Secure-1PAPISID", "__Secure-3PAPISID"])
function savedCookiesToCdp(saved) {
  const expires = Math.floor(Date.now() / 1000) + 400 * 86400
  return Object.entries(saved).map(([name, value]) => ({
    name, value, path: "/", secure: true, httpOnly: !scriptCookies.has(name), expires,
    // Chromium rejects the whole batch if a __Host- cookie has a Domain attribute.
    ...(name.startsWith("__Host-") ? { url: GEMINI } : { domain: ".google.com" }),
  }))
}

export async function renew(profile, { before = {}, timeout = 20_000, poll = 700, opener = open, browser, cdpURL = "", browserContextId = "", onRecovered } = {}) {
  if (cdpURL ? !browserContextId : !profile || !existsSync(profile)) return null
  let b = cdpURL ? await connectCdpSession(cdpURL, GEMINI, { browserContextId }) : await opener(profile, GEMINI, { headless: true, browser })
  if (!b && (!cdpURL || !hasSession(before))) return null
  const recovering = !b
  const sameAccount = (c) => !before["__Secure-1PSID"] || c["__Secure-1PSID"] === before["__Secure-1PSID"]
  let keepContext = !recovering
  try {
    if (recovering) {
      b = await connectCdpSession(cdpURL, "about:blank", { createContext: true })
      await b.setCookies(savedCookiesToCdp(before))
      await b.goto(GEMINI)
    }
    let last = null
    for (const end = Date.now() + timeout; Date.now() < end && !b.exited; await sleep(poll)) {
      const c = await b.cookies().catch(() => null)
      if (!hasSession(c)) continue
      if (!sameAccount(c)) {
        if (recovering) return null
        continue
      }
      last = c
      if (c["__Secure-1PSIDTS"] === before["__Secure-1PSIDTS"]) continue
      if (recovering) {
        if (onRecovered && !await onRecovered(c, b.browserContextId)) return null
        keepContext = true
      }
      return c
    }
    // A fresh context can echo the rejected cookies even if Google never accepted the session.
    return recovering ? null : last
  } catch (error) {
    if (!recovering) throw error
    return null
  } finally { await b?.close({ keepContext }) }
}
