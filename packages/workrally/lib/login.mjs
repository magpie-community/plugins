// Browser sign-in for WorkRally.
//
// WorkRally has no API-key sign-in for its chat models: the LLM proxy wants
// the cookies an actual sign-in sets on workrally.qq.com. So the plugin drives
// a real browser:
//
//   1. find Edge or Chrome;
//   2. start it on a throw-away profile (so a previous account is never
//      silently reused) with a private debugging port;
//   3. open https://workrally.qq.com/ps-login?source=client;
//   4. wait until the login callback has set cookies on the site, or the user
//      gives up;
//   5. read the cookies over CDP, close the browser and hand them back.
//
// Everything runs on Chromium's DevTools Protocol over a WebSocket provided by
// Bun itself, so there is no dependency to install.

import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LOGIN_CALLBACK, LOGIN_POLL_MS, LOGIN_TIMEOUT_MS, ORIGIN, LOGIN_PATH } from "./config.mjs"
import { cookieHeaderOf, looksSignedIn, parseSetCookie, selectSiteCookies } from "./cookies.mjs"

const LOGIN_URL = `${ORIGIN}${LOGIN_PATH}`

const WINDOWS_BROWSERS = [
  { name: "Edge", paths: ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"] },
  { name: "Chrome", paths: ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"] },
]
const UNIX_BROWSERS = {
  darwin: [
    { name: "Chrome", paths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] },
    { name: "Edge", paths: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"] },
    { name: "Chromium", paths: ["/Applications/Chromium.app/Contents/MacOS/Chromium"] },
  ],
  linux: [
    { name: "Chrome", paths: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"] },
    { name: "Edge", paths: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"] },
    { name: "Chromium", paths: ["/usr/bin/chromium", "/usr/bin/chromium-browser"] },
  ],
}

/** Find a Chromium-based browser. Returns { name, path } or null. */
export function findBrowser(env = process.env, platform = process.platform) {
  const explicit = String(env.WORKRALLY_BROWSER ?? "").trim()
  if (explicit) {
    if (existsSync(explicit)) return { name: "custom", path: explicit }
    throw new Error(`WORKRALLY_BROWSER is set to ${explicit}, which does not exist`)
  }
  const candidates = platform === "win32" ? WINDOWS_BROWSERS : UNIX_BROWSERS[platform] ?? UNIX_BROWSERS.linux
  for (const b of candidates) {
    for (const p of b.paths) {
      if (existsSync(p)) return { name: b.name, path: p }
    }
  }
  return null
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Resolve once `fn()` is truthy or the deadline passes. */
async function waitFor(fn, { timeoutMs, intervalMs, signal }) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true })
    const value = await fn()
    if (value) return value
    if (Date.now() >= deadline) return null
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())))
  }
}

async function httpJson(url, { signal } = {}) {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return await res.json()
}

