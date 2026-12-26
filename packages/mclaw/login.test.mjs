// 登录 / 续期：浏览器替身（fake-browser.mjs）+ 本地 fake 上游。覆盖：登录成功
// 存 profile 与手机号；取消（callback 没被调）后定时器收尾关浏览器、放锁；
// 续期只开账号自己的 profile 且校验票的归属，别人的票拒写。
import './nonet.mjs'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, test } from 'bun:test'
import { MclawAuthPlugin, _internal } from './index.mjs'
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

// POSIX 上 requireBrowser/validateBrowserExecutable 会检查 X_OK；writeFileSync
// 默认 0644，只有 Windows 的 F_OK 能过。显式 chmod 不受进程 umask 影响。
function writeExecutableFixture(path, content = '') {
  writeFileSync(path, content, { mode: 0o755 })
  if (process.platform !== 'win32') chmodSync(path, 0o755)
}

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
  const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: Date.now() - 1000, metadata: { apiKey: 'na-old', email: PHONE_A, profile: 'profile-of-A' } }
  const out = await plugin.auth.refresh(auth)
  expect(fb.state.refreshProfiles).toEqual(['profile-of-A'])
  expect(out.access).toBe(TICKET_A)
  expect(out.metadata.apiKey).toBe('na-test-key')
  expect(out.metadata.profile).toBe('profile-of-A')
})

test('续期没有换票且票已过期 → expired，不再每 30s 重试', async () => {
  f = fakeUpstream()
  const past = 'Basic ' + Buffer.from(`pc:13112349239:x|1|RCS|${Date.now() - 1000}|sig`, 'utf8').toString('base64')
  fb = fakeBrowserModule({ ticket: past })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: past, expires: Date.now() - 1000, metadata: { apiKey: 'na-old', email: PHONE_A, profile: 'profile-of-A' } }
  let caught
  try {
    await plugin.auth.refresh(auth)
  } catch (error) {
    caught = error
  }
  expect(caught?.signIn).toBe('expired')
  expect(caught?.message).toContain('重新登录')
})

test('同一张未过期的票 → 退避期内不再开浏览器', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_A, expires: Date.now() - 1000, metadata: { apiKey: 'na-a', email: PHONE_A, profile: 'profile-of-A' } }
  const out = await plugin.auth.refresh(auth)
  expect(out.metadata.browserRefreshAfter).toBeGreaterThan(Date.now())
  const again = await plugin.auth.refresh({ ...auth, metadata: out.metadata })
  expect(again).toEqual({})
  expect(fb.state.refreshes).toBe(1)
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

test('CDP 账号在没有 MCLAW_BROWSER_CDP 时不回退到本机浏览器', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinEnv: {} })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_A, expires: 0, metadata: { email: PHONE_A, browserContextId: 'ctx-a' } }
  let caught
  try { await plugin.auth.refresh(auth) } catch (error) { caught = error }
  expect(caught?.signIn).toBe('expired')
  expect(fb.state.refreshes).toBe(0)
})

test('设置 MCLAW_BROWSER_CDP 后，本机账号仍按原 profile 续期', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module, signinEnv: { MCLAW_BROWSER_CDP: 'http://127.0.0.1:1' } })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_A, expires: 0, metadata: { apiKey: 'na-a', email: PHONE_A, profile: 'profile-of-A' } }
  const out = await plugin.auth.refresh(auth)
  expect(fb.state.refreshProfiles).toEqual(['profile-of-A'])
  expect(out.metadata.profile).toBe('profile-of-A')
})

test('0.5.0 前的老账号（metadata 无 profile）：退回老共享目录续期，成功后钉进 metadata', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_B })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: TICKET_B, expires: Date.now() - 1000, metadata: { apiKey: 'na-b', email: PHONE_B } }
  const out = await plugin.auth.refresh(auth)
  expect(fb.state.refreshProfiles).toEqual([undefined]) // fake 的缺省路径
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

