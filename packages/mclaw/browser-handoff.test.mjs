// Regression tests for the real browser-selection → launch handoff and the
// browser-selection helpers. No fakeBrowserModule replaces the harvest
// functions here: these exercise the actual startBrowserHarvest /
// browserRefreshHarvest code paths.
import './nonet.mjs'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'bun:test'
import { startBrowserHarvest, browserRefreshHarvest, openMclawBrowser } from './browser.mjs'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { fakeUpstream, TICKET_A, PHONE_A } from './fake.mjs'
import { fakeBrowserModule } from './fake-browser.mjs'

const cookieBrowser = (captured) => ({
  exited: false,
  cookies: async () => [{ name: 'authorization', value: TICKET_A, domain: 'yun.139.com', path: '/' }],
  close: async () => { captured.closed = (captured.closed ?? 0) + 1 },
})
const openSeam = (captured) => async (args) => {
  captured.args = args
  return { browser: cookieBrowser(captured), profilePath: args.profilePath }
}

// POSIX 上 requireBrowser/validateBrowserExecutable 会检查 X_OK；writeFileSync
// 默认 0644，只有 Windows 的 F_OK 能过。显式 chmod 不受进程 umask 影响。
function writeExecutableFixture(path, content = '') {
  writeFileSync(path, content, { mode: 0o755 })
  if (process.platform !== 'win32') chmodSync(path, 0o755)
}

// --- Fix #1: the real handoff from sign-in/renewal into the launch layer ---

