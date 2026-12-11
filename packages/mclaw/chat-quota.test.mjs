// 额度/token 耗尽：MClaw 在额度用尽时并不返回错误码，而是 HTTP 200 + SSE
// chat.completion.chunk，带 tokenStatus:"over" 且 delta.content 为「token已耗尽」，
// usage 为空对象。旧实现看到 choices 就原样透传，magpie 因此把它当成成功响应，
// 不会回退到路由组里的下一个供应商。这里锁定「必须转成 502 quota_exhausted」，
// 同时确保非额度的 401/503 与正常流不受影响。
import './nonet.mjs'
import { expect, test } from 'bun:test'
import { _internal } from './index.mjs'

const { normalizeChatResponse } = _internal

const response = (body, init = {}) => new Response(
  new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body))
      controller.close()
    },
  }),
  init,
)

const SSE = { status: 200, headers: { 'content-type': 'text/event-stream' } }

test('SSE tokenStatus over 转成 502 quota_exhausted', async () => {
  const chunk = {
    id: '1',
    object: 'chat.completion.chunk',
    model: 'mclaw/huoshan_deepseek_v4_1_flash',
    tokenStatus: 'over',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'token已耗尽' }, finish_reason: 'stop' }],
    usage: {},
  }
  const res = await normalizeChatResponse(response('data: ' + JSON.stringify(chunk) + '\n\ndata:[DONE]\n\n', SSE))
  expect(res.status).toBe(502)
  const body = await res.json()
  expect(body.error.code).toBe('quota_exhausted')
  expect(body.error.message).toContain('token已耗尽')
})

test('额度耗尽转 502 后保留登录态', async () => {
  const chunk = { tokenStatus: 'over', choices: [{ index: 0, delta: { content: 'token已耗尽' } }], usage: {} }
  const res = await normalizeChatResponse(response('data: ' + JSON.stringify(chunk) + '\n\n', SSE))
  expect(res.status).toBe(502)
  expect(res.headers.get('x-magpie-sign-in')).toBe('kept')
})

test('裸 JSON token 耗尽转 502', async () => {
  const res = await normalizeChatResponse(
    response(JSON.stringify({ error: { code: '01000002', message: 'token已耗尽' } }), SSE),
  )
  expect(res.status).toBe(502)
  const body = await res.json()
  expect(body.error.code).toBe('quota_exhausted')
  expect(body.error.message).toBe('token已耗尽')
})

test('HTTP 429 配额文案转 502', async () => {
  const res = await normalizeChatResponse(response(JSON.stringify({ msg: 'token已耗尽' }), { status: 429 }))
  expect(res.status).toBe(502)
  expect((await res.json()).error.code).toBe('quota_exhausted')
})

test('SSE error 事件配额文案转 502', async () => {
  const sse = 'data: ' + JSON.stringify({ error: { code: '01000003', message: 'token已耗尽' } }) + '\n\n'
  const res = await normalizeChatResponse(response(sse, SSE))
  expect(res.status).toBe(502)
  expect((await res.json()).error.code).toBe('quota_exhausted')
})

test('多种配额措辞都转 502', async () => {
  for (const message of ['额度已用尽', '额度已耗尽', '积分不足', 'quota exceeded', 'insufficient balance']) {
    const res = await normalizeChatResponse(response(JSON.stringify({ error: { code: '9999', message } }), SSE))
    expect(res.status).toBe(502)
    expect((await res.json()).error.code).toBe('quota_exhausted')
  }
})

test('鉴权失败仍然映射 401 而不是 502', async () => {
  const res = await normalizeChatResponse(
    response(JSON.stringify({ error: { code: '01000002', message: 'invalid api key' } }), SSE),
  )
  expect(res.status).toBe(401)
  expect(res.headers.get('x-magpie-sign-in')).toBe('expired')
})

test('非配额的上游错误保留原状态码', async () => {
  const res = await normalizeChatResponse(response(JSON.stringify({ error: { message: 'boom' } }), { status: 503 }))
  expect(res.status).toBe(503)
  expect(await res.text()).toContain('boom')
})

