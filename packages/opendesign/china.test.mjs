import { test, expect, mock, afterEach } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { OpenDesignCNAuthPlugin, _internal as I } from './china.mjs'
import { OpenDesignAuthPlugin } from './index.mjs'
import { MODELS_CN, IMAGE_MODELS_CN, VIDEO_MODELS_CN } from './models-cn.mjs'

// bun test runs every package's files in one process: restore the fetch a
// test stubbed, as index.test.mjs does.
const realFetch = globalThis.fetch
afterEach(() => {
  mock.restore()
  globalThis.fetch = realFetch
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const LINK = 'https://api.opendesign.cn/v1'
const ORIGIN = 'https://api.opendesign.cn'
const ID = 'opendesign-cn'

async function configOf(fn = OpenDesignCNAuthPlugin) {
  const hooks = await fn({})
  const cfg = { provider: {} }
  await hooks.config(cfg)
  return { hooks, cfg }
}

test('config registers only opendesign-cn: 24 text, 3 image and 7 video models of China tables', async () => {
  const { cfg } = await configOf()
  expect(Object.keys(cfg.provider)).toEqual([ID])
  const p = cfg.provider[ID]
  expect(p.name).toBe('Open Design 中国站')
  expect(p.api).toBe(LINK)
  expect(p.npm).toBe('@ai-sdk/openai-compatible')
  expect(Object.keys(MODELS_CN)).toHaveLength(24)
  expect(Object.keys(p.models)).toHaveLength(34)
  expect(p.models['deepseek-v4.1-flash-1214']).toBeDefined()
  expect(p.models['wan3.0-video']).toBeDefined()
  expect(p.models['claude-haiku-5.5']).toBeUndefined()
  expect(p.models['gpt-6-luna']).toBeUndefined()
  expect(p.models['seedream-5.0']).toBeUndefined()
  expect(p.models['nano-banana-2']).toBeUndefined()
  expect(p.models['gpt-image-2']).toBeUndefined()
  expect(p.models['byteplus-tts-2']).toBeUndefined()
  expect(p.models['tripo-3.0']).toBeUndefined()
  expect(p.models['seedream-5.5'].capabilities.output).toMatchObject({ image: true, text: false })
  // edits and reference uploads are not wired this cut: not advertised
  expect(p.models['seedream-5.5'].capabilities.max_input_images).toBeUndefined()
  expect(p.models['seedream-5.5'].capabilities.input).toMatchObject({ text: true, image: false })
  expect(p.models['seedream-5.5'].supported_endpoint_types).toEqual(['image-generation'])
  expect(p.models['seedream-5.5'].capabilities.toolcall).toBe(false)
  expect(p.models['magi-2'].capabilities.output).toMatchObject({ video: true, text: false })
  expect(p.models['magi-2'].capabilities.input).toMatchObject({ text: true, image: false, video: false })
  expect(p.models['magi-2'].modalities.output).toEqual(['video'])
  expect(p.models['magi-2'].capabilities.toolcall).toBe(false)
  expect(VIDEO_MODELS_CN['magi-2'].max).toBe(30)
  expect(IMAGE_MODELS_CN['seedream-5.5'].capabilities.sizes.values).toEqual(['1K', '1.5K', '2K'])
})

test('both plugins share one package without changing the international provider', async () => {
  const intl = await OpenDesignAuthPlugin({})
  const cn = await OpenDesignCNAuthPlugin({})
  const cfg = { provider: {} }
  await intl.config(cfg)
  await cn.config(cfg)
  expect(Object.keys(cfg.provider).sort()).toEqual(['opendesign', 'opendesign-cn'])
  expect(cfg.provider.opendesign.api).toBe('https://amr-link.open-design.ai/v1')
  expect(cfg.provider[ID].api).toBe(LINK)
  expect(Object.keys(cfg.provider.opendesign.models)).toHaveLength(29)
  expect(cfg.provider.opendesign.models['deepseek-v4.1-flash-1214']).toBeDefined()
  expect(cfg.provider[ID].models['deepseek-v4.1-flash-1214']).toBeDefined()
})

test('the text seed carries the China gateway limits and the documented levels', () => {
  const m = I.seed()['deepseek-v4.1-flash']
  expect(m.name).toBe('DeepSeek V4.1 Flash 1214')
  expect(m.limit).toEqual({ context: 1048000, output: 32000 })
  expect(m.modalities).toEqual({ input: ['text', 'image', 'video'], output: ['text'] })
  expect(m.reasoning).toBe(true)
  expect(m.attachment).toBe(true)
  expect(m.tool_call).toBe(true)
  expect(m.api).toEqual({ npm: '@ai-sdk/openai-compatible' })
  expect(m.provider).toEqual({ npm: '@ai-sdk/openai-compatible' })
  expect(Object.keys(m.variants)).toEqual(['low', 'medium', 'high', 'max'])
  expect(m.variants.high).toEqual({ reasoningEffort: 'high' })
  expect(m).not.toHaveProperty('rate')
  expect(m).not.toHaveProperty('also')
  expect(I.seed()['deepseek-v4-flash'].limit.output).toBe(32000)
  expect(I.seed()['deepseek-v4.1-flash-eco'].limit.output).toBe(128000)
  expect(I.seed()['hy4'].limit.output).toBe(64000)
  expect(I.seed()['deepseek-v4-pro'].attachment).toBe(false)
  expect(I.seed()['deepseek-v4.1-flash-1214'].limit).toEqual({ context: 1048000, output: 32000 })
  expect(I.seed()['claude-haiku-5.5']).toBeUndefined()
  expect(I.seed()['kimi-k3']).toBeDefined()
  expect(Object.keys(I.seed()['qwen4-max'].variants)).toEqual(['none', 'low', 'medium', 'high'])
})

test('sign-in offers the China device flow first and a pasted key second', async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  expect(hooks.auth.provider).toBe(ID)
  expect(hooks.auth.methods.map((m) => m.type)).toEqual(['oauth', 'api', 'oauth'])
  expect(typeof hooks.auth.methods[0].authorize).toBe('function')
  expect(hooks.auth.methods[0].label).toContain('中国站')
  expect(hooks.auth.methods[1].authorize).toBeUndefined()
  expect(hooks.auth.methods[1].placeholder).not.toContain('sk-amr')
  expect(hooks.auth.methods[2].label).toContain('指定工作区')
  expect(typeof hooks.auth.methods[2].authorize).toBe('function')
  expect(hooks.auth.methods[2].prompts[0].key).toBe('workspace')
  expect(typeof hooks.auth.usage).toBe('function')
  expect(hooks.action).toBeUndefined()
})

test('loader returns the China base URL, runtime key and a fetch for video', async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  const a = await hooks.auth.loader(async () => ({ type: 'oauth', access: 'sk-cn-key', control: 'vela_ctrl_cn' }))
  expect(a.baseURL).toBe(LINK)
  expect(a.apiKey).toBe('sk-cn-key')
  expect(typeof a.fetch).toBe('function')
  expect(await hooks.auth.loader(async () => ({ type: 'api', key: '  cn-key  ' }))).toMatchObject({ baseURL: LINK, apiKey: 'cn-key' })
  expect(await hooks.auth.loader(async () => ({ type: 'api', key: 'vela_ctrl_x' }))).toEqual({})
  expect(await hooks.auth.loader(async () => null)).toEqual({})
  expect(await hooks.auth.loader(async () => { throw new Error('none') })).toEqual({})
})

