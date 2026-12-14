import { accessSync, constants, statSync } from 'node:fs'
import { access, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { browserCandidatePaths, browserCandidates as installed, openBrowser } from './browser-runtime.mjs'
export { installed as installedBrowserCandidates }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const timeoutError = (message) => Object.assign(new Error(message), { name: 'TimeoutError' })

/** 用户配置根（XDG_CONFIG_HOME 优先，Windows 用 %APPDATA%，其余 ~/.config）。 */
const configRoot = () => process.env.XDG_CONFIG_HOME
  || (process.platform === 'win32' && process.env.APPDATA ? process.env.APPDATA : join(homedir(), '.config'))
/** 用户缓存根（Windows 用 %LOCALAPPDATA%，其余 ~/.cache）。 */
const cacheRoot = () => process.env.XDG_CACHE_HOME
  || (process.platform === 'win32' && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : join(homedir(), '.cache'))

/** 登录态 profile 目录的根（可用 MCLAW_BROWSER_PROFILE 覆盖）。每个账号/每次
 *  登录用根下的一个独立子目录，互不串票；老版本的共享目录 defaultProfile()
 *  只作为老账号（metadata 里没存 profile）续期的兜底。 */
export const profilesRoot = () => process.env.MCLAW_BROWSER_PROFILE
  ? resolve(process.env.MCLAW_BROWSER_PROFILE.startsWith('~') ? join(homedir(), process.env.MCLAW_BROWSER_PROFILE.slice(2)) : process.env.MCLAW_BROWSER_PROFILE)
  : join(configRoot(), 'magpie', 'mclaw-browser-profiles')

/** 老版本的共享 profile 目录（0.5.0 之前所有账号共用这一个）。 */
export const defaultProfile = () => process.env.MCLAW_BROWSER_PROFILE
  ? resolve(process.env.MCLAW_BROWSER_PROFILE.startsWith('~') ? join(homedir(), process.env.MCLAW_BROWSER_PROFILE.slice(2)) : process.env.MCLAW_BROWSER_PROFILE)
  : join(configRoot(), 'magpie', 'mclaw-browser-profile')

/** 一次新登录的专属 profile 目录：随机子目录，绝不复用旧登录态——
 *  换账号登录、票被服务端吊销后重登，都不会捡到上一次的 Cookie。 */
export const freshSigninProfile = () => join(profilesRoot(), `signin-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`)

export { browserCandidatePaths as browserCandidates }

const noBrowserMessage = '找不到可用的 Chrome / Edge / Chromium / Brave。MClaw 的浏览器登录需要本机安装 Chromium 内核浏览器，且 magpie 运行在有图形界面的本地会话里（远程 / SSH / 容器 / 无头环境不支持弹窗）。请安装 Google Chrome、Microsoft Edge 或 Brave，或设置 MCLAW_CHROME_PATH=/path/to/browser 指向可执行文件。'

/** 同步可执行判定：选择列表与 validateBrowserExecutable 共用同一规则。
 *  POSIX 要求 X_OK；Windows 只有 F_OK 的语义。 */
export function isExecutableFile(path, platform = process.platform) {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 显式路径的可用性与requireBrowser共用一份校验。 */
export async function validateBrowserExecutable(path, platform = process.platform) {
  try {
    if (!isExecutableFile(path, platform)) throw new Error('not an executable file')
    return path
  } catch {
    throw Object.assign(new Error(`浏览器不可用：${path}。请重新登录并在选择框里选一个本机可用的浏览器。`), { code: 'browser_missing' })
  }
}

export async function requireBrowser({ platform = process.platform, env = process.env, candidates, explicit } = {}) {
  // An explicitly selected browser is authoritative: never replace it with
  // another installed browser when the chosen path is invalid (#1432).
  if (typeof explicit === 'string' && explicit.trim()) {
    const path = resolve(explicit.trim().startsWith('~') ? join(homedir(), explicit.trim().slice(2)) : explicit.trim())
    try {
      await validateBrowserExecutable(path, platform)
      return path
    } catch (error) {
      throw Object.assign(new Error(`你选择的浏览器不存在或不可执行：${path}。请换一个，或设置 MCLAW_CHROME_PATH 指向 Chrome / Edge / Chromium / Brave 的可执行文件。`), { code: 'browser_missing' })
    }
  }
  const override = env.MCLAW_CHROME_PATH
  const paths = !override && candidates ? candidates : installed({ explicit: override, platform, env })
  for (const path of paths) {
    try {
      await access(path, platform === 'win32' ? constants.F_OK : constants.X_OK)
      return path
    } catch {}
  }
  const message = override
    ? `MCLAW_CHROME_PATH 指向的浏览器不存在或不可执行：${override}。请指定浏览器可执行文件或所在目录。`
    : noBrowserMessage
  throw Object.assign(new Error(message), { code: 'browser_missing' })
}

/** 兼容入口：openMclawBrowser（登录与 headless 续期）用它拿真实环境的浏览器。
 *  explicit = select prompt 选出的可执行文件路径；不传则照旧自动探测。
 *  env 是测试缝：让解析读取注入的环境（默认仍是 process.env）。 */
export const chromeExecutable = (explicit, env = process.env) => requireBrowser({ explicit, env })

/** 登录（有头窗口）的前提检查：Linux 无图形界面先明确拒绝，再查浏览器。
 *  只在 authorize 里调用——续期是 headless，没有界面也能跑，不该被这条挡住。
 *  candidates 透传给 requireBrowser，方便测试注入。 */
export async function assertBrowserSigninPrerequisites({ platform = process.platform, env = process.env, candidates, explicit } = {}) {
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    throw new Error('当前 Linux 会话没有图形界面（未设置 DISPLAY / WAYLAND_DISPLAY），MClaw 的浏览器登录无法弹出窗口；请在有图形界面的本地会话里运行 magpie。')
  }
  return requireBrowser({ platform, env, candidates, explicit })
}

export async function openMclawBrowser({ headless = true, startUrl = 'about:blank', profilePath = defaultProfile(), browser: executable, args = [], open = openBrowser, env = process.env } = {}) {
  const browser = await open({
    browser: executable || await chromeExecutable(undefined, env), profile: profilePath, transport: 'pipe', headless, url: startUrl,
    lockRoot: join(cacheRoot(), 'magpie', 'mclaw', 'profiles'), lockTimeout: 180_000,
    args: [
      '--disable-background-networking',
      '--disable-component-update', '--disable-client-side-phishing-detection',
      '--disable-domain-reliability',
      '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider',
      '--metrics-recording-only', '--no-service-autorun',
      // Unattended renewal cannot answer keychain prompts.
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : process.platform === 'linux' ? ['--password-store=basic'] : []),
      '--window-size=1280,900',
      ...(headless ? ['--disable-gpu'] : []),
      '--crash-dumps-dir=' + tmpdir(),
      ...args,
    ],
  })
  return { browser, profilePath }
}

