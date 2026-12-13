import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { browserArgs, browserCandidates, connectCDP, lockProfile, openBrowser, openIsolatedTab, windowsBrowserPath } from './browser.mjs'

const browser = process.env.BROWSER_TEST && process.env.BROWSER_TEST !== '1'
  ? process.env.BROWSER_TEST : browserCandidates()[0]
const extraArgs = (process.env.BROWSER_TEST_ARGS ?? '').split(' ').filter(Boolean)
// Throwaway profiles on macOS have no access to the login keychain.
if (process.platform === 'darwin') extraArgs.push('--use-mock-keychain')
const chromium = { skip: !browser, timeout: 60000 }
const profileDir = () => mkdtempSync(join(tmpdir(), 'browser-runtime-'))

test('a Windows default-browser command is read only when it is Chromium', () => {
  assert.equal(windowsBrowserPath('"D:\\普通软件\\Chrome++_beta\\Chrome\\chrome.exe" --single-argument %1'), 'D:\\普通软件\\Chrome++_beta\\Chrome\\chrome.exe')
  assert.equal(windowsBrowserPath('"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" %1'), 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe')
  assert.equal(windowsBrowserPath('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" "%1"'), undefined)
  assert.equal(windowsBrowserPath(''), undefined)
  assert.equal(windowsBrowserPath('chrome.exe --single-argument %1'), undefined)
  assert.equal(windowsBrowserPath('..\\x\\chrome.exe %1'), undefined)
})

test('an explicit Chrome++ folder is found and keeps the process it started', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), '浏览器 Chrome++ '))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const executable = join(folder, process.platform === 'win32' ? 'chrome.exe' : 'chrome')
  writeFileSync(executable, '', { mode: 0o755 })
  assert.deepEqual(browserCandidates({ explicit: folder, platform: process.platform }), [executable])
  const launch = { browser: executable, profile: folder }
  assert.ok(!browserArgs({ ...launch, transport: 'none' }).includes('--portable'))
  writeFileSync(join(folder, 'chrome++.ini'), '')
  for (const transport of ['pipe', 'port', 'none']) {
    const args = browserArgs({ ...launch, transport })
    assert.equal(args[0], '--portable', transport)
    assert.equal(args.includes('--remote-debugging-pipe'), transport === 'pipe')
    assert.equal(args.includes('--remote-debugging-port=0'), transport === 'port')
  }
})

test('one profile runs one operation at a time, and can be reclaimed after exit', async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const first = await lockProfile(profile)
  await assert.rejects(lockProfile(profile, { timeout: 300 }), { code: 'profile_busy' })
  await first()
  const source = new URL('./browser.mjs', import.meta.url).href
  execFileSync(process.execPath, ['--eval', `import(${JSON.stringify(source)}).then(m => m.lockProfile(${JSON.stringify(profile)}))`])
  const second = await lockProfile(profile, { timeout: 300 })
  await second()
})

test('MClaw 0.5.8 locks protect live owners and no longer block renewal after a crash', async t => {
  const root = profileDir()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = realpathSync(root)
  const dir = join(root, createHash('sha256').update(profile).digest('hex').slice(0, 16))
  mkdirSync(dir)
  const file = join(dir, 'pid')
  for (const owner of [String(process.pid), '', 'invalid']) {
    writeFileSync(file, owner)
    await assert.rejects(lockProfile(profile, { root }), { code: 'profile_busy' })
    assert.equal(readFileSync(file, 'utf8'), owner)
  }
  const dead = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
  writeFileSync(file, dead)
  const release = await lockProfile(profile, { root, timeout: 200 })
  await assert.rejects(lockProfile(profile, { root }), { code: 'profile_busy' })
  await release()
})

test('a browser that cannot start fails at once instead of waiting for a page', async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const started = Date.now()
  await assert.rejects(openBrowser({ browser: join(profile, 'no-such-chrome'), profile, transport: 'pipe', headless: true }), { code: 'browser_launch_failed' })
  assert.ok(Date.now() - started < 5000)
})

