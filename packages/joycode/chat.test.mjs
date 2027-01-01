import test from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index.mjs'

async function request(t, response, {
  input = 'https://api-ai.jd.com/v1/chat/completions',
  payload = { model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }], stream: true },
  init = {},
  upstream,
} = {}) {
  t.mock.method(globalThis, 'fetch', async (url, requestInit) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    upstream?.(url, requestInit)
    return typeof response === 'function' ? response(url, requestInit) : response
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  return loader.fetch(input, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    ...init,
  })
}
function chunks(parts) {
  return new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close() } })
}
function responseEvents(text) {
  return text.split(/\r?\n\r?\n/).flatMap(frame => {
    const data = frame.split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, ''))
    if (!data.length) return []
    try { return [JSON.parse(data.join('\n'))] } catch { return [] }
  })
}
test('HTTP 200 raw gateway denial becomes actionable error, not empty SSE', async t => {
  const denial = () => new Response(chunks([' {"error":', '{"code":"AI_GRAY_ACCESS_DENIED","message":"访问受限，请联系管理员开通"}}']), { headers: { 'content-type': 'text/event-stream' } })
  const r = await request(t, denial)
  assert.equal(r.status, 403)
  assert.equal(r.headers.get('x-magpie-sign-in'), 'kept')
  assert.equal((await r.json()).error.code, 'AI_GRAY_ACCESS_DENIED')
})
test('HTTP 200 SSE with JD msg preserves the business error reason', async t => {
  const r = await request(t, new Response(JSON.stringify({ code: 9, msg: '积分已用完', data: { private: 'private-marker' } }), { headers: { 'content-type': 'text/event-stream' } }))
  assert.equal(r.status, 502)
  assert.equal(r.headers.get('x-magpie-sign-in'), 'kept')
  assert.deepEqual((await r.json()).error, { type: 'upstream_error', code: 9, message: '积分已用完' })
})

test('HTTP 200 SSE code 401 expires a ticket after identity has been cached', async t => {
  let infoCalls = 0, chats = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      infoCalls++
      return Response.json({ code: 0, data: { userId: 'test-user' } })
    }
    chats++
    return new Response(chats === 1 ? 'data: [DONE]\n\n' : JSON.stringify({ code: 401, data: null, msg: '登录票据已失效' }), { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const send = () => loader.fetch('https://api-ai.jd.com/v1/chat/completions', {
    method: 'POST', body: JSON.stringify({ model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }], stream: true }),
  })
  const first = await send()
  assert.equal(first.status, 200)
  await first.text()
  const expired = await send()
  assert.equal(infoCalls, 1)
  assert.equal(chats, 2)
  assert.equal(expired.status, 401)
  assert.equal(expired.headers.get('x-magpie-sign-in'), 'expired')
  assert.deepEqual((await expired.json()).error, { type: 'upstream_error', code: 401, message: '登录票据已失效' })
})

test('valid SSE including tool deltas is preserved byte for byte', async t => {
  const text = ': heartbeat\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n'
  const r = await request(t, new Response(chunks([text.slice(0,4), text.slice(4)]), { headers: { 'content-type': 'text/event-stream' } }))
  assert.equal(r.status, 200)
  assert.equal(await r.text(), text)
})
test('empty upstream success becomes gateway error', async t => {
  const r = await request(t, new Response('', { headers: { 'content-type': 'text/event-stream' } }))
  assert.equal(r.status, 502)
})
test('chat adds authenticated account metadata while preserving tools and messages', async t => {
  let infoCalls = 0
  const payload = { model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }], tools: [{ type: 'function', function: { name: 'ping', parameters: { type: 'object' } } }], stream: true, userId: 'untrusted-user' }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      infoCalls++
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    const sent = JSON.parse(init.body)
    assert.equal(sent.userId, 'test-user')
    assert.equal(sent.tenant, 'test-tenant')
    assert.equal(sent.orgFullName, 'test-org')
    assert.equal(sent.language, 'UNKNOWN')
    assert.deepEqual(sent.messages, payload.messages)
    assert.deepEqual(sent.tools, payload.tools)
    assert.equal(init.headers.get('tenant'), 'test-tenant')
    assert.equal(init.headers.get('x-joycode-caller'), 'IDE')
    assert.ok(init.headers.get('x-joycode-ide-version'))
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  for (let i = 0; i < 2; i++) {
    const r = await loader.fetch('https://api-ai.jd.com/v1/chat/completions', { method: 'POST', body: JSON.stringify(payload) })
    await r.text()
  }
  assert.equal(infoCalls, 1)
})

test('chat adapts explicit thinking choices for the account models that declare them', async t => {
  const model = 'DeepSeek-V4.1-Flash'
  let catalogueCalls = 0
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const fn = new URL(url).searchParams.get('functionId')
    if (fn === 'joycode_modelList') {
      catalogueCalls++
      const reasoning = init.headers.ptkey === 'toggle-key'
        ? { toggle: true, sendThinking: true, efforts: [{ value: 'high' }, { value: 'max' }] }
        : undefined
      return Response.json({ code: 0, data: [{ chatApiModel: model, extJson: { reasoning } }] })
    }
    if (fn === 'joycode_userInfo') return Response.json({ code: 0, data: { userId: 'test-user' } })
    assert.equal(fn, 'chat_completions')
    const { reasoning_effort: effort, thinking } = JSON.parse(init.body)
    sent.push([effort, thinking])
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({}, { flatten: true })
  const loaderFor = key => hooks.auth.loader(async () => ({ type: 'api', key }))
  const send = async (loader, fields) => {
    const body = JSON.stringify({ model, messages: [{ role: 'user', content: 'OK' }], stream: true, ...fields })
    const response = await loader.fetch('https://api-ai.jd.com/v1/chat/completions', { method: 'POST', body })
    assert.equal(response.status, 200)
    await response.text()
  }
  const loader = await loaderFor('toggle-key')
  await send(loader, {})
  assert.equal(catalogueCalls, 0)
  await send(loader, { reasoning_effort: 'max' })
  await send(loader, { reasoning_effort: 'none' })
  await send(loader, { reasoning_effort: 'high', thinking: { type: 'enabled', custom: true } })
  await send(await loaderFor('different-key'), { reasoning_effort: 'high' })
  assert.equal(catalogueCalls, 2)
  assert.deepEqual(sent, [
    [undefined, undefined],
    ['max', { type: 'enabled' }],
    [undefined, { type: 'disabled' }],
    ['high', { type: 'enabled', custom: true }],
    ['high', undefined],
  ])
})

