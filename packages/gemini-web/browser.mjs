import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, posix, win32 } from "node:path"

export const SIGN_IN = "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent("https://gemini.google.com/app")
const GEMINI = "https://gemini.google.com/app"
const NEED = ["__Secure-1PSID", "__Secure-1PSIDTS"]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hasSession = (cookies) => NEED.every((n) => cookies?.[n])

export function profileRoot(env = process.env, platform = process.platform) {
  if (env.GEMINI_WEB_PROFILE) return env.GEMINI_WEB_PROFILE
  const base = platform === "win32" ? (env.LOCALAPPDATA || env.APPDATA || tmpdir()) : (env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"))
  return join(base, "magpie", "gemini-web-browser")
}

// Keep path building separate from fs.existsSync so platform rules stay testable off-platform.
export function browserCandidatePaths(platform = process.platform, env = process.env) {
  const path = platform === "win32" ? win32 : posix
  if (platform === "darwin") {
    const home = env.HOME || ""
    const app = (dir, name) => dir && path.join(dir, `${name}.app/Contents/MacOS/${name}`)
    const u = home && path.join(home, "Applications")
    return [app("/Applications", "Google Chrome"), app(u, "Google Chrome"), app("/Applications", "Microsoft Edge"), app("/Applications", "Chromium"), app("/Applications", "Brave Browser"), app(u, "Brave Browser")]
  }
  if (platform === "win32") {
    const dirs = [env.PROGRAMFILES || "", env["PROGRAMFILES(X86)"] || "", env.LOCALAPPDATA || ""]
    const rels = [
      ["Google/Chrome/Application/chrome.exe", 3],
      ["Microsoft/Edge/Application/msedge.exe", 2],
      ["BraveSoftware/Brave-Browser/Application/brave.exe", 3],
    ]
    return rels.flatMap(([rel, n]) => dirs.slice(0, n).map((d) => d && path.join(d, rel)))
  }
  return [
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/snap/bin/chromium", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave",
  ]
}

export const browserCandidates = (platform = process.platform, env = process.env, { exists = existsSync } = {}) => {
  if (env.GEMINI_WEB_BROWSER && exists(env.GEMINI_WEB_BROWSER)) return [env.GEMINI_WEB_BROWSER]
  const seen = new Set()
  return browserCandidatePaths(platform, env).filter((p) => p && exists(p) && !seen.has(p) && seen.add(p))
}

export const findBrowser = (platform = process.platform, env = process.env, options) => browserCandidates(platform, env, options)[0] ?? ""

export function browserName(path) {
  const stem = (String(path ?? "").split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "")
  const lower = stem.toLowerCase()
  // Word-boundary match avoids matching substrings like "knowledge" as Edge.
  if (lower === "msedge" || /(^|[^a-z])edge([^a-z]|$)/.test(lower)) return "Edge"
  if (lower.includes("chromium")) return "Chromium"
  if (lower.includes("brave")) return "Brave"
  if (lower.includes("chrome")) return "Chrome"
  return stem
}

export function browserSelectEntries(paths) {
  const seen = new Set(), installs = new Set(), entries = [], counts = new Map(), used = new Map()
  for (const p of paths) {
    let real = p
    try { real = realpathSync(p) } catch {}
    const label = browserName(p)
    const cut = Math.max(real.lastIndexOf("/"), real.lastIndexOf("\\"))
    // Collapse wrapper scripts and binaries sharing one install directory into one choice.
    const install = `${label}\u0000${cut >= 0 ? real.slice(0, cut) : real}`
    if (seen.has(real || p) || installs.has(install)) continue
    seen.add(real || p)
    installs.add(install)
    entries.push({ value: p, hint: p, label })
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  for (const e of entries) if (counts.get(e.label) > 1) { const n = (used.get(e.label) ?? 0) + 1; used.set(e.label, n); e.label += " " + n }
  return entries
}

export const browserArgs = (profile, port, url, { headless = false } = {}) => [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
  "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-default-apps", "--disable-background-mode",
  headless ? "--headless=new" : "--new-window", url,
]

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.on("error", reject)
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })

async function cdp(port, method, params = {}, timeout = 3000) {
  const { webSocketDebuggerUrl: url } = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
  if (!url) throw new Error("no DevTools endpoint")
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const done = (fn, v) => { clearTimeout(timer); try { ws.close() } catch {}; fn(v) }
    const timer = setTimeout(() => done(reject, new Error("DevTools timed out")), timeout)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }))
    ws.onerror = () => done(reject, new Error("DevTools connection failed"))
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data))
        if (m.id === 1) done(m.error ? reject : resolve, m.error ? new Error(m.error.message || method + " failed") : m.result)
      } catch {}
    }
  })
}

export function googleCookies(list) {
  const out = {}
  for (const c of list ?? []) {
    const d = String(c?.domain ?? "").replace(/^\./, "")
    if ((d === "google.com" || d === "gemini.google.com") && (c.path ?? "/") === "/" && typeof c.name === "string" && typeof c.value === "string")
      out[c.name] = c.value
  }
  return out
}

