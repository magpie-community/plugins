// Regression tests for the real browser-selection → launch handoff and the
// browser-selection helpers. No fakeBrowserModule replaces the harvest
// functions here: these exercise the actual startBrowserHarvest /
// browserRefreshHarvest code paths.
import './nonet.mjs'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'bun:test'
import { startBrowserHarvest, browserRefreshHarvest, openMclawBrowser, requireBrowser } from './browser.mjs'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { fakeUpstream, TICKET_A } from './fake.mjs'
import { fakeBrowserModule } from './fake-browser.mjs'

const cookieBrowser = (captured) => ({
  exited: false,
  send: async () => ({ cookies: [{ name: 'authorization', value: TICKET_A, domain: 'yun.139.com', path: '/' }] }),
  close: async () => { captured.closed = (captured.closed ?? 0) + 1 },
})
const openSeam = (captured) => async (args) => {
  captured.args = args
  return { browser: cookieBrowser(captured), profilePath: args.profilePath }
}

// --- Fix #1: the real handoff from sign-in/renewal into the launch layer ---

// Fix #1 (original task): a real resolver → launch-layer handoff. Here the
// injected seam is openMclawBrowser's `open`, not a replacement for the
// harvest functions; requireBrowser still resolves the current environment.
test('a changed MCLAW_CHROME_PATH reaches the real openMclawBrowser launch seam on renewal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-dynamic-path-'))
  const browserA = join(root, 'browser-A', 'chrome')
  const browserB = join(root, 'browser-B', 'chrome')
  mkdirSync(dirname(browserA), { recursive: true })
  mkdirSync(dirname(browserB), { recursive: true })
  writeFileSync(browserA, '')
  writeFileSync(browserB, '')
  const launches = []
  const launchBrowser = async ({ browser, headless, profilePath }) => {
    launches.push({ browser, headless, profilePath })
    return { browser: cookieBrowser({}), profilePath }
  }
  // openMclawBrowser still runs the real browser-argument and lock setup; only
  // the final openBrowser call is replaced.
  const openLaunch = async (args) => launchBrowser(args)
  try {
    // Production resolver + openMclawBrowser, only the final launch is injected.
    const resolvedA = await requireBrowser({
      platform: process.platform, env: { MCLAW_CHROME_PATH: browserA }, candidates: [],
    })
    expect(resolvedA).toBe(browserA)
    const signin = await openMclawBrowser({
      browser: resolvedA, headless: false, profilePath: join(root, 'profile'), open: openLaunch,
    })
    expect(launches.at(-1)).toMatchObject({ browser: browserA, headless: false })

    // Simulate the user's later config change. Account metadata stays unpinned.
    expect(signin.profilePath).toBe(join(root, 'profile'))
    const resolvedB = await requireBrowser({
      platform: process.platform, env: { MCLAW_CHROME_PATH: browserB }, candidates: [],
    })
    expect(resolvedB).toBe(browserB)
    const renewal = await browserRefreshHarvest({
      profilePath: signin.profilePath, browser: resolvedB, settleMs: 0, open: launchBrowser,
    })
    expect(launches.at(-1)).toMatchObject({ browser: browserB, headless: true, profilePath: signin.profilePath })
    expect(renewal.cookie.value).toBe(TICKET_A)
  } finally {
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
    writeFileSync(join(chromeDir, 'chrome'), '')
    writeFileSync(join(chromeDir, 'google-chrome'), '')
    writeFileSync(join(braveDir, 'brave'), '')
    writeFileSync(join(braveDir, 'brave-browser'), '')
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
    writeFileSync(other, '')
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
    writeFileSync(chromium, '')
    writeFileSync(brave, '')
    // The maintainer's reproduction: directory-only dedupe drops Brave.
    const entries = _internal.browserSelectEntries([chromium, brave])
    expect(entries.map(e => e.label)).toEqual(['Chromium', 'Brave'])
    expect(entries.map(e => e.value)).toEqual([chromium, brave])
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
    writeFileSync(edge, '')
    const plugin = await fakePlugin({ browserCandidates: [edge] })
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('multiple distinct browsers produce a prompt whose first option is automatic', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mclaw-two-browsers-'))
  try {
    const edge = join(root, 'a', 'msedge'), chrome = join(root, 'b', 'chrome')
    mkdirSync(dirname(edge)); mkdirSync(dirname(chrome))
    writeFileSync(edge, ''); writeFileSync(chrome, '')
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
    writeFileSync(chromium, ''); writeFileSync(brave, '')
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
    writeFileSync(chromepp, '')
    writeFileSync(edge, '')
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
    writeFileSync(edge, ''); writeFileSync(chrome, '')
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

test('a pinned executable with healthy permissions renews without substitution', async () => {
  const upstream = fakeUpstream()
  const fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-pinned-valid-'))
  const pinned = join(root, 'chrome')
  writeFileSync(pinned, '')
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