test('authOf keeps both China keys; a control key is not a runtime key', () => {
  const got = I.authOf({ id: 'u1', email: 'ada@example.com', name: 'Ada' }, { runtimeKey: 'sk-cn-b', controlKey: 'vela_ctrl_a' })
  expect(got).toMatchObject({ type: 'success', refresh: '', expires: 0, access: 'sk-cn-b', control: 'vela_ctrl_a', accountId: 'ada@example.com', email: 'ada@example.com', uid: 'u1' })
  // phone accounts: the generated placeholder email is not a display name
  const phone = I.authOf({ id: 'u2', email: 'u_abc123@phone.opendesign.invalid', name: '科比 布莱恩特' }, { runtimeKey: 'sk-cn-b', controlKey: 'vela_ctrl_a' })
  expect(phone).toMatchObject({ accountId: '科比 布莱恩特', name: '科比 布莱恩特', uid: 'u2', access: 'sk-cn-b', control: 'vela_ctrl_a' })
  expect(phone.email).toBeUndefined()
  expect(I.pinned(phone, { id: 'w1', name: '团队' }).accountId).toBe('科比 布莱恩特 · 团队')
  expect(I.authOf({}, { runtimeKey: 'sk-cn-b' })).toBe(null)
  expect(I.runtimeKeyOf({ key: 'vela_ctrl_a' })).toBe('')
  expect(I.controlKeyOf({ control: 'vela_ctrl_a' })).toBe('vela_ctrl_a')
  expect(I.controlKeyOf({ access: 'sk-cn-b' })).toBe('')
})