for (const [name, input, payload, functionId, npmShape] of [
  [
    'Responses',
    'https://api-ai.jd.com/v1/responses',
    { model: 'GPT-5.6 Sol', input: 'OK', stream: true },
    'responses_completions',
    'input',
  ],
  [
    'Anthropic Messages',
    'https://api-ai.jd.com/v1/messages',
    { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }], stream: true },
    'anthropic_completions',
    'messages',
  ],
]) {
  test(`${name} requests are signed on their own gateway and keep their shape`, async t => {
    let seen
    const stream = name === 'Responses'
      ? 'data: {"type":"response.incomplete","response":{"status":"incomplete","output":[{"type":"reasoning","summary":[]}]}}\n\n'
      : 'data: [DONE]\n\n'
    const r = await request(t, new Response(stream, {
      headers: { 'content-type': 'text/event-stream' },
    }), {
      input,
      payload,
      init: { headers: { 'content-type': 'application/json', 'x-api-key': 'host-key' } },
      upstream(url, init) {
        seen = { url, init }
      },
    })
    assert.equal(new URL(seen.url).searchParams.get('functionId'), functionId)
    const sent = JSON.parse(seen.init.body)
    assert.equal(sent.model, payload.model)
    assert.deepEqual(sent[npmShape], payload[npmShape])
    assert.equal(sent.userId, 'test-user')
    assert.equal(sent.tenant, 'test-tenant')
    assert.equal(seen.init.headers.get('x-api-key'), null)
    assert.equal(seen.init.headers.get('ptkey'), 'fake-key')
    assert.equal(r.status, 200)
    assert.equal(await r.text(), stream)
  })
}

test('Chat Completions keeps using the chat gateway', async t => {
  let seen
  const r = await request(t, new Response('data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    upstream(url) { seen = new URL(url) },
  })
  assert.equal(seen.searchParams.get('functionId'), 'chat_completions')
  assert.equal(r.status, 200)
})

test('Request input carries its URL, body, method, and headers into routing', async t => {
  let seen
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant' } })
    }
    seen = { url, init }
    return new Response('event: message_stop\n\ndata: {}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const payload = {
    model: 'Claude-Opus-5-hq',
    max_tokens: 8,
    messages: [{ role: 'user', content: 'OK' }],
    stream: true,
  }
  const r = await loader.fetch(new Request('https://api-ai.jd.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'host-key' },
    body: JSON.stringify(payload),
  }))
  assert.equal(new URL(seen.url).searchParams.get('functionId'), 'anthropic_completions')
  assert.equal(seen.init.method, 'POST')
  const sent = JSON.parse(seen.init.body)
  assert.equal(sent.model, payload.model)
  assert.deepEqual(sent.messages, payload.messages)
  assert.equal(sent.userId, 'test-user')
  assert.equal(sent.language, 'UNKNOWN')
  assert.equal(seen.init.headers.get('x-api-key'), null)
  assert.equal(seen.init.headers.get('ptkey'), 'fake-key')
  assert.equal(await r.text(), 'event: message_stop\n\ndata: {}\n\n')
})

test('Responses maps GPT-6 Astra reasoning none to low while preserving the payload', async t => {
  let sent
  const payload = {
    model: 'GPT-6 Astra',
    input: 'OK',
    reasoning: {
      effort: 'none',
      summary: 'auto',
    },
    metadata: { requestId: 'keep-this-field' },
    stream: true,
  }
  const r = await request(t, new Response('data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload,
    upstream(_url, init) { sent = JSON.parse(init.body) },
  })
  assert.equal(r.status, 200)
  await r.text()
  const { userId, tenant, orgFullName, language, ...forwarded } = sent
  assert.deepEqual(forwarded, {
    ...payload,
    reasoning: { ...payload.reasoning, effort: 'low' },
  })
})

for (const [label, model, effort, expectedEffort] of [
  ['GPT-6 Astra none', 'GPT-6 Astra', 'none', 'low'],
  ['GPT-6 Astra minimal', 'GPT-6 Astra', 'minimal', 'low'],
  ['GPT-6.1 Sol none', 'GPT-6.1 Sol', 'none', 'low'],
  ['GPT-6.1 Sol minimal', 'GPT-6.1 Sol', 'minimal', 'low'],
  ['GPT-6 Sol minimal', 'GPT-6 Sol', 'minimal', 'low'],
  ['GPT-5.6 Sol minimal', 'GPT-5.6 Sol', 'minimal', 'low'],
  ['GPT-6 Sol none', 'GPT-6 Sol', 'none', 'none'],
  ['GPT-5.6 Sol none', 'GPT-5.6 Sol', 'none', 'none'],
  ['unknown model none', 'Unknown Model', 'none', 'none'],
  ['unknown model minimal', 'Unknown Model', 'minimal', 'minimal'],
]) {
  test(`Responses maps ${label} reasoning effort`, async t => {
    let sent
    const payload = {
      model,
      input: 'OK',
      reasoning: { effort, summary: 'auto' },
      metadata: { case: label },
      stream: true,
    }
    const r = await request(t, new Response('data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }), {
      input: 'https://api-ai.jd.com/v1/responses',
      payload,
      upstream(_url, init) { sent = JSON.parse(init.body) },
    })
    assert.equal(r.status, 200)
    await r.text()
    const { userId, tenant, orgFullName, language, ...forwarded } = sent
    assert.deepEqual(forwarded, {
      ...payload,
      reasoning: { ...payload.reasoning, effort: expectedEffort },
    })
  })
}