/** 读移动云登录 Cookie（含 httpOnly；CDP 直读浏览器 Cookie 库）。
 *  返回 { name, value, expiresMs }（expiresMs 为 0 表示会话 Cookie）。 */
export async function harvestYunAuth(browser) {
  const { cookies = [] } = await browser.send('Storage.getCookies').catch(() => ({}))
  const hits = cookies.filter((c) => c?.name === 'authorization' && /(^|\.)yun\.139\.com$/i.test(String(c?.domain ?? '')))
  const pick = hits.find((c) => c?.value) ?? hits[0]
  if (!pick?.value) return undefined
  return {
    name: pick.name,
    value: pick.value,
    expiresMs: Number.isFinite(pick.expires) && pick.expires > 0 ? pick.expires * 1000 : 0,
  }
}

export function startBrowserHarvest({ deadlineMs = 600_000, profilePath = freshSigninProfile(), browser: executable, open = openMclawBrowser } = {}) {
  const session = { promise: undefined, abort: async () => {} }
  session.promise = (async () => {
    let aborted = false
    let opened
    session.abort = async () => {
      if (aborted) return
      aborted = true
      await opened?.close()
    }
    try {
      const { browser, profilePath: used } = await open({
        headless: false, startUrl: 'https://yun.139.com/', profilePath, browser: executable,
      })
      opened = browser
      if (aborted) throw new Error('登录已取消')
      const deadline = Date.now() + deadlineMs
      for (;;) {
        if (aborted) throw new Error('登录已取消')
        if (browser.exited) throw new Error('浏览器被关闭，登录中断')
        const cookie = await harvestYunAuth(browser).catch(() => undefined)
        if (cookie?.value) {
          return { cookie, profilePath: used, close: browser.close }
        }
        if (Date.now() >= deadline) throw timeoutError(`登录超时（${Math.round(deadlineMs / 60000)} 分钟内没有检测到移动云登录）`)
        await sleep(1500)
      }
    } catch (error) {
      await opened?.close()
      if (error.code !== 'profile_busy') await rm(profilePath, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  })()
  return session
}

/** 续期：headless 复开账号自己的 profile（metadata.profile）首页，等网页应用
 *  刷新会话后收割 Cookie。页面加载后多等 settleMs，给 tokenRefresh 留时间。 */
export async function browserRefreshHarvest({ profilePath, browser: executable, settleMs = 12_000, timeoutMs = 60_000, open = openMclawBrowser } = {}) {
  const { browser, profilePath: used } = await open({
    headless: true, startUrl: 'https://yun.139.com/', profilePath, browser: executable,
  })
  try {
    const deadline = Date.now() + timeoutMs
    let cookie = await harvestYunAuth(browser).catch(() => undefined)
    if (!cookie) {
      const { targetInfos } = await browser.send('Target.getTargets')
      const page = targetInfos.find(target => target.type === 'page')
      if (page) {
        const { sessionId } = await browser.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })
        await browser.send('Page.navigate', { url: 'https://yun.139.com/' }, sessionId).catch(() => {})
      }
    }
    // 等 settle 窗口（页面应用启动 + 可能的 tokenRefresh），Cookie 有变化就用新的。
    const first = cookie?.value
    const settleDeadline = Math.min(Date.now() + settleMs, deadline)
    while (Date.now() < settleDeadline) {
      await sleep(2000)
      const next = await harvestYunAuth(browser).catch(() => undefined)
      if (next?.value && next.value !== first) { cookie = next; break }
      cookie = next ?? cookie
      if (browser.exited) break
    }
    if (!cookie?.value) throw new Error('profile 里没有移动云登录态（请先完成浏览器登录）')
    return { cookie, profilePath: used }
  } finally {
    await browser.close().catch(() => {})
  }
}
