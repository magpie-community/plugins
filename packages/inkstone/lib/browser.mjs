// 受控浏览器登录：插件自己的专用浏览器 profile。
//
// 设计的三条硬边界（都是在这台机器上验证过的事实）：
//   1. Edge/Chrome 136+ 拒绝在**默认用户数据目录**上开远程调试端口——所以
//      "直接调试你日常浏览器"这条路在浏览器层面就被堵死了；
//   2. 把你日常浏览器的数据从别的路径打开（拷贝/联接），Edge 会把解不开的
//      cookie（v20 应用绑定加密）直接清掉——等于毁掉你的登录态；
//   3. 所以唯一可行的路：插件自己的专用 profile（非默认目录，调试端口
//      正常），登录一次后 cookie 留在里面，之后的续期/重登都在这个
//      profile 里静默完成。
//
// 登录窗口**不带**调试端口（阿里的风控看到的是普通浏览器，验证码才能过）；
// 只有 headless 读取会话时才开 CDP，且全程只用 Network 域
// （Network.getAllCookies 读浏览器级 cookie），不碰 Runtime.evaluate，
// 不在页面里注入任何东西。
// Windows 上插件用窗口标题判断登录完成并自己关窗；macOS / Linux 读不了窗口
// 标题，登录完成后用户自己关窗，插件收残局。
//
// Bun 1.3.1 在 Windows 上"关掉 CDP WebSocket + 立刻杀进程/删目录"会偶发
// 原生崩溃：收尾时不调用 ws.close()，profile 目录交给系统 rmdir 删。

import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { usersValidate } from "./protocol.mjs"
import { profileHasNewCookie, cookieBaseline } from "./cookieProbe.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function firstNonEmpty(...values) {
  for (const v of values) {
    const s = String(v ?? "").trim()
    if (s) return s
  }
  return ""
}
const LOGIN_URL = "https://discovery.intern-ai.org.cn/token-plan/home"

/**
 * 控制台的 cookie 根域（`intern-ai.org.cn`）：取 LOGIN_URL 主机的最后两段。
 * 不硬编码产品域名，换域名时跟着走；cookie 的 host_key 通常是 `.intern-ai.org.cn`。
 */
function consoleCookieDomain() {
  try {
    const host = new URL(LOGIN_URL).hostname.toLowerCase()
    const parts = host.split(".")
    return parts.length > 2 ? parts.slice(-2).join(".") : host
  } catch {
    return ""
  }
}

// 同一时刻只允许一个浏览器实例使用插件专用 profile：登录窗口、静默续期、
// headless 读 cookie 都在这个 profile 上，两个实例同时开会把命令互相委托，
// 后启动的那个"立刻退出"。续期遇到登录进行中就跳过（下一次额度刷新再来）。
let profileBusy = 0
const exclusive = async (fn, cancelled = () => false) => {
  while (profileBusy > 0) {
    if (cancelled()) throw new Error("another sign-in is still using the browser profile")
    await sleep(200)
  }
  profileBusy += 1
  try {
    return await fn()
  } finally {
    profileBusy -= 1
  }
}