const waitExit = (child, ms) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((r) => { const t = setTimeout(r, ms); child.once("exit", () => { clearTimeout(t); r() }) })

export async function open(profile, url, { headless = false, browser = findBrowser() } = {}) {
  if (!browser) throw Object.assign(new Error("没有找到 Chrome、Edge、Chromium 或 Brave。Docker 部署请按插件说明使用 docker/compose.yaml 启动带 Chromium 的镜像。本机可安装浏览器或用 GEMINI_WEB_BROWSER 指定路径。"), { code: "browser_missing" })
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  try { chmodSync(profile, 0o700) } catch {}
  const port = await freePort()
  const child = spawn(browser, browserArgs(profile, port, url, { headless }), { stdio: ["ignore", "ignore", "pipe"], detached: false })
  let exited = false, startupError = ""
  child.stderr.on("data", (chunk) => {
    if (/No usable sandbox|Failed to move to new namespace|Running as root without --no-sandbox/i.test(chunk))
      startupError = "Chromium 无法启用沙箱。请使用非 root 用户运行，并检查宿主机和容器的用户命名空间设置。"
    if (/Missing X server|cannot open display/i.test(chunk))
      startupError = "Chromium 无法连接显示服务。请检查 DISPLAY 和容器内的虚拟桌面。"
  })
  child.once("error", () => { startupError = "浏览器进程启动失败，请检查 GEMINI_WEB_BROWSER 路径和执行权限。"; exited = true })
  child.once("exit", () => (exited = true))
  return {
    get exited() { return exited },
    get startupError() { return startupError },
    async cookies() { return googleCookies((await cdp(port, "Storage.getCookies"))?.cookies) },
    async pages() {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
      return (Array.isArray(list) ? list : []).filter((t) => t?.type === "page" && typeof t.url === "string").map((t) => t.url)
    },
    async close() {
      for (const [sig, ms] of [["SIGTERM", 2000], ["SIGKILL", 1000]]) {
        if (exited) return
        try { child.kill(sig) } catch {}
        await waitExit(child, ms)
      }
    },
  }
}

export const onGemini = (urls) =>
  (urls ?? []).some((u) => { try { const x = new URL(u); return x.protocol === "https:" && x.hostname === "gemini.google.com" } catch { return false } })

// Wait for both Gemini tab arrival and ready(cookies) because Google sets session cookies on intermediate pages (#1837).
export async function signIn(
  profile,
  { timeout = 5 * 60_000, poll = 1000, settle = 2500, recheck = 5000, ready = async () => true, opener = open, browser } = {},
) {
  const b = await opener(profile, SIGN_IN, { browser })
  let session = null, gemini = false, url = "", error = "", checkedAt = -Infinity, seenPage = false, empty = 0
  const readCookies = () => b.cookies().catch(() => null)
  const check = async (c) => {
    checkedAt = Date.now()
    try { const r = await ready(c); if (r) return { cookies: c, ready: r }; error = "" } catch (e) { error = String(e?.message ?? e) }
    return null
  }
  try {
    const end = Date.now() + timeout
    while (Date.now() < end && !b.exited) {
      const c = await readCookies()
      const pages = b.pages ? await b.pages().catch(() => null) : undefined
      if (pages) {
        // Chrome on macOS stays alive after closing its last window; two empty polls indicate closure.
        if (pages.length) { seenPage = true; empty = 0 } else if (seenPage && ++empty >= 2) break
        const away = pages.find((u) => !onGemini([u]))
        if (away) url = away
      }
      if (hasSession(c)) {
        session = c
        if (pages === undefined || onGemini(pages)) {
          if (!gemini) { gemini = true; await sleep(settle) }
          if (Date.now() - checkedAt >= recheck) {
            const now = await readCookies()
            if (hasSession(now)) session = now
            const ok = await check(session)
            if (ok) return ok
          }
        }
      }
      await sleep(poll)
    }
    if (!session && b.startupError) throw new Error(b.startupError)
    if (!session) return { state: "none", closed: b.exited || (seenPage && empty >= 2) }
    const last = await readCookies()
    if (hasSession(last)) session = last
    return (await check(session)) ?? (gemini ? { state: "refused", error } : { state: "away", url, error })
  } finally {
    await b.close()
  }
}

export async function renew(profile, { before = {}, timeout = 20_000, poll = 700, opener = open, browser } = {}) {
  if (!profile || !existsSync(profile)) return null
  const b = await opener(profile, GEMINI, { headless: true, browser })
  try {
    let last = null
    for (const end = Date.now() + timeout; Date.now() < end && !b.exited; await sleep(poll)) {
      const c = await b.cookies().catch(() => null)
      if (!hasSession(c)) continue
      last = c
      if (c["__Secure-1PSIDTS"] !== before["__Secure-1PSIDTS"]) return c
    }
    return last
  } finally {
    await b.close()
  }
}
