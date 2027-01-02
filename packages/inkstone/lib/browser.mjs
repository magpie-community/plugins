import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { browserCandidates as installed, cleanBrowserEnv, connectCDP, lockProfile, openBrowser, openIsolatedTab, sweepProfiles } from "../browser-runtime.mjs"
import { profileHasNewCookie, cookieBaseline } from "./cookieProbe.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

export async function openCdpConsole({ endpoint, url, browserContextId, before }) {
  const conn = await connectCDP(endpoint, { timeout: 5000 })
  let tab, created
  const close = async keepContext => {
    try {
      await tab?.close()
      if (created && !keepContext) await conn.send("Target.disposeBrowserContext", { browserContextId: created })
    } finally {
      await conn.close()
    }
  }
  try {
    if (browserContextId) tab = await openIsolatedTab(conn, { url, browserContextId })
    if (!tab) {
      // Seed before opening the page so no debugger needs to attach to the console target.
      const context = await conn.send("Target.createBrowserContext", { disposeOnDetach: false })
      created = context.browserContextId
      if (!created) throw new Error("Chromium returned no isolated browser context")
      if (browserContextId) {
        const cookie = { url, name: "uaa-token", value: encodeURIComponent(before), path: "/", secure: url.startsWith("https:") }
        await conn.send("Storage.setCookies", { browserContextId: created, cookies: [cookie] })
      }
      tab = await openIsolatedTab(conn, { url, browserContextId: created })
      if (!tab) throw new Error("InkStone browser context disappeared")
    }
    const host = new URL(url).hostname
    return {
      close, pages: tab.pages, browserContextId: tab.browserContextId,
      async token() {
        const match = (await tab.cookies()).find(c => c.name === "uaa-token" &&
          (c.domain === host || c.domain === `.${host}` || c.domain === ".intern-ai.org.cn"))
        return match?.value ? readUaaToken(`uaa-token=${match.value}`) : ""
      },
    }
  } catch (e) {
    await close(false)
    throw e
  }
}