test('plain windows reserve the profile without starting CDP', chromium, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const config = { browser, profile, headless: true, transport: 'none', args: extraArgs }
  const window = await openBrowser(config)
  try {
    assert.equal(window.send, undefined)
    await assert.rejects(openBrowser({ ...config, lockTimeout: 0 }), { code: 'profile_busy' })
  } finally {
    await window.close()
  }
  const next = await openBrowser(config)
  await next.close()
})

for (const transport of ['pipe', 'port']) test(`a Chromium page replies over ${transport} and times out on an unresolved promise`, chromium, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const handle = await openBrowser({ browser, profile, transport, headless: true, args: extraArgs })
  try {
    const { targetId } = await handle.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await handle.send('Target.attachToTarget', { targetId, flatten: true })
    const { result } = await handle.send('Runtime.evaluate', { expression: '6*7' }, sessionId)
    assert.equal(result.value, 42)
    await assert.rejects(handle.send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true }, sessionId, 100), { code: 'cdp_timeout' })
    assert.equal((await handle.send('Browser.getVersion')).product.includes('Chrome'), true)
  } finally {
    assert.equal((await handle.close()).forced, false)
  }
  assert.equal(handle.exited, true)
})

test('disconnecting a client does not create or close any tabs on the external browser', chromium, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const kernel = await openBrowser({ browser, profile, transport: 'port', headless: true, args: extraArgs })
  try {
    const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/)
    const pages = async (c) => (await c.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').map(t => t.targetId).sort()
    const { targetId } = await kernel.send('Target.createTarget', { url: 'about:blank' })
    const before = await pages(kernel)
    assert.ok(before.includes(targetId))
    for (const endpoint of [`http://127.0.0.1:${port}`, `ws://127.0.0.1:${port}${path}`]) {
      const client = await connectCDP(endpoint)
      try { assert.deepEqual(await pages(client), before) } finally { await client.close() }
      assert.ok(client.exited)
      assert.deepEqual(await pages(kernel), before)
    }
  } finally {
    assert.equal((await kernel.close()).forced, false)
  }
})

test('automation uses only the selected tab and can resume its isolated session', chromium, async t => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/done') res.setHeader('Set-Cookie', 'session=confirmed; HttpOnly; Path=/')
    res.end('<a href="/done">Continue</a>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/`
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const kernel = await openBrowser({ browser, profile, transport: 'port', headless: true, args: extraArgs })
  try {
    const a = await openIsolatedTab(kernel, { url, createContext: true })
    const b = await openIsolatedTab(kernel, { url, createContext: true })
    assert.notEqual(a.browserContextId, b.browserContextId)
    const end = Date.now() + 10000
    while (Date.now() < end) {
      const { result } = await a.send('Runtime.evaluate', { expression: '!!document.querySelector("a")' })
      if (result.value) break
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    await a.send('Runtime.evaluate', { expression: 'document.querySelector("a").click()' })
    while (Date.now() < end && (await a.pages())[0] !== url + 'done') await new Promise(resolve => setTimeout(resolve, 30))
    assert.deepEqual(await a.pages(), [url + 'done'])
    assert.deepEqual(await b.pages(), [url])
    assert.deepEqual(await b.cookies(), [])
    await a.close({ keepContext: true })
    await a.close()
    assert.equal(a.exited, true)
    const resumed = await openIsolatedTab(kernel, { url, browserContextId: a.browserContextId })
    assert.equal((await resumed.cookies()).find(cookie => cookie.name === 'session')?.value, 'confirmed')
    await resumed.close()
    await kernel.send('Target.closeTarget', { targetId: b.targetId })
    while (Date.now() < end && (await b.pages()).length) await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(b.exited, true)
    await b.close()
    assert.equal(await openIsolatedTab(kernel, { url, browserContextId: b.browserContextId }), null)
    assert.equal(await openIsolatedTab(kernel, { url }), null)
    assert.deepEqual((await kernel.send('Target.getBrowserContexts')).browserContextIds, [a.browserContextId])
  } finally { await kernel.close() }
})
