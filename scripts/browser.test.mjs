import { strict as assert } from 'node:assert'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { browserArgs, browserCandidates, browserName, connectCDP, edgeCompatArgs, guardWithParent, linuxBrowserPath, lockProfile, macBrowserPath, openBrowser, openIsolatedTab, sweepProfiles, throwawayProfile, windowsBrowserPath } from './browser.mjs'

const browser = process.env.BROWSER_TEST && process.env.BROWSER_TEST !== '1'
  ? process.env.BROWSER_TEST : browserCandidates()[0]
const extraArgs = (process.env.BROWSER_TEST_ARGS ?? '').split(' ').filter(Boolean)
// Throwaway profiles on macOS have no access to the login keychain.
if (process.platform === 'darwin') extraArgs.push('--use-mock-keychain')
const chromium = { skip: !browser, timeout: 60000 }
const profileDir = () => mkdtempSync(join(tmpdir(), 'browser-runtime-'))

// A deterministic child double: records what openBrowser hands to spawn and
// answers Browser.getVersion over the emulated CDP pipe.
function recordingSpawn(calls) {
  const stream = () => Object.assign(new EventEmitter(), { write() {}, destroy() {}, setEncoding() {} })
  return (executable, args, options) => {
    const input = stream(), output = stream()
    input.write = text => output.emit('data', JSON.stringify({ id: JSON.parse(text.replace(/\0$/, '')).id, result: {} }) + '\0')
    calls.push({ executable, args, options })
    const child = Object.assign(new EventEmitter(), {
      pid: 4242, exitCode: 0, signalCode: null,
      stdio: [null, null, stream(), input, output], kill: () => true,
    })
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
}

test('Microsoft Edge receives the compat-layer relaunch switch, other Chromium browsers do not', () => {
  // Windows paths, macOS app executable names and Linux names all identify Edge.
  for (const executable of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/microsoft-edge',
    'msedge',
  ]) {
    assert.deepEqual(edgeCompatArgs(executable), ['--edge-skip-compat-layer-relaunch'], executable)
  }
  for (const executable of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Chromium\\Application\\chrome.exe',
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/brave-browser',
    'knowledge.exe',
    // A parent directory named like Edge must not make Chrome/Brave "Edge".
    'C:\\tools\\msedge-cache\\chrome.exe',
    '/opt/microsoft-edge-tools/chrome',
    '/apps/msedge-brave/brave',
    undefined,
  ]) {
    assert.deepEqual(edgeCompatArgs(executable), [], String(executable))
  }
})

test('the Edge compatibility argument reaches every launch transport without changing other arguments', () => {
  const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const base = { profile: 'C:\\profile', headless: true, args: ['--window-size=1280,900'], url: 'https://yun.139.com/' }
  for (const transport of ['pipe', 'port', 'none']) {
    const args = browserArgs({ ...base, browser: edge, transport })
    assert.equal(args.filter(a => a === '--edge-skip-compat-layer-relaunch').length, 1, transport)
    assert.equal(args.includes('--remote-debugging-pipe'), transport === 'pipe', transport)
    assert.equal(args.includes('--remote-debugging-port=0'), transport === 'port', transport)
    assert.ok(args.includes(`--user-data-dir=${base.profile}`), transport)
    assert.ok(args.includes('--window-size=1280,900'), transport)
    assert.equal(args.at(-1), base.url, transport)
    const plain = browserArgs({ ...base, browser: chrome, transport })
    assert.ok(!plain.includes('--edge-skip-compat-layer-relaunch'), transport)
    assert.deepEqual(plain, args.filter(a => a !== '--edge-skip-compat-layer-relaunch'), transport)
  }
})

// This asserts only that the runtime hands the right arguments to spawn for
// each transport. The port CDP handshake itself is covered by the real
// Chromium integration tests below, not by this child double.
test('the compatibility switch reaches the actual spawn call for pipe, port and no-CDP launches', async (t) => {
  for (const transport of ['pipe', 'port', 'none']) {
    const dir = profileDir()
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const edge = join(dir, process.platform === 'win32' ? 'msedge.exe' : 'microsoft-edge')
    writeFileSync(edge, '')
    const calls = []
    const profile = join(dir, 'profile')
    const handle = await openBrowser({ browser: edge, profile, transport, spawnProcess: recordingSpawn(calls), guardProcess: null }).catch(() => undefined)
    await handle?.close().catch(() => {})
    assert.equal(calls.length, 1, transport)
    assert.equal(calls[0].executable, edge, transport)
    assert.ok(calls[0].args.includes('--edge-skip-compat-layer-relaunch'), transport)
    assert.ok(calls[0].args.includes(`--user-data-dir=${join(dir, 'profile')}`), transport)
  }
})

