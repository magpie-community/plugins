// AStudio 网页登录的浏览器收割（CDP 管道客户端，移植自 mclaw/browser.mjs，
// 后者整体移植自 gcp-ai 插件，MIT）。
//
// Chrome/Edge 以 --remote-debugging-pipe 启动（Edge 在 Windows 上会做兼容层
// 重启并丢 fd 3/4，launch 对它自动加 --edge-skip-compat-layer-relaunch 禁掉）：
// CDP 走本进程的 fd 3/4（NUL 分隔
// JSON），不监听任何 TCP 端口，机器上其他进程碰不到这个浏览器会话。每次登录用
// 全新 profile（随机子目录），绝不复用旧登录态——换账号登录、会话被吊销后重登
// 都不会捡到上一次的 Cookie；登录收尾后目录即删（会话已进账号 metadata.session，
// 浏览器目录只是第二份凭据副本）。
import { execFileSync, spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createHash, randomBytes } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { join, dirname, resolve, win32 } from "node:path"
import { processAlive } from "./proc.mjs"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const configRoot = () => process.env.XDG_CONFIG_HOME
  || (process.platform === "win32" && process.env.APPDATA ? process.env.APPDATA : join(homedir(), ".config"))
const cacheRoot = () => process.env.XDG_CACHE_HOME
  || (process.platform === "win32" && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : join(homedir(), ".cache"))

// 登录态 profile 的根（ASTUDIO_BROWSER_PROFILE 可覆盖）。
export const profilesRoot = () => process.env.ASTUDIO_BROWSER_PROFILE
  ? resolve(process.env.ASTUDIO_BROWSER_PROFILE.startsWith("~") ? join(homedir(), process.env.ASTUDIO_BROWSER_PROFILE.slice(2)) : process.env.ASTUDIO_BROWSER_PROFILE)
  : join(configRoot(), "magpie", "astudio-browser-profiles")

// 一次新登录的专属 profile：随机子目录，绝不带旧票。
export const freshSigninProfile = () => join(profilesRoot(), `signin-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`)

// 删掉一个登录用过的 profile：成功、失败、取消、超时都不留——会话已进账号
// metadata.session，浏览器目录只是第二份凭据副本。
export async function removeProfile(profilePath) {
  if (profilePath) await rm(profilePath, { recursive: true, force: true }).catch(() => {})
}

// ---------------------------------------------------------------- profile 锁
// 同一 profile 的多个操作串行化：mkdir 原子抢锁，抢不到就排队。锁从抢到那一刻
// 一直持到 release() 被调（浏览器关掉之后）。
const LOCK_TIMEOUT = 180_000

