import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DSH_VERSION,
  clientChatBody,
  clientChatHeaders,
  clientUserAgent,
  moBookBaseUrl,
} from './client-identity.mjs'
import { MoBookAuthPlugin, credOf, gatewayFetch } from './index.mjs'

const NO_ENV = {}

test('clientUserAgent 拼 DSH 的 attribution UA，且不含 magpie', () => {
  assert.equal(
    clientUserAgent({ env: NO_ENV }),
    `deepseek-harness/${DSH_VERSION} (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/mobook`,
  )
  assert.equal(
    clientUserAgent({ version: '9.9.9', profile: 'web', env: NO_ENV }),
    'deepseek-harness/9.9.9 (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/web',
  )
  assert.equal(
    clientUserAgent({ profile: '', env: NO_ENV }),
    `deepseek-harness/${DSH_VERSION} (+https://github.com/deepseek-ai/deepseek-harness)`,
  )
  assert.equal(
    clientUserAgent({ env: { MOBOOK_CLIENT_DSH_VERSION: '1.2.3' } }),
    'deepseek-harness/1.2.3 (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/mobook',
  )
  assert.doesNotMatch(clientUserAgent({ env: NO_ENV }), /magpie/i)
})

test('clientChatHeaders 只带客户端会发的四个头', () => {
  const headers = clientChatHeaders('dcg-test', { stream: true, env: NO_ENV })
  assert.deepEqual([...headers.keys()].sort(), ['accept', 'authorization', 'content-type', 'user-agent'])
  assert.equal(headers.get('authorization'), 'Bearer dcg-test')
  assert.equal(headers.get('accept'), 'text/event-stream')
  assert.equal(headers.get('user-agent'), clientUserAgent({ env: NO_ENV }))
  assert.equal(clientChatHeaders('dcg-test', { env: NO_ENV }).get('accept'), 'application/json')
})

test('clientChatBody 只留 pi-ai 的字段，max_tokens 改成 max_completion_tokens', () => {
  const body = clientChatBody({
    model: 'mobook/minimax-m4',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    max_tokens: 1024,
    temperature: 0.3,
    top_p: 0.9,
    presence_penalty: 1,
    frequency_penalty: 1,
    parallel_tool_calls: true,
    user: 'u',
    metadata: { a: 1 },
    seed: 7,
    n: 2,
    response_format: { type: 'json_object' },
    tools: [{ type: 'function', function: { name: 'x' } }],
    tool_choice: 'auto',
    stop: ['END'],
    reasoning_effort: 'high',
  })
  assert.deepEqual(Object.keys(body).sort(), [
    'max_completion_tokens',
    'messages',
    'model',
    'reasoning_effort',
    'stop',
    'store',
    'stream',
    'stream_options',
    'temperature',
    'tool_choice',
    'tools',
  ])
  assert.equal(body.max_completion_tokens, 1024)
  assert.equal(body.max_tokens, undefined)
  assert.equal(body.top_p, undefined)
  assert.deepEqual(body.stream_options, { include_usage: true })
  assert.equal(body.store, false)
  // 非流式不带 stream_options；没给 max_tokens 就不发。
  const plain = clientChatBody({ model: 'eco', messages: [] })
  assert.equal(plain.stream, false)
  assert.equal(plain.stream_options, undefined)
  assert.equal(plain.max_completion_tokens, undefined)
})

test('moBookBaseUrl 只认墨宝自己的 https 端点', () => {
  assert.equal(moBookBaseUrl('https://autoroute.mobook.me/v1'), 'https://autoroute.mobook.me/v1')
  assert.equal(moBookBaseUrl('https://autoroute.mobook.me/v1/'), 'https://autoroute.mobook.me/v1')
  assert.equal(moBookBaseUrl('https://model-gateway.shuwenda.com/v1'), 'https://model-gateway.shuwenda.com/v1')
  assert.equal(moBookBaseUrl('http://autoroute.mobook.me/v1'), '')
  assert.equal(moBookBaseUrl('https://evil.example.com/v1'), '')
  assert.equal(moBookBaseUrl('https://mobook.me.evil.com/v1'), '')
  assert.equal(moBookBaseUrl('https://autoroute.mobook.me/v1?x=1'), '')
  assert.equal(moBookBaseUrl(''), '')
})

test('gatewayFetch 客户端身份：不带调用方的头，体按客户端字段集，模型 id 去掉前缀', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify({ model: 'minimax-m4', choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const res = await gatewayFetch(
    { apiKey: 'dcg-test', apiKeyBaseUrl: 'https://autoroute.mobook.me/v1' },
    'https://autoroute.mobook.me/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'user-agent': 'magpie/0.1.7323', 'x-magpie-thing': '1', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'mobook/minimax-m4',
        messages: [{ role: 'user', content: 'hi' }],
        stream: false,
        max_tokens: 32,
        top_p: 0.5,
      }),
    },
    { fetchImpl },
  )
  assert.equal(res.status, 200)
  const sent = seen[0]
  assert.equal(sent.headers.get('user-agent'), clientUserAgent({ env: NO_ENV }))
  assert.doesNotMatch(sent.headers.get('user-agent'), /magpie/)
  assert.equal(sent.headers.get('x-magpie-thing'), null)
  assert.equal(sent.body.model, 'minimax-m4')
  assert.equal(sent.body.max_completion_tokens, 32)
  assert.equal(sent.body.top_p, undefined)
  assert.equal((await res.json()).model, 'mobook/minimax-m4', '响应里的模型名仍换回调用方请求的那个')
})

test('loader：对话走账号 API Key 配置里的 baseUrl，没有开关', async () => {
  const plugin = await MoBookAuthPlugin({})
  assert.equal(plugin.auth.options.some((o) => o.key === 'client_identity'), false, '这是修复，不提供开关')
  const auth = { type: 'oauth', access: 'pu', metadata: { tk: 'pu', uid: '1', apiKey: 'dcg-test', apiKeyBaseUrl: 'https://autoroute.mobook.me/v1' } }
  assert.equal((await plugin.auth.loader(async () => auth)).baseURL, 'https://autoroute.mobook.me/v1')
  const noBase = { type: 'oauth', access: 'pu', metadata: { tk: 'pu', uid: '1', apiKey: 'dcg-test' } }
  assert.equal((await plugin.auth.loader(async () => noBase)).baseURL, 'https://model-gateway.shuwenda.com/v1', '没存 baseUrl 时退回 model-gateway')
})

test('credOf 带出 apiKeyBaseUrl，且只认墨宝域名', () => {
  const cred = credOf({ type: 'oauth', access: 'pu', metadata: { tk: 'pu', uid: '1', apiKey: 'dcg-test', apiKeyBaseUrl: 'https://autoroute.mobook.me/v1/' } })
  assert.equal(cred.apiKeyBaseUrl, 'https://autoroute.mobook.me/v1')
  const bad = credOf({ type: 'oauth', access: 'pu', metadata: { tk: 'pu', uid: '1', apiKey: 'dcg-test', apiKeyBaseUrl: 'https://evil.example.com' } })
  assert.equal(bad.apiKeyBaseUrl, '')
})