for (const [label, model, reasoning] of [
  ['low', 'GPT-6 Astra', { effort: 'low', summary: 'auto' }],
  ['medium', 'GPT-6 Astra', { effort: 'medium', summary: 'auto' }],
  ['high', 'GPT-6 Astra', { effort: 'high', summary: 'auto' }],
  ['xhigh', 'GPT-6 Astra', { effort: 'xhigh', summary: 'auto' }],
  ['max', 'GPT-6 Astra', { effort: 'max', summary: 'auto' }],
  ['missing effort', 'GPT-6 Astra', { summary: 'auto' }],
  ['other model none', 'GPT-5.6 Sol', { effort: 'none', summary: 'auto' }],
]) {
  test(`Responses preserves reasoning effort ${label}`, async t => {
    let sent
    const payload = {
      model,
      input: 'OK',
      reasoning,
      metadata: { case: label },
      stream: true,
    }
    const r = await request(t, new Response('data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }), {
      input: 'https://api-ai.jd.com/v1/responses',
      payload,
      upstream(_url, init) { sent = JSON.parse(init.body) },
    })
    assert.equal(r.status, 200)
    await r.text()
    const { userId, tenant, orgFullName, language, ...forwarded } = sent
    assert.deepEqual(forwarded, payload)
  })
}

for (const [name, input, payload] of [
  [
    'Chat Completions',
    'https://api-ai.jd.com/v1/chat/completions',
    {
      model: 'GPT-6 Astra',
      messages: [{ role: 'user', content: 'OK' }],
      reasoning: { effort: 'none', summary: 'auto' },
      stream: true,
    },
  ],
  [
    'Anthropic Messages',
    'https://api-ai.jd.com/v1/messages',
    {
      model: 'GPT-6 Astra',
      max_tokens: 8,
      messages: [{ role: 'user', content: 'OK' }],
      reasoning: { effort: 'none', summary: 'auto' },
    },
  ],
]) {
  test(`${name} preserves GPT-6 Astra reasoning none`, async t => {
    let sent
    const r = await request(t, new Response('data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }), {
      input,
      payload,
      upstream(_url, init) { sent = JSON.parse(init.body) },
    })
    assert.equal(r.status, 200)
    await r.text()
    const { userId, tenant, orgFullName, language, ...forwarded } = sent
    assert.deepEqual(forwarded, payload)
  })
}

test('Anthropic double-wrapped SSE is normalized across chunk boundaries', async t => {
  const upstreamText = [
    'data: event: message_start\n\n',
    'data: data: {"type":"message_start","message":{"id":"msg_1"}}\n\n',
    'data: event: content_block_delta\n\n',
    'data: data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
    'data: event: message_stop\n\n',
    'data: data: {"type":"message_stop"}\n\n',
    'data: [DONE]\n\n',
  ].join('')
  const split = upstreamText.indexOf('data: data:', 20) + 8
  const r = await request(t, new Response(chunks([
    upstreamText.slice(0, split),
    upstreamText.slice(split),
  ]), { headers: { 'content-type': 'text/event-stream' } }), {
    input: 'https://api-ai.jd.com/v1/messages',
    payload: { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }], stream: true },
  })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), [
    'event: message_start\n',
    'data: {"type":"message_start","message":{"id":"msg_1"}}\n\n',
    'event: content_block_delta\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
    'event: message_stop\n',
    'data: {"type":"message_stop"}\n\n',
    'data: [DONE]\n\n',
  ].join(''))
})

test('standard Anthropic SSE is preserved byte for byte', async t => {
  const text = 'event: message_start\r\ndata: {"type":"message_start"}\r\n\r\nevent: message_stop\r\ndata: {"type":"message_stop"}\r\n\r\n'
  const r = await request(t, new Response(chunks([text.slice(0, 17), text.slice(17)]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/messages',
    payload: { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }], stream: true },
  })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), text)
})

test('Responses double-wrapped SSE is normalized across chunk boundaries', async t => {
  const upstreamText = [
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'data: data: {"type":"response.completed","sequence_number":2}\n\n',
  ].join('')
  const split = upstreamText.indexOf('output_text') - 4
  const r = await request(t, new Response(chunks([
    upstreamText.slice(0, split),
    upstreamText.slice(split),
  ]), { headers: { 'content-type': 'text/event-stream' } }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), [
    'data: {"type":"response.created","sequence_number":0}\n\n',
    'data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'data: {"type":"response.completed","sequence_number":2}\n\n',
  ].join(''))
})

{
  const upstreamText = [
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: event: response.output_text.delta\n\n',
    'data: data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'data: event: response.completed\n\n',
    'data: data: {"type":"response.completed","sequence_number":2}\n\n',
  ].join('')
  const expected = [
    'event: response.created\n',
    'data: {"type":"response.created","sequence_number":0}\n\n',
    'event: response.output_text.delta\n',
    'data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'event: response.completed\n',
    'data: {"type":"response.completed","sequence_number":2}\n\n',
  ].join('')
  const payload = { model: 'GPT-6 Astra', input: 'OK', stream: true }
  for (const split of [1, 8, 20, 29, 41, 55, 62, 83, 97, 110, 130, 150]) {
    test(`Responses joins a double-wrapped event name to its data: chunk split at ${split}`, async t => {
      const r = await request(t, new Response(chunks([
        upstreamText.slice(0, split),
        upstreamText.slice(split),
      ]), { headers: { 'content-type': 'text/event-stream' } }), {
        input: 'https://api-ai.jd.com/v1/responses',
        payload,
      })
      assert.equal(r.status, 200)
      assert.equal(await r.text(), expected)
    })
  }
}

test('Responses joins a double-wrapped CRLF event name to its data', async t => {
  const upstreamText = [
    'data: event: response.created\r\n\r\n',
    'data: data: {"type":"response.created","sequence_number":0}\r\n\r\n',
    'data: event: response.output_text.delta\r\n\r\n',
    'data: data: {"type":"response.output_text.delta","delta":"OK"}\r\n\r\n',
    'data: event: response.completed\r\n\r\n',
    'data: data: {"type":"response.completed","sequence_number":2}\r\n\r\n',
  ].join('')
  const r = await request(t, new Response(chunks([upstreamText.slice(0, 21), upstreamText.slice(21)]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), [
    'event: response.created\r\n',
    'data: {"type":"response.created","sequence_number":0}\r\n\r\n',
    'event: response.output_text.delta\r\n',
    'data: {"type":"response.output_text.delta","delta":"OK"}\r\n\r\n',
    'event: response.completed\r\n',
    'data: {"type":"response.completed","sequence_number":2}\r\n\r\n',
  ].join(''))
})

test('Responses keeps a standard comment inside its frame across mixed line endings', async t => {
  const event = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const upstreamText = `event: response.completed\rdata: ${JSON.stringify(event)}\r: heartbeat\n\n`
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), upstreamText)
})

