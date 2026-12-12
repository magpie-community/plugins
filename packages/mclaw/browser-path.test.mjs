// 浏览器定位与登录前提：候选表、MCLAW_CHROME_PATH 校验、无图形界面拒绝。
// 全部注入 platform/env/candidates，不依赖测试机是否装了 Chrome。
import './nonet.mjs'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { browserCandidates, browserRefreshHarvest, edgeCompatArgs, openMclawBrowser, requireBrowser, assertBrowserSigninPrerequisites } from './browser.mjs'

const clean = (env = {}) => ({
  MCLAW_CHROME_PATH: undefined,
  DISPLAY: undefined,
  WAYLAND_DISPLAY: undefined,
  ...env,
})

let tmp
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = undefined
})

function fakeExecutable(name = 'chrome') {
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-browser-test-'))
  const path = join(tmp, name)
  writeFileSync(path, '#!/bin/sh\n')
  chmodSync(path, 0o755)
  return path
}

test('候选表覆盖三平台，且认 Edge / Chromium / Brave', () => {
  const win = browserCandidates({ platform: 'win32', env: { PROGRAMFILES: 'C:/PF', 'PROGRAMFILES(X86)': 'C:/PF86', LOCALAPPDATA: 'C:/LA' } })
  expect(win.some((p) => p.endsWith('msedge.exe'))).toBe(true)
  expect(win.some((p) => p.endsWith('chrome.exe'))).toBe(true)
  // Brave 在 Windows 上装在 BraveSoftware 目录（系统级或用户级）。
  expect(win.filter((p) => p.includes('BraveSoftware') && p.endsWith('brave.exe')).length).toBe(3)

  const mac = browserCandidates({ platform: 'darwin', env: {} })
  expect(mac.some((p) => p.includes('Google Chrome.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Microsoft Edge.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Chromium.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Brave Browser.app'))).toBe(true)

  const linux = browserCandidates({ platform: 'linux', env: {} })
  expect(linux).toContain('/usr/bin/microsoft-edge')
  expect(linux).toContain('/usr/bin/chromium')
  // apt 的 brave-browser 是 /usr/bin/brave-browser，snap 是 /snap/bin/brave。
  expect(linux).toContain('/usr/bin/brave-browser')
  expect(linux).toContain('/snap/bin/brave')
})

test('Edge gets --edge-skip-compat-layer-relaunch; other browsers do not', () => {
  // Edge on Windows relaunches through its compat layer and the new process
  // loses the CDP fds the launcher handed it; the switch stops that relaunch.
  expect(edgeCompatArgs('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'))
    .toEqual(['--edge-skip-compat-layer-relaunch'])
  expect(edgeCompatArgs('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'))
    .toEqual(['--edge-skip-compat-layer-relaunch'])
  expect(edgeCompatArgs('/usr/bin/microsoft-edge')).toEqual(['--edge-skip-compat-layer-relaunch'])
  expect(edgeCompatArgs('/usr/bin/google-chrome')).toEqual([])
  expect(edgeCompatArgs('/usr/bin/chromium')).toEqual([])
  expect(edgeCompatArgs('')).toEqual([])
})

test('候选为空 → 报错且只此一份文案，不宣称窗口已弹出', async () => {
  let caught
  try {
    await requireBrowser({ platform: 'linux', env: clean(), candidates: [] })
  } catch (error) {
    caught = error
  }
  expect(caught?.message).toContain('找不到可用的 Chrome / Edge / Chromium')
  expect(caught?.message).toContain('图形界面')
  expect(caught?.message).toContain('MCLAW_CHROME_PATH')
})

test('候选里有一个真实可执行文件 → 返回它', async () => {
  const exe = fakeExecutable()
  const found = await requireBrowser({ platform: 'linux', env: clean(), candidates: ['/definitely/not/here', exe] })
  expect(found).toBe(exe)
})