/** 本机可用的 Chromium 系浏览器；`MAGPIE_INKSTONE_BROWSER` 可覆盖。 */
export function browserCandidates(explicit) {
  if (explicit && typeof explicit === "string") {
    if (!existsSync(explicit)) throw new Error(`指定的浏览器不存在: ${explicit}`)
    return [explicit]
  }
  const env = process.env
  const out = []
  const push = (p) => {
    if (p && existsSync(p) && !out.includes(p)) out.push(p)
  }
  if (env.MAGPIE_INKSTONE_BROWSER) push(env.MAGPIE_INKSTONE_BROWSER)
  const pf = env.ProgramFiles
  const pf86 = env["ProgramFiles(x86)"]
  const local = env.LOCALAPPDATA
  const home = env.HOME
  if (process.platform === "win32") {
    push(pf86 && join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
    push(pf && join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
    push(pf86 && join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
    push(pf && join(pf, "Google", "Chrome", "Application", "chrome.exe"))
    push(local && join(local, "Google", "Chrome", "Application", "chrome.exe"))
    push(local && join(local, "Microsoft", "Edge", "Application", "msedge.exe"))
  } else if (process.platform === "darwin") {
    push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
    push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    push("/Applications/Chromium.app/Contents/MacOS/Chromium")
    push(home && join(home, "Applications", "Chromium.app", "Contents", "MacOS", "Chromium"))
  } else {
    push("/usr/bin/microsoft-edge")
    push("/usr/bin/google-chrome")
    push("/usr/bin/google-chrome-stable")
    push("/usr/bin/chromium")
    push("/usr/bin/chromium-browser")
  }
  return out
}

/**
 * 浏览器登录要用的那个浏览器；本机一个 Chromium 系浏览器都没有就抛错。
 * authorize() 和真正启动浏览器的地方都走这里，提示语只有一份。
 * `candidates` 只给测试用。
 */
export function requireBrowser(explicit, { candidates = browserCandidates, platform = process.platform } = {}) {
  const list = candidates(explicit)
  if (list.length) return list[0]
  let msg =
    "The browser sign-in needs Microsoft Edge, Google Chrome or Chromium, and none is installed. " +
    'Sign in with "API key only", or with "API key + console token" to also get the ink-credit card. ' +
    "Or install one of those browsers, or set MAGPIE_INKSTONE_BROWSER to its path."
  if (platform === "darwin") msg += " Safari can't be used: the sign-in runs in its own browser profile, which Safari doesn't support."
  throw new Error(msg)
}

/** 插件专用（可续期）profile 的目录；不同平台放各自的应用数据目录。 */
export function profileDir(env = process.env, platform = process.platform) {
  if (env.MAGPIE_INKSTONE_PROFILE) return env.MAGPIE_INKSTONE_PROFILE
  if (platform === "win32") return join(env.LOCALAPPDATA || env.APPDATA || tmpdir(), "magpie", "inkstone-browser")
  return join(env.XDG_CONFIG_HOME || join(env.HOME || tmpdir(), ".config"), "magpie", "inkstone-browser")
}

/** 一次性 profile：登录完就删，不把登录态留在磁盘上。 */
export function oneOffProfileDir() {
  return mkdtempSync(join(tmpdir(), "magpie-inkstone-login-"))
}

function browserEnv() {
  const env = { ...process.env }
  for (const key of ["__COMPAT_LAYER", "COMPAT_LAYER", "CHROME_HEADLESS", "ELECTRON_RUN_AS_NODE"]) delete env[key]
  return env
}

export function browserArgs(profile, port, url, { headless = false, cdp = true, login = false } = {}) {
  const args = [`--user-data-dir=${profile}`]
  if (cdp) args.push(`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1")
  args.push("--no-first-run", "--no-default-browser-check", "--disable-background-mode")
  if (!login) {
    // 隐私开关只用于 headless 续期；登录窗口保持普通浏览器的样子，
    // 控制台的风控读这些开关。
    args.push(
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--no-service-autorun",
      "--disable-breakpad",
      "--no-pings",
    )
  }
  args.push("--window-size=1100,800", url)
  if (headless) args.unshift("--headless=new")
  return args
}

/** `uaa-token` 的值：js-cookie 写的是 URL 编码，读的时候解一次。 */
export function readUaaToken(cookieString) {
  const m = /(?:^|;\s*)uaa-token=([^;]*)/.exec(String(cookieString ?? ""))
  if (!m || !m[1]) return ""
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

/** JWT 的 exp（毫秒），不是 JWT 或读不出 → 0。 */
export function jwtExp(token) {
  const parts = String(token ?? "").split(".")
  if (parts.length !== 3) return 0
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    const exp = Number(payload?.exp)
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
  } catch {
    return 0
  }
}

/** token 是否还够用（不知道 exp 就当够用，交给 401 去判断）。 */
export function tokenFresh(token, leadMs, at = Date.now()) {
  const exp = jwtExp(token)
  return !exp || exp - at > leadMs
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    ws.onmessage = (e) => this.dispatch(e)
    ws.onclose = () => {
      for (const { reject } of this.pending.values()) reject(new Error("browser debug connection closed"))
      this.pending.clear()
    }
  }

  static async connect(port, { timeoutMs = 20_000, preferHost = "" } = {}) {
    const deadline = Date.now() + timeoutMs
    let page = null
    while (Date.now() < deadline && !page) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })
        const list = await res.json()
        page =
          list.find(
            (t) =>
              t?.type === "page" &&
              t.webSocketDebuggerUrl &&
              (!preferHost || (typeof t.url === "string" && t.url.includes(preferHost))),
          ) ?? null
      } catch {
        /* 端口刚起来时可能还没有页面目标 */
      }
      if (!page) await sleep(100)
    }
    if (!page) throw new Error("浏览器的调试端口没有可用的页面目标")
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接浏览器调试 WebSocket 超时")), 10_000)
      ws.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      ws.onerror = () => {
        clearTimeout(timer)
        reject(new Error("浏览器调试 WebSocket 连接失败"))
      }
    })
    return new Cdp(ws)
  }

  dispatch(e) {
    let msg
    try {
      msg = JSON.parse(typeof e.data === "string" ? e.data : "")
    } catch {
      return
    }
    if (msg?.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      // CDP 不回答不能无限等：挂死的 send 会让静默续期永不返回，
      // 上层的单飞锁也会被永久占住。
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out`))
      }, 15_000)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
    })
  }

  /** 丢掉引用但不调用 ws.close()：见文件头对 Bun 段错误的说明。 */
  detach() {
    for (const { reject } of this.pending.values()) reject(new Error("browser debug connection closed"))
    this.pending.clear()
    this.ws = null
  }
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true })
    } else {
      child.kill("SIGKILL")
    }
  } catch {
    /* 进程可能已经退出 */
  }
}