test('用户选 Edge：选项只列真实存在的浏览器，executable 进 harvest 与 metadata，续期沿用', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const root = mkdtempSync(join(tmpdir(), 'mclaw-select-'))
  // 各自独立安装目录：同一目录会被当作同一款浏览器的多个入口。
  const edgeDir = join(root, 'edge'), chromeDir = join(root, 'chrome')
  mkdirSync(edgeDir)
  mkdirSync(chromeDir)
  const edge = join(edgeDir, 'msedge')
  const chrome = join(chromeDir, 'chrome')
  writeExecutableFixture(edge)
  writeExecutableFixture(chrome)
  const candidates = [join(root, 'missing-chromium'), edge, chrome]
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, browserCandidates: candidates,
    signinPrerequisites: async ({ explicit } = {}) => explicit ?? join(root, 'auto-chrome'),
    signinAbortMs: 60_000,
  })
  const method = oauthMethod(plugin)
  expect(method.prompts).toEqual([{ type: 'select', key: 'browser', message: '用哪个浏览器打开登录窗口？',
    options: [
      { label: '自动选择（使用默认配置和浏览器自动检测）', value: _internal.AUTO_BROWSER, hint: '' },
      { label: 'Edge', value: edge, hint: edge },
      { label: 'Chrome', value: chrome, hint: chrome },
    ] }])
  const flow = await method.authorize({ browser: edge })
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
  expect(fb.state.selectedBrowsers).toEqual([edge])
  expect(result.metadata.browser).toBe(edge)
  // 续期必须用同一个浏览器，不静默换成自动探测到的 Chrome
  const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0, metadata: result.metadata }
  await plugin.auth.refresh(auth)
  expect(fb.state.refreshBrowsers).toEqual([edge])
  rmSync(root, { recursive: true, force: true })
})

test('显式选了不存在的浏览器 → authorize failed，不退回自动探测', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module,
    browserCandidates: ['/bin/true'],
    signinPlatform: 'linux', signinEnv: { DISPLAY: ':0' },
    signinAbortMs: 60_000,
  })
  const out = await oauthMethod(plugin).authorize({ browser: '/no/such/edge' })
  expect(out.type).toBe('failed')
  expect(out.error).toContain('你选择的浏览器不存在或不可执行')
  expect(fb.state.harvests).toBe(0)
})

test('老账号 metadata 无 browser → 续期沿用自动探测（不传 executable）', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  const plugin = await MclawAuthPlugin({}, { browserModule: fb.module })
  const auth = { type: 'oauth', refresh: 'browser', access: 'Basic old', expires: 0,
    metadata: { apiKey: 'na-old', email: PHONE_A, profile: 'legacy-profile' } }
  const out = await plugin.auth.refresh(auth)
  expect(out.type).toBeUndefined()
  expect(fb.state.refreshBrowsers).toEqual([undefined])
  expect(out.metadata.browser).toBeUndefined()
})

test('authorize 不需要任何输入：无 prompts，直接开登', async () => {
  f = fakeUpstream()
  fb = fakeBrowserModule({ ticket: TICKET_A })
  // Review #5: with a fake module and empty candidate fixture, no prompt and
  // no host-browser probing; inject prerequisites so this test is only about
  // the prompt, not about which browser exists on the CI machine.
  const plugin = await MclawAuthPlugin({}, {
    browserModule: fb.module, browserCandidates: [],
    signinPrerequisites: async () => {}, signinAbortMs: 60_000,
  })
  const method = oauthMethod(plugin)
  expect(method.prompts).toBeUndefined()
  const flow = await method.authorize()
  expect(flow.opened).toBe(true)
  fb.module.deliverHarvest()
  const result = await flow.callback()
  expect(result.type).toBe('success')
  expect(result.metadata.email).toBe(PHONE_A)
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
  const out = await oauthMethod(plugin).authorize({})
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