test('startDevice posts the China device authorization and waitForDevice takes both keys', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null })
    if (calls.length === 1) return json({ deviceId: 'd1', deviceSecret: 's1', userCode: 'ABC123', activationUrl: 'https://opendesign.cn/cloud/cli/activate?deviceId=d1&userCode=ABC123', expiresAt: new Date(Date.now() + 600000).toISOString() }, 201)
    if (calls.length === 2) return json({ status: 'pending', controlKey: null, runtimeKey: null, user: null })
    return json({ status: 'approved', controlKey: 'vela_ctrl_a', runtimeKey: 'sk-cn-b', user: { id: 'u1', email: 'ada@example.com' } })
  }
  const d = await I.startDevice({ host: () => 'pc1' })
  expect(calls[0].url).toBe(ORIGIN + '/api/v1/cli/device-authorizations')
  expect(calls[0].method).toBe('POST')
  expect(calls[0].body).toEqual({ cliVersion: '0.1.4', host: 'pc1', profile: 'prod' })
  expect(d).toMatchObject({ deviceId: 'd1', deviceSecret: 's1', userCode: 'ABC123' })
  const got = await I.waitForDevice(d, { sleep: async () => {} })
  expect(got).toMatchObject({ access: 'sk-cn-b', control: 'vela_ctrl_a', accountId: 'ada@example.com', uid: 'u1' })
  expect(calls[1].url).toBe(ORIGIN + '/api/v1/cli/device-authorizations/d1/token')
  expect(calls[1].body).toEqual({ deviceSecret: 's1' })
})

test('waitForDevice says when the code expired or was refused', async () => {
  globalThis.fetch = async () => json({ status: 'expired' })
  await expect(I.waitForDevice({ deviceId: 'd1', deviceSecret: 's1', interval: 0, until: Date.now() + 5000 }, { sleep: async () => {} })).rejects.toThrow(/expired/)
  globalThis.fetch = async () => json({ error: 'invalid_device_secret' }, 401)
  await expect(I.waitForDevice({ deviceId: 'd2', deviceSecret: 's2', interval: 0, until: Date.now() + 5000 }, { sleep: async () => {} })).rejects.toThrow(/no longer valid/)
})

test('deviceSignIn hands back the approval page and callback that finishes with the account', async () => {
  const start = async () => ({ url: 'https://opendesign.cn/cloud/cli/activate?deviceId=d1&userCode=ABC123', userCode: 'ABC123' })
  const wait = async () => ({ type: 'success', access: 'sk-cn-b', control: 'vela_ctrl_a', accountId: 'ada@example.com', uid: 'u1' })
  const r = await I.deviceSignIn('', { start, wait })
  expect(r.url).toContain('opendesign.cn/cloud/cli/activate')
  expect(r.method).toBe('auto')
  const got = await r.callback()
  expect(got).toMatchObject({ access: 'sk-cn-b', control: 'vela_ctrl_a', accountId: 'ada@example.com' })
  const failed = await I.deviceSignIn('', { start, wait: async () => { throw new Error('nope') } })
  expect(await failed.callback()).toEqual({ type: 'failed', error: 'nope' })
})

test('allowances map the Coding Plan windows shortest first', () => {
  const plan = { eligible: true, tier: 'go', windows: [
    { durationSeconds: 604800, usedCredits: '16251', limitCredits: '150000', resetsAt: '2026-10-18T06:36:14.000Z' },
    { durationSeconds: 18000, usedCredits: '16251', limitCredits: '50000', resetsAt: '2026-10-11T11:36:14.000Z' },
  ] }
  expect(I.allowances(plan)).toEqual([
    { name: '5 hours', used: 32.5, span: 18000, resetsAt: '2026-10-11T11:36:14.000Z', display: '16.3k / 50k credits', amount: 16251, limit: 50000, unit: 'credits' },
    { name: '7 days', used: 10.8, span: 604800, resetsAt: '2026-10-18T06:36:14.000Z', display: '16.3k / 150k credits', amount: 16251, limit: 150000, unit: 'credits' },
  ])
  expect(I.allowances({ windows: [{ durationSeconds: 18000, usedCredits: '0', limitCredits: '0' }] })).toEqual([])
})

