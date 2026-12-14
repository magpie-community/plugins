import { rm } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { browserCandidates, openBrowser as launch } from "./browser-runtime.mjs"

const timeoutError = (message) => Object.assign(new Error(message), { name: "TimeoutError" })
// 超时提示按量级选单位：不足 1 分钟说「45 秒」，别渲染成「0 分钟」。
const durationLabel = (ms) => (ms >= 60_000
  ? `${Math.round(ms / 60_000)} 分钟`
  : `${Math.max(1, Math.round(ms / 1000))} 秒`)

const configRoot = () => process.env.XDG_CONFIG_HOME
  || (process.platform === "win32" && process.env.APPDATA ? process.env.APPDATA : join(homedir(), ".config"))
const cacheRoot = (env) => env.XDG_CACHE_HOME
  || (process.platform === "win32" && env.LOCALAPPDATA ? env.LOCALAPPDATA : join(homedir(), ".cache"))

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

export function browserExecutable({ env = process.env, platform, defaultBrowser, exists } = {}) {
  const [browser] = browserCandidates({ explicit: env.ASTUDIO_CHROME_PATH, env, platform, defaultBrowser, exists })
  if (!browser) throw new Error("找不到 Chrome/Edge；请安装其中一个，或用 ASTUDIO_CHROME_PATH 指到可执行文件")
  return browser
}

export function openBrowser({ headless = false, startUrl = "about:blank", profilePath = freshSigninProfile(), env = process.env, executable, args = [] } = {}) {
  return launch({
    browser: executable ?? browserExecutable({ env }),
    profile: profilePath,
    transport: "pipe",
    headless,
    url: startUrl,
    env,
    lockRoot: join(cacheRoot(env), "magpie", "astudio", "profiles"),
    lockTimeout: 180_000,
    args: [
      "--disable-background-networking", "--disable-component-update", "--disable-client-side-phishing-detection",
      "--disable-domain-reliability",
      "--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider",
      "--metrics-recording-only", "--no-service-autorun",
      // Temporary login profiles must not access the user's system keychain.
      ...(process.platform === "darwin" ? ["--use-mock-keychain"] : process.platform === "linux" ? ["--password-store=basic"] : []),
      "--window-size=1280,900",
      ...(headless ? ["--disable-gpu"] : []),
      "--crash-dumps-dir=" + tmpdir(),
      ...args,
    ],
  })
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

export async function harvestAstronSession(browser) {
  const cookies = await browser.cookies().catch(() => [])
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

export function startBrowserHarvest({ deadlineMs = 600_000, startUrl, executable, profilePath = freshSigninProfile(), open = openBrowser, removeProfileImpl = removeProfile } = {}) {
  let aborted = false
  let browser
  let cleaning
  const cleanup = () => cleaning ??= (async () => {
    await browser?.close().catch(() => {})
    await removeProfileImpl(profilePath)
  })()
  const promise = (async () => {
    try {
      browser = await open({ executable, startUrl, profilePath })
      const deadline = Date.now() + deadlineMs
      while (!aborted) {
        if (browser.exited) throw new Error("浏览器被关闭，登录中断")
        const found = await harvestAstronSession(browser)
        if (aborted) break
        if (found) return { ...found, profilePath, close: browser.close }
        if (Date.now() >= deadline) throw timeoutError(`登录超时（${durationLabel(deadlineMs)}内没有检测到 AStudio 登录）`)
        await sleep(1500)
      }
      throw new Error("登录已取消")
    } catch (error) {
      if (error.code !== "profile_busy") await cleanup()
      throw error
    }
  })()
  return {
    promise,
    async abort() {
      if (aborted) return
      aborted = true
      // The host can cancel after the cookies arrive without ever invoking the callback.
      if (browser) await cleanup()
      else await promise.catch(() => {})
    },
  }
}
