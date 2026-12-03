import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openAIToInfinall, parseSseBlock, dataToEvent, modelFor, effortFor, textOf } from '../lib/protocol.mjs'

function fields(fd) {
  return Object.fromEntries(fd.entries())
}

test('textOf handles OpenAI content shapes', () => {
  assert.equal(textOf('hi'), 'hi')
  assert.equal(textOf([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(textOf([{ type: 'image_url', image_url: { url: 'x' } }]), '[image]')
})

test('modelFor keeps Infinall ids and strips provider prefixes', () => {
  assert.equal(modelFor('infinall/claude-fable-5-2'), 'claude-fable-5-2')
  assert.equal(modelFor('gpt-6.2-sol'), 'gpt-6.2-sol')
  assert.equal(modelFor(''), 'claude-fable-5-2')
})

test('effortFor maps magpie spellings to Infinall effort', () => {
  assert.equal(effortFor('high', {}), 'high')
  assert.equal(effortFor('xhigh', {}), 'xhigh')
  assert.equal(effortFor('none', {}), 'off')
  assert.equal(effortFor(undefined, { reasoning_effort: 'low' }), 'low')
})

test('openAIToInfinall renders history and current user message', () => {
  const fd = openAIToInfinall({
    model: 'gpt-6.2-sol',
    messages: [
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'ping' },
      { role: 'assistant', content: 'pong' },
      { role: 'user', content: 'ping2' },
    ],
  }, { sessionKey: 'acct:thread', effortHeader: 'high', timezone: 'Asia/Shanghai' })
  const f = fields(fd)
  assert.equal(f.message, 'ping2')
  assert.equal(f.conversation_id, 'acct:thread')
  assert.equal(f.model, 'gpt-6.2-sol')
  assert.equal(f.web_search, 'true')
  assert.equal(f.thinking, 'true')
  assert.equal(f.effort, 'high')
  assert.equal(f.time_zone, 'Asia/Shanghai')
  assert.equal(f.user_seq, '3')
  const history = JSON.parse(f.history)
  assert.equal(history[0].role, 'assistant')
  assert.ok(history[0].content.includes('be terse'))
  assert.deepEqual(history.slice(1), [
    { role: 'user', content: 'ping', pinned: false },
    { role: 'assistant', content: 'pong', pinned: false },
  ])
})

test('SSE parser handles captured Infinall frame shapes', () => {
  const captured = 'id: 1\ndata: {"type":"context","used":3160}\n\nid: 2\ndata: {"type":"model","model":"claude-fable-5-2"}\n\nid: 3\ndata: "pong2"\n\nid: 4\ndata: {"type":"run_end","status":"done"}\n\ndata: [DONE]\n\n'
  const blocks = captured.split('\n\n').filter(Boolean).map(parseSseBlock)
  assert.equal(blocks[0].id, 1)
  assert.equal(blocks[2].data, '"pong2"')
  const events = blocks.map((b) => dataToEvent(b.data)).filter(Boolean)
  assert.deepEqual(events[1], { type: 'model', model: 'claude-fable-5-2' })
  assert.deepEqual(events[2], { type: 'text', text: 'pong2' })
  assert.deepEqual(events[3], { type: 'run_end', status: 'done' })
  assert.deepEqual(events[4], { done: true })
})
