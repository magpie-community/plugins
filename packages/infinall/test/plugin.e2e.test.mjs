import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { InfinallAuthPlugin } from '../index.mjs'

const SSE = [
  'id: 1\ndata: {"type":"context","used":42}\n\n',
  'id: 2\ndata: {"type":"model","model":"gpt-6.2-sol"}\n\n',
  'id: 3\ndata: "hello"\n\n',
  'id: 4\ndata: " world"\n\n',
  'id: 5\ndata: {"type":"run_end","status":"done"}\n\n',
  'data: [DONE]\n\n',
].join('')

test('plugin loader translates OpenAI chat completion through Infinall protocol', async () => {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        workspace: req.headers['x-workspace-id'],
        body: body.slice(0, 4000),
      })
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/v1/auth/refresh') return res.end(JSON.stringify({ accessToken: 'fake-access' }))
      if (req.url === '/api/v1/workspaces') return res.end(JSON.stringify({ data: [{ id: 'ws-1', is_default: true }] }))
      if (req.url === '/api/v1/chat/api/chat') {
        res.statusCode = 201
        return res.end(JSON.stringify({ run_id: 'r1', council: false }))
      }
      if (req.url?.startsWith('/api/v1/chat/api/runs/r1/events')) {
        res.setHeader('content-type', 'text/event-stream')
        return res.end(SSE)
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const hooks = await InfinallAuthPlugin({}, {
      apiOrigin: origin,
      appOrigin: origin,
      chatOrigin: `${origin}/api/v1/chat`,
    })
    const auth = { type: 'api', key: 'cookie-fp', metadata: { mode: 'cookie', cookie: 'infinall_session=fake' } }
    const loader = await hooks.auth.loader(async () => auth)
    const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-magpie-session': 'thread-1' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        stream: true,
        reasoning_effort: 'high',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    })
    const text = await res.text()
    assert.equal(res.status, 200, text)
    assert.ok(text.includes('"content":"hello"'))
    assert.ok(text.includes('"content":" world"'))
    assert.ok(text.includes('finish_reason":"stop"'))
    assert.ok(text.trimEnd().endsWith('data: [DONE]'))

    assert.ok(seen.some((x) => x.method === 'POST' && x.url === '/api/v1/auth/refresh'))
    const chat = seen.find((x) => x.url === '/api/v1/chat/api/chat')
    assert.equal(chat.workspace, 'ws-1')
    assert.equal(chat.auth, 'Bearer fake-access')
    assert.match(chat.body, /name="message"[\s\S]*?hi/)
    assert.match(chat.body, /name="conversation_id"[\s\S]*?cookie-[0-9a-f]{12}:thread-1/)
    assert.match(chat.body, /name="model"[\s\S]*?gpt-6\.2-sol/)
    assert.match(chat.body, /name="thinking"[\s\S]*?true/)
    assert.match(chat.body, /name="effort"[\s\S]*?high/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