test('the guard is a detached watcher whose pipe only the host holds', () => {
  const calls = []
  const fakeSpawn = (executable, args, options) => {
    const stdin = Object.assign(new EventEmitter(), { written: '', end(text) { this.written += text; this.ended = true }, unref() {} })
    calls.push({ executable, args, options, stdin })
    return Object.assign(new EventEmitter(), { stdin, unref() {}, kill() { this.killed = true } })
  }
  const guard = guardWithParent(4242, { platform: 'linux', spawnProcess: fakeSpawn })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].executable, '/bin/sh')
  assert.deepEqual(calls[0].options, { stdio: ['pipe', 'ignore', 'ignore'], detached: true })
  assert.deepEqual(calls[0].args.slice(-2), ['4242', ''])
  guard.stop()
  guard.stop()
  assert.equal(calls[0].stdin.written, 'stop\n')
  assert.ok(calls[0].stdin.ended)
  guardWithParent(4242, { platform: 'linux', profile: '/tmp/one off', spawnProcess: fakeSpawn })
  assert.deepEqual(calls[1].args.slice(-2), ['4242', '/tmp/one off'])
  // Nothing to watch: a fake/absent spawn must not throw.
  assert.equal(typeof guardWithParent(4242, { spawnProcess: null }).stop, 'function')
})

test('on Windows the job the host runs in ends the browser, so no guard is started', () => {
  const calls = []
  guardWithParent(4242, { platform: 'win32', spawnProcess: (...args) => calls.push(args) }).stop()
  assert.deepEqual(calls, [])
})

test('only a throwaway profile is handed to the guard to be removed', { skip: process.platform === 'win32' }, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const guards = []
  const open = (options) => openBrowser({
    browser: process.execPath, profile, transport: 'pipe', spawnProcess: recordingSpawn([]),
    guardProcess: (executable, args) => {
      guards.push(args.at(-1))
      return Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { end() {} }), unref() {} })
    },
    ...options,
  })
  await (await open({ throwaway: true })).close()
  await (await open()).close()
  assert.deepEqual(guards, [profile, ''])
})

const alive = (pid) => {
  try { process.kill(pid, 0); return true } catch { return false }
}
const until = async (check, timeout = 10000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}
// The host runs in a process of its own so the test can kill it the way an
// upgrade or a crash does: SIGKILL runs no handler, no finally and no close.
async function hostWithBrowser(t, mode, { script = 'setInterval(() => {}, 1000)', profile } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'browser-guard-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const host = join(folder, 'host.mjs')
  writeFileSync(host, `
    import { spawn } from 'node:child_process'
    import { guardWithParent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'browser.mjs')).href)}
    const browserProcess = spawn(process.execPath, ['-e', ${JSON.stringify(script)}], { detached: true, stdio: 'ignore' })
    browserProcess.unref()
    const guard = guardWithParent(browserProcess.pid, { profile: ${JSON.stringify(profile)} })
    if (${JSON.stringify(mode)} === 'stop') guard.stop()
    process.stdout.write(browserProcess.pid + '\\n')
    setInterval(() => {}, 1000)
  `)
  const hostProcess = spawn(process.execPath, [host], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => hostProcess.kill('SIGKILL'))
  let out = ''
  hostProcess.stdout.on('data', (chunk) => { out += chunk })
  assert.ok(await until(() => out.includes('\n')), 'the host did not report its browser')
  const pid = Number(out.split('\n')[0])
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  assert.ok(alive(pid))
  t.after(() => { try { process.kill(-pid, 'SIGKILL') } catch {} })
  return { hostProcess, pid }
}

