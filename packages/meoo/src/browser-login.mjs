// Adapted from WPS Lingxi 0.4.11 (MIT, see THIRD_PARTY_NOTICES.md).
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { posix, win32 } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { browserCandidatePaths, browserCandidates as runtimeCandidates, browserName, connectCDP, openBrowser, openIsolatedTab, throwawayProfile } from "../browser-runtime.mjs"

const WIN_EXES = [
  "chrome.exe",
  "360ChromeX.exe",
  "360chrome.exe",
  "360se.exe",
  "QQBrowser.exe",
  "Brave.exe",
  "vivaldi.exe",
  "opera.exe",
  "SogouExplorer.exe",
  "2345Explorer.exe",
  "liebao.exe",
  "Maxthon.exe",
  "UCBrowser.exe",
  "Quark.exe",
  "msedge.exe",
]

/** Windows 注册表 App Paths 查浏览器；查不到返回空串。 */
export function registryAppPath(exe) {
  if (process.platform !== "win32") return ""
  for (const root of ["HKCU", "HKLM"]) {
    for (const tail of [
      `SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
      `SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
    ]) {
      try {
        const out = execFileSync("reg", ["query", `${root}\\${tail}`, "/ve"], { encoding: "utf8", timeout: 5000 })
        const line = out.split("\n").find((l) => /REG_SZ/i.test(l))
        const path = line?.split("REG_SZ")[1]?.trim()
        if (path && existsSync(path)) return path
      } catch {}
    }
  }
  return ""
}

export function browserCandidates({ platform = process.platform, env = process.env, lookup = env === process.env ? registryAppPath : undefined, defaultBrowser } = {}) {
  // findBrowser checks existence after merging App Paths and nonstandard locations.
  const shared = runtimeCandidates({ platform, env, defaultBrowser, askSystem: true, exists: () => true })
    .map(path => ({ name: browserName(path), path }))
  const list = []
  // Elsewhere too the system's default browser goes first, whichever it is.
  if (platform !== "win32" && shared[0].path !== browserCandidatePaths({ platform, env })[0]) list.push(shared.shift())
  if (platform === "win32") {
    for (const exe of WIN_EXES) {
      const path = lookup?.(exe)
      if (path) list.push({ name: exe.replace(/\.exe$/i, ""), path })
    }
    // The runtime puts the registered default (otherwise Chrome) first.
    if (shared.length) list.push(shared.shift())
    const local = env.LOCALAPPDATA
    const roaming = env.APPDATA
    const add = (name, root, path) => {
      if (root) list.push({ name, path: win32.join(root, path) })
    }
    list.push(...shared.filter(b => b.name === "Chrome" || b.name === "Chromium"))
    add("Chromium", env.PROGRAMFILES || env.ProgramFiles, "Chromium/Application/chrome.exe")
    add("360极速浏览器X", local, "360ChromeX/Chrome/Application/360ChromeX.exe")
    add("360浏览器", local, "360Chrome/Chrome/Application/360chrome.exe")
    add("360安全浏览器", roaming, "secoresdk/360se6/Application/360se.exe")
    add("QQ浏览器", local, "Tencent/QQBrowser/Application/QQBrowser.exe")
    list.push(...shared.filter(b => b.name === "Brave" || b.name === "Thorium"))
    add("Vivaldi", local, "Vivaldi/Application/vivaldi.exe")
    add("Opera", local, "Programs/Opera/opera.exe")
    add("Opera", roaming, "Opera Software/Opera Stable/opera.exe")
    add("搜狗浏览器", local, "SogouExplorer/SogouExplorer.exe")
    add("2345浏览器", local, "2345Explorer/2345Explorer.exe")
    add("猎豹浏览器", local, "liebao/liebao.exe")
    add("Maxthon", roaming, "Maxthon3/Bin/Maxthon.exe")
    add("UC浏览器", local, "UCBrowser/Application/UCBrowser.exe")
    add("夸克浏览器", local, "Quark/Quark.exe")
  } else if (platform === "darwin") {
    list.push(...shared.filter(b => b.name !== "Edge"))
    list.push({ name: "Vivaldi", path: "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi" })
  } else {
    const home = env.HOME || env.USERPROFILE
    if (home) {
      for (const [name, file] of [
        ["Chrome", "google-chrome/chrome"], ["Chromium", "chromium/chrome"],
        ["Brave", "BraveSoftware/Brave-Browser/brave"], ["Vivaldi", "vivaldi/vivaldi"], ["Edge", "microsoft-edge/msedge"],
      ]) list.push({ name, path: posix.join(home, ".config", file) })
    }
    return [...list, ...shared]
  }
  // App Paths take precedence, but Edge comes last among conventional install paths.
  return dedupe([...list, ...shared.filter(b => b.name === "Edge")])
}