function killProfileProcessesWindows(profile, log = () => {}) {
  try {
    const filter = String(profile).replace(/'/g, "''")
    // .Contains() 而不是 -like：-like 会把路径里的 [ ] 当通配符。
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "name like '%msedge%' or name like '%chrome%'" | ` +
          `Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${filter}') } | ` +
          `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: "ignore", windowsHide: true, timeout: 30_000 },
    )
  } catch (e) {
    log(`cleaning leftover browsers failed: ${e?.message ?? e}`)
  }
}

function killProfileProcessesUnix(profile, log = () => {}) {
  try {
    // 只匹配 "--user-data-dir=<本插件 profile>"：pkill -f 是对全体进程命令行
    // 做正则，裸路径里的 . 会匹配任意字符、短路径会误杀无关进程。
    const pattern = `--user-data-dir=${String(profile).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`
    spawnSync("pkill", ["-f", "--", pattern], { stdio: "ignore" })
  } catch (e) {
    log(`cleaning leftover browsers failed: ${e?.message ?? e}`)
  }
}

/** 杀掉仍占着这个专用 profile 的残留浏览器进程（只清插件自己的 profile）。 */
export function killProfileProcesses(profile, log = () => {}) {
  if (process.platform === "win32") killProfileProcessesWindows(profile, log)
  else killProfileProcessesUnix(profile, log)
}

async function removeProfile(dir) {
  if (!dir || !existsSync(dir)) return true
  for (let i = 0; i < 12; i++) {
    if (process.platform === "win32") {
      // cmd 会把 & ^ | < > 等元字符拆开；路径含元字符时改走 rmSync（只发生在
      // CDP 从未建立的启动失败场景，无 Bun 崩溃风险）。
      if (/[&^|<>"]/.test(dir)) {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 })
          return true
        } catch {
          /* 文件锁：稍后重试 */
        }
      } else {
        const r = spawnSync("cmd", ["/c", "rmdir", "/s", "/q", dir], { stdio: "ignore", windowsHide: true })
        if (r.status === 0) return true
      }
    } else {
      try {
        rmSync(dir, { recursive: true, force: true })
        return true
      } catch {
        /* 文件锁：稍后重试 */
      }
    }
    await sleep(500)
  }
  return !existsSync(dir)
}

async function waitForDebugPort(portFile, child, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs
  let exited = false
  child.once("exit", () => {
    exited = true
  })
  while (Date.now() < deadline) {
    try {
      const port = Number(readFileSync(portFile, "utf8").split("\n")[0])
      if (Number.isInteger(port) && port > 0) {
        // 文件可能是上一轮留下的旧端口：只有 CDP 端点真的应答才算数。
        const live = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
          .then((r) => r.ok)
          .catch(() => false)
        if (live) return port
      }
    } catch (e) {
      if (e?.name === "AbortError") {
        // 端口在但端点不应答：浏览器正在启动或已僵死，按旧端口处理继续等。
      }
      /* 文件还没写出来 */
    }
    if (exited) throw new Error("浏览器启动后立刻退出了（被策略拦截？）")
    await sleep(120)
  }
  throw new Error("浏览器没有写出调试端口，启动失败。请重试，或改用「仅 API Key」登录。")
}

/**
 * 打开一个受控浏览器（插件专用 profile）并返回会话。
 * `token()` 通过 CDP 的 Network 域读浏览器级 cookie——不管当前标签页是
 * Edge 的同步确认页还是别的，都能读到 `uaa-token`。
 */
export async function openSession({ browserPath, profile, headless = false, plainBrowser = false, url = LOGIN_URL, log = () => {} } = {}) {
  const exe = requireBrowser(browserPath)
  if (!existsSync(profile)) mkdirSync(profile, { recursive: true, mode: 0o700 })
  const portFile = join(profile, "DevToolsActivePort")
  // 上一轮被强制关闭时可能留下端口/单例锁文件；没有浏览器运行时清掉是安全的。
  for (const name of ["DevToolsActivePort", "SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    try {
      rmSync(join(profile, name), { force: true })
    } catch {}
  }
  const args = plainBrowser
    ? browserArgs(profile, 0, url, { headless, login: true })
    : browserArgs(profile, 0, url, { headless })
  const child = spawn(exe, args, { stdio: "ignore", env: browserEnv() })
  let cdp = null
  let closed = false
  try {
    const port = await waitForDebugPort(portFile, child)
    log(`browser debug port ${port}`)
    cdp = await Cdp.connect(port, { preferHost: new URL(url).host })
    await cdp.send("Network.enable")
    return {
      // the addresses its pages are on, read from the debug port's own
      // list (plain HTTP, nothing run in a page): what a renewal that
      // timed out was left looking at
      async pages() {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })
        const list = await res.json()
        return (Array.isArray(list) ? list : []).filter((t) => t?.type === "page" && typeof t.url === "string").map((t) => t.url)
      },
      async token() {
        const res = await cdp.send("Network.getAllCookies")
        const match = (res?.cookies ?? []).find(
          (c) =>
            c?.name === "uaa-token" &&
            typeof c?.domain === "string" &&
            // 精确匹配：includes 会放过 evilintern-ai.org.cn 这类域。
            (c.domain === "intern-ai.org.cn" || c.domain.endsWith(".intern-ai.org.cn")),
        )
        if (match?.value) {
          const value = String(match.value)
          try {
            return value.includes("%") ? decodeURIComponent(value) : value
          } catch {
            return value
          }
        }
        return ""
      },
      // 清掉浏览器里的全部 cookie（专用于本插件的 profile，不碰用户自己的
      // 浏览器）：登录前清场用。SSO 会话随之消失，登录页回到未登录状态。
      async clearCookies() {
        await cdp.send("Network.clearBrowserCookies")
      },
      async close() {
        if (closed) return
        closed = true
        // 优先通过 CDP 优雅退出（Browser.close 让 Chromium 把 cookie flush 到磁盘）；
        // 失败或超时才强制杀进程树。
        try {
          await Promise.race([
            cdp?.send("Browser.close"),
            sleep(1500),
          ])
        } catch {
          /* 浏览器可能已退出 */
        }
        cdp?.detach()
        killTree(child)
        // Edge 在 Windows 上会"换父"：启动 PID 可能已退出而浏览器还活着，
        // 按 user-data-dir 兜底清一遍。
        killProfileProcesses(profile, log)
        await sleep(600)
      },
    }
  } catch (e) {
    cdp?.detach()
    killTree(child)
    killProfileProcesses(profile, log)
    await sleep(300)
    // Never delete the profile here: it holds the signed-in session, and a
    // transient launch failure must not force a fresh sign-in.
    throw e
  }
}

/** 轮询直到读到 token / 超时。 */
export async function waitForToken(session, { timeoutMs = 8 * 60_000, pollMs = 750, signal, log = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signal?.aborted) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
    try {
      // 单次读也限死在剩余时间里：CDP 挂死时靠外层超时兜底退出。
      const left = deadline - Date.now()
      const token = await Promise.race([
        session.token(),
        sleep(Math.min(left, 15_000)).then(() => ""),
      ])
      if (token) return token
    } catch (e) {
      log(`browser read retry: ${e?.message ?? e}`)
    }
    await sleep(pollMs)
  }
  throw new Error("登录超时：没有在浏览器里完成登录")
}

/** 我们自己的那个浏览器进程的窗口标题（只按 PID，避免误看你日常 Edge 的窗口）。 */
export function windowTitleOf(pid, platform = process.platform) {
  if (platform !== "win32" || !pid) return ""
  try {
    const r = spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue).MainWindowTitle`],
      { encoding: "utf8", windowsHide: true, timeout: 5000 },
    )
    return String(r.stdout ?? "").trim()
  } catch {
    return ""
  }
}