test('a browser outlives its host only until the host is killed', { skip: process.platform === 'win32' }, async (t) => {
  const { hostProcess, pid } = await hostWithBrowser(t, 'kill')
  hostProcess.kill('SIGKILL')
  assert.ok(await until(() => !alive(pid)), 'the browser was still running after the host was killed')
})

test('a browser the host closed from itself is not killed later', { skip: process.platform === 'win32' }, async (t) => {
  const { hostProcess, pid } = await hostWithBrowser(t, 'stop')
  hostProcess.kill('SIGKILL')
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.ok(alive(pid), 'stopping the guard must not kill a browser that was already closed')
})

// What a browser does with SIGINT: it writes its cookies, then leaves.
const writesOnInt = (file) => `process.on('SIGINT', () => { require('node:fs').writeFileSync(${JSON.stringify(file)}, 'kept'); process.exit(0) }); setInterval(() => {}, 1000)`
const started = (file) => `require('node:fs').writeFileSync(${JSON.stringify(file)}, '');`

test('a browser whose host is killed is asked to leave first, and a kept profile stays', { skip: process.platform === 'win32' }, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const { hostProcess, pid } = await hostWithBrowser(t, 'kill', { script: writesOnInt(join(profile, 'Cookies')) + ';' + started(join(profile, 'up')) })
  assert.ok(await until(() => existsSync(join(profile, 'up'))))
  hostProcess.kill('SIGKILL')
  assert.ok(await until(() => !alive(pid)), 'the browser was still running')
  assert.equal(readFileSync(join(profile, 'Cookies'), 'utf8'), 'kept')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.ok(existsSync(profile), 'a profile that is kept was removed')
})

// The guard gives a browser five seconds after SIGINT before it kills it, so
// this one takes over five every time: its own waits are what bound it, not
// bun test's default of five.
test('a browser that will not leave is killed, and its throwaway profile goes with it', { skip: process.platform === 'win32', timeout: 60000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), "browser's one off "))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const { hostProcess, pid } = await hostWithBrowser(t, 'kill', { profile, script: `process.on('SIGINT', () => {}); setInterval(() => {}, 1000);` + started(join(profile, 'up')) })
  assert.ok(await until(() => existsSync(join(profile, 'up'))))
  hostProcess.kill('SIGKILL')
  assert.ok(await until(() => !alive(pid), 20000), 'the browser was still running')
  assert.ok(await until(() => !existsSync(profile)), 'the throwaway profile was left behind')
})

test('stopping the guard leaves the throwaway profile to its owner', { skip: process.platform === 'win32' }, async (t) => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const { hostProcess } = await hostWithBrowser(t, 'stop', { profile })
  hostProcess.kill('SIGKILL')
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.ok(existsSync(profile))
})

test('a sign-in clears what earlier ones left, with the browser still on it', { skip: process.platform === 'win32' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'browser-sweep-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prefix = 'magpie-sweep-login-', later = Date.now() + 2 * 60 * 60 * 1000
  const make = (name) => { const dir = join(root, name); mkdirSync(dir); writeFileSync(join(dir, 'Local State'), '{}'); return dir }
  const run = (...args) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', ...args], { detached: true, stdio: 'ignore' })
    t.after(() => child.kill('SIGKILL'))
    return child
  }
  const left = make(`${prefix}aaaaaa`), held = make(`${prefix}bbbbbb`), reused = make(`${prefix}cccccc`)
  const orphan = run(`--user-data-dir=${held}`, '--no-first-run')
  symlinkSync(`some-host-${orphan.pid}`, join(held, 'SingletonLock'))
  // the pid in a dead browser's lock may be another program's by now
  const stranger = run(`--user-data-dir=${held}-other`)
  symlinkSync(`some-host-${stranger.pid}`, join(reused, 'SingletonLock'))
  const others = [`${prefix}notours`, `${prefix}dddddd-x`, 'magpie-other-login-eeeeee', 'sweep-login-ffffff'].map(make)
  writeFileSync(join(root, `${prefix}gggggg`), 'a file')
  symlinkSync(others[2], join(root, `${prefix}hhhhhh`))

  assert.deepEqual(await sweepProfiles(prefix, { root }), [], 'a sign-in of the last hour may still be open')
  assert.ok(alive(orphan.pid))
  assert.deepEqual((await sweepProfiles(prefix, { root, now: later })).sort(), [left, held, reused])
  for (const dir of [left, held, reused]) assert.ok(!existsSync(dir), dir)
  assert.ok(await until(() => !alive(orphan.pid)), 'the browser left behind still runs')
  assert.ok(alive(stranger.pid), 'a program that is not the browser was ended')
  for (const dir of others) assert.ok(existsSync(join(dir, 'Local State')), dir)
  assert.ok(existsSync(join(root, `${prefix}gggggg`)))
  await assert.rejects(sweepProfiles('', { root }), TypeError)
  await assert.rejects(sweepProfiles('../x-login-', { root }), TypeError)
})