test('usage reads the China control plane: preflight windows, wallet, reset cards', async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  const urls = []
  globalThis.fetch = async (url) => {
    const u = new URL(String(url)); urls.push(u.pathname)
    if (u.pathname === '/api/v1/workspaces/current') return json({ workspaceId: 'w1' })
    if (u.pathname === '/api/v1/workspaces/w1/billing/preflight') return json({ balanceUsd: '1.5000', codingPlan: { eligible: true, tier: 'go', windows: [{ durationSeconds: 18000, usedCredits: '0', limitCredits: '50000', resetsAt: '2026-12-25T00:00:00.000Z' }] } })
    if (u.pathname === '/api/v1/billing/summary') return json({ membershipTier: 'go', subscriptionCurrentPeriodEnd: '2027-01-01T00:00:00.000Z', subscriptionStatus: 'active', subscriptionCancelAtPeriodEnd: false })
    if (u.pathname === '/api/v1/reset-cards') return json({ items: [{ id: 'c1', state: 'available', sourceLabel: 'invite', expiresAt: '2027-02-01T00:00:00.000Z' }] })
    return json({}, 404)
  }
  const out = await hooks.auth.usage(async () => ({ type: 'oauth', access: 'sk-cn-b', control: 'vela_ctrl_a', email: 'ada@example.com', uid: 'u1' }))
  expect(out.plan).toBe('Design Plan Go')
  expect(out.balance).toBe('$1.50')
  expect(out.user).toBe('ada@example.com')
  expect(out.signIn).toBe('kept')
  expect(out.windows).toHaveLength(1)
  expect(out.windows[0]).toMatchObject({ name: '5 hours', used: 0, span: 18000, amount: 0, limit: 50000 })
  expect(out.until).toBe('2027-01-01T00:00:00.000Z')
  expect(out.resets.count).toBe(1)
  expect(out.resets.each).toEqual([{ id: 'c1', until: '2027-02-01T00:00:00.000Z' }])
  expect(urls).toContain('/api/v1/billing/summary')
  expect(urls.every((p) => p.startsWith('/api/v1/'))).toBe(true)
})

test('usage without a control key explains it; 401/403 marks the sign-in expired', async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  const none = await hooks.auth.usage(async () => ({ type: 'api', key: 'sk-only' }))
  expect(none.error).toContain('API key')
  expect(none.signIn).toBe('kept')
  globalThis.fetch = async () => json({ error: 'unauthenticated' }, 401)
  const bad = await hooks.auth.usage(async () => ({ type: 'oauth', access: 'sk-a', control: 'vela_ctrl_a' }))
  expect(bad.signIn).toBe('expired')
})

test('usage with magpie card actions lists use-reset and help; help opens the China page', async () => {
  const stateDirectory = join(tmpdir(), 'odcn-card-actions-' + randomUUID())
  const withActions = await OpenDesignCNAuthPlugin({ magpie: { cardActions: true }, stateDirectory })
  globalThis.fetch = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/api/v1/workspaces/current') return json({ workspaceId: 'w1' })
    if (u.pathname === '/api/v1/workspaces/w1/billing/preflight') return json({ balanceUsd: '1.5000', codingPlan: { eligible: true, tier: 'go', windows: [] } })
    if (u.pathname === '/api/v1/billing/summary') return json({ membershipTier: 'go' })
    if (u.pathname === '/api/v1/reset-cards') return json({ items: [{ id: 'c1', state: 'available', expiresAt: '2027-02-01T00:00:00.000Z' }] })
    return json({}, 404)
  }
  const auth = { type: 'oauth', access: 'sk-cn-b', control: 'vela_ctrl_a', accountId: 'ada@example.com', uid: 'u1' }
  const out = await withActions.auth.usage(async () => auth)
  expect(out.actions).toHaveLength(2)
  expect(out.actions[0].label).toContain('Use a reset card')
  expect(out.actions[1]).toMatchObject({ id: 'reset-cards-help', label: 'Get reset cards · 获取重置卡' })
  expect(out.actions[0].confirm).toContain('Spend 1 of the 1 reset card')
  // without magpie's switch: no actions are listed, and a spend is refused
  const plain = await OpenDesignCNAuthPlugin({})
  const out2 = await plain.auth.usage(async () => auth)
  expect(out2.actions).toBeUndefined()
  await expect(withActions.auth.action(async () => auth, {}, { id: 'reset-cards-help' })).resolves.toEqual({ url: 'https://opendesign.cn/cloud/dashboard#od-modal=reset-cards' })
  await expect(plain.auth.action(async () => auth, {}, { id: 'use-reset' })).rejects.toThrow(/card actions/)
})