/**
 * 优雅关闭：Windows 发 WM_CLOSE 让 Edge 走正常退出流程（会把 cookie 刷到磁盘）；
 * Unix 先 SIGTERM（Chromium 收到后同样把 cookie flush 出去再退出）。
 * 等它自己退出；超时才 SIGKILL——强杀会丢掉刚登录写下的 cookie。
 */
export async function closeWindowGracefully(child, { timeoutMs = 15_000, log = () => {} } = {}) {
  if (!child) return
  try {
    if (process.platform === "win32") {
      spawnSync(
        "powershell",
        ["-NoProfile", "-Command", `(Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue).CloseMainWindow()`],
        { stdio: "ignore", windowsHide: true, timeout: 10_000 },
      )
    } else {
      // macOS/Linux 没有 powershell，也不要等它失败：直接 SIGTERM。
      child.kill("SIGTERM")
    }
  } catch (e) {
    log(`graceful close failed: ${e?.message ?? e}`)
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return true
    await sleep(300)
  }
  log("graceful close timed out; forcing")
  killTree(child)
  return false
}

/**
 * 等登录窗口从 SSO 页跳到控制台。
 *
 * 登录窗口没有 CDP（否则阿里的验证码过不了），所以用窗口标题做完成信号：
 * SSO 页是「上海人工智能实验室-用户认证体系」，控制台是「书生·端砚 Intern
 * InkStone」。窗口被用户关掉也算结束（之后直接尝试读 cookie）。
 */