test('a throwaway profile is new each time', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'browser-throwaway-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const one = await throwawayProfile('magpie-once-login-', { root }), two = await throwawayProfile('magpie-once-login-', { root })
  assert.notEqual(one, two)
  for (const dir of [one, two]) assert.ok(existsSync(dir))
})

test('the Mac default browser is taken only when it is a Chromium browser itself', () => {
  const has = (...files) => (path) => files.includes(path)
  const app = (name, exe = name) => `/Applications/${name}.app/Contents/MacOS/${exe}`
  const engine = (name, framework = name) => `/Applications/${name}.app/Contents/Frameworks/${framework} Framework.framework`
  assert.equal(macBrowserPath(`${app('Google Chrome')}\n`, has(engine('Google Chrome'))), app('Google Chrome'))
  assert.equal(macBrowserPath(app('Vivaldi'), has(engine('Vivaldi'))), app('Vivaldi'))
  assert.equal(macBrowserPath(app('Safari'), has()), undefined)
  assert.equal(macBrowserPath(app('Firefox', 'firefox'), has()), undefined)
  // an Electron app, and a shell of its own round the engine
  assert.equal(macBrowserPath(app('Notes'), has(engine('Notes', 'Electron'))), undefined)
  assert.equal(macBrowserPath(app('Shell'), has('/Applications/Shell.app/Contents/Frameworks/Core.framework')), undefined)
  for (const bad of ['', undefined, 'Google Chrome', '/Applications/Google Chrome.app', '/Applications/X.app/Contents/MacOS/a/b']) assert.equal(macBrowserPath(bad, () => true), undefined)
})

test('a Linux default browser is read from its desktop entry', () => {
  const env = { PATH: '/usr/local/bin:/usr/bin' }, exists = (path) => path === '/usr/bin/vivaldi-stable'
  const entry = (exec) => `[Desktop Entry]\nName=Browser\nTryExec=nothing\nExec=${exec}\n\n[Desktop Action new-window]\nExec=/opt/other/chrome\n`
  assert.equal(linuxBrowserPath(entry('/usr/bin/google-chrome-stable %U'), { env, exists }), '/usr/bin/google-chrome-stable')
  assert.equal(linuxBrowserPath(entry('"/opt/my browser/brave-browser" %U'), { env, exists }), '/opt/my browser/brave-browser')
  assert.equal(linuxBrowserPath(entry('vivaldi-stable %U'), { env, exists }), '/usr/bin/vivaldi-stable')
  assert.equal(linuxBrowserPath(entry('chromium %U'), { env, exists }), undefined)
  for (const other of ['firefox %u', '/usr/bin/flatpak run --command=/app/bin/chrome com.google.Chrome', 'env X=1 google-chrome', 'bin/chrome']) assert.equal(linuxBrowserPath(entry(other), { env, exists }), undefined, other)
  assert.equal(linuxBrowserPath(undefined), undefined)
})

test('the system default goes first only for a caller that asks, and never over the user\'s choice', () => {
  const mine = '/Applications/Mine.app/Contents/MacOS/Mine', chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const exists = (path) => path === mine || path === chrome
  const list = (o) => browserCandidates({ platform: 'darwin', env: {}, exists, defaultBrowser: mine, ...o })
  assert.deepEqual(list({ askSystem: true }), [mine, chrome])
  assert.deepEqual(list({ askSystem: true, defaultBrowser: chrome }), [chrome])
  assert.deepEqual(list({ askSystem: true, defaultBrowser: null }), [chrome])
  assert.deepEqual(list({}), [chrome], 'a kept profile belongs to the browser that made it')
  assert.deepEqual(list({ askSystem: true, explicit: chrome }), [chrome])
  assert.deepEqual(list({ askSystem: true, preferred: chrome }), [chrome, mine])
})

