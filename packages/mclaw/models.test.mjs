// 账号模型目录：agent/list × apikey/get v1 的合并（倍率、名字）、票过期向外抛、
// 无凭证时静态目录原样返回。全部走本地 fake。
import './nonet.mjs'
import { beforeEach, afterEach, expect, test } from 'bun:test'
import { MclawAuthPlugin, _internal } from './index.mjs'
import { fakeUpstream, json, TICKET_A, TICKET_B } from './fake.mjs'

let f
afterEach(() => f?.close())
beforeEach(() => _internal.resetModelCache())

const authOf = (ticket) => ({
  type: 'oauth', refresh: 'browser', access: ticket, expires: Date.now() + 86400e3,
  metadata: { apiKey: 'na-test-key', email: '131****9239' },
})

test('agent/list × apikey/get 合并出账号目录与倍率', async () => {
  f = fakeUpstream()
  const p = await MclawAuthPlugin({}, {})
  const models = await p.provider.models({ models: {} }, { auth: authOf(TICKET_A) })
  expect(Object.keys(models).sort()).toEqual(['blian_qwen38_flash', 'huoshan_glm_5_3'])
  expect(models.blian_qwen38_flash.rate).toBe(0.18)
  expect(models.huoshan_glm_5_3.rate).toBe(3.5)
  expect(models.blian_qwen38_flash.api.url).toContain('/api/llm/102001/v1')
  expect(models.blian_qwen38_flash.tool_call).toBe(true)
  expect(models.huoshan_glm_5_3.reasoning).toBe(true)
})

test('账号模型目录缺少静态条目时按模型补窗口，未知模型保持 200K', async () => {
  f = fakeUpstream()
  const codes = ['blian_qwen38_flash', 'vlm_huoshan_2_0_lite_thinking_vision', 'moma_glm_5_2', 'new_account_model']
  f.route('POST /api/adapter/assistant/agent/list', () => json({
    success: true,
    data: { agentList: [{
      agentType: 'mclaw', agentId: 'oclaw-1', modelList: codes.map((modelCode) => ({ modelCode })),
    }] },
  }))
  const p = await MclawAuthPlugin({}, {})
  const config = {}
  await p.config(config)
  expect(config.provider.mclaw.models.moma_glm_5_2.limit.context).toBe(1000000)
  const models = await p.provider.models({ models: {} }, { auth: authOf(TICKET_A) })
  expect(models.blian_qwen38_flash.limit).toEqual({ context: 983616, output: 32000 })
  expect(models.vlm_huoshan_2_0_lite_thinking_vision.limit).toEqual({ context: 262144, output: 32000 })
  expect(models.moma_glm_5_2.limit).toEqual({ context: 1000000, output: 32000 })
  expect(models.new_account_model.limit).toEqual({ context: 200000, output: 32000 })
})

test('票过期（01000002）向外抛 expired', async () => {
  f = fakeUpstream()
  f.route('POST /api/adapter/assistant/agent/list', () => json({ success: false, code: '01000002', message: '无效的凭证' }))
  const p = await MclawAuthPlugin({}, {})
  let caught
  try {
    await p.provider.models({ models: {} }, { auth: authOf(TICKET_B) })
  } catch (error) {
    caught = error
  }
  expect(caught?.signIn).toBe('expired')
})

test('倍率接口挂了、config/get 兜底也不可用 → 仍有目录（无倍率）', async () => {
  f = fakeUpstream()
  f.route('POST /api/llm/apikey/get', () => new Response('boom', { status: 500 }))
  f.route('POST /api/openclaw/config/get', () => new Response('boom', { status: 500 }))
  const p = await MclawAuthPlugin({}, {})
  const models = await p.provider.models({ models: {} }, { auth: authOf(TICKET_B) })
  expect(models.blian_qwen38_flash).toBeTruthy()
  expect(models.blian_qwen38_flash.rate).toBeUndefined()
})

test('无凭证 → 静态目录原样返回，不发请求', async () => {
  const p = await MclawAuthPlugin({}, {})
  const staticModels = { static_model: { name: 'S' } }
  const models = await p.provider.models({ models: staticModels }, { auth: undefined })
  expect(models).toBe(staticModels)
})

test('账号只有灵犀实例时，模型和实时倍率仍可加载', async () => {
  f = fakeUpstream()
  f.route('POST /api/adapter/assistant/agent/list', () => json({
    success: true,
    data: { agentList: [{
      agentType: 'lingxi', applicationName: '快速对话', agentId: 'lingxi-1',
      modelList: [{ modelCode: 'blian_qwen38_flash' }],
    }] },
  }))
  const p = await MclawAuthPlugin({}, {})
  const models = await p.provider.models({ models: {} }, { auth: authOf(TICKET_A) })
  expect(Object.keys(models)).toEqual(['blian_qwen38_flash'])
  expect(models.blian_qwen38_flash.rate).toBe(0.18)
})

test('agent/list 失败时，apikey/get 仍能提供模型和实时倍率', async () => {
  f = fakeUpstream()
  f.route('POST /api/adapter/assistant/agent/list', () => json({ success: false }, 503))
  const p = await MclawAuthPlugin({}, {})
  const models = await p.provider.models({ models: {} }, { auth: authOf(TICKET_A) })
  expect(models.huoshan_glm_5_3.rate).toBe(3.5)
})

test('两次查询均失败且没有本账号的实例 ID 时，直接返回静态目录', async () => {
  f = fakeUpstream()
  const p = await MclawAuthPlugin({}, {})
  const models = { static_model: { name: 'Static' } }
  await p.provider.models({ models }, { auth: authOf(TICKET_A) })
  f.route('POST /api/adapter/assistant/agent/list', () => json({ success: false }, 503))
  f.route('POST /api/llm/apikey/get', () => json({ success: false }, 503))
  f.route('POST /api/openclaw/config/get', () => json({ success: false }, 401))
  expect(await p.provider.models({ models }, { auth: authOf(TICKET_B) })).toBe(models)
  expect(f.seen.some(({ path }) => path === '/api/openclaw/config/get')).toBe(false)
})

test('同一凭证仍可用缓存实例 ID 调用 config/get', async () => {
  f = fakeUpstream()
  const p = await MclawAuthPlugin({}, {})
  const auth = authOf(TICKET_A)
  f.route('POST /api/llm/apikey/get', () => json({ success: false }, 503))
  f.route('POST /api/openclaw/config/get', () => json({
    success: true,
    data: { modelList: [{ code: 'blian_qwen38_flash', name: 'Qwen', tokenRatio: 0.5 }] },
  }))
  await p.provider.models({ models: {} }, { auth })
  f.route('POST /api/adapter/assistant/agent/list', () => json({ success: false }, 503))
  const models = await p.provider.models({ models: {} }, { auth })
  expect(models.blian_qwen38_flash.rate).toBe(0.5)
  expect(f.seen.at(-1).json.openclawId).toBe('oclaw-1')
})
