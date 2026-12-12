import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * provider.models 钩子的刷新口径。
 *
 * magpie 每次打开模型列表都会调这个钩子。以前它固定传 force=true，等于每次都
 * 绕过会话上的 300 秒目录缓存去重打 brief_list + /chat SSR——那是豆包最容易被
 * 限流的两路请求。现在默认读缓存，只有显式要求（环境变量 / catalog 参数）才刷新。
 */

const vault = await mkdtemp(join(tmpdir(), 'provider-models-vault-'))
const cache = await mkdtemp(join(tmpdir(), 'provider-models-cache-'))
process.env.DOUBAO_WORK_VAULT = vault
process.env.DOUBAO_WORK_CACHE = cache
delete process.env.DOUBAO_MODELS_REFRESH

const { saveAccount } = await import('../lib/vault.mjs')
const plugin = (await import('../index.mjs')).default

/** 安装一次假全局 fetch：目录接口计数，身份 / launch 回固定值。 */
function stubUpstream() {
  const original = globalThis.fetch
  const hits = { brief: 0, chat: 0 }
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    if (path.includes('/passport/account/info')) {
      return Response.json({ code: 0, data: { user_id_str: 'u1', screen_name: 'tester' } })
    }
    if (path.includes('/alice/user/launch')) {
      return Response.json({ code: 0, data: { assistant_bot_id: '777', config: { web_id: '9', ttwid: 'tt' } } })
    }
    if (path.includes('brief_list')) {
      hits.brief++
      return Response.json({
        code: 0,
        data: {
          modeSelectData: {
            menuConfV2: {
              mode_list: {
                item_list: [{
                  mode_id: '3', agent_mode: 1, default_conversation_mode: 'office',
                  model_list: { item_list: [{
                    model_item_key: 'person-kimi-k3-261111',
                    name: 'Kimi K3', item_id: 10001, agent_mode: 1,
                    conversation_mode_list: ['office'],
                    model_extra_params: { total_window_size: '300000' },
                    reasoning_effort_config: { default_level: 5, option_list: [{ level: 5 }] },
                    tag_list: [{ text: '1.48x' }],
                  }] },
                }],
              },
            },
          },
        },
      })
    }
    if (path === '/chat') {
      hits.chat++
      return new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
    }
    throw new Error(`未预期的请求：${url}`)
  }
  return { hits, restore: () => { globalThis.fetch = original } }
}

async function loggedInPlugin() {
  await saveAccount({
    uid: 'u1', name: 'tester', profile: 'pasted', bot: '777',
    clientInfo: { webId: '9', deviceId: '9', teaUuid: '9' },
    clientVersion: '2.38.20',
    cookies: [{ name: 'sessionid', value: 's', domain: 'doubao.com', path: '/', expires: 0, secure: true }],
  })
  const pod = await plugin({})
  const auth = { type: 'api', key: JSON.stringify({ version: 1, uid: 'u1', source: 'cookie', bot: '777' }) }
  const provider = { id: 'doubao', models: { 'doubao-auto': { name: '自动' } }, options: {} }
  return { pod, auth, provider }
}

test('连续两次 provider.models 只打一次目录接口（AC1）', async () => {
  const stub = stubUpstream()
  try {
    const { pod, auth, provider } = await loggedInPlugin()
    const first = await pod.provider.models(provider, { auth })
    assert.ok(first['kimi-k3'], '第一次应返回真实目录')
    assert.equal(stub.hits.brief, 1)
    assert.equal(stub.hits.chat, 1)

    const second = await pod.provider.models(provider, { auth })
    assert.deepEqual(second, first, '第二次应返回同一份目录')
    assert.equal(stub.hits.brief, 1, '第二次不该再打 brief_list')
    assert.equal(stub.hits.chat, 1, '第二次不该再打 /chat SSR')
  } finally {
    stub.restore()
  }
})

test('显式刷新入口能强制刷新：DOUBAO_MODELS_REFRESH=1', async () => {
  const stub = stubUpstream()
  try {
    const { pod, auth, provider } = await loggedInPlugin()
    await pod.provider.models(provider, { auth })
    assert.equal(stub.hits.brief, 1)

    // 缓存还没过期，但显式要求刷新
    process.env.DOUBAO_MODELS_REFRESH = '1'
    await pod.provider.models(provider, { auth })
    assert.equal(stub.hits.brief, 2, '设了 DOUBAO_MODELS_REFRESH=1 应重新打上游')
    assert.equal(stub.hits.chat, 2)
  } finally {
    delete process.env.DOUBAO_MODELS_REFRESH
    stub.restore()
  }
})

test('显式刷新入口：loader.catalog({ refresh: true })', async () => {
  const stub = stubUpstream()
  try {
    const { pod, auth } = await loggedInPlugin()
    const loader = await pod.auth.loader(async () => auth)
    await loader.catalog()
    const afterFirst = stub.hits.brief
    assert.equal(afterFirst, 1)

    await loader.catalog()
    assert.equal(stub.hits.brief, afterFirst, '不带参数时读缓存')

    await loader.catalog({ refresh: true })
    assert.equal(stub.hits.brief, afterFirst + 1, 'refresh:true 应强制刷新')
  } finally {
    stub.restore()
  }
})

test('刷新失败时退回占位模型，不把错误抛给 magpie', async () => {
  const stub = stubUpstream()
  try {
    const { pod, auth, provider } = await loggedInPlugin()
    // 先让第一次成功把缓存写进去，再让上游全线失败并强制刷新
    await pod.provider.models(provider, { auth })
    globalThis.fetch = async (url) => {
      if (String(url).includes('brief_list')) throw new Error('boom')
      throw new Error(`未预期的请求：${url}`)
    }
    process.env.DOUBAO_MODELS_REFRESH = '1'
    const fallback = await pod.provider.models(provider, { auth })
    // 上一次成功拿到的目录还在，失败退避会把它当兜底返回；关键是没抛错。
    assert.ok(fallback && typeof fallback === 'object', '刷新失败不该抛给 magpie')
    assert.ok(fallback['kimi-k3'] || fallback['doubao-auto'], '要么是旧目录，要么是占位模型')
  } finally {
    delete process.env.DOUBAO_MODELS_REFRESH
    stub.restore()
  }
})

test('清理', async () => {
  await rm(vault, { recursive: true, force: true })
  await rm(cache, { recursive: true, force: true })
})