test('a Windows default-browser command is read only when it is Chromium', () => {
  assert.equal(windowsBrowserPath('"D:\\普通软件\\Chrome++_beta\\Chrome\\chrome.exe" --single-argument %1'), 'D:\\普通软件\\Chrome++_beta\\Chrome\\chrome.exe')
  assert.equal(windowsBrowserPath('"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" %1'), 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe')
  assert.equal(windowsBrowserPath('"D:\\普通软件\\Thorium\\Thorium\\thorium.exe" --single-argument %1'), 'D:\\普通软件\\Thorium\\Thorium\\thorium.exe')
  assert.equal(windowsBrowserPath('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" "%1"'), undefined)
  assert.equal(windowsBrowserPath(''), undefined)
  assert.equal(windowsBrowserPath('chrome.exe --single-argument %1'), undefined)
  assert.equal(windowsBrowserPath('..\\x\\chrome.exe %1'), undefined)
})

test('an injected Windows default-browser command is discovered, including Chrome++ portable', () => {
  const portable = 'D:\\普通软件\\Chrome++_beta\\Chrome\\chrome.exe'
  const paths = browserCandidates({
    platform: 'win32',
    env: { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' },
    exists: (p) => p === portable,
    defaultBrowser: `"${portable}" --single-argument %1`,
  })
  assert.equal(paths[0], portable)
  assert.equal(new Set(paths).size, paths.length)
})

test('Thorium is found as the Windows default, by its folder and where it installs itself (#2844)', () => {
  const thorium = 'D:\\普通软件\\Thorium\\Thorium\\thorium.exe'
  const env = { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }
  const only = (file) => (p) => p === file
  const command = `"${thorium}" --single-argument %1`
  assert.deepEqual(browserCandidates({ platform: 'win32', env, exists: only(thorium), defaultBrowser: command }), [thorium])
  assert.deepEqual(browserCandidates({ platform: 'win32', env, exists: only(thorium), explicit: win32.dirname(thorium) }), [thorium])
  const installed = 'C:\\Users\\x\\AppData\\Local\\Thorium\\Application\\thorium.exe'
  assert.deepEqual(browserCandidates({ platform: 'win32', env, exists: only(installed) }), [installed])
  assert.deepEqual(browserCandidates({ platform: 'darwin', env: {}, exists: only('/Applications/Thorium.app/Contents/MacOS/Thorium') }), ['/Applications/Thorium.app/Contents/MacOS/Thorium'])
  assert.deepEqual(browserCandidates({ platform: 'linux', env: {}, exists: only('/usr/bin/thorium-browser') }), ['/usr/bin/thorium-browser'])
  for (const path of [thorium, '/usr/bin/thorium-browser', '/Applications/Thorium.app/Contents/MacOS/Thorium']) assert.equal(browserName(path), 'Thorium')
})

test('a configured browser may be a preference or an exclusive choice', t => {
  const folder = profileDir()
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, process.platform === 'win32' ? 'chrome.exe' : 'chrome')
  writeFileSync(file, '', { mode: 0o755 })
  const missing = join(folder, 'removed')
  assert.equal(browserCandidates({ preferred: folder })[0], file)
  assert.deepEqual(browserCandidates({ preferred: folder, explicit: missing }), [])
  assert.deepEqual(browserCandidates({ preferred: missing }), browserCandidates())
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

// plugins#2769: on Windows Chrome's DevToolsActivePort answers a read with
// EBUSY while Chrome writes it. Here it is unreadable (EACCES) instead,
// which takes the same path: the launch waits for the port, not fails
test('a DevToolsActivePort that cannot be read yet is waited for, not a failed launch', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const dir = profileDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const chrome = join(dir, 'chromium')
  writeFileSync(chrome, '')
  const profile = join(dir, 'profile')
  const spawnProcess = () => {
    const child = Object.assign(new EventEmitter(), { pid: 0, exitCode: null, signalCode: null, stdio: [], kill: () => true })
    writeFileSync(join(profile, 'DevToolsActivePort'), '9222\n/devtools/browser/x\n', { mode: 0o000 })
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  await assert.rejects(
    openBrowser({ browser: chrome, profile, transport: 'port', timeout: 400, spawnProcess, lockRoot: join(dir, 'locks') }),
    error => error.code === 'cdp_timeout' && /debugging port/.test(error.message),
  )
})

// macOS says EPERM for the group of a Chrome that has exited and isn't reaped
// yet; closing it threw that, and left the profile locked
test('a browser that exits as it is closed is closed, not a failed close', { skip: process.platform === 'win32' }, async (t) => {
  const dir = profileDir()
  const chrome = join(dir, 'chromium'), profile = join(dir, 'profile'), lockRoot = join(dir, 'locks')
  writeFileSync(chrome, '')
  // more than any system's largest pid, so no real group is ever signalled
  const pid = 2 ** 30
  const stream = () => Object.assign(new EventEmitter(), { write() {}, destroy() {}, setEncoding() {} })
  const input = stream(), output = stream()
  input.write = text => output.emit('data', JSON.stringify({ id: JSON.parse(text.slice(0, -1)).id, result: {} }) + '\0')
  const child = Object.assign(new EventEmitter(), { pid, exitCode: null, signalCode: null, stdio: [null, null, stream(), input, output] })
  const spawnProcess = () => { queueMicrotask(() => child.emit('spawn')); return child }
  const kill = process.kill, signals = []
  t.after(() => { process.kill = kill; rmSync(dir, { recursive: true, force: true }) })
  process.kill = (to, signal) => {
    if (to !== -pid) return kill.call(process, to, signal)
    signals.push(signal)
    setTimeout(() => { child.exitCode = 0; child.emit('exit', 0) }, 20)
    throw Object.assign(new Error('kill() failed: EPERM: Operation not permitted'), { code: 'EPERM' })
  }
  const handle = await openBrowser({ browser: chrome, profile, transport: 'pipe', spawnProcess, lockRoot })
  output.emit('end')
  assert.deepEqual(await handle.close(), { forced: false })
  assert.deepEqual(signals, ['SIGTERM'])
  await (await lockProfile(profile, { root: lockRoot }))()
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
    await assert.rejects(window.page(), { code: 'browser_capability' })
    await assert.rejects(openBrowser({ ...config, lockTimeout: 0 }), { code: 'profile_busy' })
  } finally {
    await window.close()
  }
  const next = await openBrowser(config)
  await next.close()
})

for (const transport of ['none', 'port', 'pipe']) test(`a ${transport} sign-in survives immediate close and profile reopen`, chromium, async t => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const received = Promise.withResolvers()
  const server = createServer((req, res) => {
    if (req.url === '/signin') {
      res.writeHead(302, { 'Set-Cookie': 'login=local; HttpOnly; Max-Age=300; Path=/', Location: '/ready' })
    }
    res.end()
    if (req.url === '/ready') received.resolve(req.headers.cookie)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const config = { browser, profile, headless: true, args: extraArgs }
  const window = await openBrowser({ ...config, transport, url: `http://127.0.0.1:${server.address().port}/signin` })
  // The browser ends with the test, a timed-out one too.
  t.after(() => window.close())
  // A none window returns at spawn, so this wait holds the browser's whole
  // start-up, and the first real launch in a fresh HOME can take over 15s on
  // CI (#2572). Wait for the redirect or the browser's exit; the test's own
  // timeout bounds the rest.
  const exited = new Promise((_, reject) => {
    const gone = () => reject(new Error('Chromium exited before the sign-in redirect'))
    if (window.exited) gone()
    else window.child.once('exit', gone)
  })
  exited.catch(() => {}) // closing the window below settles it too
  try {
    assert.equal(await Promise.race([received.promise, exited]), 'login=local')
  } finally {
    assert.equal((await window.close()).forced, false)
  }
  const reader = await openBrowser({ ...config, transport: 'pipe' })
  t.after(() => reader.close())
  try {
    const login = (await reader.cookies()).find(c => c.name === 'login' && c.domain === '127.0.0.1')
    assert.equal(login?.value, 'local')
    assert.equal(login.httpOnly, true)
  } finally { await reader.close() }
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

for (const transport of ['pipe', 'port']) test(`page events and navigation stay on the selected ${transport} tab`, chromium, async t => {
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const handle = await openBrowser({ browser, profile, transport, headless: true, args: extraArgs })
  try {
    const first = await handle.page()
    const second = await handle.newPage()
    const visited = []
    await first.send('Page.enable')
    await second.send('Page.enable')
    const off = first.on('Page.frameNavigated', ({ frame }) => visited.push(frame.url))
    await second.goto('data:text/plain,second')
    await second.waitForURL(url => url.endsWith(',second'), { timeout: 10000 })
    await first.goto('data:text/plain,first')
    await first.waitForURL(url => url.endsWith(',first'), { timeout: 10000 })
    assert.equal(await first.evaluate(suffix => location.href + suffix, '!'), 'data:text/plain,first!')
    off()
    await first.goto('data:text/plain,changed')
    await first.waitForURL(url => url.endsWith(',changed'), { timeout: 10000 })
    assert.deepEqual(visited, ['data:text/plain,first'])
    const selected = await handle.page({ match: url => url.endsWith(',second') })
    assert.equal(selected.targetId, second.targetId)
    const detached = new Promise(resolve => selected.on('close', resolve))
    await second.close()
    await detached
    await assert.rejects(handle.page({ match: url => url.endsWith(',second'), timeout: 100 }), { code: 'cdp_timeout' })
    assert.equal(selected.exited, true)
  } finally { await handle.close() }
})

test('a route can answer a request without sending it to the origin and release it afterwards', chromium, async t => {
  const server = createServer((req, res) => res.end('origin'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const handle = await openBrowser({ browser, profile, headless: true, args: extraArgs })
  try {
    const page = await handle.page()
    await page.goto(base)
    await page.waitForURL(url => url === base + '/')
    const off = await page.route(base + '/*', request => {
      if (request.url() === base + '/callback') return request.fulfill({ body: 'handled', contentType: 'text/plain' })
      if (request.url() === base + '/public') return request.continue()
    })
    const read = path => page.evaluate(path => fetch(path).then(r => r.text(), () => 'blocked'), path)
    assert.equal(await read('/callback'), 'handled')
    assert.equal(await read('/public'), 'origin')
    assert.equal(await read('/private'), 'blocked')
    await off()
    assert.equal(await read('/callback'), 'origin')
  } finally { await handle.close() }
})

test('a local page waits for the document at the requested URL before reading it', chromium, async t => {
  const pending = Promise.withResolvers()
  const server = createServer((req, res) => {
    if (req.url === '/start') return pending.resolve(res)
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/next') res.setHeader('Set-Cookie', 'session=local; HttpOnly; Path=/')
    res.end('<title>next</title>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const profile = profileDir()
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const handle = await openBrowser({ browser, profile, transport: 'port', headless: true, url: base + '/start', args: extraArgs })
  try {
    const page = await handle.page()
    const response = await pending.promise
    const start = url => url === base + '/start'
    try {
      await assert.rejects(page.waitForURL(start, { timeout: 150 }), { code: 'cdp_timeout' })
    } finally {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<title>start</title>')
    }
    await page.waitForURL(start, { timeout: 10000 })
    const title = () => page.evaluate(`document.readyState === 'loading' ? new Promise(resolve => addEventListener('DOMContentLoaded', () => resolve(document.title), { once: true })) : document.title`)
    assert.deepEqual(await handle.pages(), [base + '/start'])
    assert.equal(await page.url(), base + '/start')
    assert.equal(await title(), 'start')
    assert.deepEqual(await handle.cookies(), [])
    await page.goto(base + '/next')
    await page.waitForURL(url => url === base + '/next', { timeout: 10000 })
    assert.equal(await page.url(), base + '/next')
    assert.equal(await title(), 'next')
    assert.equal((await handle.cookies()).find(c => c.name === 'session')?.value, 'local')
  } finally {
    assert.equal((await handle.close()).forced, false)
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
    await a.evaluate('document.querySelector("a").click()')
    for (; Date.now() < end && (await a.url()) !== url + 'done';) await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(await a.url(), url + 'done')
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