/**
 * 登录窗口的完成等待。可测试：`platform` 参数让非 Windows 的"只认进程退出"
 * 行为在任何宿主上都能被验证。
 */
export async function waitForConsoleWindow(
  child,
  {
    timeoutMs = 8 * 60_000,
    pollMs = 1000,
    signal,
    log = () => {},
    platform = process.platform,
    titleOf = windowTitleOf,
    settleMs = 5000,
    // #840：非 Windows 的完成信号——轮询 profile 的 Cookies sqlite 找
    // `uaa-token` 行（name 列明文）。给了 profile 才启用；测试传假实现。
    profile = "",
    cookieProbe = null,
  } = {},
) {
  const deadline = Date.now() + timeoutMs
  const started = Date.now()
  // Windows 用窗口标题；别的平台加 Cookies 轮询（有 profile 与探针才启用），
  // 都没有时退回"用户关掉窗口"。
  const canReadTitle = platform === "win32"
  const canProbeCookies = platform !== "win32" && Boolean(profile) && typeof cookieProbe === "function"
  if (canProbeCookies) {
    log("watching the profile's cookie store for the console session (the window can be left open)")
  }
  let hits = 0
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return "closed"
    if (signal?.aborted) return "aborted"
    if (!canReadTitle) {
      if (canProbeCookies && cookieProbe(profile)) {
        log("the console session is in the profile; closing the window")
        return "console"
      }
      await sleep(pollMs)
      continue
    }
    // 只看我们自己的窗口；并且给它至少 5 秒，控制台标题在跳转 SSO 前会闪一下。
    const title = Date.now() - started >= settleMs ? titleOf(child.pid) : ""
    if (title && /Intern InkStone|端砚/i.test(title) && !/用户认证|登录/i.test(title)) {
      hits += 1
      if (hits >= 2) return "console"
    } else {
      hits = 0
    }
    await sleep(pollMs)
  }
  return "timeout"
}

