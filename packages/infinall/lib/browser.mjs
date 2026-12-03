import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

export const INFINALL_LOGIN = 'https://app.infinall.ai/?login=true'

const SESSION_COOKIE = 'infinall_session'
const SESSION_NAMES = [SESSION_COOKIE, 'infinall_auth_flag', 'auth_status']

export function findBrowser(platform = process.platform, env = process.env) {
  if (env.INFINALL_BROWSER && existsSync(env.INFINALL_BROWSER)) return env.INFINALL_BROWSER
  const home = env.HOME || homedir()
  const candidates = platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      ]
    : platform === 'win32'
      ? [
          join(env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
          join(env['PROGRAMFILES(X86)'] || '', 'Google/Chrome/Application/chrome.exe'),
          join(env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
          join(env.PROGRAMFILES || '', 'Microsoft/Edge/Application/msedge.exe'),
          join(env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge']
  return candidates.find((p) => p && existsSync(p)) ?? ''
}

export function browserArgs(profile, port, url) {
  return [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-background-mode',
    '--window-size=1180,860',
    '--new-window',
    url,
  ]
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function cdp(port, method, params = {}, timeout = 3000) {
  const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
  const url = version?.webSocketDebuggerUrl
  if (!url) throw new Error('浏览器 DevTools 接口不可用')
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const timer = setTimeout(() => {
      try { ws.close() } catch {}
      reject(new Error('浏览器 DevTools 连接超时'))
    }, timeout)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }))
    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error('浏览器 DevTools 连接失败'))
    }
    ws.onmessage = (event) => {
      let message
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (message.id !== 1) return
      clearTimeout(timer)
      try { ws.close() } catch {}
      if (message.error) reject(new Error(message.error.message || `${method} failed`))
      else resolve(message.result)
    }
  })
}

function waitExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function openBrowser(profile, url, { browser = findBrowser() } = {}) {
  if (!browser) throw new Error('没有找到 Chrome、Edge、Chromium 或 Brave。请安装 Chrome，或设置 INFINALL_BROWSER 指向浏览器。')
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  try { chmodSync(profile, 0o700) } catch {}
  const port = await freePort()
  const child = spawn(browser, browserArgs(profile, port, url), { stdio: 'ignore', detached: false })
  let exited = false
  child.once('error', () => { exited = true })
  child.once('exit', () => { exited = true })
  return {
    browser,
    child,
    port,
    get exited() {
      return exited
    },
    async cookies() {
      const result = await cdp(port, 'Storage.getCookies')
      return Array.isArray(result?.cookies) ? result.cookies : []
    },
    async close() {
      if (!exited) {
        try { child.kill('SIGTERM') } catch {}
        await waitExit(child, 2000)
      }
      if (!exited) {
        try { child.kill('SIGKILL') } catch {}
        await waitExit(child, 1000)
      }
    },
  }
}

export function infinallCookieHeader(cookies) {
  const wanted = new Map()
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    const name = String(cookie?.name ?? '')
    const value = String(cookie?.value ?? '')
    const domain = String(cookie?.domain ?? '').replace(/^\./, '').toLowerCase()
    if (!value || !SESSION_NAMES.includes(name)) continue
    if (domain !== 'infinall.ai' && !domain.endsWith('.infinall.ai')) continue
    const rank = domain === 'app.infinall.ai' ? 3 : domain === 'infinall.ai' ? 2 : 1
    const old = wanted.get(name)
    if (!old || rank >= old.rank) wanted.set(name, { value, rank })
  }
  if (!wanted.get(SESSION_COOKIE)?.value) return ''
  return SESSION_NAMES.map((name) => wanted.get(name)?.value ? `${name}=${wanted.get(name).value}` : '').filter(Boolean).join('; ')
}

export async function browserSignIn({ profile, startUrl = INFINALL_LOGIN, timeout = 8 * 60_000, poll = 1200, settle = 1800, opener = openBrowser, cleanupProfile } = {}) {
  const temporaryProfile = !profile
  profile ??= mkdtempSync(join(tmpdir(), 'magpie-infinall-signin-'))
  cleanupProfile ??= temporaryProfile
  const opened = await opener(profile, startUrl)
  let aborted = false
  const abort = async () => {
    if (aborted) return
    aborted = true
    await opened.close().catch(() => {})
    if (cleanupProfile) rmSync(profile, { recursive: true, force: true })
  }
  const promise = (async () => {
    const deadline = Date.now() + timeout
    try {
      while (Date.now() < deadline) {
        if (aborted) throw new Error('登录已取消')
        if (opened.exited) throw new Error('浏览器窗口被关闭，登录中断')
        const cookies = await opened.cookies().catch(() => [])
        const header = infinallCookieHeader(cookies)
        if (header) {
          await sleep(settle)
          const finalHeader = infinallCookieHeader(await opened.cookies().catch(() => cookies)) || header
          return { cookie: finalHeader }
        }
        await sleep(poll)
      }
      throw new Error(`登录超时：${Math.round(timeout / 60000)} 分钟内没有检测到 Infinall 登录`)
    } finally {
      await opened.close().catch(() => {})
      if (cleanupProfile) rmSync(profile, { recursive: true, force: true })
    }
  })()
  return { promise, abort }
}

export const _internal = { SESSION_COOKIE, SESSION_NAMES, cdp, freePort, sleep }
