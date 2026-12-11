// 登录 / 续期：浏览器替身（fake-browser.mjs）+ 本地 fake 上游。覆盖：登录成功
// 存 profile 与手机号；取消（callback 没被调）后定时器收尾关浏览器、放锁；
// 续期只开账号自己的 profile 且校验票的归属，别人的票拒写。
import './nonet.mjs'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, test } from 'bun:test'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { startBrowserHarvest } from './browser.mjs'

const { browserName, browserSelectEntries } = _internal
import { fakeUpstream, TICKET_A, TICKET_B, PHONE_A, PHONE_B } from './fake.mjs'
import { fakeBrowserModule } from './fake-browser.mjs'

let f
let fb
afterEach(() => {
  f?.close()
  f = undefined
})
beforeEach(() => _internal.resetModelCache())

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const oauthMethod = (plugin) => plugin.auth.methods[0]

test('登录成功：收割票 + 自动取 key，profile 与掩码手机号进 metadata', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
  const flow = await oauthMethod(plugin).authorize({})
  expect(flow.opened).toBe(true)
  expect(flow.method).toBe('auto')
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
  expect(result.access).toBe(TICKET_A)
  expect(result.refresh).toBe('browser')
  expect(result.metadata.apiKey).toBe('na-test-key')
  expect(result.metadata.email).toBe(PHONE_A)
  expect(result.metadata.profile).toBe(fb.state.openedProfiles[0])
  // 正常收尾：callback 自己关浏览器、放锁，abort 定时器不再动它
  expect(fb.state.closed).toBe(1)
  expect(fb.state.released).toBe(1)
})

test('宿主取消（callback 没被调）→ 定时器到点关浏览器、放 profile 锁', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 30 })
  await oauthMethod(plugin).authorize({})
  // 收割一直挂着（用户没登录完），宿主已经取消：定时器到点应 abort
  await sleep(120)
  expect(fb.state.aborted).toBe(true)
  expect(fb.state.closed).toBeGreaterThanOrEqual(1)
  expect(fb.state.released).toBeGreaterThanOrEqual(1)
})

test('续期：只开账号自己的 profile；票换了 key 跟着刷', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: Date.now() - 1000, metadata: { apiKey: 'na-old', email: PHONE_A, profile: 'profile-of-A', browser: '/opt/edge/msedge' } }
  const out = await plugin.auth.refresh(auth)
  expect(fb.state.refreshProfiles).toEqual(['profile-of-A'])
  // 续期复开 profile 必须用当初登录选的那个浏览器，不能换回默认浏览器。
  expect(fb.state.refreshBrowsers).toEqual(['/opt/edge/msedge'])
  expect(out.access).toBe(TICKET_A)
  expect(out.metadata.apiKey).toBe('na-test-key')
  expect(out.metadata.profile).toBe('profile-of-A')
  expect(out.metadata.browser).toBe('/opt/edge/msedge')
})

test('续期收割到别人的票 → 拒写（expired），绝不张冠李戴', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_B })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_A, expires: Date.now() - 1000, metadata: { apiKey: 'na-a', email: PHONE_A, profile: 'profile-of-A' } }
  let caught
  try {
    await plugin.auth.refresh(auth)
  } catch (error) {
    caught = error
  }
  expect(caught?.signIn).toBe('expired')
  expect(caught?.message).toContain(PHONE_B)
})

test('0.5.0 前的老账号（metadata 无 profile）：退回老共享目录续期，成功后钉进 metadata', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_B })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_B, expires: Date.now() - 1000, metadata: { apiKey: 'na-b', email: PHONE_B } }
  const out = await plugin.auth.refresh(auth)
  expect(fb.state.refreshProfiles).toEqual([undefined]) // fake 的缺省路径
  expect(fb.state.refreshBrowsers).toEqual([undefined]) // 老账号没有浏览器记录 → 自动探测
  expect(out.metadata.profile).toBe('fake-profile-legacy')
  expect(out.metadata.email).toBe(PHONE_B)
})

test('llm key 自动获取失败（网络抖动）→ 登录失败并提示重试，收尾照常', async () => {
  f = fakeUpstream()
  f.route('POST /api/llm/apikey/get', () => new Response('boom', { status: 500 }))
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
  const flow = await oauthMethod(plugin).authorize({})
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('failed')
  expect(result.error).toContain('重新登录')
  expect(fb.state.closed).toBe(1)
  expect(fb.state.released).toBe(1)
})