test('models reads the China catalog with the runtime key and classifies text, image and video', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) })
    if (String(url).endsWith('/api/v1/media/models')) return json({ models: [{ id: 'seedream-5.5' }, { id: 'wan3.0-video' }] })
    return json({ object: 'list', data: [
      { id: 'deepseek-v4.1-flash', context_length: 1048000, max_completion_tokens: 32000, supports_reasoning: true, metadata: { context_budget: 232000, output_budget: 32000, context_limit: 1048000 }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
      { id: 'deepseek-v4.1-flash-1214', context_length: 1048000, max_completion_tokens: 32000, supports_reasoning: true, architecture: { input_modalities: ['text', 'image', 'video'], output_modalities: ['text'] } },
      { id: 'glm-5.4', context_length: 1048000, max_completion_tokens: 32000, metadata: { context_budget: 232000 }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
      { id: 'seedream-5.5', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] } },
      { id: 'wan3.0-video', architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] } },
      { id: 'minimax-m4' },
    ] })
  }
  const out = await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })
  expect(calls.map((c) => c.url).sort()).toEqual(['https://api.opendesign.cn/api/v1/media/models', 'https://api.opendesign.cn/v1/models'])
  for (const c of calls) expect(c.headers.get('authorization')).toBe('Bearer cn-key')
  expect(Object.keys(out)).toEqual(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1214', 'glm-5.4', 'seedream-5.5', 'wan3.0-video'])
  const ds = out['deepseek-v4.1-flash']
  expect(ds.limit).toEqual({ context: 1048000, output: 32000 })
  expect(ds.capabilities).toMatchObject({ reasoning: true, attachment: true, input: { text: true, image: true, video: true }, output: { text: true, image: false } })
  expect(Object.keys(ds.variants)).toEqual(['low', 'medium', 'high', 'max'])
  const dated = out['deepseek-v4.1-flash-1214']
  expect(dated.limit).toEqual({ context: 1048000, output: 32000 })
  expect(dated.name).toContain('DeepSeek V4.1 Flash 1214')
  const img = out['seedream-5.5']
  expect(img.capabilities).toMatchObject({ toolcall: false, reasoning: false, output: { image: true, text: false } })
  expect(img.capabilities.max_input_images).toBeUndefined()
  const vid = out['wan3.0-video']
  expect(vid.capabilities).toMatchObject({ toolcall: false, output: { video: true, text: false } })
  expect(vid.capabilities.input).toMatchObject({ text: true, image: false, video: false })
  expect(img.capabilities.max_input_images).toBeUndefined()
  expect(img.capabilities.input).toMatchObject({ text: true, image: false })
  expect(vid.api).toEqual({ id: 'wan3.0-video', url: LINK, npm: '@ai-sdk/openai-compatible' })
})

test('the media catalog of the plan decides whether image and video rows are served', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  const body = { object: 'list', data: [
    { id: 'deepseek-v4.1-flash', context_length: 1048000, max_completion_tokens: 32000, supports_reasoning: true, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'seedream-5.5', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] } },
    { id: 'wan3.0-video', architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] } },
  ] }
  let mediaReply = { status: 200, body: { models: [] } }
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/v1/media/models')) return new Response(JSON.stringify(mediaReply.body), { status: mediaReply.status, headers: { 'content-type': 'application/json' } })
    return json(body)
  }
  // a Go Coding Plan: the media catalog names nothing, the /v1/models rows stay out
  const go = await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })
  expect(Object.keys(go)).toEqual(['deepseek-v4.1-flash'])
  // a plan whose media catalog names the two: they are served
  mediaReply = { status: 200, body: { models: [{ id: 'seedream-5.5' }, { id: 'wan3.0-video' }] } }
  const plus = await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })
  expect(Object.keys(plus).sort()).toEqual(['deepseek-v4.1-flash', 'seedream-5.5', 'wan3.0-video'])
  // a refused media read denies them, a 500 keeps what /v1/models listed
  mediaReply = { status: 403, body: { error: 'tier_request_kind_not_entitled' } }
  expect(Object.keys(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } }))).toEqual(['deepseek-v4.1-flash'])
  mediaReply = { status: 500, body: { error: 'boom' } }
  expect(Object.keys(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })).sort()).toEqual(['deepseek-v4.1-flash', 'seedream-5.5', 'wan3.0-video'])
})

test('a 401 or 403 marks the sign-in expired and never returns the previous list', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  for (const status of [401, 403]) {
    const key = 'sk-cn-secret-key'
    globalThis.fetch = async () => json({ error: { code: 'invalid_api_key', message: 'bad key ' + key } }, status)
    let err
    try { await hooks.provider.models(given, { auth: { type: 'api', key } }) } catch (e) { err = e }
    expect(err).toBeDefined()
    expect(err.signIn).toBe('expired')
    expect(err.message).not.toContain(key)
  }
})

test('no key, a network error, a 500 and a malformed catalog return the given list unchanged', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  const previous = given.models
  let called = false
  globalThis.fetch = async () => { called = true; throw new Error('must not fetch without a key') }
  expect(await hooks.provider.models(given, {})).toBe(previous)
  expect(called).toBe(false)
  globalThis.fetch = async () => { throw new Error('network down') }
  expect(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })).toBe(previous)
  for (const make of [
    () => json({ error: { message: 'boom' } }, 500),
    () => new Response('{not json', { status: 200 }),
    () => json({ data: {} }),
  ]) {
    globalThis.fetch = async () => make()
    expect(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })).toBe(previous)
  }
})