test('MCLAW_CHROME_PATH 写错 → 专属报错，不混成「找不到 Chrome」', async () => {
  let caught
  try {
    await requireBrowser({ platform: 'linux', env: clean({ MCLAW_CHROME_PATH: '/no/such/chrome' }), candidates: [] })
  } catch (error) {
    caught = error
  }
  expect(caught?.message).toContain('MCLAW_CHROME_PATH 指向的浏览器不存在或不可执行')
  expect(caught?.message).toContain('/no/such/chrome')
  expect(caught?.message).not.toContain('找不到可用的 Chrome')
})

test('MCLAW_CHROME_PATH 指向可执行文件 → 优先于候选表', async () => {
  const exe = fakeExecutable()
  const found = await requireBrowser({ platform: 'linux', env: clean({ MCLAW_CHROME_PATH: exe }), candidates: [] })
  expect(found).toBe(exe)
})

test('Linux 无 DISPLAY / WAYLAND_DISPLAY → 明确拒绝，即使浏览器存在', async () => {
  const exe = fakeExecutable()
  let caught
  try {
    await assertBrowserSigninPrerequisites({ platform: 'linux', env: clean(), candidates: [exe] })
  } catch (error) {
    caught = error
  }
  expect(caught?.message).toContain('没有图形界面')
  expect(caught?.message).toContain('DISPLAY')
})

test('Linux 有 DISPLAY 且浏览器存在 → 预检通过', async () => {
  const exe = fakeExecutable()
  await expect(assertBrowserSigninPrerequisites({
    platform: 'linux', env: clean({ DISPLAY: ':0' }), candidates: [exe],
  })).resolves.toBe(exe)
})

test('macOS 无 DISPLAY 也放行（不走 Linux 的 GUI 判定）', async () => {
  const exe = fakeExecutable()
  await expect(assertBrowserSigninPrerequisites({
    platform: 'darwin', env: clean(), candidates: [exe],
  })).resolves.toBe(exe)
})

test('explicit 选了一个存在的路径 → 直接返回它（优先于候选表）', async () => {
  const exe = fakeExecutable()
  const found = await requireBrowser({ platform: 'linux', env: clean(), candidates: [], explicit: exe })
  expect(found).toBe(exe)
})

test('explicit 选了一个不存在的路径 → 报专属错误，不混成「找不到 Chrome」', async () => {
  let caught
  try {
    await requireBrowser({ platform: 'linux', env: clean(), candidates: [fakeExecutable()], explicit: '/no/such/edge' })
  } catch (error) {
    caught = error
  }
  expect(caught?.message).toContain('你选择的浏览器不存在或不可执行')
  // resolve() normalizes the path per platform, so only the message's own
  // identity is asserted here, not the raw string.
  expect(caught?.message).toContain('请换一个')
  expect(caught?.message).not.toContain('找不到可用的 Chrome')
})

test('openMclawBrowser 启动的是选中的浏览器，不是默认浏览器', async () => {
  const exe = fakeExecutable('msedge')
  const launched = []
  const opened = await openMclawBrowser({
    profilePath: join(tmp, 'profile'),
    browser: exe,
    launchProcess: async (executable) => {
      launched.push(executable)
      return { browser: { close: async () => {} }, page: {} }
    },
  })
  try {
    expect(launched).toEqual([exe])
  } finally {
    await opened.release()
  }
})

test('browserRefreshHarvest 复开 profile 用的是账号存下的浏览器', async () => {
  const opened = []
  const browser = {
    connection: {
      closed: false,
      send: async () => ({ cookies: [{ name: 'authorization', value: 'Basic ticket', domain: 'yun.139.com', expires: 0 }] }),
    },
    close: async () => {},
  }
  const out = await browserRefreshHarvest({
    profilePath: '/tmp/account-profile',
    browser: '/opt/edge/msedge',
    settleMs: 0,
    open: async (options) => {
      opened.push(options.browser)
      return { browser, page: {}, profilePath: options.profilePath, release: async () => {} }
    },
  })
  expect(opened).toEqual(['/opt/edge/msedge'])
  expect(out.cookie.value).toBe('Basic ticket')
})