/** Minimal DevTools client over Bun's built-in WebSocket. */
export class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.handlers = new Set()
    ws.addEventListener("message", (ev) => {
      let msg
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : "")
      } catch {
        return
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(`${msg.error.message ?? "CDP error"}`))
        else entry.resolve(msg.result)
        return
      }
      for (const h of this.handlers) {
        try {
          h(msg)
        } catch {
          /* a handler must never break the socket */
        }
      }
    })
    ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) entry.reject(new Error("CDP connection closed"))
      this.pending.clear()
    })
  }

  static async connect(wsUrl, { timeoutMs = 20_000 } = {}) {
    const ws = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out connecting to the debugger")), timeoutMs)
      ws.addEventListener("open", () => {
        clearTimeout(timer)
        resolve()
      })
      ws.addEventListener("error", () => {
        clearTimeout(timer)
        reject(new Error("could not connect to the browser debugger"))
      })
    })
    return new Cdp(ws)
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out`))
      }, 30_000)
    })
    this.ws.send(JSON.stringify(payload))
    return promise
  }

  on(fn) {
    this.handlers.add(fn)
    return () => this.handlers.delete(fn)
  }

  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

/**
 * Start a browser on a private profile and return its debugging endpoint.
 * The port is chosen by Chromium (`--remote-debugging-port=0`) and discovered
 * through the DevToolsActivePort file, so concurrent sign-ins never collide.
 */
export async function launchBrowser({ browser, profileDir, url, env = process.env }) {
  const args = [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,MediaRouter",
    "--disable-extensions",
    url,
  ]
  const child = spawn(browser.path, args, { env: { ...env, WORKRALLY_LOGIN: "1" }, stdio: "ignore", detached: false })
  const portFile = join(profileDir, "DevToolsActivePort")
  const port = await waitFor(
    () => {
      if (!existsSync(portFile)) return null
      try {
        const [line] = String(readFileSync(portFile, "utf8")).split("\n")
        const n = Number(line)
        return Number.isInteger(n) && n > 0 ? n : null
      } catch {
        return null
      }
    },
    { timeoutMs: 30_000, intervalMs: 200 },
  )
  if (!port) {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    throw new Error("the browser did not open a debugging port")
  }
  return { child, port }
}

export function closeBrowser({ child } = {}) {
  if (!child || child.killed) return
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    } else {
      child.kill("SIGTERM")
    }
  } catch {
    /* ignore */
  }
}

/** Read every cookie the browser holds for workrally.qq.com, as a header. */
async function readSiteCookies(cdp, sessionId) {
  const result = await cdp.send("Network.getCookies", { urls: [`${ORIGIN}/`] }, sessionId)
  const records = result?.cookies ?? []
  return cookieHeaderOf(selectSiteCookies(records))
}

/**
 * The whole sign-in. Returns one of:
 *   { type: "success", cookie, ...account } | { type: "failed", error }
 */
export async function browserSignIn({ signal, env = process.env, timeoutMs = LOGIN_TIMEOUT_MS, log = () => {} } = {}) {
  const browser = findBrowser(env)
  if (!browser) {
    return {
      type: "failed",
      error: "没找到 Edge 或 Chrome。安装其中一个，或用 WORKRALLY_BROWSER 指到 Chromium 内核浏览器的可执行文件后重试。",
    }
  }
  let launched
  let cdp
  const profileDir = mkdtempSync(join(tmpdir(), "workrally-login-"))
  try {
    launched = await launchBrowser({ browser, profileDir, url: LOGIN_URL, env })
    const endpoint = await httpJson(`http://127.0.0.1:${launched.port}/json/version`)
    const wsUrl = endpoint?.webSocketDebuggerUrl
    if (!wsUrl) throw new Error("the browser debugger did not report a WebSocket URL")
    cdp = await Cdp.connect(wsUrl)
    const { targetInfos = [] } = await cdp.send("Target.getTargets")
    const page = targetInfos.find((t) => t.type === "page" && String(t.url ?? "").includes("workrally.qq.com"))
    let sessionId
    if (page) {
      const attached = await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })
      sessionId = attached.sessionId
    }
    await cdp.send("Network.enable", {}, sessionId).catch(() => {})

    // The callback route is what makes the cookie jar trustworthy: a real
    // sign-in's response carries no Set-Cookie of its own, so the jar is only
    // read once this has been seen.
    let callbackSeen = false
    let callbackSetCookie = null
    cdp.on((msg) => {
      if (msg.method !== "Network.responseReceived") return
      const url = String(msg.params?.response?.url ?? "")
      if (!url.includes(LOGIN_CALLBACK)) return
      callbackSeen = true
      const headers = msg.params?.response?.headers ?? {}
      const raw = headers["set-cookie"] ?? headers["Set-Cookie"]
      if (raw == null) return
      if (typeof raw === "string") callbackSetCookie = raw.includes("\n") ? raw.split("\n").map((s) => s.trim()).filter(Boolean) : raw
      else if (Array.isArray(raw)) callbackSetCookie = raw
    })

    log(`已打开 ${browser.name}，请在窗口里完成 WorkRally 登录`)
    const cookie = await waitFor(
      async () => {
        if (signal?.aborted) return null
        const captured = callbackSetCookie ? cookieHeaderFromSetCookie(callbackSetCookie) : ""
        // A real sign-in sets nothing on the callback response itself; the
        // front end writes the session cookies just after. The jar is only
        // consulted once the callback route has been reached, and only named
        // sign-in cookies count (strict), so a visitor tracking cookie can
        // never pass for a session.
        const header = captured || (callbackSeen ? await readSiteCookies(cdp, sessionId).catch(() => "") : "")
        if (!header) return null
        const { ok, matched } = looksSignedIn(header, { strict: true })
        if (!ok) return null
        log(`登录态已确认（${matched}），正在校验账号`)
        return header
      },
      { timeoutMs, intervalMs: LOGIN_POLL_MS, signal },
    )
    if (!cookie) {
      return {
        type: "failed",
        error: signal?.aborted
          ? "已取消登录。"
          : "登录超时：8 分钟内没有等到 WorkRally 的登录态（需要真正完成登录），请重试。",
      }
    }
    return { type: "success", cookie }
  } catch (e) {
    if (e?.cancelled || signal?.aborted) return { type: "failed", error: "已取消登录。" }
    return { type: "failed", error: String(e?.message ?? e).slice(0, 500) }
  } finally {
    cdp?.close()
    closeBrowser(launched)
    await sleep(400)
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* a browser that is still shutting down may hold the folder; harmless */
    }
  }
}

/**
 * Cookies for an already signed-in browser (used by tests and by tools that
 * hand a Set-Cookie header in directly).
 */
export function cookieHeaderFromSetCookie(setCookie, now = Date.now()) {
  return cookieHeaderOf(selectSiteCookies(parseSetCookie(setCookie), now))
}