test('a readable but empty catalog is authoritative: the account is served no models', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  for (const make of [
    () => json({ object: 'list', data: [] }),
    () => json({ data: [{ id: 'brand-new-model' }] }),
    () => json({ data: [{ id: 'minimax-m4' }, { id: 'tripo-3.0' }] }),
  ]) {
    globalThis.fetch = async () => make()
    expect(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })).toEqual({})
  }
})

test('a plan whose media catalog is empty is served no model when only media rows are listed', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/v1/media/models')) return json({ models: [] })
    return json({ data: [
      { id: 'seedream-5.5', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
      { id: 'wan3.0-video', architecture: { input_modalities: ['text'], output_modalities: ['video'] } },
    ] })
  }
  expect(await hooks.provider.models(given, { auth: { type: 'api', key: 'cn-key' } })).toEqual({})
})

test('models sends the chosen China workspace on x-vela-workspace-id', async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  let seen
  globalThis.fetch = async (url, init) => { seen = new Headers(init?.headers); return json({ data: [{ id: 'glm-5.3', context_length: 1048000, max_completion_tokens: 32000 }] }) }
  await hooks.provider.models(given, { auth: { type: 'oauth', access: 'sk-cn-key', control: 'vela_ctrl_a', workspace: { id: 'w9', name: 'Team' } } })
  expect(seen.get('x-vela-workspace-id')).toBe('w9')
  await hooks.provider.models(given, { auth: { type: 'oauth', access: 'sk-cn-key', control: 'vela_ctrl_a' } })
  expect(seen.get('x-vela-workspace-id')).toBeNull()
})
test('loader sends the chosen workspace on chat, images and every video call; none when no workspace was chosen', async () => {
  const { hooks } = await configOf()
  const seen = []
  globalThis.fetch = async (url, init) => {
    const href = url instanceof Request ? url.url : String(url)
    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined))
    seen.push({ url: href, method: String(init?.method ?? (url instanceof Request ? url.method : 'GET')).toUpperCase(), headers })
    const u = new URL(href)
    if (u.pathname === '/api/v1/media/videos/tasks') return json({ task_id: 't1', status: 'queued' }, 202)
    if (u.pathname === '/api/v1/media/videos/tasks/t1/content') return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
    if (u.pathname === '/api/v1/media/videos/tasks/t1') return json({ task_id: 't1', status: 'succeeded', model: 'magi-2' })
    return json({ ok: true })
  }
  const call = { authorization: 'Bearer sk-cn-key', 'content-type': 'application/json', 'x-keep': 'me' }
  const loader = await hooks.auth.loader(async () => ({ type: 'oauth', access: 'sk-cn-key', control: 'vela_ctrl_a', workspace: { id: 'w9', name: 'Team' } }))
  await loader.fetch('https://api.opendesign.cn/v1/chat/completions', { method: 'POST', headers: call, body: '{}' })
  await loader.fetch('https://api.opendesign.cn/v1/images/generations', { method: 'POST', headers: call, body: '{}' })
  const created = await (await loader.fetch('https://api.opendesign.cn/v1/videos', { method: 'POST', headers: call, body: JSON.stringify({ model: 'magi-2', prompt: 'a clip', duration: 8 }) })).json()
  expect(created.object).toBe('video')
  const got = await (await loader.fetch('https://api.opendesign.cn/v1/videos/' + created.id, { method: 'GET', headers: { authorization: 'Bearer sk-cn-key' } })).json()
  expect(got.status).toBe('completed')
  const content = await loader.fetch('https://api.opendesign.cn/v1/videos/' + created.id + '/content', { method: 'GET', headers: { authorization: 'Bearer sk-cn-key' } })
  expect(content.status).toBe(200)
  // a Request input carries its headers in the Request itself
  await loader.fetch(new Request('https://api.opendesign.cn/v1/chat/completions', { method: 'POST', headers: call, body: '{}' }))
  // a request to another host is passed through untouched
  await loader.fetch('https://elsewhere.example/v1/chat/completions', { method: 'POST', headers: call, body: '{}' })
  expect(seen.map((s) => s.url)).toEqual([
    'https://api.opendesign.cn/v1/chat/completions',
    'https://api.opendesign.cn/v1/images/generations',
    'https://api.opendesign.cn/api/v1/media/videos/tasks',
    'https://api.opendesign.cn/api/v1/media/videos/tasks/t1',
    'https://api.opendesign.cn/api/v1/media/videos/tasks/t1/content',
    'https://api.opendesign.cn/v1/chat/completions',
    'https://elsewhere.example/v1/chat/completions',
  ])
  for (const s of seen.slice(0, 6)) {
    expect(s.headers.get('x-vela-workspace-id')).toBe('w9')
    expect(s.headers.get('authorization')).toBe('Bearer sk-cn-key')
  }
  expect(seen[0].headers.get('x-keep')).toBe('me')
  expect(seen[0].headers.get('content-type')).toBe('application/json')
  expect(seen[6].headers.get('x-vela-workspace-id')).toBeNull()
  expect(call['x-vela-workspace-id']).toBeUndefined()
  // an account signed in without a chosen workspace sends no workspace header
  seen.length = 0
  const plain = await hooks.auth.loader(async () => ({ type: 'oauth', access: 'sk-cn-key', control: 'vela_ctrl_a' }))
  await plain.fetch('https://api.opendesign.cn/v1/chat/completions', { method: 'POST', headers: call, body: '{}' })
  const made = await (await plain.fetch('https://api.opendesign.cn/v1/videos', { method: 'POST', headers: call, body: JSON.stringify({ model: 'magi-2', prompt: 'a clip', duration: 8 }) })).json()
  await plain.fetch('https://api.opendesign.cn/v1/videos/' + made.id, { method: 'GET', headers: { authorization: 'Bearer sk-cn-key' } })
  await plain.fetch('https://api.opendesign.cn/v1/videos/' + made.id + '/content', { method: 'GET', headers: { authorization: 'Bearer sk-cn-key' } })
  expect(seen.map((s) => s.url)).toEqual([
    'https://api.opendesign.cn/v1/chat/completions',
    'https://api.opendesign.cn/api/v1/media/videos/tasks',
    'https://api.opendesign.cn/api/v1/media/videos/tasks/t1',
    'https://api.opendesign.cn/api/v1/media/videos/tasks/t1/content',
  ])
  for (const s of seen) {
    expect(s.headers.get('x-vela-workspace-id')).toBeNull()
    expect(s.headers.get('authorization')).toBe('Bearer sk-cn-key')
  }
})