/**
 * 浏览器登录：两段式。
 *
 * 1. 可见窗口，**不带 CDP**——阿里的风控看到的是普通浏览器，验证码能过；
 * 2. 用窗口标题判断登录完成（SSO → 控制台），插件自己关窗；
 * 3. 同一个专用 profile 里 headless + CDP 读 `uaa-token`（此时登录已完成，
 *    不再影响验证码）。
 *
 * 登录态留在专用 profile 里（keepSignIn），续期和下次登录都直接用它。
 */
export async function signInWithBrowser({ browserPath, keepSignIn = true, timeoutMs = 8 * 60_000, waitForLogin, loginWait, signal, log = () => {} } = {}) {
  // before the one-off profile is made, so a missing browser leaves no folder
  const exe = requireBrowser(browserPath)
  // 登录窗口永远从一次性干净 profile 开始：共享续期 profile 里留着上一个账号
  // 的 SSO 会话，登录页会被它直接放行，"新登录"读回来的是旧账号的 token
  // （186 串到 153 的根因）。干净 profile 下加任意新账号都不用先登出。
  // 登录成功后这份新会话的 profile 被认领为续期 profile（installSessionProfile），
  // 续期由此继续服务最后登录的账号；上一个账号的会话随之消失——共享 SSO 的
  // 固有限制，续期串号核对会如实点名。
  const dir = oneOffProfileDir()
  const cancelled = () => Boolean(signal?.aborted)
  return await exclusive(async () => {
    log("opening the sign-in window (a fresh profile, no earlier account's session)")
    killProfileProcesses(dir, log)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
    // #847: 一次性 profile 从零开始，不会有旧 uaa-token 行，基线恒为空；
    // 仍按原逻辑取基线，keepSignIn=false 路径复用同一段代码。
    // #847: the profile keeps the previous sign-in's uaa-token row
    // (keep_sign_in defaults on), so "a row exists" is not "this sign-in
    // finished" — remember the rows there now, and accept only one newer
    // than this launch (or an overwritten one, whose last_update_utc moved).
    const consoleDomain = consoleCookieDomain()
    // 所有平台都取基线：测试可在 Windows 上注入 platform:"linux" 走探针路径。
    const baseline = cookieBaseline(dir, "uaa-token", consoleDomain)
    try {
      const child = spawn(exe, browserArgs(dir, 0, LOGIN_URL, { cdp: false, login: true }), {
        stdio: "ignore",
        env: browserEnv(),
      })
      try {
        // waitForLogin is an injection point for tests: given it, the window
        // wait is replaced entirely and nothing in this module reads the env.
        const how = waitForLogin
          ? await waitForLogin({ child, signal })
          : await waitForConsoleWindow(child, {
              // injection point for tests: platform/pollMs, so the real wiring
              // (baseline + probe + close) runs on a fast clock off Windows
              ...(loginWait ?? {}),
              timeoutMs,
              signal,
              log,
              // #840/#847: off Windows the profile's cookie store is the
              // completion signal — a row newer than this launch, unexpired,
              // on the console's domain. The window closes itself, no Cmd+Q
              // needed (Chrome writes cookies to disk on its own ~30s timer).
              // loginWait.cookieProbe is the test injection point; production
              // always uses the real sqlite probe with the launch baseline.
              profile: dir,
              cookieProbe: loginWait?.cookieProbe ?? ((probeProfile) =>
                profileHasNewCookie(probeProfile, "uaa-token", baseline, consoleDomain)),
            })
        log(`login window finished (${how})`)
        if (how === "aborted") throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
        // 登录完成：让页面稳定一下，然后**优雅关闭**（WM_CLOSE），让 Edge
        // 把刚写下的 cookie 刷到磁盘；直接强杀会丢掉 uaa-token。
        await sleep(2000)
      } finally {
        await closeWindowGracefully(child, { log })
        killProfileProcesses(dir, log)
        await sleep(1500)
      }
      // 用 profile 里刚写下的会话读 token；遇到残留进程造成的"立刻退出"重试一次。
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (cancelled()) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
        log(`reading the session from the profile (attempt ${attempt}/2)`)
        let s
        try {
          s = await openSession({ browserPath: exe, profile: dir, headless: true, log })
          log("profile session open; waiting for the uaa-token cookie")
          const token = await waitForToken(s, { timeoutMs: 20_000, signal, log })
          if (!token) throw new Error("could not read the console session after the sign-in")
          log("session read; validating the account and creating the key")
          // keepSignIn：把刚登录的一次性 profile 认领为续期 profile（旧账号
          // 的会话随删除消失）。失败不挡登录（token 已到手），只损失静默续期。
          if (keepSignIn) {
            try {
              await installSessionProfile({ dir, log })
            } catch (e) {
              log(`installing the fresh profile as the renewal profile failed: ${e?.message ?? e}`)
            }
          }
          return token
        } catch (e) {
          if (cancelled()) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
          if (attempt === 2) throw e
          log(`headless read failed (${e?.message ?? e}); cleaning the profile and retrying`)
          killProfileProcesses(dir, log)
          await sleep(1200)
        } finally {
          await s?.close().catch(() => {})
        }
      }
    } finally {
      // 一次性 profile 用完即删（未被认领时）；认领后目录已搬走，remove 对
      // 不存在的路径是 no-op。里面躺着刚登录账号的会话，不删就是明文凭据面。
      if (existsSync(dir)) await removeProfile(dir)
    }
  })
}