async function claimProfileLock(profilePath) {
  const lockDir = join(cacheRoot(), "magpie", "astudio", "profiles",
    createHash("sha256").update(profilePath).digest("hex").slice(0, 16))
  await mkdir(dirname(lockDir), { recursive: true }).catch(() => {})
  const deadline = Date.now() + LOCK_TIMEOUT
  for (;;) {
    try {
      await mkdir(lockDir)
      await writeFile(join(lockDir, "pid"), String(process.pid)).catch(() => {})
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      // 持锁进程已经死了（上次没来得及清理）就偷走这把锁。
      const holder = await readFile(join(lockDir, "pid"), "utf8").then((t) => Number(t.trim())).catch(() => NaN)
      if (Number.isFinite(holder) && holder !== process.pid) {
        const alive = processAlive(holder)
        if (!alive) {
          await rm(lockDir, { recursive: true, force: true }).catch(() => {})
          continue
        }
      }
      if (Date.now() >= deadline) throw new Error("AStudio 浏览器 profile 被其他操作占用，请稍后重试")
      await sleep(500)
    }
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    await rm(lockDir, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------- CDP 管道客户端

const timeoutError = (message) => Object.assign(new Error(message), { name: "TimeoutError" })
// 超时提示按量级选单位：不足 1 分钟说「45 秒」，别渲染成「0 分钟」。
const durationLabel = (ms) => (ms >= 60_000
  ? `${Math.round(ms / 60_000)} 分钟`
  : `${Math.max(1, Math.round(ms / 1000))} 秒`)

// Chrome 每写完一个 JSON 消息跟一个 NUL。
class Pipe {
  constructor(child) {
    this.child = child
    this.toChrome = child.stdio[3]
    this.fromChrome = child.stdio[4]
    this.buffer = ""
    this.nextId = 1
    this.pending = new Map()
    this.events = new Map()
    this.closed = false
    this.closedReason = "Chrome was closed"
    this.fromChrome.setEncoding("utf8")
    this.fromChrome.on("data", (chunk) => this.read(chunk))
    this.fromChrome.on("end", () => this.shut("Chrome closed the debugging connection"))
    this.fromChrome.on("error", () => this.shut("Chrome closed the debugging connection"))
    this.toChrome.on("error", () => this.shut("Chrome closed the debugging connection"))
    child.once("exit", (code) => this.shut(`Chrome exited (${code ?? "signal"})`))
  }

  read(chunk) {
    this.buffer += chunk
    for (let end = this.buffer.indexOf("\0"); end >= 0; end = this.buffer.indexOf("\0")) {
      const raw = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      let message
      try { message = JSON.parse(raw) } catch { continue }
      if (message.id === undefined) {
        for (const listener of this.events.get(`${message.sessionId ?? ""}:${message.method}`) ?? []) listener(message.params ?? {})
        continue
      }
      const pending = this.pending.get(message.id)
      if (!pending) continue
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message ?? "Chrome refused the command"))
      else pending.resolve(message.result ?? {})
    }
  }

  shut(reason) {
    if (this.closed) return
    this.closed = true
    this.closedReason = reason
    for (const { reject } of this.pending.values()) reject(new Error(reason))
    this.pending.clear()
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error(this.closedReason))
    const id = this.nextId++
    const message = { id, method, params, ...(sessionId ? { sessionId } : {}) }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.toChrome.write(JSON.stringify(message) + "\0")
    })
  }
}

class Page {
  constructor(connection, sessionId, targetId) {
    this.connection = connection
    this.sessionId = sessionId
    this.targetId = targetId
    this.closed = false
  }

  send(method, params) {
    return this.connection.send(method, params, this.sessionId)
  }

  isClosed() {
    return this.closed || this.connection.closed
  }

  async close() {
    if (this.closed) return
    this.closed = true
    if (this.connection.closed) return
    await this.connection.send("Target.closeTarget", { targetId: this.targetId }).catch(() => {})
  }
}

export class Browser {
  constructor(child, connection) {
    this.child = child
    this.connection = connection
    this.pages = new Set()
  }

  async firstPage(timeout = 15000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const { targetInfos = [] } = await this.connection.send("Target.getTargets").catch(() => ({}))
      const found = targetInfos.find((target) => target.type === "page")
      if (found) {
        const { sessionId } = await this.connection.send("Target.attachToTarget", { targetId: found.targetId, flatten: true })
        const page = new Page(this.connection, sessionId, found.targetId)
        this.pages.add(page)
        page.send("Page.enable").catch(() => {})
        return page
      }
      if (this.connection.closed) throw new Error(this.connection.closedReason)
      await sleep(100)
    }
    throw new Error("浏览器没有打开页面")
  }

  // 关进程 = 收掉 profile 会话：Cookie 留在磁盘上，也不会留下无主浏览器。
  async close() {
    for (const page of this.pages) page.closed = true
    const exited = new Promise((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) resolve()
      else this.child.once("exit", resolve)
    })
    await this.connection.send("Browser.close").catch(() => {})
    this.connection.shut("Browser was closed")
    const gone = await Promise.race([
      exited.then(() => true),
      sleep(5000).then(() => false),
    ])
    if (!gone) {
      this.child.kill("SIGTERM")
      const stopped = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)])
      if (!stopped) {
        this.child.kill("SIGKILL")
        await Promise.race([exited, sleep(2000)])
      }
    }
  }
}

const EDGE_RE = /msedge|microsoft[- ]edge/i
export const edgeCompatArgs = (executable) =>
  EDGE_RE.test(String(executable ?? "")) ? ["--edge-skip-compat-layer-relaunch"] : []

