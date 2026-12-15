import './nonet.mjs'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { existsSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { browserCandidates, requireBrowser, assertBrowserSigninPrerequisites, openMclawBrowser, startBrowserHarvest, harvestYunAuth } from './browser.mjs'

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
  const win = browserCandidates({ platform: 'win32', env: { PROGRAMFILES: 'C:/PF', LOCALAPPDATA: 'C:/LA' } })
  expect(win.some((p) => p.endsWith('msedge.exe'))).toBe(true)
  expect(win.some((p) => p.endsWith('chrome.exe'))).toBe(true)

  const mac = browserCandidates({ platform: 'darwin', env: {} })
  expect(mac.some((p) => p.includes('Google Chrome.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Microsoft Edge.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Chromium.app'))).toBe(true)
  expect(mac.some((p) => p.includes('Brave Browser.app'))).toBe(true)

  const linux = browserCandidates({ platform: 'linux', env: {} })
  expect(linux).toContain('/usr/bin/microsoft-edge')
  expect(linux).toContain('/usr/bin/chromium')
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

test('explicitly selected browser is used, invalid selection fails without falling back', async () => {
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-explicit-'))
  const chosen = join(tmp, 'msedge')
  const other = join(tmp, 'chrome')
  for (const path of [chosen, other]) {
    writeFileSync(path, '#!/bin/sh\n')
    chmodSync(path, 0o755)
  }
  expect(await requireBrowser({ platform: 'linux', env: clean(), candidates: [other], explicit: chosen })).toBe(chosen)
  let caught
  try {
    await requireBrowser({ platform: 'linux', env: clean(), candidates: [other], explicit: '/no/such/edge' })
  } catch (error) {
    caught = error
  }
  expect(caught?.message).toContain('你选择的浏览器不存在或不可执行')
  expect(caught?.code).toBe('browser_missing')
})

test('MCLAW_CHROME_PATH 指向可执行文件 → 优先于候选表', async () => {
  const exe = fakeExecutable()
  // Real paths are resolved with host semantics; the fixture must not inject
  // a foreign platform when the executable path itself came from tmpdir().
  const found = await requireBrowser({ platform: process.platform, env: clean({ MCLAW_CHROME_PATH: exe }), candidates: [] })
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

test('MCLAW_CHROME_PATH accepts the containing folder of an installed browser', async () => {
  const executable = process.platform === 'win32' ? 'chrome.exe' : 'chrome'
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-portable-'))
  const path = join(tmp, executable)
  writeFileSync(path, '', { mode: 0o755 })
  expect(await requireBrowser({ env: clean({ MCLAW_CHROME_PATH: tmp }) })).toBe(path)
})

const chromium = process.env.BROWSER_TEST && process.env.BROWSER_TEST !== '1'
  ? process.env.BROWSER_TEST : browserCandidates().find(path => existsSync(path))
test.skipIf(!chromium)('MClaw reads an HTTP-only cookie after reopening the same Chromium profile', async () => {
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-cookie-'))
  const options = { profilePath: tmp, browser: chromium, args: (process.env.BROWSER_TEST_ARGS ?? '').split(' ').filter(Boolean) }
  const first = await openMclawBrowser(options)
  try {
    await first.browser.send('Storage.setCookies', { cookies: [
      { name: 'authorization', value: 'test-only', domain: 'yun.139.com', path: '/', httpOnly: true, secure: true, expires: Date.now() / 1000 + 300 },
    ] })
  } finally {
    expect((await first.browser.close()).forced).toBe(false)
  }
  const second = await openMclawBrowser(options)
  try {
    expect((await harvestYunAuth(second.browser))?.value).toBe('test-only')
  } finally {
    expect((await second.browser.close()).forced).toBe(false)
  }
}, 60000)

async function openSignedIn({ browser, profilePath }) {
  const opened = await openMclawBrowser({ browser, profilePath, headless: true, args: (process.env.BROWSER_TEST_ARGS ?? '').split(' ').filter(Boolean) })
  await opened.browser.send('Storage.setCookies', { cookies: [
    { name: 'authorization', value: 'local-only', domain: 'yun.139.com', path: '/', httpOnly: true, secure: true },
  ] })
  return opened
}

test.skipIf(!chromium)('cancelling an unclaimed sign-in removes its profile even after the cookie arrived', async () => {
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-abandon-'))
  const previous = process.env.MCLAW_BROWSER_PROFILE
  process.env.MCLAW_BROWSER_PROFILE = tmp
  try {
    for (const outcome of ['cancelled', 'accepted', 'supplied']) {
      const session = startBrowserHarvest({
        browser: chromium,
        profilePath: outcome === 'supplied' ? join(tmp, 'existing') : undefined,
        open: openSignedIn,
      })
      const result = await session.promise
      expect(result.cookie.value).toBe('local-only')
      expect(existsSync(result.profilePath)).toBe(true)
      if (outcome === 'accepted') await result.close()
      await session.abort()
      expect(existsSync(result.profilePath)).toBe(outcome !== 'cancelled')
    }
  } finally {
    if (previous === undefined) delete process.env.MCLAW_BROWSER_PROFILE
    else process.env.MCLAW_BROWSER_PROFILE = previous
  }
}, 60000)

for (const cancel of [false, true]) test.skipIf(!chromium)(`a ${cancel ? 'cancelled' : 'failed'} key request leaves no login profile when the callback returns`, async () => {
  tmp = mkdtempSync(join(tmpdir(), 'mclaw-key-'))
  const previous = process.env.MCLAW_BROWSER_PROFILE
  const host = _internal.HOSTS.openclaw
  const controller = new AbortController()
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    if (cancel) controller.abort()
    return new Response(null, { status: 503 })
  } })
  try {
    process.env.MCLAW_BROWSER_PROFILE = tmp
    _internal.HOSTS.openclaw = server.url.origin
    let harvest
    const plugin = await MclawAuthPlugin({}, { browserModule: {
      startBrowserHarvest: options => harvest = startBrowserHarvest({ ...options, browser: chromium, open: openSignedIn }),
    } })
    const flow = await plugin.auth.methods[0].authorize()
    const { profilePath } = await harvest.promise
    expect(existsSync(profilePath)).toBe(true)
    const result = await flow.callback(undefined, { signal: controller.signal })
    expect(result.type).toBe('failed')
    expect(controller.signal.aborted).toBe(cancel)
    expect(existsSync(profilePath)).toBe(false)
  } finally {
    _internal.HOSTS.openclaw = host
    server.stop(true)
    if (previous === undefined) delete process.env.MCLAW_BROWSER_PROFILE
    else process.env.MCLAW_BROWSER_PROFILE = previous
  }
}, 60000)