test('authorize 无需输入也能开登；两个浏览器时带浏览器选择 prompt', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  // 两个都存在的候选（两个 "chrome" 文件验证同名后缀），不依赖测试机装了什么。
  const dirA = mkdtempSync(join(tmpdir(), 'mclaw-list-a-'))
  const dirB = mkdtempSync(join(tmpdir(), 'mclaw-list-b-'))
  const chromeA = join(dirA, 'chrome')
  const chromeB = join(dirB, 'chrome')
  writeFileSync(chromeA, '')
  writeFileSync(chromeB, '')
  fb.module.browserCandidates = () => [chromeA, chromeB]
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
  const method = oauthMethod(plugin)
  expect(Array.isArray(method.prompts)).toBe(true)
  const select = method.prompts.find((p) => p.type === 'select' && p.key === 'browser')
  expect(select).toBeTruthy()
  expect(select.options.length).toBe(2)
  for (const option of select.options) {
    expect(option.hint).toBe(option.value)
    expect(typeof option.label).toBe('string')
    expect(option.label).not.toBe(option.value)
  }
  expect(select.options[0].label).not.toBe(select.options[1].label)
  rmSync(dirA, { recursive: true, force: true })
  rmSync(dirB, { recursive: true, force: true })
  const flow = await method.authorize()
  expect(flow.opened).toBe(true)
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
  expect(result.metadata.email).toBe(PHONE_A)
})

test('一个浏览器或无浏览器时不弹 select（4a：单选项不问）', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  for (const list of [[], [process.execPath]]) {
    fb.module.browserCandidates = () => list
    const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
    const method = oauthMethod(plugin)
    expect(method.prompts.some((p) => p.type === 'select' && p.key === 'browser')).toBe(false)
  }
})

test('用户选的浏览器传进预检（不是候选里的第一个）', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  // 候选里有一个存在；用户选的路径不存在。预检必须按用户选的路径失败，
  // 不能被候选里的第一个掩盖（4a 的测试缝 bug：{ explicit } 被当成字符串丢）。
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, browserCandidates: [process.execPath],
    signinPlatform: 'win32', signinEnv: {}, signinAbortMs: 60_000,
  })
  const out = await oauthMethod(plugin).authorize({ browser: 'C:/no/such/browser.exe' })
  expect(out.type).toBe('failed')
  expect(out.error).toContain('你选择的浏览器不存在')
  expect(fb.state.harvests).toBe(0)
})

test('用户选的浏览器真传到 harvest 那一步', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, signinPrerequisites: async () => {}, signinAbortMs: 60_000,
  })
  const flow = await oauthMethod(plugin).authorize({ browser: process.execPath })
  expect(fb.state.signinBrowsers).toEqual([process.execPath])
  expect(flow.opened).toBe(true)
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
  // 选中的浏览器随账号存进 metadata，续期才找得到同一个浏览器。
  expect(result.metadata.browser).toBe(process.execPath)
})

test('browserName：大小写/空格/平台路径归一化，未知名保持可读', () => {
  const cases = [
    ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Chrome"],
    ["/Applications/Google Chrome.app/Contents/MacOS/google chrome", "Chrome"],
    ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Edge"],
    ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "Edge"],
    ["/Applications/Chromium.app/Contents/MacOS/Chromium", "Chromium"],
    ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "Brave"],
    ["/usr/bin/google-chrome-stable", "Chrome"],
    ["/usr/bin/chromium-browser", "Chromium"],
    ["C:\\Users\\me\\AppData\\Local\\Chromium\\Application\\chrome.exe", "Chromium"],
    ["/usr/bin/firefox", "firefox"],
    ["C:\\tools\\knowledge.exe", "knowledge"],
    ["/opt/my-chrome-tool", "my-chrome-tool"],
  ]
  for (const [path, expected] of cases) expect(browserName(path)).toBe(expected)
})

test('同名两份安装加序号', () => {
  expect(browserSelectEntries(['/a/Google Chrome', '/b/Google Chrome'])).toEqual([
    { label: 'Chrome', value: '/a/Google Chrome', hint: '/a/Google Chrome' },
    { label: 'Chrome 2', value: '/b/Google Chrome', hint: '/b/Google Chrome' },
  ])
})

test('magpie 式取消：callback 立即被调 + signal abort → 立即收尾', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
  // magpie 给 authorize 和 callback 的是两个各自独立的 signal，取消时只 abort
  // callback 的那个。两个入口必须用不同 controller，否则 authorize 的 listener
  // 会替它兜住收尾，callback 就算没接 signal 测试也照样绿，测不出漏接。
  const authorizeController = new AbortController()
  const callbackController = new AbortController()
  // magpie 的时序：authorize 一返回就调 callback(undefined, { signal })，
  // 用户取消/登录超时时 abort signal——收尾必须立刻发生，不等 5 分钟定时器
  const flow = await oauthMethod(plugin).authorize({}, { signal: authorizeController.signal })
  const done = flow.callback(undefined, { signal: callbackController.signal })
  await sleep(10)
  expect(fb.state.aborted).toBe(false)
  callbackController.abort() // 只取消 callback；authorize 的 signal 保持 alive
  const result = await done
  expect(authorizeController.signal.aborted).toBe(false) // 确实没碰另一个入口
  expect(result.type).toBe('failed')
  expect(fb.state.aborted).toBe(true)
  expect(fb.state.closed).toBeGreaterThanOrEqual(1)
  expect(fb.state.released).toBeGreaterThanOrEqual(1)
})