test('Responses keeps a standard event-only block byte for byte', async t => {
  const upstreamText = [
    'event: ping\n\n',
    'data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'data: {"type":"response.completed","sequence_number":1}\n\n',
  ].join('')
  const r = await request(t, new Response(chunks([upstreamText]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), upstreamText)
})

test('Responses keeps an empty completion error intact at a CRLF chunk split', async t => {
  const event = { type: 'response.completed', response: { output: [] } }
  const upstreamText = `event: response.completed\r\ndata: ${JSON.stringify(event)}\r\n\r`
  const r = await request(t, new Response(chunks([upstreamText, '\n']), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"empty_response","message":"JoyCode 返回空响应"}\r\n\r\n')
})

test('Responses keeps an incomplete response error in CRLF at a chunk split', async t => {
  const event = { type: 'response.output_text.delta', delta: 'partial' }
  const upstreamText = `event: response.output_text.delta\r\ndata: ${JSON.stringify(event)}\r\n\r`
  const r = await request(t, new Response(chunks([upstreamText, '\n']), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), `${upstreamText}\ndata: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\r\n\r\n`)
})

// A payload that did not parse is left out: the stream ends with the error frame, not
// with an empty completion.
test('Responses malformed completed payload ends with incomplete_response without throwing', async t => {
  const r = await request(t, new Response('event: response.completed\ndata: oops\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(r.status, 200)
  let body
  await assert.doesNotReject(async () => { body = await r.text() })
  assert.equal(body.includes('response.completed'), false)
  const events = responseEvents(body)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'error')
  assert.equal(events[0].code, 'incomplete_response')
})

test('Responses error uses the held LF separator when it crosses a CR chunk', async t => {
  const r = await request(t, new Response(chunks(['data: event: response.completed\r', '\n\n']), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses preserves an independently wrapped [DONE] but reports a missing terminal event', async t => {
  const r = await request(t, new Response('data: event: done\n\ndata: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'event: done\ndata: [DONE]\n\ndata: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses records a held CRLF separator split after CR', async t => {
  const r = await request(t, new Response(chunks(['data: event: response.completed\r\n\r', '\n']), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\r\n\r\n')
})

test('Responses preserves a closed [DONE] but reports a missing terminal event', async t => {
  const r = await request(t, new Response('data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: [DONE]\n\ndata: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses converts a double-wrapped JoyCode failure and suppresses later success', async t => {
  const failure = {
    code: 'QUOTA_EXHAUSTED',
    message: 'credits exhausted',
    cause: { detail: 'billing limit' },
    status: 'FAILED_RESPONSE',
  }
  const upstreamText = [
    `data: data: ${JSON.stringify(failure)}\n\n`,
    `data: data: ${JSON.stringify({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'unexpected' }] }] } })}\n\n`,
  ].join('')
  const split = upstreamText.indexOf('credits') + 3
  const r = await request(t, new Response(chunks([
    upstreamText.slice(0, split),
    upstreamText.slice(split),
  ]), { headers: { 'content-type': 'text/event-stream' } }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  const events = responseEvents(body)
  assert.equal(r.status, 200)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'error')
  assert.equal(events[0].code, failure.code)
  assert.equal(events[0].cause.detail, failure.cause.detail)
  assert.equal(events.some(event => event.type === 'response.completed'), false)
})

test('Responses leaves out a valid business failure that lacks its blank line', async t => {
  const failure = { status: 'FAILED_RESPONSE', code: 'QUOTA_EXHAUSTED', message: 'credits exhausted' }
  const r = await request(t, new Response(`data: data: ${JSON.stringify(failure)}\n`, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses preserves a wrapped [DONE] after a successful terminal event', async t => {
  const event = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const upstreamText = `data: ${JSON.stringify(event)}\n\ndata: event: done\n\ndata: [DONE]\n\n`
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), `data: ${JSON.stringify(event)}\n\nevent: done\ndata: [DONE]\n\n`)
})

test('Responses errors end the same way after whole or split CRLF heartbeats', async t => {
  let parts = [': heartbeat\r\n']
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: '', orgFullName: '' } })
    }
    return new Response(chunks(parts), { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  let first
  for (let split of [false, true]) {
    parts = split ? [': heartbeat\r', '\n'] : [': heartbeat\r\n']
    const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'GPT-6 Astra', input: 'OK', stream: true }),
    })
    const body = await r.text()
    assert.equal(body, first ?? ': heartbeat\r\ndata: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\r\n\r\n')
    first ??= body
  }
})

// Separate contexts avoid stacked fetch mocks leaking under Bun's node:test adapter.
for (const [label, output] of [['no output', []], ['empty reasoning', [{ type: 'reasoning', summary: [] }]]]) {
  test(`Responses converts an empty completion into empty_response: ${label}`, async t => {
    const completed = { type: 'response.completed', response: { status: 'completed', output } }
    const r = await request(t, new Response(`data: ${JSON.stringify(completed)}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    }), {
      input: 'https://api-ai.jd.com/v1/responses',
      payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
    })
    const body = await r.text()
    const events = responseEvents(body)
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'error')
    assert.equal(events[0].code, 'empty_response')
    assert.equal(body.includes('response.completed'), false)
  })
}

test('Responses reports incomplete_response when EOF has no terminal event', async t => {
  const delta = { type: 'response.output_text.delta', delta: 'partial' }
  const upstreamText = `data: ${JSON.stringify(delta)}\n\n`
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  const events = responseEvents(body)
  assert.equal(body.startsWith(upstreamText), true)
  assert.equal(events.at(-1).type, 'error')
  assert.equal(events.at(-1).code, 'incomplete_response')
})

{
  for (const [label, marker] of [
    ['a terminal', 'data: event: response.completed\n\n'],
    ['a non-terminal', 'data: event: response.output_item.added\n\n'],
  ]) {
    test(`Responses reports incomplete_response when the stream is cut after ${label} wrapped event name`, async t => {
      const upstreamText = [
        'data: event: response.created\n\n',
        'data: data: {"type":"response.created","sequence_number":0}\n\n',
        'data: event: response.output_text.delta\n\n',
        'data: data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
        marker,
      ].join('')
      const r = await request(t, new Response(upstreamText, {
        headers: { 'content-type': 'text/event-stream' },
      }), {
        input: 'https://api-ai.jd.com/v1/responses',
        payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
      })
      const body = await r.text()
      const frames = body.split('\n\n').filter(frame => frame.trim())
      assert.deepEqual(frames.map(frame => frame.split('\n')), [
        ['event: response.created', 'data: {"type":"response.created","sequence_number":0}'],
        ['event: response.output_text.delta', 'data: {"type":"response.output_text.delta","delta":"OK"}'],
        ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
      ])
    })
  }
}
// The upstream cut a wrapped stream right after the terminal event name. The name never
// reaches the client: the stream ends on the error frame, and every frame it left can be
// dispatched by an SSE client.
test('Responses ends a realistic wrapped stream cut after the terminal event name with incomplete_response', async t => {
  const upstreamText = [
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0,"response":{"id":"resp_1","status":"in_progress"}}\n\n',
    'data: event: response.in_progress\n\n',
    'data: data: {"type":"response.in_progress","sequence_number":1,"response":{"id":"resp_1","status":"in_progress"}}\n\n',
    'data: event: response.output_item.added\n\n',
    'data: data: {"type":"response.output_item.added","sequence_number":2,"item":{"id":"msg_1","type":"message"}}\n\n',
    'data: event: response.content_part.added\n\n',
    'data: data: {"type":"response.content_part.added","sequence_number":3,"part":{"type":"output_text","text":""}}\n\n',
    'data: event: response.output_text.delta\n\n',
    'data: data: {"type":"response.output_text.delta","sequence_number":4,"item_id":"msg_1","delta":"OK"}\n\n',
    'data: event: response.output_text.done\n\n',
    'data: data: {"type":"response.output_text.done","sequence_number":5,"item_id":"msg_1","text":"OK"}\n\n',
    'data: event: response.content_part.done\n\n',
    'data: data: {"type":"response.content_part.done","sequence_number":6,"part":{"type":"output_text","text":"OK"}}\n\n',
    'data: event: response.output_item.done\n\n',
    'data: data: {"type":"response.output_item.done","sequence_number":7,"item":{"id":"msg_1","type":"message"}}\n\n',
    'data: event: response.completed\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  assert.ok(
    body.endsWith('data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n'),
    body,
  )
  for (const frame of body.split('\n\n').filter(text => text.trim())) {
    const data = frame.split('\n').filter(line => line.startsWith('data:'))
    // A frame a client can dispatch carries data: an event name on its own names nothing.
    assert.ok(data.length, `frame without data: ${JSON.stringify(frame)}`)
    for (const line of data) {
      let parsed
      try {
        parsed = JSON.parse(line.slice(5))
      } catch (error) {
        assert.fail(`unparseable frame ${JSON.stringify(frame)}: ${error.message}`)
      }
      assert.ok(parsed)
    }
  }
})

// An event name is not a payload: a standard stream whose terminal event carries a name
// but no data still ends with the error frame.
test('Responses reports incomplete_response when a standard terminal event has no data', async t => {
  const upstreamText = [
    'event: response.output_text.delta\n',
    'data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'event: response.completed\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
    ['event: response.output_text.delta', 'data: {"type":"response.output_text.delta","delta":"OK"}'],
    ['event: response.completed'],
    ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
  ])
})

// An event name cannot stand in for a payload that never arrived or did not parse: the
// frame is left out and the stream ends with the error frame.
{
  for (const [label, head, tail] of [
    ['a wrapped name', 'data: event: response.completed\n\n', 'data: data: {"type":"response.completed","sequence_number":2,"resp'],
    ['a wrapped name and empty data', 'data: event: response.completed\n\n', 'data: data: '],
    ['a standard name', 'event: response.completed\n', 'data: {"type":"response.completed","sequence_number":2,"resp'],
  ]) {
    test(`Responses does not finish on ${label} whose data did not parse`, async t => {
      const upstreamText = [
        'data: event: response.output_text.delta\n\n',
        'data: data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
        head,
        tail,
        '\n\n',
      ].join('')
      const r = await request(t, new Response(upstreamText, {
        headers: { 'content-type': 'text/event-stream' },
      }), {
        input: 'https://api-ai.jd.com/v1/responses',
        payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
      })
      const body = await r.text()
      assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
        ['event: response.output_text.delta', 'data: {"type":"response.output_text.delta","delta":"OK"}'],
        ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
      ])
    })
  }
}

// A terminal event name whose data did not parse cannot end the response: the frame
// is left out and the stream ends with the error frame.
{
  for (const [label, data] of [
    ['empty data', 'data: \n'],
    ['data that did not parse', 'data: {"type":"response.completed","resp\n'],
  ]) {
    test(`Responses does not end on a completed event name whose ${label}`, async t => {
      const upstreamText = [
        'event: response.completed\n',
        data,
        '\n',
      ].join('')
      const r = await request(t, new Response(upstreamText, {
        headers: { 'content-type': 'text/event-stream' },
      }), {
        input: 'https://api-ai.jd.com/v1/responses',
        payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
      })
      const body = await r.text()
      assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
        ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
      ])
    })
  }
}

// A payload whose type is not a string carries no type of its own: the event name
// cannot stand in for it.
test('Responses leaves out a completed event name whose payload type is not a string', async t => {
  const upstreamText = [
    'event: response.completed\n',
    'data: {"type":123}\n',
    '\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
    ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
  ])
})
// The Anthropic gateway wraps its event names the same way. A name whose data never
// arrived is left out instead of reaching the client as a bare event line.
test('Anthropic leaves out a wrapped event name whose data never arrived', async t => {
  const upstreamText = [
    'data: event: message_start\n\n',
    'data: data: {"type":"message_start","message":{"id":"msg_1"}}\n\n',
    'data: event: message_stop\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/messages',
    payload: { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }], stream: true },
  })
  assert.equal(await r.text(), 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1"}}\n\n')
})

test('Anthropic leaves out a wrapped event name that another name replaced', async t => {
  const upstreamText = [
    'data: event: message_start\n\n',
    'data: event: message_stop\n\n',
    'data: data: {"type":"message_stop"}\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/messages',
    payload: { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }], stream: true },
  })
  assert.equal(await r.text(), 'event: message_stop\ndata: {"type":"message_stop"}\n\n')
})

{
  const upstreamText = [
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: event: response.completed\n\n',
    'data: data: {"type":"response.completed","sequence_number":2,"response":{"output":[]}}',
  ].join('')
  for (const [label, length] of [
    ['is cut inside its data line', upstreamText.length - 40],
    ['lacks its closing blank line', upstreamText.length],
  ]) {
    test(`Responses leaves out a wrapped terminal event that ${label}, and ends with incomplete_response`, async t => {
      const r = await request(t, new Response(upstreamText.slice(0, length), {
        headers: { 'content-type': 'text/event-stream' },
      }), {
        input: 'https://api-ai.jd.com/v1/responses',
        payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
      })
      const body = await r.text()
      assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
        ['event: response.created', 'data: {"type":"response.created","sequence_number":0}'],
        ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
      ])
    })
  }
}

test('Responses unwraps a double-wrapped data line whose CRLF crosses chunks', async t => {
  const completed = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const upstreamText = `data: event: response.output_text.delta\r\n\r\ndata: data: {"type":"response.output_text.delta","delta":"OK"}\r\n\ndata: event: response.completed\r\n\r\ndata: data: ${JSON.stringify(completed)}\r\n\r\n`
  const split = upstreamText.indexOf('}\r\n\n') + 2
  const r = await request(t, new Response(chunks([upstreamText.slice(0, split), upstreamText.slice(split)]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), `event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"OK"}\r\n\nevent: response.completed\r\ndata: ${JSON.stringify(completed)}\r\n\r\n`)
})

test('Responses does not clear a pending CR when an empty chunk arrives', async t => {
  const completed = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const upstreamText = `event: response.completed\rdata: ${JSON.stringify(completed)}\r`
  const r = await request(t, new Response(chunks([upstreamText, '', '\n']), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\r\n\r\n')
})

test('Responses keeps a [DONE] frame with a standard event name but reports a missing terminal event', async t => {
  const upstreamText = 'event: done\ndata: [DONE]\n\n'
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), `${upstreamText}data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n`)
})

test('Responses leaves out a wrapped terminal event name followed by a complete [DONE] instead of its payload', async t => {
  const upstreamText = [
    'data: event: response.output_text.delta\n\n',
    'data: data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    'data: event: response.completed\n\n',
    'data: [DONE]\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
    ['event: response.output_text.delta', 'data: {"type":"response.output_text.delta","delta":"OK"}'],
    ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
  ])
})

test('Responses leaves out a comment cut mid-line after a wrapped event name', async t => {
  const upstreamText = 'data: event: response.output_text.delta\n\ndata: data: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: event: response.completed\n\n: heartbee'
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.deepEqual(await r.text(), 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses keeps a cross-chunk CRLF separate from an LF event separator', async t => {
  const upstreamText = 'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"OK"}\r\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n'
  const split = upstreamText.indexOf('}\r\n\n') + 2
  const r = await request(t, new Response(chunks([upstreamText.slice(0, split), upstreamText.slice(split)]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), upstreamText)
})

test('Responses preserves a standard CRLF stream byte-for-byte at every split', async t => {
  const completed = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const upstreamText = `event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"OK"}\r\n\r\nevent: response.completed\r\ndata: ${JSON.stringify(completed)}\r\n\r\n`
  let split = 1
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    return new Response(chunks([upstreamText.slice(0, split), upstreamText.slice(split)]), {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  for (; split < upstreamText.length; split++) {
    const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'GPT-6 Astra', input: 'OK', stream: true }),
    })
    assert.equal(await r.text(), upstreamText, `split at ${split} changes the standard stream`)
  }
})

test('Responses delivers a frame ended by a lone CR before more chunks arrive', async t => {
  const completed = { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const first = `event: response.completed\rdata: ${JSON.stringify(completed)}\r\r`
  let source
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    return new Response(new ReadableStream({ start(controller) { source = controller; controller.enqueue(new TextEncoder().encode(first)) } }), {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'GPT-6 Astra', input: 'OK', stream: true }),
  })
  const reader = r.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  while (!body.includes('response.completed')) {
    const { value, done } = await reader.read()
    assert.equal(done, false, 'the CR-terminated frame waits for another chunk or EOF')
    body += decoder.decode(value, { stream: true })
  }
  source.close()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    body += decoder.decode(value, { stream: true })
  }
  assert.equal(body, first)
})

test('Responses passes a heartbeat before a wrapped event name on at once', async t => {
  const created = { type: 'response.created', sequence_number: 0 }
  const completed = { type: 'response.completed', sequence_number: 1, response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } }
  const untilTheHeartbeat = `: heartbeat\ndata: event: response.created\n\n`
  const rest = `data: data: ${JSON.stringify(created)}\n\n`
    + `data: event: response.completed\n\ndata: data: ${JSON.stringify(completed)}\n\n`
  let source
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    return new Response(new ReadableStream({
      start(controller) {
        source = controller
        controller.enqueue(new TextEncoder().encode(untilTheHeartbeat))
      },
    }), {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'GPT-6 Astra', input: 'OK', stream: true }),
  })
  const reader = r.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  while (!body.includes(': heartbeat\n')) {
    const { value, done } = await reader.read()
    assert.equal(done, false, 'the heartbeat is held back until the data arrives')
    body += decoder.decode(value, { stream: true })
  }
  source.enqueue(new TextEncoder().encode(rest))
  source.close()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    body += decoder.decode(value, { stream: true })
  }
  assert.equal(body, [
    ': heartbeat\n',
    `event: response.created\ndata: ${JSON.stringify(created)}\n\n`,
    `event: response.completed\ndata: ${JSON.stringify(completed)}\n\n`,
  ].join(''))
})

test('Responses joins a wrapped event name to its data when a comment comes right before the name', async t => {
  const upstreamText = [
    ': heartbeat\n',
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: event: response.completed\n\n',
    'data: data: {"type":"response.completed","sequence_number":1,"response":{"output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), [
    ': heartbeat\n',
    'event: response.created\n',
    'data: {"type":"response.created","sequence_number":0}\n\n',
    'event: response.completed\n',
    'data: {"type":"response.completed","sequence_number":1,"response":{"output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n',
  ].join(''))
})

test('Responses leaves out a wrapped terminal event that ends at a bare [DONE], and ends with incomplete_response', async t => {
  const upstreamText = [
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: event: response.completed\n\n',
    'data: [DONE]',
  ].join('')
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  assert.deepEqual(body.split('\n\n').filter(frame => frame.trim()).map(frame => frame.split('\n')), [
    ['event: response.created', 'data: {"type":"response.created","sequence_number":0}'],
    ['data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}'],
  ])
})

test('Responses leaves nothing unparseable at any cut of a wrapped stream', async t => {
  const upstreamText = [
    'data: event: response.created\n\n',
    'data: data: {"type":"response.created","sequence_number":0}\n\n',
    'data: event: response.output_item.added\n\n',
    'data: data: {"type":"response.output_item.added","sequence_number":1,"item":{"id":"msg_1","type":"message"}}\n\n',
    'data: event: response.output_text.delta\n\n',
    'data: data: {"type":"response.output_text.delta","item_id":"msg_1","delta":"OK"}\n\n',
    'data: event: response.completed\n\n',
    'data: data: {"type":"response.completed","sequence_number":3,"response":{"output":[]}}\n\n',
  ].join('')
  let cut = upstreamText.length
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 'test-tenant', orgFullName: 'test-org' } })
    }
    return new Response(upstreamText.slice(0, cut), { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  for (let at = 1; at <= upstreamText.length; at++) {
    cut = at
    const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'GPT-6 Astra', input: 'OK', stream: true }),
    })
    const body = await r.text()
    // Only a frame that a blank line ended reaches a client, so the body ends with one.
    assert.ok(body.endsWith('\n\n'), `cut at ${at}: ends without a blank line`)
    const events = []
    for (const frame of body.split('\n\n').filter(text => text.trim())) {
      const lines = frame.split('\n')
      const data = lines.filter(line => line.startsWith('data:'))
      // A frame with data has a JSON payload; a frame without one names no event.
      if (!data.length) assert.ok(!lines.some(line => line.startsWith('event:')), `cut at ${at}: ${JSON.stringify(frame)}`)
      for (const line of data) {
        try {
          events.push(JSON.parse(line.slice(5)))
        } catch (error) {
          assert.fail(`cut at ${at}: unparseable frame ${JSON.stringify(frame)}: ${error.message}`)
        }
      }
    }
    const last = events.at(-1)?.type
    assert.ok(last === 'response.completed' || last === 'error', `cut at ${at}: ends with ${last}`)
  }
})

test('Responses keeps the text of a stream whose lines end at a lone CR', async t => {
  const upstreamText = 'event: response.output_text.delta\rdata: {"type":"response.output_text.delta","delta":"OK"}\r\r'
    + 'event: response.completed\rdata: {"type":"response.completed","sequence_number":1}\r\r'
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), upstreamText)
})

test('Responses leaves out a standard terminal event that lacks its closing blank line', async t => {
  const upstreamText = 'event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}'
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), 'data: {"type":"error","code":"incomplete_response","message":"JoyCode 响应流未正常终止"}\n\n')
})

test('Responses preserves standard CRLF events byte for byte', async t => {
  const upstreamText = 'event: response.incomplete\r\ndata: {"type":"response.incomplete","response":{"status":"incomplete","output":[]}}\r\n\r\n'
  const r = await request(t, new Response(chunks([upstreamText.slice(0, 19), upstreamText.slice(19)]), {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  assert.equal(await r.text(), upstreamText)
})

{
  const cases = [
    ['text delta', [
      { type: 'response.output_text.delta', delta: 'hello' },
      { type: 'response.completed', response: { output: [] } },
    ]],
    ['text and tool deltas', [
      { type: 'response.output_text.delta', delta: 'hello' },
      { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{}' },
      { type: 'response.completed', response: { output: [] } },
    ]],
    ['function call', [
      { type: 'response.completed', response: { output: [{ type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{}' }] } },
    ]],
    ['completed output text', [
      { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'from output' }] }] } },
    ]],
    ['refusal', [
      { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'cannot help' }] }] } },
    ]],
    ['search call', [
      { type: 'response.completed', response: { output: [{ type: 'web_search_call', id: 'search_1', status: 'completed', action: { query: 'weather' } }] } },
    ]],
    ['image call', [
      { type: 'response.completed', response: { output: [{ type: 'image_generation_call', id: 'image_1', status: 'completed', result: 'encoded-image' }] } },
    ]],
    ['reasoning incomplete', [
      { type: 'response.incomplete', response: { status: 'incomplete', output: [{ type: 'reasoning', summary: [] }] } },
    ]],
    ['failed terminal', [
      { type: 'response.failed', response: { status: 'failed', output: [] } },
    ]],
    ['reasoning completed item', [
      { type: 'response.completed', response: { output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'internal' }] }] } },
    ]],
    ['encrypted reasoning', [
      { type: 'response.completed', response: { output: [{ type: 'reasoning', encrypted_content: 'encrypted-reasoning' }] } },
    ]],
  ]
  for (const [label, events] of cases) {
    test(`Responses preserves output bytes: ${label}`, async t => {
      const upstreamText = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
      const r = await request(t, new Response(upstreamText, {
        headers: { 'content-type': 'text/event-stream' },
    }), {
      input: 'https://api-ai.jd.com/v1/responses',
      payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
    })
    assert.equal(await r.text(), upstreamText, label)
    })
  }
}

test('Responses does not append another error after an upstream error event', async t => {
  const upstreamText = 'data: {"type":"error","code":"upstream_failure","message":"failed"}\n\n'
  const r = await request(t, new Response(upstreamText, {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', input: 'OK', stream: true },
  })
  const body = await r.text()
  const errors = responseEvents(body).filter(event => event.type === 'error')
  assert.equal(errors.length, 1)
  assert.equal(body, upstreamText)
})

test('Responses drops unstored reasoning ids but keeps inline reasoning and other ids', async t => {
  let sent
  const payload = {
    model: 'GPT-6 Astra',
    store: false,
    stream: true,
    input: [
      { type: 'message', role: 'user', content: 'OK' },
      { type: 'reasoning', id: 'rs_18e2e0b7486f2800000002e3', summary: [{ type: 'summary_text', text: 'notes' }] },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'ping', arguments: '{}' },
    ],
  }
  const r = await request(t, new Response('data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload,
    upstream(_url, init) { sent = JSON.parse(init.body) },
  })
  assert.equal(r.status, 200)
  assert.deepEqual(sent.input, [
    { type: 'message', role: 'user', content: 'OK' },
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'notes' }] },
    { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'ping', arguments: '{}' },
  ])
  assert.equal(sent.store, false)
})

test('Responses keeps reasoning ids when the upstream stores the items', async t => {
  let sent
  const reasoning = { type: 'reasoning', id: 'rs_stored', summary: [] }
  const r = await request(t, new Response('data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }), {
    input: 'https://api-ai.jd.com/v1/responses',
    payload: { model: 'GPT-6 Astra', store: true, stream: true, input: [reasoning] },
    upstream(_url, init) { sent = JSON.parse(init.body) },
  })
  assert.equal(r.status, 200)
  assert.deepEqual(sent.input, [reasoning])
})

test('Anthropic count_tokens returns 404 without contacting upstream', async t => {
  let fetchCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls++
    throw new Error('count_tokens must not call upstream')
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/messages/count_tokens', {
    method: 'POST',
    body: JSON.stringify({
      model: 'Claude-Opus-5-hq',
      messages: [{ role: 'user', content: 'hi' }],
    }),
  })
  assert.equal(r.status, 404)
  assert.equal(fetchCalls, 0)
  assert.equal((await r.json()).error.type, 'unsupported_endpoint')
})

for (const [name, input, payload, body] of [
  [
    'Responses',
    'https://api-ai.jd.com/v1/responses',
    { model: 'GPT-5.6 Sol', input: 'OK', stream: false },
    { id: 'resp_1', object: 'response', status: 'completed', output: [] },
  ],
  [
    'Anthropic Messages',
    'https://api-ai.jd.com/v1/messages',
    { model: 'Claude-Opus-5-hq', max_tokens: 8, messages: [{ role: 'user', content: 'OK' }] },
    { id: 'msg_1', type: 'message', role: 'assistant', content: [], stop_reason: 'end_turn' },
  ],
]) {
  test(`${name} non-streaming JSON is a valid success response`, async t => {
    const r = await request(t, Response.json(body), { input, payload })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), body)
  })
}

test('flatten applies only to Chat Completions, never Responses', async t => {
  let sent
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      return Response.json({ code: 0, data: { userId: 'test-user' } })
    }
    sent = JSON.parse(init.body)
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({}, { flatten: true })
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ model: 'GPT-5.6 Sol', input: 'OK', stream: true }),
  })
  await r.text()
  assert.equal(sent.input, 'OK')
  assert.equal(sent.messages, undefined)
})

test('HTTP 403 permission denial is not marked as expired credentials', async t => {
  const r = await request(t, () => Response.json({ error: { code: 'AI_GRAY_ACCESS_DENIED', message: 'denied' } }, { status: 403 }))
  assert.equal(r.status, 403)
  assert.equal(r.headers.get('x-magpie-sign-in'), 'kept')
})

test('AI_GRAY_ACCESS_DENIED refreshes identity once and retries with the new account', async t => {
  let infoCalls = 0
  let chats = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      infoCalls++
      return Response.json({
        code: 0,
        data: infoCalls === 1
          ? { userId: 'test-user', tenant: '', orgFullName: '' }
          : { userId: 'test-user', tenant: 'refreshed-tenant', orgFullName: 'refreshed-org' },
      })
    }
    chats++
    const sent = JSON.parse(init.body)
    if (chats === 1) {
      assert.equal(sent.orgFullName, '')
      assert.equal(sent.tenant, '')
      return Response.json({ code: 'AI_GRAY_ACCESS_DENIED', msg: '访问受限，请联系管理员开通' })
    }
    assert.equal(sent.orgFullName, 'refreshed-org')
    assert.equal(sent.tenant, 'refreshed-tenant')
    assert.equal(init.headers.get('tenant'), 'refreshed-tenant')
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }], stream: true }),
  })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), 'data: [DONE]\n\n')
  assert.equal(infoCalls, 2)
  assert.equal(chats, 2)
})

test('a second AI_GRAY_ACCESS_DENIED stays 403 and does not fetch identity again', async t => {
  let infoCalls = 0
  let chats = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      infoCalls++
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 't', orgFullName: 'o' } })
    }
    chats++
    return Response.json({ code: 'AI_GRAY_ACCESS_DENIED', msg: '访问受限，请联系管理员开通' })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }] }),
  })
  assert.equal(r.status, 403)
  assert.equal(r.headers.get('x-magpie-sign-in'), 'kept')
  assert.equal((await r.json()).error.message, '访问受限，请联系管理员开通')
  assert.equal(infoCalls, 2)
  assert.equal(chats, 2)
})

test('plain HTTP 403 is not retried', async t => {
  let infoCalls = 0
  let chats = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).searchParams.get('functionId') === 'joycode_userInfo') {
      infoCalls++
      return Response.json({ code: 0, data: { userId: 'test-user', tenant: 't', orgFullName: 'o' } })
    }
    chats++
    return new Response('nope', { status: 403 })
  })
  const hooks = await plugin.server({})
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake-key' }))
  const r = await loader.fetch('https://api-ai.jd.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'JoyAI-Code-1.6', messages: [{ role: 'user', content: 'OK' }] }),
  })
  assert.equal(r.status, 403)
  assert.equal(r.headers.get('x-magpie-sign-in'), 'kept')
  assert.equal(infoCalls, 1)
  assert.equal(chats, 1)
})

test('non-streaming chat JSON larger than 1MB is returned intact', async t => {
  const content = 'x'.repeat(1_200_000)
  const r = await request(t, Response.json({ choices: [{ message: { content } }] }))
  assert.equal(r.status, 200)
  assert.equal((await r.json()).choices[0].message.content, content)
})