export function browserCandidates(explicit, { platform = process.platform, env = process.env, exists } = {}) {
  const found = installed({ explicit, preferred: env.MAGPIE_INKSTONE_BROWSER, edgeFirst: true, platform, env, exists })
  if (explicit && !found.length) throw new Error(`指定的浏览器不存在: ${explicit}`)
  return found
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
    "The browser sign-in needs Microsoft Edge, Google Chrome, Chromium or Brave, and none is installed. " +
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

/**
 * 一次性 profile：登录完就删，不把登录态留在磁盘上。
 * 建在续期 profile 的同一父目录下（不是 /tmp）：登录成功后要把这份目录
 * rename 成续期 profile，rename 跨文件系统会报 EXDEV（Linux 的 /tmp 常是
 * tmpfs，XDG_CONFIG_HOME 也可能另挂盘）——同父目录保证 rename 恒可行。
 * mkdtempSync 不建父目录，全新机器第一次登录时 .config/magpie 还不存在，
 * 先补出来。注意补的是续期 profile 的**父目录**（dirname），不是续期
 * profile 本身——那样会让 renewSession 把一个空 profile 当成「有 profile
 * 但会话没了」，把粘贴账号误 hold 成 gone，还多开一次 headless。
 */
export function oneOffProfileDir(env = process.env, platform = process.platform) {
  const keep = profileDir(env, platform)
  const parent = dirname(keep)
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(`${keep}-login-`)
  // 顺手清掉以前登录中途退出留下的一次性 profile。
  sweepProfiles(`${basename(keep)}-login-`, { root: parent }).catch(() => {})
  return dir
}

export function browserOptions({ browser, profile, url, login }) {
  const args = ["--window-size=1100,800"]
  if (!login) args.push(
    "--disable-background-networking", "--disable-component-update", "--no-service-autorun", "--disable-breakpad", "--no-pings",
  )
  return { browser, profile, url, headless: !login, transport: login ? "none" : "port", args, env: cleanBrowserEnv(process.env) }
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

// Cookie access must not attach a debugger to the console page or inject scripts into it.
export async function openSession({ browserPath, profile, url = LOGIN_URL }) {
  const browser = requireBrowser(browserPath)
  const handle = await openBrowser(browserOptions({ browser, profile, url, login: false }))
  return {
    pages: handle.pages,
    close: handle.close,
    async token() {
      const match = (await handle.cookies()).find(c => c.name === "uaa-token" && /(^|\.)intern-ai\.org\.cn$/.test(c.domain))
      return match?.value ? readUaaToken(`uaa-token=${match.value}`) : ""
    },
  }
}

export async function waitForToken(session, { timeoutMs = 8 * 60_000, pollMs = 750, signal, log = () => {}, want = (t) => Boolean(t) } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (session.browserContextId && !(await session.pages()).length) throw new Error("InkStone login tab closed")
    if (signal?.aborted) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
    try {
      // 单次读也限死在剩余时间里：CDP 挂死时靠外层超时兜底退出。
      const left = deadline - Date.now()
      const token = await Promise.race([
        session.token(),
        sleep(Math.min(left, 15_000)).then(() => ""),
      ])
      if (token && want(token)) return token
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
    const r = spawnSync("powershell", ["-NoProfile", "-Command", windowTitleCommand(pid)], { encoding: "utf8", windowsHide: true, timeout: 5000 })
    return String(r.stdout ?? "").trim()
  } catch {
    return ""
  }
}

/**
 * The PowerShell command that reads the window title (#3237). Windows
 * PowerShell 5.1 writes stdout in the console OEM code page (GBK/936 on
 * zh-CN), not UTF-8: read as utf8 the Chinese title comes back as mojibake,
 * so /用户认证|登录/ never matches the SSO page (上海…用户认证体系) and
 * sawLogin stays false — the sign-in then never counts as finished. Making
 * PowerShell write UTF-8 first keeps the title readable.
 */
export function windowTitleCommand(pid) {
  return `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue).MainWindowTitle`
}

// Windows needs WM_CLOSE before the runtime escalates to taskkill.
async function closeWindowsLogin(child, log) {
  try {
    spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `(Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue).CloseMainWindow()`],
      { stdio: "ignore", windowsHide: true, timeout: 10_000 },
    )
  } catch (e) {
    log(`graceful close failed: ${e?.message ?? e}`)
  }
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return
    await sleep(300)
  }
  log("graceful close timed out; forcing")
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
  // Windows 读窗口标题；每个平台都轮询 Cookies（有 profile 与探针才启用，
  // Windows 的库在 Default/Network/Cookies，#2674），都没有时退回"用户关掉窗口"。
  const canReadTitle = platform === "win32"
  const canProbeCookies = Boolean(profile) && typeof cookieProbe === "function"
  if (canProbeCookies) {
    log("watching the profile's cookie store for the console session (the window can be left open)")
  }
  let hits = 0
  // 登录入口本身就叫「书生·端砚 Intern InkStone」（#2674：token-plan/home 现在
  // 直接回一个这个标题的 SPA 外壳，要 5 秒以上才跳到统一认证），所以控制台
  // 标题只在窗口先到过登录/认证页之后才算登录完成。
  let sawLogin = false
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return "closed"
    if (signal?.aborted) return "aborted"
    if (canProbeCookies && cookieProbe(profile)) {
      log("the console session is in the profile; closing the window")
      return "console"
    }
    if (!canReadTitle) {
      await sleep(pollMs)
      continue
    }
    // 只看我们自己的窗口；并且给它至少 5 秒。
    const title = Date.now() - started >= settleMs ? titleOf(child.pid) : ""
    if (title && /用户认证|登录/i.test(title)) sawLogin = true
    if (sawLogin && title && /Intern InkStone|端砚/i.test(title) && !/用户认证|登录/i.test(title)) {
      hits += 1
      if (hits >= 2) return "console"
    } else {
      hits = 0
    }
    await sleep(pollMs)
  }
  return "timeout"
}