test('video requests translate into the China task API and validate China ranges', () => {
  const ok = I.videoRequest({ model: 'magi-2', prompt: 'a test clip', duration: 8, resolution: '1080p' })
  expect(ok.error).toBeUndefined()
  expect(ok.payload).toEqual({ model: 'magi-2', prompt: 'a test clip', duration: 8, resolution: '1080p' })
  expect(I.videoRequest({ model: 'magi-2', prompt: 'x', duration: 31 }).error).toMatch(/between 4 and 30/)
  expect(I.videoRequest({ model: 'seedream-5.5', prompt: 'x' }).error).toMatch(/unknown Open Design China video model/)
  expect(I.videoRequest({ model: 'magi-2' }).error).toBe('prompt is required')
})

test('videoRequest reads the OpenAI fields magpie sends: seconds, size and generate_audio', () => {
  // what magpie's gateway sends: seconds as a string, size as a ratio or a resolution
  const a = I.videoRequest({ model: 'magi-2', prompt: 'p', seconds: '8', size: '16:9' })
  expect(a.error).toBeUndefined()
  expect(a.payload.duration).toBe(8)
  expect(a.payload.ratio).toBe('16:9')
  expect(a.payload.resolution).toBeUndefined()
  const b = I.videoRequest({ model: 'doubao-seedance-2-0-260128', prompt: 'p', seconds: '6', size: '1280x720' })
  expect(b.error).toBeUndefined()
  // WIDTHxHEIGHT picks the nearest ratio only, as on the international handler; resolution needs size '720p'
  expect(b.payload).toMatchObject({ duration: 6, ratio: '16:9' })
  expect(b.payload.resolution).toBeUndefined()
  expect(I.videoRequest({ model: 'doubao-seedance-2-0-260128', prompt: 'p', seconds: '6', size: '720p' }).payload).toMatchObject({ duration: 6, resolution: '720p' })
  const c = I.videoRequest({ model: 'wan3.0-video', prompt: 'p', seconds: '6', size: '720p', ratio: 'auto', generate_audio: 'true' })
  expect(c.payload).toMatchObject({ duration: 6, resolution: '720p', ratio: 'adaptive', generate_audio: true })
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', size: '4K' }).error).toMatch(/resolution must be one of 1080p/)
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', seconds: '2' }).error).toMatch(/between 4 and 30/)
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', seconds: '8.5' }).error).toMatch(/between 4 and 30/)
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', size: 'huge' }).error).toMatch(/size must be/)
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', generate_audio: false }).error).toMatch(/MAGI-2 always generates native synchronized audio/)
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', generate_audio: 'maybe' }).error).toMatch(/generate_audio must be true or false/)
  for (const f of ['images', 'input_reference', 'last_frame', 'videos']) {
    expect(I.videoRequest({ model: 'magi-2', prompt: 'p', [f]: ['x'] }).error).toMatch(/not wired/)
  }
  expect(I.videoRequest({ model: 'magi-2', prompt: 'p', images: [] }).error).toBeUndefined()
})