test('正常 SSE 流原样透传', async () => {
  const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hello' } }] }) + '\n\n'
  const res = await normalizeChatResponse(response(sse, SSE))
  expect(res.status).toBe(200)
  expect(await res.text()).toContain('hello')
})

test('正常回答里出现「耗尽」二字不误判', async () => {
  const chunk = { tokenStatus: 'ok', choices: [{ index: 0, delta: { content: '电量已耗尽' } }], usage: {} }
  const res = await normalizeChatResponse(response('data: ' + JSON.stringify(chunk) + '\n\n', SSE))
  expect(res.status).toBe(200)
})

const frame = (payload, newline = '\n') => 'data: ' + JSON.stringify(payload) + newline + newline
const exhaustedChunk = { tokenStatus: 'over', choices: [{ delta: { content: 'token已耗尽' }, finish_reason: 'stop' }], usage: {} }
const streamResponse = (chunks, headers = SSE.headers) => new Response(new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    controller.close()
  },
}), { status: 200, headers })

// 每个字节边界都拆一次：包括 data:、JSON 字段以及中文的 UTF-8 字节内部。
test('额度事件在任意网络字节边界分块都识别，包括 UTF-8 内部', async () => {
  const bytes = new TextEncoder().encode(frame(exhaustedChunk))
  for (let split = 1; split < bytes.length; split++) {
    const res = await normalizeChatResponse(streamResponse([bytes.slice(0, split), bytes.slice(split)]))
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toBe('token已耗尽')
  }
})

test('没有 SSE 响应头且 data: 前缀被拆开也识别', async () => {
  const text = frame(exhaustedChunk)
  const res = await normalizeChatResponse(streamResponse(['d', text.slice(1)], {}))
  expect(res.status).toBe(502)
})

test('额度帧前面有心跳、event 字段和空 role 帧也识别', async () => {
  const res = await normalizeChatResponse(streamResponse([
    ': ping\n\n', 'event: message\n' + frame({ choices: [{ delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
    frame(exhaustedChunk),
  ]))
  expect(res.status).toBe(502)
})

test('CRLF 事件和多行 data 能组成完整 JSON', async () => {
  const res = await normalizeChatResponse(streamResponse([
    'event: message\r\ndata: {"tokenStatus":"over",\r\ndata: "choices":[]}\r\n\r\n',
  ]))
  expect(res.status).toBe(502)
})

test('末尾没有事件分隔符也在 EOF 时识别', async () => {
  const res = await normalizeChatResponse(streamResponse([frame(exhaustedChunk).trimEnd()]))
  expect(res.status).toBe(502)
})

test('只给耗尽状态而文案不同或为空也识别', async () => {
  for (const content of ['本月可用量不足', '请稍后重试', '']) {
    const res = await normalizeChatResponse(streamResponse([frame({ tokenStatus: 'over', choices: [{ delta: { content } }] })]))
    expect(res.status).toBe(502)
    expect((await res.json()).error.code).toBe('quota_exhausted')
  }
})

test('token_status 和状态别名不依赖文案识别', async () => {
  for (const token_status of ['exhausted', 'used_up', 'insufficient', ' OVER ']) {
    const res = await normalizeChatResponse(streamResponse([frame({ token_status, choices: [] })]))
    expect(res.status).toBe(502)
  }
})

test('正常回答讨论额度、余额或 token 耗尽时原样透传', async () => {
  for (const content of ['当额度已用尽时，请等待下个月重置。', 'token已耗尽', 'quota exceeded means you should wait', 'insufficient balance']) {
    for (const tokenStatus of ['ok', undefined]) {
      const text = frame({ tokenStatus, choices: [{ delta: { content } }] })
      const res = await normalizeChatResponse(streamResponse([text]))
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(text)
    }
  }
})

test('正常流的心跳、角色、工具和推理帧逐字节保留', async () => {
  for (const delta of [{ content: '你好' }, { reasoning_content: '额度已耗尽的原因' }, { tool_calls: [{ index: 0, function: { name: 'quota_exceeded', arguments: '{}' } }] }]) {
    const text = ': ping\r\n\r\n' + frame({ choices: [{ delta: { role: 'assistant' } }] }, '\r\n') + frame({ choices: [{ delta }] }, '\r\n') + 'data: [DONE]\r\n\r\n'
    const res = await normalizeChatResponse(streamResponse([...new TextEncoder().encode(text)].map((b) => Uint8Array.of(b))))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(text)
  }
})

test('首个正常正文发出后不把后面的 quota 文案重分类', async () => {
  const text = frame({ choices: [{ delta: { content: 'hello' } }] }) + frame(exhaustedChunk)
  const res = await normalizeChatResponse(streamResponse([text]))
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(text)
})

test('正常正文一到就返回，不等待上游流结束；取消会传给上游', async () => {
  let cancelled = false
  const res = await normalizeChatResponse(new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: 'hello' } }] }))) },
    cancel() { cancelled = true },
  }), SSE))
  expect(res.status).toBe(200)
  await res.body.cancel()
  expect(cancelled).toBe(true)
})