function launch(executable, args, { timeout = 30000 } = {}) {
  const child = spawn(executable, [...args, ...edgeCompatArgs(executable), "--remote-debugging-pipe"], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    detached: false,
  })
  const connection = new Pipe(child)
  const failed = new Promise((_, reject) => {
    child.once("error", (error) => {
      connection.shut("Browser could not be started")
      reject(error.code === "ENOENT"
        ? new Error("找不到浏览器；请安装 Chrome / Edge / Chromium / Brave，或用 ASTUDIO_CHROME_PATH 指到可执行文件")
        : new Error(`浏览器无法启动：${error.message}`))
    })
    child.once("exit", (code) => {
      connection.shut(`Browser exited (${code ?? "signal"})`)
    })
  })
  failed.catch(() => {})
  const browser = new Browser(child, connection)
  return Promise.race([browser.firstPage(timeout).then((page) => ({ browser, page })), failed])
}

// ---------------------------------------------------------------- 浏览器定位

const windowsDefaultBrowserProbe = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$choice = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction SilentlyContinue
if ($choice.ProgId) {
  $key = 'Registry::HKEY_CLASSES_ROOT\' + $choice.ProgId + '\shell\open\command'
  $command = Get-ItemProperty $key -ErrorAction SilentlyContinue
  if ($command -and $command.'(default)') { $command.'(default)' }
}
`

const runCommand = (command, args) => execFileSync(command, args, {
  encoding: "utf8",
  timeout: 15000,
  windowsHide: true,
  stdio: ["ignore", "pipe", "ignore"],
})

export function executableFromWindowsCommand(command) {
  const text = String(command ?? "").trim()
  const quoted = /^"([^"]+\.exe)"/i.exec(text)
  if (quoted) return quoted[1]
  const bare = /^(.+?\.exe)(?:\s|$)/i.exec(text)
  return bare?.[1]?.trim() || null
}

function windowsDefaultBrowserCommand(run = runCommand) {
  try {
    const output = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsDefaultBrowserProbe])
    return String(output ?? "").trim() || null
  } catch {
    return null
  }
}

/** 各平台 Chromium 内核浏览器候选（去重、按优先级）；供 select prompt 用。 */
export function browserCandidates({ platform = process.platform, env = process.env } = {}) {
  const pathJoin = platform === "win32" ? win32.join : join
  const candidates = platform === "win32"
    ? [
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "Chromium", "Application", "chrome.exe"),
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    ]
    : platform === "darwin"
      ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        join(homedir(), "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      ]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser", "/usr/bin/brave-browser-stable", "/usr/bin/brave", "/snap/bin/brave", "/opt/brave.com/brave/brave"]
  const seen = new Set()
  return candidates.filter((p) => p && !seen.has(p) && seen.add(p))
}

export async function browserExecutable(explicitOrOptions = {}, maybeOptions = {}) {
  // Two call forms: the select prompt passes the chosen path first
  // (browserExecutable(path, {...})); main's newer callers/tests pass a single
  // options object (browserExecutable({ platform, env, ... })).
  const explicit = typeof explicitOrOptions === "string" ? explicitOrOptions : undefined
  const options = explicit ? maybeOptions : explicitOrOptions
  const {
    platform = process.platform,
    env = process.env,
    accessImpl = access,
    run = runCommand,
  } = options
  const pathJoin = platform === "win32" ? win32.join : join
  const pathResolve = platform === "win32" ? win32.resolve : resolve
  // POSIX needs X_OK: a file that merely exists would pass this check and then
  // fail at spawn. Windows has no executable bit, so F_OK is the whole test.
  const accessMode = platform === "win32" ? constants.F_OK : constants.X_OK
  const expand = (value) => pathResolve(value.startsWith("~")
    ? pathJoin(homedir(), value.slice(2))
    : value)
  // 用户在 select prompt 里选的浏览器（完整路径）优先，先于环境变量与候选表。
  if (typeof explicit === "string" && explicit.trim()) {
    const path = pathResolve(explicit.trim().startsWith("~")
      ? pathJoin(homedir(), explicit.trim().slice(2))
      : explicit.trim())
    try { await accessImpl(path, accessMode); return path } catch {}
    throw new Error(`你选择的浏览器不存在或不可执行：${path}。请换一个，或用 ASTUDIO_CHROME_PATH 指向 Chrome / Edge / Chromium / Brave 的可执行文件。`)
  }
  const override = env.ASTUDIO_CHROME_PATH
  if (override) return expand(override)
  const defaultCommand = platform === "win32" ? windowsDefaultBrowserCommand(run) : null
  const defaultBrowser = executableFromWindowsCommand(defaultCommand)
  const chromiumDefault = defaultBrowser && /^(chrome|msedge|chromium)\.exe$/i.test(win32.basename(defaultBrowser))
    ? defaultBrowser
    : null
  const candidates = platform === "win32"
    ? [
      chromiumDefault,
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "Chromium", "Application", "chrome.exe"),
      env.PROGRAMFILES && pathJoin(env.PROGRAMFILES, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      env["PROGRAMFILES(X86)"] && pathJoin(env["PROGRAMFILES(X86)"], "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      env.LOCALAPPDATA && pathJoin(env.LOCALAPPDATA, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    ].filter(Boolean)
    : platform === "darwin"
      ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        join(homedir(), "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      ]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser", "/usr/bin/brave-browser-stable", "/usr/bin/brave", "/snap/bin/brave", "/opt/brave.com/brave/brave"]
  for (const path of candidates) {
    try { await accessImpl(path, accessMode); return path } catch {}
  }
  throw new Error("找不到 Chrome / Edge / Chromium / Brave；请安装其中一个，或用 ASTUDIO_CHROME_PATH 指到可执行文件")
}


async function hasChromePlusPlusMarker(executable, { platform = process.platform, accessImpl = access } = {}) {
  const dir = platform === "win32" ? win32.dirname(executable) : dirname(executable)
  const pathJoin = platform === "win32" ? win32.join : join
  for (const marker of ["chrome++.ini", "version.dll"]) {
    try {
      await accessImpl(pathJoin(dir, marker))
      return true
    } catch {}
  }
  return false
}

export async function browserLaunchArgs(executable, args, options = {}) {
  return await hasChromePlusPlusMarker(executable, options) ? ["--portable", ...args] : args
}

// ---------------------------------------------------------------- 打开/收割

/** 用专属 profile 开浏览器（登录用 headless: false，用户手动操作窗口）。
 *  `browser` 是用户在 select prompt 里选的浏览器路径，优先于自动探测。
 *  `launchProcess` 是测试缝：注入后可以断言真正启动的是选中的那个可执行文件。
 *  返回 { browser, page, profilePath, release }：release() 在 close() 之后调用才放锁。 */
export async function openBrowser({ headless = false, startUrl = "about:blank", profilePath = freshSigninProfile(), browser, launchProcess = launch } = {}) {
  const release = await claimProfileLock(profilePath)
  try {
    await mkdir(profilePath, { recursive: true, mode: 0o700 })
    const args = [
      `--user-data-dir=${profilePath}`,
      "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-sync", "--disable-default-apps",
      "--disable-component-update", "--disable-client-side-phishing-detection",
      "--disable-domain-reliability",
      "--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider",
      "--metrics-recording-only", "--no-service-autorun",
      // Cookie 存储用 mock keychain，不碰 macOS 钥匙串 / Linux keyring。
      ...(process.platform === "darwin" ? ["--use-mock-keychain"] : process.platform === "linux" ? ["--password-store=basic"] : []),
      "--window-size=1280,900",
      ...(headless ? ["--headless=new", "--disable-gpu"] : []),
      "--crash-dumps-dir=" + tmpdir(),
      startUrl,
    ]
    const executable = await browserExecutable(browser)
    const started = await launchProcess(executable, await browserLaunchArgs(executable, args))
    return { ...started, profilePath, release }
  } catch (error) {
    await release()
    await removeProfile(profilePath)
    throw error
  }
}

// 网页登录成功后写进 Cookie 的三件套（web bundle 从 URL 参数落到 document.cookie）。
const COOKIE_DOMAIN = /(^|\.)xfyun\.cn$/i
// 同名 Cookie 可能在 .xfyun.cn 和 agent.xfyun.cn 各有一份：登录页写的是
// host-only 的 agent.xfyun.cn，优先它，其次根域，最后其他子域（如 passport）。
const domainRank = (cookie) => {
  const domain = String(cookie?.domain ?? "").replace(/^\./, "").toLowerCase()
  if (domain === "agent.xfyun.cn") return 3
  if (domain === "xfyun.cn") return 2
  return 1
}
const pickCookie = (cookies, names) =>
  cookies
    .filter((c) => names.includes(c?.name) && COOKIE_DOMAIN.test(String(c?.domain ?? "")) && c?.value)
    .sort((a, b) => domainRank(b) - domainRank(a))[0]

/** 读 AStudio 网页会话 Cookie（含 httpOnly；CDP 直读浏览器 Cookie 库）。
 *  返回 { session: {token, accountId, ssoSessionId?} } 或 undefined。 */
export async function harvestAstronSession(browser) {
  const { cookies = [] } = await browser.connection.send("Storage.getCookies").catch(() => ({}))
  const token = pickCookie(cookies, ["token"])
  const account = pickCookie(cookies, ["account_id", "accountId"])
  const sso = pickCookie(cookies, ["ssoSessionId", "sso_sessionid"])
  // 网页登录写的是 ssoSessionId + account_id（token 只是 SSO 顺带给的，可能没有；
  // 2026-11-06 实测账号面与换发接口只用前两个也能通过）。
  if (!account?.value || !sso?.value) return undefined
  return {
    session: {
      ...(token?.value ? { token: token.value } : {}),
      accountId: account.value,
      ssoSessionId: sso.value,
    },
  }
}

/** 浏览器登录全流程：有头浏览器（全新 profile）→ 用户在窗口里完成讯飞登录 →
 *  收割 Cookie。返回 { promise, abort }：promise resolve { session, profilePath,
 *  release, close }。abort() 随时可调（宿主取消）；成功/失败/取消/超时都删掉
 *  profile 目录——会话已进账号 metadata，浏览器目录不留第二份凭据。
 *  removeProfileImpl 只为测试能观测清理动作，生产不传。 */
export function startBrowserHarvest({ deadlineMs = 600_000, startUrl, profilePath = freshSigninProfile(), open = openBrowser, removeProfileImpl = removeProfile, browser } = {}) {
  const harvest = { promise: undefined, abort: async () => {} }
  harvest.promise = (async () => {
    let aborted = false
    let opened // { browser, release }：浏览器开出后持有，成功时移交 callback
    let usedPath = profilePath
    harvest.abort = async () => {
      if (aborted) return
      aborted = true
      if (opened) {
        await opened.browser.close().catch(() => {})
        await opened.release()
      }
      // 宿主取消时 callback 不会再被调，profile 没人认领；成功路径下 callback
      // 自己也会删（rm 幂等），所以这里一律删。
      await removeProfileImpl(usedPath)
    }
    try {
      const { browser: b, profilePath: used, release } = await open({ headless: false, startUrl, profilePath, browser })
      opened = { browser: b, release }
      usedPath = used
      if (aborted) throw new Error("登录已取消")
      const deadline = Date.now() + deadlineMs
      for (;;) {
        if (aborted) throw new Error("登录已取消")
        if (b.connection.closed) throw new Error("浏览器被关闭，登录中断")
        const found = await harvestAstronSession(b).catch(() => undefined)
        if (found) return { ...found, profilePath: used, release, close: () => b.close() }
        if (Date.now() >= deadline) throw timeoutError(`登录超时（${durationLabel(deadlineMs)}内没有检测到 AStudio 登录）`)
        await sleep(1500)
      }
    } catch (error) {
      if (opened) {
        await opened.browser.close().catch(() => {})
        await opened.release()
      }
      await removeProfileImpl(usedPath)
      throw error
    }
  })()
  return harvest
}