/**
 * 把刚登录的一次性 profile 认领为续期 profile：
 *   · 先杀两个 profile 上的浏览器进程；
 *   · 删旧续期 profile（里面是上一个账号的 SSO 会话——共享 SSO 的固有代价）；
 *   · rename 一次性 profile 到续期位置（同一文件系统，原子）。
 * 之后 renewSession 照常从这里 headless 续「最后登录账号」的 token。
 * 步骤都包在 exclusive 里：登录流程此刻已在 exclusive 内，这个函数由它
 * 直接调用（同一线性段），不需要再加锁。
 */
async function installSessionProfile({ dir, log = () => {} } = {}) {
  const keep = profileDir()
  if (!dir || !existsSync(dir)) return
  killProfileProcesses(dir, log)
  killProfileProcesses(keep, log)
  await sleep(600)
  try {
    rmSync(keep, { recursive: true, force: true })
  } catch (e) {
    log(`removing the old renewal profile failed: ${e?.message ?? e}`)
    return
  }
  mkdirSync(dirname(keep), { recursive: true, mode: 0o700 })
  try {
    renameSync(dir, keep)
    log("the fresh sign-in's profile is now the renewal profile (the previous account's session is gone with it)")
  } catch (e) {
    log(`moving the fresh profile into place failed: ${e?.message ?? e}`)
  }
}