test('the video fetch submits a task, polls it and downloads its content from the China host', async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method, auth: new Headers(init?.headers).get('authorization') })
    const u = new URL(String(url))
    if (u.pathname.endsWith('/api/v1/media/videos/tasks')) return json({ task_id: 't1', status: 'queued' }, 202)
    if (u.pathname.endsWith('/api/v1/media/videos/tasks/t1/content')) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
    if (u.pathname.endsWith('/api/v1/media/videos/tasks/t1')) return json({ task_id: 't1', status: 'succeeded', model: 'magi-2' })
    return json({}, 404)
  }
  const created = await I.handleVideo(ORIGIN + '/v1/videos', { method: 'POST', headers: { authorization: 'Bearer sk-cn-key' }, body: JSON.stringify({ model: 'magi-2', prompt: 'a test clip', duration: 8, resolution: '1080p' }) }, 'sk-cn-key')
  expect(created.status).toBe(200)
  const v = await created.json()
  expect(v.object).toBe('video')
  expect(v.status).toBe('queued')
  expect(v.seconds).toBe('8')
  expect(seen[0].method).toBe('POST')
  expect(seen[0].auth).toBe('Bearer sk-cn-key')
  const got = await (await I.handleVideo(ORIGIN + '/v1/videos/' + v.id, {}, 'sk-cn-key')).json()
  expect(got.status).toBe('completed')
  expect(got.model).toBe('magi-2')
  const content = await I.handleVideo(ORIGIN + '/v1/videos/' + v.id + '/content', {}, 'sk-cn-key')
  expect(content.status).toBe(200)
  expect(content.headers.get('content-type')).toBe('video/mp4')
})

test('the video fetch accepts the gateway\'s seconds/size body and forwards no references', async () => {
  let posted
  let headers
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/api/v1/media/videos/tasks')) { posted = JSON.parse(init.body); headers = new Headers(init.headers); return json({ task_id: 't9', status: 'queued' }, 202) }
    return json({}, 404)
  }
  const res = await I.cnFetch(ORIGIN + '/v1/videos', { method: 'POST', headers: { authorization: 'Bearer sk-cn-key' }, body: JSON.stringify({ model: 'doubao-seedance-2-5-260628', prompt: 'a cat', seconds: '8', size: '16:9', input_reference: 'data:image/png;base64,AAAA' }) })
  expect(res.status).toBe(400)
  expect(posted).toBeUndefined()
  const ok = await I.cnFetch(ORIGIN + '/v1/videos', { method: 'POST', headers: { authorization: 'Bearer sk-cn-key' }, body: JSON.stringify({ model: 'doubao-seedance-2-5-260628', prompt: 'a cat', seconds: '8', size: '16:9' }) })
  expect(ok.status).toBe(200)
  expect(posted).toMatchObject({ model: 'doubao-seedance-2-5-260628', prompt: 'a cat', duration: 8, ratio: '16:9' })
  expect(headers.get('authorization')).toBe('Bearer sk-cn-key')
  expect(headers.get('idempotency-key')).toBeTruthy()
})

test('cnFetch sends video calls through the translation and leaves other URLs alone', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return json({ ok: true }) }
  const out = await I.cnFetch('https://api.opendesign.cn/v1/chat/completions', { method: 'POST' })
  expect(calls).toEqual(['https://api.opendesign.cn/v1/chat/completions'])
  await I.cnFetch('https://api.opendesign.cn/v1/videos', { method: 'POST', body: JSON.stringify({ model: 'magi-2', prompt: 'x' }) })
  expect(calls.some((u) => u.endsWith('/api/v1/media/videos/tasks'))).toBe(true)
  calls.length = 0
  const refused = await I.cnFetch('https://api.opendesign.cn/v1/videos', { method: 'POST', headers: { authorization: 'Bearer sk-cn-key' }, body: JSON.stringify({ model: 'magi-2', prompt: 'x', images: [{ asset_id: 'a', role: 'first_frame' }] }) })
  expect(refused.status).toBe(400)
  expect(calls).toEqual([])
})

test('the OpenCode 1.x entry exports both plugin functions and nothing else', async () => {
  const mod = await import('./opencode.mjs')
  expect(Object.keys(mod).sort()).toEqual(['OpenDesignAuthPlugin', 'OpenDesignCNAuthPlugin'])
  for (const value of Object.values(mod)) expect(typeof value).toBe('function')
})
