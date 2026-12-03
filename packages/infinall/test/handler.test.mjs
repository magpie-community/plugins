import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleChatCompletions } from '../lib/handler.mjs'

const SSE = [
  'id: 1\ndata: {"type":"context","used":3160}\n\n',
  'id: 2\ndata: {"type":"model","model":"claude-fable-5-2"}\n\n',
  'id: 3\ndata: "pong"\n\n',
  'id: 4\ndata: {"type":"run_end","status":"done"}\n\n',
  'data: [DONE]\n\n',
].join('')

function fakeSession(calls = []) {
  return {
    async chatRequest(path, init = {}) {
      calls.push({ path, init })
      if (path === '/api/chat') {
        return new Response(JSON.stringify({ run_id: 'run-1', council: false }), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      assert.match(path, /^\/api\/runs\/run-1\/events\?after=/)
      return new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  }
}

async function readSse(res) {
  const text = await res.text()
  return text.split('\n\n').map((b) => b.split('\n').find((l) => l.startsWith('data: '))?.slice(6)).filter(Boolean)
}

test('non-stream completion assembles Infinall text deltas', async () => {
  const calls = []
  const res = await handleChatCompletions({
    body: { model: 'claude-fable-5-2', messages: [{ role: 'user', content: 'ping' }] },
    session: fakeSession(calls),
    sessionKey: 'session-1',
  })
  assert.equal(res.status, 200)
  const json = await res.json()
  assert.equal(json.choices[0].message.content, 'pong')
  assert.equal(json.choices[0].finish_reason, 'stop')
  assert.equal(json.usage.prompt_tokens, 3160)
  const fd = calls[0].init.body
  assert.equal(fd.get('message'), 'ping')
  assert.equal(fd.get('conversation_id'), 'session-1')
})

test('stream completion emits OpenAI chunks and usage', async () => {
  const calls = []
  const res = await handleChatCompletions({
    body: { model: 'claude-fable-5-2', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'ping' }] },
    session: fakeSession(calls),
  })
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  const frames = await readSse(res)
  const json = frames.filter((f) => f !== '[DONE]').map((f) => JSON.parse(f))
  const chunks = json.filter((j) => j.object === 'chat.completion.chunk' && j.choices?.length)
  assert.equal(chunks[0].choices[0].delta.role, 'assistant')
  assert.equal(chunks.map((c) => c.choices[0].delta.content ?? '').join(''), 'pong')
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'stop')
  assert.ok(json.some((j) => j.usage?.total_tokens === 3160))
  assert.equal(frames.at(-1), '[DONE]')
})
