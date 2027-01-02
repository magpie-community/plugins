import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { MoBookAuthPlugin, credOf, moBookBaseUrl } from './index.mjs'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const AUTOROUTE = 'https://autoroute.mobook.me/v1'
const signIn = (uid, extra = {}) => ({ type: 'oauth', access: 'pu', metadata: { tk: 'pu', uid, apiKey: 'dcg-stored', ...extra } })

// 假墨宝：只答 API Key 配置与对话，记下每个请求。
function fakeMoBook(config) {
  const seen = []
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input)
    seen.push({ url, headers: new Headers(init.headers), body: init.body })
    if (url.includes('getApiKeyConfigDetail')) return config()
    return Response.json({ model: 'eco', choices: [{ message: { content: 'ok' } }] })
  }
  return seen
}
const configured = (baseUrl) => () => Response.json({ code: 0, data: { openClawProviders: { apiKey: 'dcg-config', baseUrl } } })

test('moBookBaseUrl 只认墨宝自己的 https 端点', () => {
  assert.equal(moBookBaseUrl(AUTOROUTE), AUTOROUTE)
  assert.equal(moBookBaseUrl(AUTOROUTE + '/'), AUTOROUTE)
  assert.equal(moBookBaseUrl('https://model-gateway.shuwenda.com/v1'), 'https://model-gateway.shuwenda.com/v1')
  for (const bad of ['http://autoroute.mobook.me/v1', 'https://evil.example.com/v1', 'https://mobook.me.evil.com/v1', AUTOROUTE + '?x=1', 'nonsense', ''])
    assert.equal(moBookBaseUrl(bad), '', bad)
})

test('credOf 带出 apiKeyBaseUrl，且只认墨宝域名', () => {
  assert.equal(credOf(signIn('1', { apiKeyBaseUrl: AUTOROUTE + '/' })).apiKeyBaseUrl, AUTOROUTE)
  assert.equal(credOf(signIn('1', { apiKeyBaseUrl: 'https://evil.example.com' })).apiKeyBaseUrl, '')
})

test('对话发到账号配置的 baseUrl，请求原样：调用方的头和字段都不改', async () => {
  const seen = fakeMoBook(configured(AUTOROUTE))
  const loaded = await (await MoBookAuthPlugin({})).auth.loader(async () => signIn('kept-1', { apiKeyBaseUrl: AUTOROUTE }))
  assert.equal(loaded.baseURL, AUTOROUTE)
  const body = JSON.stringify({ model: 'eco', messages: [{ role: 'user', content: 'hi' }], top_p: 0.5, response_format: { type: 'json_object' } })
  const res = await loaded.fetch(loaded.baseURL + '/chat/completions', { method: 'POST', headers: { 'user-agent': 'magpie/0.1.0' }, body })
  assert.equal(res.status, 200)
  assert.deepEqual(seen.map((r) => r.url), [AUTOROUTE + '/chat/completions'])
  assert.equal(seen[0].headers.get('user-agent'), 'magpie/0.1.0')
  assert.deepEqual(JSON.parse(seen[0].body), JSON.parse(body))
})

test('以前登录的账号（有 Key、没有 baseUrl）下次对话就补上，Key 不换，只问一次', async () => {
  const seen = fakeMoBook(configured(AUTOROUTE))
  const plugin = await MoBookAuthPlugin({})
  for (let i = 0; i < 2; i++) {
    const loaded = await plugin.auth.loader(async () => signIn('old-1'))
    assert.equal(loaded.baseURL, AUTOROUTE)
    assert.equal(loaded.apiKey, 'dcg-stored')
  }
  assert.equal(seen.filter((r) => r.url.includes('getApiKeyConfigDetail')).length, 1)
})

test('配置读不到或给了外面的地址：退回 model-gateway，Key 照旧', async () => {
  const plugin = await MoBookAuthPlugin({})
  for (const [uid, config] of [['down-1', () => new Response('down', { status: 500 })], ['evil-1', configured('https://evil.example.com/v1')]]) {
    fakeMoBook(config)
    const loaded = await plugin.auth.loader(async () => signIn(uid))
    assert.equal(loaded.baseURL, 'https://model-gateway.shuwenda.com/v1', uid)
    assert.equal(loaded.apiKey, 'dcg-stored', uid)
  }
})