test('authorize 时 signal 已是 aborted → 直接收尾不开流程', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinAbortMs: 60_000 })
  const controller = new AbortController()
  controller.abort()
  await oauthMethod(plugin).authorize({}, { signal: controller.signal })
  await sleep(10)
  expect(fb.state.aborted).toBe(true)
  expect(fb.state.closed).toBeGreaterThanOrEqual(1)
  expect(fb.state.released).toBeGreaterThanOrEqual(1)
})

// 浏览器/图形界面预检发生在 authorize、返回 opened:true 之前（#825 的修法）：
// 失败时宿主拿到 type:'failed'，绝不能先说「窗口已弹出」再在 callback 里报错。
test('预检失败（找不到浏览器）→ authorize 直接 failed，不开 harvest', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  // 注入「有图形界面的 Linux + 空候选」：否则无头 CI 上会先撞上无 DISPLAY
  // 预检，测不到浏览器那条分支。两条预检各自可确定性触发。
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, browserCandidates: [], signinAbortMs: 60_000,
    signinPlatform: 'linux', signinEnv: { DISPLAY: ':0' },
  })
  const method = oauthMethod(plugin)
  expect(method.prompts.some((p) => p.type === 'select' && p.key === 'browser')).toBe(false)
  const out = await method.authorize({})
  expect(out.type).toBe('failed')
  expect(out.error).toContain('找不到可用的 Chrome')
  expect(out.opened).toBeUndefined()
  expect(fb.state.harvests).toBe(0)
})

test('预检失败（Linux 无 DISPLAY）→ authorize 直接 failed，不开 harvest', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  // 走真实预检（不是抛错桩）：即使给一个存在的浏览器，无 DISPLAY 也要先拒绝。
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, browserCandidates: ['/bin/true'],
    signinPlatform: 'linux', signinEnv: {},
  })
  const out = await oauthMethod(plugin).authorize({})
  expect(out.type).toBe('failed')
  expect(out.error).toContain('没有图形界面')
  expect(fb.state.harvests).toBe(0)
})

test('预检通过（注入可执行候选）→ 正常开 harvest，instructions 不再谎报已弹出', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module,
    signinPrerequisites: async () => {},
    signinAbortMs: 60_000,
  })
  const flow = await oauthMethod(plugin).authorize({})
  expect(flow.opened).toBe(true)
  expect(flow.instructions).toContain('专用浏览器窗口')
  expect(flow.instructions).toContain('不需要手动关窗')
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
})

test('browser select dedupes real paths before counting', () => {
  const dirA = mkdtempSync(join(tmpdir(), 'mclaw-dedupe-a-'))
  const dirB = mkdtempSync(join(tmpdir(), 'mclaw-dedupe-b-'))
  try {
    const chromeA = join(dirA, 'chrome')
    const chromeLink = join(dirA, 'google-chrome')
    const chromeB = join(dirB, 'chrome')
    writeFileSync(chromeA, '')
    symlinkSync(chromeA, chromeLink)
    writeFileSync(chromeB, '')
    expect(browserSelectEntries([chromeA, chromeLink, chromeB])).toEqual([
      { label: 'Chrome', value: chromeA, hint: chromeA },
      { label: 'Chrome 2', value: chromeB, hint: chromeB },
    ])
  } finally {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test('browser select dedupes differently-named links to one real file (#2319)', () => {
  // Yetone's remaining note on #1437: the same-name dedup above would still
  // pass with realpath dedup removed. Two different names for one binary —
  // e.g. /usr/bin/chromium symlinked to google-chrome — must be one button.
  const dir = mkdtempSync(join(tmpdir(), 'mclaw-dedupe-real-'))
  try {
    const chrome = join(dir, 'chrome')
    const chromium = join(dir, 'chromium')
    writeFileSync(chrome, '')
    symlinkSync(chrome, chromium)
    expect(browserSelectEntries([chrome, chromium])).toEqual([
      { label: 'Chrome', value: chrome, hint: chrome },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('startBrowserHarvest hands the picked browser to open', async () => {
  const seen = []
  const harvest = startBrowserHarvest({
    browser: '/opt/edge/msedge',
    open: async ({ browser }) => {
      seen.push(browser)
      throw new Error('stop here')
    },
  })
  await expect(harvest.promise).rejects.toThrow(/stop here/)
  expect(seen).toEqual(['/opt/edge/msedge'])
})