export async function signInWithBrowser({ browserPath, keepSignIn = true, timeoutMs = 8 * 60_000, waitForLogin, loginWait, signal, log = () => {} } = {}) {
  // before the one-off profile is made, so a missing browser leaves no folder
  const exe = requireBrowser(browserPath)
  // 登录窗口永远从一次性干净 profile 开始：共享续期 profile 里留着上一个账号
  // 的 SSO 会话，登录页会被它直接放行，"新登录"读回来的是旧账号的 token
  // （186 串到 153 的根因）。干净 profile 下加任意新账号都不用先登出。
  // 登录成功后这份新会话的 profile 被认领为续期 profile（installSessionProfile），
  // 续期由此继续服务最后登录的账号；上一个账号的会话随之消失——共享 SSO 的
  // 固有限制，续期串号核对会如实点名。
  const cancelled = () => Boolean(signal?.aborted)
  return await exclusive(async () => {
    const dir = oneOffProfileDir()
    log("opening the sign-in window (a fresh profile, no earlier account's session)")
    const consoleDomain = consoleCookieDomain()
    // 所有平台都取基线：测试可在 Windows 上注入 platform:"linux" 走探针路径。
    const baseline = cookieBaseline(dir, "uaa-token", consoleDomain)
    try {
      // The interactive CAPTCHA requires a window without a debugging connection.
      const login = await openBrowser({
        ...browserOptions({ browser: exe, profile: dir, url: LOGIN_URL, login: true }),
        throwaway: true,
      })
      const { child } = login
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
              // #840/#847/#2674: on every system the profile's cookie store is a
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
        try {
          if (process.platform === "win32" && !login.exited) await closeWindowsLogin(child, log)
        } finally {
          await login.close()
        }
      }
      // 用 profile 里刚写下的会话读 token；遇到残留进程造成的"立刻退出"重试一次。
      let token = ""
      for (let attempt = 1; attempt <= 2 && !token; attempt++) {
        if (cancelled()) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
        log(`reading the session from the profile (attempt ${attempt}/2)`)
        let s
        try {
          s = await openSession({ browserPath: exe, profile: dir })
          log("profile session open; waiting for the uaa-token cookie")
          token = await waitForToken(s, { timeoutMs: 20_000, signal, log })
          if (!token) throw new Error("could not read the console session after the sign-in")
          log("session read; validating the account and creating the key")
        } catch (e) {
          if (cancelled()) throw Object.assign(new Error("the sign-in was cancelled"), { cancelled: true })
          if (attempt === 2) throw e
          token = ""
          log(`headless read failed (${e?.message ?? e}); retrying`)
          await sleep(1200)
        } finally {
          // Chromium must finish flushing cookies before the profile changes location.
          await s?.close()
        }
        // keepSignIn：把刚登录的一次性 profile 认领为续期 profile（旧账号
        // 的会话随删除消失）。失败不挡登录（token 已到手），只损失静默续期。
        if (token && keepSignIn) {
          try {
            await installSessionProfile({ dir, log })
          } catch (e) {
            log(`installing the fresh profile as the renewal profile failed: ${e?.message ?? e}`)
          }
        }
      }
      return token
    } finally {
      // 一次性 profile 用完即删（未被认领时）；认领后目录已搬走，remove 对
      // 不存在的路径是 no-op。里面躺着刚登录账号的会话，不删就是明文凭据面。
      if (existsSync(dir)) await removeProfile(dir)
    }
  })
}

// A renewal in another host can own the destination even after our own Chromium has exited.
export async function installSessionProfile({ dir, log = () => {}, rename = renameSync, env = process.env } = {}) {
  const keep = profileDir(env)
  if (!dir || !existsSync(dir)) return
  const release = await lockProfile(keep)
  try {
    await replaceProfile(dir, keep, rename, log)
  } finally {
    await release()
  }
}

async function replaceProfile(dir, keep, rename, log) {
  // 旧的先挪走（rename 到同父目录的 -old- 名字）；挪不动就放弃，新 profile
  // 留给 finally 删，旧续期原样保留。撞名时（上次换装清残留失败又没退出）
  // 先把上次的残迹删掉再挪。
  const old = `${keep}-old-${process.pid}`
  if (existsSync(old)) await removeProfile(old)
  let movedOld = false
  if (existsSync(keep)) {
    try {
      rename(keep, old)
      movedOld = true
    } catch (e) {
      log(`moving the old renewal profile aside failed: ${e?.message ?? e}`)
      return
    }
  }
  try {
    rename(dir, keep)
  } catch (e) {
    log(`moving the fresh profile into place failed: ${e?.message ?? e}`)
    if (movedOld) {
      try {
        rename(old, keep)
        log("the previous renewal profile was restored in place")
      } catch (e2) {
        log(`restoring the old renewal profile failed: ${e2?.message ?? e2} (it is parked at ${old})`)
      }
    }
    return
  }
  movedOld = false
  log("the fresh sign-in's profile is now the renewal profile (the previous account's session is gone with it)")
  if (existsSync(old)) {
    // 删旧的用 removeProfile（Windows 走 cmd rmdir，处理 Bun/文件锁）；
    // 失败只留一个 -old- 目录，不影响续期。
    const gone = await removeProfile(old)
    if (!gone) log(`removing the replaced renewal profile failed; it is parked at ${old}`)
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
    let session
    try {
      session = await openSession({ browserPath, profile: dir })
    } catch (e) {
      if (e.code === "profile_busy") return { token: "", reason: "busy" }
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

export { removeProfile, LOGIN_URL }