test('额度错误会取消未结束的上游流', async () => {
  let cancelled = false
  const res = await normalizeChatResponse(new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(frame(exhaustedChunk))) },
    cancel() { cancelled = true },
  }), SSE))
  expect(res.status).toBe(502)
  expect(cancelled).toBe(true)
})

test('最多预读 16 个心跳事件，达到上限就透传且可取消', async () => {
  let cancelled = false
  const text = ': ping\n\n'.repeat(16)
  const res = await normalizeChatResponse(new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(text)) },
    cancel() { cancelled = true },
  }), SSE))
  expect(res.status).toBe(200)
  await res.body.cancel()
  expect(cancelled).toBe(true)
})

test('SSE 预读字节达到上限就透传，不等待不完整的大事件', async () => {
  const text = 'data: ' + 'x'.repeat(65536)
  const res = await normalizeChatResponse(streamResponse([text]))
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(text)
})

test('非配额 HTTP 错误保持原始字节与响应头', async () => {
  const bytes = Uint8Array.of(0, 255, 128, 1)
  const res = await normalizeChatResponse(new Response(bytes, { status: 503, headers: { 'content-type': 'application/octet-stream', 'retry-after': '3', 'content-length': '4' } }))
  expect(res.status).toBe(503)
  expect(res.headers.get('retry-after')).toBe('3')
  expect(res.headers.get('content-length')).toBe('4')
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
})

test('HTTP 401 不因额度文案被重写为登录保持', async () => {
  const text = JSON.stringify({ error: { message: 'quota exceeded' } })
  const res = await normalizeChatResponse(new Response(text, { status: 401 }))
  expect(res.status).toBe(401)
  expect(res.headers.get('x-magpie-sign-in')).toBe('expired')
  expect(await res.text()).toBe(text)
})

test('SSE 鉴权错误和非配额错误保留错误类型', async () => {
  for (const [code, status] of [['01000002', 401], ['01000005', 502]]) {
    const res = await normalizeChatResponse(streamResponse([frame({ error: { code, message: 'request rejected' } })]))
    expect(res.status).toBe(status)
    expect((await res.json()).error.code).toBe(code)
  }
})

test('非流式 JSON 也按明确 tokenStatus 识别额度耗尽', async () => {
  const res = await normalizeChatResponse(Response.json(exhaustedChunk))
  expect(res.status).toBe(502)
  expect((await res.json()).error.code).toBe('quota_exhausted')
})

test('错误体预读有字节上限，超长错误保持原始状态与内容', async () => {
  const text = 'x'.repeat(65536) + 'quota exceeded'
  const res = await normalizeChatResponse(new Response(text, { status: 503 }))
  expect(res.status).toBe(503)
  expect(await res.text()).toBe(text)
})


test('首个网络块大于预读上限时仍检查上限内的完整额度事件', async () => {
  const res = await normalizeChatResponse(streamResponse([frame(exhaustedChunk) + ':'.repeat(70000)]))
  expect(res.status).toBe(502)
  expect((await res.json()).error.code).toBe('quota_exhausted')
})