// Fix #1 (original task): the production refresh path resolves the current
// environment itself. The only injected seam is openMclawBrowser's final
// openBrowser; browserRefreshHarvest, openMclawBrowser and
// requireBrowser/chromeExecutable all run for real.
test('a changed MCLAW_CHROME_PATH reaches the real openMclawBrowser launch seam on renewal', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-dynamic-path-'))
  const browserA = join(root, 'browser-A', 'chrome')
  const browserB = join(root, 'browser-B', 'chrome')
  mkdirSync(dirname(browserA), { recursive: true })
  mkdirSync(dirname(browserB), { recursive: true })
  writeExecutableFixture(browserA)
  writeExecutableFixture(browserB)
  const profilePath = join(root, 'profile')
  const launches = []
  const launchBrowser = async (args) => {
    launches.push({ browser: args.browser, headless: args.headless, profilePath: args.profile })
    return cookieBrowser({})
  }
  // Only the final openBrowser launch is replaced. Renewal still goes through
  // the real browserRefreshHarvest -> openMclawBrowser -> requireBrowser.
  const refreshOpen = (args) => openMclawBrowser({ ...args, env: { MCLAW_CHROME_PATH: browserB }, open: launchBrowser })
  try {
    const plugin = await MclawAuthPlugin({}, {
      browserModule: {
        startBrowserHarvest: (args) => fb.module.startBrowserHarvest({ ...args, profilePath }),
        browserRefreshHarvest: (args) => browserRefreshHarvest({ ...args, settleMs: 0, open: refreshOpen }),
      },
      browserCandidates: [],
      signinEnv: { DISPLAY: ':0', MCLAW_CHROME_PATH: browserA },
      signinAbortMs: 60_000,
    })
    // Automatic sign-in: no explicit pick; A comes from the configured env.
    const flow = await plugin.auth.methods[0].authorize({})
    fb.module.deliverHarvest()
    const signedIn = await flow.callback()
    expect(signedIn.type).toBe('success')
    expect(fb.state.selectedBrowsers).toEqual([browserA])
    expect(signedIn.metadata.browser).toBeUndefined()
    expect(signedIn.metadata.profile).toBe(profilePath)

    // The effective config changed after sign-in; renewal must resolve B itself.
    const renewed = await plugin.auth.refresh({
      type: 'oauth', refresh: 'browser', access: signedIn.access, expires: 0, metadata: signedIn.metadata,
    })
    expect(launches).toEqual([{ browser: browserB, headless: true, profilePath }])
    expect(renewed.access).toBe(TICKET_A)
    expect(renewed.metadata.profile).toBe(profilePath)
    expect(renewed.metadata.browser).toBeUndefined()
    expect(renewed.metadata.email).toBe(PHONE_A)
  } finally {
    upstream.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('startBrowserHarvest hands the selected executable to its open seam, then cleans up', async () => {
  const captured = {}
  const session = startBrowserHarvest({ browser: '/chosen/msedge', profilePath: '/profile/signin', open: openSeam(captured) })
  const result = await session.promise
  expect(captured.args.browser).toBe('/chosen/msedge')
  expect(captured.args.headless).toBe(false)
  expect(result.cookie.value).toBe(TICKET_A)
  expect(result.profilePath).toBe('/profile/signin')
  await result.close()
  expect(captured.closed).toBe(1)
})

test('browserRefreshHarvest hands the selected executable to its open seam and closes the browser', async () => {
  const captured = {}
  const result = await browserRefreshHarvest({ browser: '/chosen/msedge', profilePath: '/profile/A', settleMs: 0, open: openSeam(captured) })
  expect(captured.args.browser).toBe('/chosen/msedge')
  expect(captured.args.headless).toBe(true)
  expect(result.cookie.value).toBe(TICKET_A)
  expect(captured.closed).toBe(1)
})

// --- Fix #2: one choice per installation; prompt threshold ---

test('browserSelectEntries collapses a Linux wrapper and its sibling binary into one installation', () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-dedupe-'))
  try {
    const chromeDir = join(root, 'opt', 'google', 'chrome')
    const braveDir = join(root, 'opt', 'brave.com', 'brave')
    mkdirSync(chromeDir, { recursive: true })
    mkdirSync(braveDir, { recursive: true })
    writeExecutableFixture(join(chromeDir, 'chrome'))
    writeExecutableFixture(join(chromeDir, 'google-chrome'))
    writeExecutableFixture(join(braveDir, 'brave'))
    writeExecutableFixture(join(braveDir, 'brave-browser'))
    const bin = join(root, 'usr', 'bin')
    mkdirSync(bin, { recursive: true })
    symlinkSync(join(chromeDir, 'google-chrome'), join(bin, 'google-chrome'))
    symlinkSync(join(braveDir, 'brave-browser'), join(bin, 'brave-browser'))
    const entries = _internal.browserSelectEntries([
      join(bin, 'google-chrome'), join(chromeDir, 'chrome'),
      join(bin, 'brave-browser'), join(braveDir, 'brave'),
      join(root, 'nope', 'chrome'),
    ])
    expect(entries.map(e => e.value)).toEqual([join(bin, 'google-chrome'), join(bin, 'brave-browser')])
    expect(entries.map(e => e.label)).toEqual(['Chrome', 'Brave'])
    // Two independent installations of the same browser stay separate.
    const other = join(root, 'other', 'chrome')
    mkdirSync(dirname(other), { recursive: true })
    writeExecutableFixture(other)
    expect(_internal.browserSelectEntries([join(bin, 'google-chrome'), other]).length).toBe(2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('browserSelectEntries keeps different browsers that share one install directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-same-dir-'))
  try {
    const bin = join(root, 'usr', 'bin')
    mkdirSync(bin, { recursive: true })
    const chromium = join(bin, 'chromium')
    const brave = join(bin, 'brave')
    writeExecutableFixture(chromium)
    writeExecutableFixture(brave)
    // The maintainer's reproduction: directory-only dedupe drops Brave.
    const entries = _internal.browserSelectEntries([chromium, brave])
    expect(entries.map(e => e.label)).toEqual(['Chromium', 'Brave'])
    expect(entries.map(e => e.value)).toEqual([chromium, brave])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === 'win32')('browserSelectEntries omits a candidate that exists but is not executable', () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-noexec-candidate-'))
  try {
    const chrome = join(root, 'chrome')
    const msedge = join(root, 'msedge')
    writeExecutableFixture(chrome)
    writeFileSync(msedge, '')
    chmodSync(msedge, 0o644)
    const entries = _internal.browserSelectEntries([msedge, chrome])
    expect(entries.map(e => e.value)).toEqual([chrome])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const fakePlugin = async (extra = {}) => MclawAuthPlugin({}, {
  browserModule: fakeBrowserModule({ ticket: TICKET_A }).module, signinAbortMs: 60_000, ...extra,
})
const promptOptions = (plugin) => plugin.auth.methods[0].prompts?.[0]?.options ?? []

test('plugin construction does no browser discovery, first prompt read discovers once', async () => {
  const plugin = await fakePlugin({ signinPlatform: 'win32' })
  const count = _internal.promptDiscoveryCount(plugin)
  expect(count()).toBe(0)
  const prompts = plugin.auth.methods[0].prompts
  expect(count()).toBe(1)
  expect(plugin.auth.methods[0].prompts).toBe(prompts)
  expect(count()).toBe(1)
})

test('a single installed browser does not produce a selection prompt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-one-browser-'))
  try {
    const edge = join(root, 'msedge')
    writeExecutableFixture(edge)
    const plugin = await fakePlugin({ browserCandidates: [edge] })
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('multiple distinct browsers produce a prompt whose first option is automatic', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-two-browsers-'))
  try {
    const edge = join(root, 'a', 'msedge'), chrome = join(root, 'b', 'chrome')
    mkdirSync(dirname(edge)); mkdirSync(dirname(chrome))
    writeExecutableFixture(edge); writeExecutableFixture(chrome)
    const plugin = await fakePlugin({ browserCandidates: [edge, chrome] })
    const options = promptOptions(plugin)
    expect(options[0]?.value).toBe(_internal.AUTO_BROWSER)
    expect(options.some(o => o.value === edge)).toBe(true)
    expect(options.some(o => o.value === chrome)).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// --- Fix #3: same discovery source; default browser; MCLAW_CHROME_PATH authority ---

test('multiple distinct browsers in the same directory still produce a prompt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-same-dir-prompt-'))
  try {
    const bin = join(root, 'usr', 'bin')
    mkdirSync(bin, { recursive: true })
    const chromium = join(bin, 'chromium'), brave = join(bin, 'brave')
    writeExecutableFixture(chromium); writeExecutableFixture(brave)
    const plugin = await fakePlugin({ browserCandidates: [chromium, brave] })
    const options = promptOptions(plugin)
    expect(options[0]?.value).toBe(_internal.AUTO_BROWSER)
    expect(options.some(o => o.value === chromium)).toBe(true)
    expect(options.some(o => o.value === brave)).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the selection list includes the Windows default browser (Chrome++ portable)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-default-browser-'))
  try {
    const chromepp = join(root, 'Chrome++', 'chrome.exe')
    const edge = join(root, 'Edge', 'msedge.exe')
    mkdirSync(dirname(chromepp)); mkdirSync(dirname(edge))
    writeExecutableFixture(chromepp)
    writeExecutableFixture(edge)
    const plugin = await fakePlugin({
      browserCandidates: [edge], defaultBrowser: `"${chromepp}" --single-argument %1`,
    })
    const options = promptOptions(plugin)
    expect(options.some(o => o.value === chromepp)).toBe(true)
    expect(options.some(o => o.value === edge)).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('MCLAW_CHROME_PATH suppresses the prompt and stays authoritative', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-chrome-path-'))
  try {
    const edge = join(root, 'a', 'msedge'), chrome = join(root, 'b', 'chrome')
    mkdirSync(dirname(edge)); mkdirSync(dirname(chrome))
    writeExecutableFixture(edge); writeExecutableFixture(chrome)
    const plugin = await fakePlugin({
      browserCandidates: [edge, chrome],
      signinPlatform: 'linux', signinEnv: { DISPLAY: ':0', MCLAW_CHROME_PATH: chrome },
    })
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('an invalid MCLAW_CHROME_PATH still produces its dedicated error', async () => {
  const plugin = await fakePlugin({
    browserCandidates: [], signinPlatform: 'linux', signinEnv: { DISPLAY: ':0', MCLAW_CHROME_PATH: '/no/such/chrome' },
  })
  const out = await plugin.auth.methods[0].authorize({})
  expect(out.type).toBe('failed')
  expect(out.error).toContain('MCLAW_CHROME_PATH 指向的浏览器不存在或不可执行')
})

// --- Fix #3/#4: automatic sentinel never reaches the executable argument ---

test('selecting automatic never pins an executable and renewal re-discovers', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  try {
    let seenExplicit
    const plugin = await MclawAuthPlugin({}, {
      browserModule: fb.module,
      browserCandidates: ['/auto/chrome'],
      signinPrerequisites: async ({ explicit } = {}) => { seenExplicit = explicit; return '/auto/chrome' },
      signinAbortMs: 60_000,
    })
    const flow = await plugin.auth.methods[0].authorize({ browser: _internal.AUTO_BROWSER })
    fb.module.deliverHarvest()
    const result = await flow.callback()
    expect(result.type).toBe('success')
    // The sentinel is not an executable: the prerequisite saw no explicit pick.
    expect(seenExplicit).toBeUndefined()
    expect(fb.state.selectedBrowsers).toEqual(['/auto/chrome'])
    expect(result.metadata.browser).toBeUndefined()
    // Renewal performs discovery again (no pinned executable).
    await plugin.auth.refresh({ type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0, metadata: result.metadata })
    expect(fb.state.refreshBrowsers).toEqual([undefined])
  } finally { upstream.close() }
})

test('an auto-detected browser is not pinned, so a later MCLAW_CHROME_PATH change applies', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  try {
    const plugin = await MclawAuthPlugin({}, {
      browserModule: fb.module,
      browserCandidates: ['/auto/chrome'],
      signinPrerequisites: async () => '/auto/chrome',
      signinAbortMs: 60_000,
    })
    const flow = await plugin.auth.methods[0].authorize({})
    fb.module.deliverHarvest()
    const result = await flow.callback()
    expect(result.metadata.browser).toBeUndefined()
  } finally { upstream.close() }
})

test('auto-discovered Edge signs in, then renewal follows a Chrome MCLAW_CHROME_PATH with the same profile', async () => {
  // This is a RESOLVER/CONFIGURATION test only: it proves that when the account
  // was signed in through Auto (nothing pinned), a later MCLAW_CHROME_PATH change
  // reaches the launch layer — the renewal opens the SAME profile directory with
  // the newly configured executable. It does NOT prove that Chrome can decrypt a
  // cookie Edge wrote (or the reverse). The fake launch hands back a fixed
  // ticket regardless of which browser is "opened", so cookie *decryption* is out
  // of scope here and never asserted.
  // Whether a cross-product reopen can actually read the authorization cookie is
  // a separate, platform-specific question (macOS/Linux are safe because
  // openMclawBrowser forces --use-mock-keychain / --password-store=basic, which
  // make the key product-independent; Windows passes neither flag). That is
  // tested empirically against the real browsers in
  // packages/mclaw/browser-product.test.mjs and tracked by issue #2492.
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-cross-product-'))
  const edge = join(root, 'edge', 'msedge.exe')
  const chrome = join(root, 'chrome', 'chrome.exe')
  mkdirSync(dirname(edge)); mkdirSync(dirname(chrome))
  writeExecutableFixture(edge); writeExecutableFixture(chrome)
  const launches = []
  const launchBrowser = async (args) => {
    launches.push({ browser: args.browser, headless: args.headless, profilePath: args.profile })
    return cookieBrowser({})
  }
  try {
    const plugin = await MclawAuthPlugin({}, {
      browserModule: {
        startBrowserHarvest: (args) => fb.module.startBrowserHarvest({ ...args }),
        browserRefreshHarvest: (args) => browserRefreshHarvest({
          ...args, settleMs: 0,
          open: (openArgs) => openMclawBrowser({ ...openArgs, env: { MCLAW_CHROME_PATH: chrome }, open: launchBrowser }),
        }),
      },
      browserCandidates: [],
      signinPrerequisites: async () => edge,
      signinAbortMs: 60_000,
    })
    const flow = await plugin.auth.methods[0].authorize({})
    fb.module.deliverHarvest()
    const signedIn = await flow.callback()
    expect(signedIn.type).toBe('success')
    expect(fb.state.selectedBrowsers).toEqual([edge])
    expect(signedIn.metadata.browser).toBeUndefined()
    const profile = signedIn.metadata.profile

    const renewed = await plugin.auth.refresh({
      type: 'oauth', refresh: 'browser', access: signedIn.access, expires: 0, metadata: signedIn.metadata,
    })
    // Same account profile, now opened by the newly configured product.
    expect(launches).toEqual([{ browser: chrome, headless: true, profilePath: profile }])
    expect(renewed.access).toBe(TICKET_A)
    expect(renewed.metadata.browser).toBeUndefined()
  } finally {
    upstream.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a pinned executable with healthy permissions renews without substitution', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-pinned-valid-'))
  const pinned = join(root, 'chrome')
  writeExecutableFixture(pinned)
  try {
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
    const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
      metadata: { profile: '/profile/A', browser: pinned } }
    await plugin.auth.refresh(auth)
    expect(fb.state.refreshBrowsers).toEqual([pinned])
  } finally { upstream.close(); rmSync(root, { recursive: true, force: true }) }
})

test('a pinned path that became a directory fails renewal without substituting another browser', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-pinned-dir-'))
  const pinned = join(root, 'chrome')
  mkdirSync(pinned)
  const other = join(root, 'other-chrome')
  writeFileSync(other, '')
  try {
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, browserCandidates: [] })
    const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
      metadata: { profile: '/profile/A', browser: pinned } }
    let caught
    try { await plugin.auth.refresh(auth) } catch (error) { caught = error }
    expect(caught?.signIn).toBe('expired')
    expect(caught?.message).toContain(pinned)
    expect(caught?.message).toContain('重新登录')
    expect(fb.state.refreshes).toBe(0)
  } finally { upstream.close(); rmSync(root, { recursive: true, force: true }) }
})

test('a missing pinned browser fails renewal with an actionable error, never a silent switch', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  try {
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
    const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
      metadata: { profile: '/profile/A', browser: '/gone/msedge' } }
    let caught
    try { await plugin.auth.refresh(auth) } catch (error) { caught = error }
    expect(caught?.signIn).toBe('expired')
    expect(caught?.message).toContain('/gone/msedge')
    expect(caught?.message).toContain('重新登录')
    expect(caught?.message).toContain('不保证能打开同一个 profile')
    expect(fb.state.refreshes).toBe(0)
  } finally { upstream.close() }
})

test.skipIf(process.platform === 'win32')('a pinned browser that lost X_OK fails renewal with an actionable error', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-pinned-noexec-'))
  const pinned = join(root, 'chrome')
  writeFileSync(pinned, '')
  chmodSync(pinned, 0o644)
  try {
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
    const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
      metadata: { profile: '/profile/A', browser: pinned } }
    let caught
    try { await plugin.auth.refresh(auth) } catch (error) { caught = error }
    expect(caught?.signIn).toBe('expired')
    expect(caught?.message).toContain(pinned)
    expect(fb.state.refreshes).toBe(0)
  } finally { upstream.close(); rmSync(root, { recursive: true, force: true }) }
})

test('legacy accounts without metadata.browser still renew automatically', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  try {
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
    const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
      metadata: { apiKey: 'na-old', profile: '/profile/legacy' } }
    const out = await plugin.auth.refresh(auth)
    expect(fb.state.refreshBrowsers).toEqual([undefined])
    expect(out.metadata.browser).toBeUndefined()
  } finally { upstream.close() }
})