function dedupe(list) {
  const seen = new Set()
  return list.filter((x) => {
    const key = x.path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 第一个真实存在的候选；没有返回 null。 */
export function findBrowser({ exists = existsSync, ...options } = {}) {
  return browserCandidates(options).find((b) => exists(b.path)) ?? null
}

/** 从 CDP 的 cookie 列表里挑需要的名字；返回 header 字符串与命中的键。 */
export function selectCookies(cookies, names) {
  const want = new Set(names)
  const anyName = want.size === 0 // names 为空 = 收所有非空 Cookie（登录态由调用方验证）
  const found = {}
  for (const c of cookies ?? []) {
    if (!c?.name) continue
    if (!anyName && !want.has(c.name)) continue
    if (typeof c.value !== "string" || c.value === "") continue
    found[c.name] = c.value
  }
  return { header: Object.entries(found).map(([k, v]) => `${k}=${v}`).join("; "), found }
}

export async function siteCookies(tab, url) {
  const { cookies } = await tab.send("Network.getCookies", { urls: [url] })
  return cookies
}

export async function withCdpTab(endpoint, url, browserContextId, run) {
  const conn = await connectCDP(endpoint, { timeout: 5000 }).catch(() => {
    throw new Error("无法连接 Chromium，请检查 MEOO_BROWSER_CDP。请使用不含用户名和密码的 HTTP(S) 或 WS(S) 浏览器端点。")
  })
  let tab, keepContext = false
  try {
    if (browserContextId) tab = await openIsolatedTab(conn, { url, browserContextId })
    tab ??= await openIsolatedTab(conn, { url, createContext: true })
    const result = await run(tab, conn)
    keepContext = true
    return result
  } finally {
    try { await tab?.close({ keepContext }) } finally { await conn.close() }
  }
}

async function waitForLogin(handle, { url, cookieNames, signal, until }, deadline) {
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("登录已取消")
    if (handle.exited || (handle.browserContextId && !(await handle.pages()).length)) throw new Error("浏览器被关闭，登录中断")
    const cookies = handle.browserContextId ? await siteCookies(handle, url) : await handle.cookies().catch(() => [])
    const { header, found } = selectCookies(cookies, cookieNames)
    let ok = cookieNames.length === 0
      ? header.length > 0
      : cookieNames.every((n) => found[n])
    if (ok && typeof until === "function") {
      try {
        ok = (await until(cookies, found, header)) !== false
      } catch {
        ok = false
      }
    }
    if (signal?.aborted) throw new Error("登录已取消")
    if (ok) return { cookie: header, found }
    await sleep(Math.min(1000, deadline - Date.now()))
  }
  throw new Error(`登录超时：没有拿到 ${cookieNames.join(" / ")}`)
}

export async function chromiumLogin({ browser, url, cookieNames = [], timeoutMs = 5 * 60_000, signal, until, headless = false, cdpURL, finish }) {
  if (signal?.aborted) throw new Error("登录已取消")
  const deadline = Date.now() + timeoutMs
  const options = { url, cookieNames, signal, until }
  if (cdpURL) {
    return withCdpTab(cdpURL, url, null, async tab => {
      const { cookie } = await waitForLogin(tab, options, deadline)
      const result = await finish(cookie)
      if (signal?.aborted || !(await tab.pages()).length) throw new Error("登录已取消")
      if (result.type === "failed") throw new Error(result.error)
      return { ...result, metadata: { browserContextId: tab.browserContextId } }
    })
  }
  if (!browser?.path) throw new Error("没有可用的 Chromium 浏览器")
  const profile = await throwawayProfile("magpie-login-")
  let handle
  try {
    handle = await openBrowser({
      browser: browser.path, profile, throwaway: true, url, headless, transport: "port",
      args: ["--disable-extensions", "--disable-background-networking"],
      timeout: Math.min(timeoutMs, 30_000),
    })
    const login = await waitForLogin(handle, options, deadline)
    return finish ? finish(login.cookie) : { ...login, browser: browser.name }
  } finally {
    await handle?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}