/**
 * 静默续期：专用 profile 里 headless 打开控制台页，SSO 会话还在就会重新
 * 下 `uaa-token`。不抛错，返回 `{ token, reason }`；没读到 token 时
 * reason 说为什么，调用方据此决定多久之后才再开浏览器：
 *   - "no-profile"：从没在插件的浏览器里登录过，没有浏览器可开；
 *   - "busy"：登录正在进行，没开浏览器；
 *   - "launch"：浏览器没起来或调试端口连不上（一时的，过一阵再试）；
 *   - "offline"：页面停在 chrome-error://（网络不通，过一阵再试）；
 *   - "gone"：浏览器起来了，但等到超时也没拿到 token——SSO 会话没了，
 *     停在登录页。再开多少次都一样，要等用户重新登录。
 */
export async function renewSession({ browserPath, timeoutMs = 20_000, log = () => {} } = {}) {
  const dir = profileDir()
  if (!existsSync(dir)) return { token: "", reason: "no-profile" }
  // 登录正在进行时不要抢 profile：下一次额度刷新再续。
  if (profileBusy > 0) return { token: "", reason: "busy" }
  return await exclusive(async () => {
    killProfileProcesses(dir, log)
    let session
    try {
      session = await openSession({ browserPath, profile: dir, headless: true, log })
    } catch (e) {
      log(`silent renewal failed: ${e?.message ?? e}`)
      return { token: "", reason: "launch" }
    }
    try {
      return { token: await waitForToken(session, { timeoutMs, log }), reason: "" }
    } catch (e) {
      log(`silent renewal failed: ${e?.message ?? e}`)
      const pages = await session.pages().catch(() => [])
      if (pages.length && pages.every((u) => u.startsWith("chrome-error://"))) return { token: "", reason: "offline" }
      return { token: "", reason: "gone" }
    } finally {
      await session.close().catch(() => {})
    }
  })
}

/** renewSession's token alone: "" when it didn't get one. */
export async function renewSilently(opts = {}) {
  return (await renewSession(opts)).token
}

/**
 * 读专用 profile 里现存控制台会话属于哪个账号（headless 打开 → CDP 读
 * uaa-token → usersValidate）。profile 不存在或读不到 token 返回 ""。
 * 登录前用它判断「profile 里是谁」：是别人就先把他的 SSO 会话清掉，
 * 不然控制台自动 SSO 直接放行，这次"登录"拿回来的是旧账号的 token。
 */
export async function profileAccountName({ browserPath, log = () => {} } = {}) {
  const dir = profileDir()
  if (!existsSync(dir)) return ""
  if (profileBusy > 0) return ""
  let token = ""
  try {
    token = await exclusive(async () => {
      let session
      try {
        session = await openSession({ browserPath, profile: dir, headless: true, log })
        return await session.token()
      } catch {
        return ""
      } finally {
        await session?.close().catch(() => {})
      }
    })
  } catch {
    return ""
  }
  if (!token) return ""
  try {
    const user = await usersValidate(token)
    const data = user?.data ?? {}
    return firstNonEmpty(data.name, data.username, data.nickname, data.phone, data.email)
  } catch {
    return ""
  }
}

/**
 * 清掉专用 profile 里控制台域的全部 cookie（SSO 会话、uaa-token 都在内）：
 * headless 打开 profile，用 CDP 的 Network.clearBrowserCookies。
 * 用于「profile 里是账号 A 的会话、这次要登录账号 B」——不清理的话 B 的
 * 登录页会被 A 的 SSO 直接放行，"新登录"实际拿到 A 的 token。
 */
export async function clearProfileConsoleCookies({ browserPath, log = () => {} } = {}) {
  const dir = profileDir()
  if (!existsSync(dir)) return false
  if (profileBusy > 0) return false
  return await exclusive(async () => {
    let session
    try {
      session = await openSession({ browserPath, profile: dir, headless: true, log })
      await session.clearCookies()
      log("cleared the profile's console cookies (stale SSO session)")
      return true
    } catch (e) {
      log(`clearing the profile's console cookies failed: ${e?.message ?? e}`)
      return false
    } finally {
      await session?.close().catch(() => {})
    }
  })
}

export { removeProfile, killTree, LOGIN_URL }
