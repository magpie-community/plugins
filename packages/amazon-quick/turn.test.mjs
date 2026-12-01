import { test, expect, afterEach } from "bun:test"
import { collectCompletion, streamCompletion, crc32, _internal } from "./quick.mjs"

const tenantUrl = "https://cell.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev"
const auth = { type: "oauth", access: "aoa_1234567890abcdef", expires: Date.now() + 3600e3, tenantUrl, region: "us-east-1", clientId: "c", clientSecret: "s" }
const realWebSocket = globalThis.WebSocket

afterEach(() => { globalThis.WebSocket = realWebSocket })

function eventStream(headers, payload) {
  const parts = []
  for (const [name, value] of Object.entries(headers)) {
    const n = Buffer.from(name)
    const v = Buffer.from(value)
    const h = Buffer.alloc(4 + n.length + v.length)
    h[0] = n.length
    n.copy(h, 1)
    h[1 + n.length] = 7
    h.writeUInt16BE(v.length, 2 + n.length)
    v.copy(h, 4 + n.length)
    parts.push(h)
  }
  const hb = Buffer.concat(parts)
  const body = Buffer.from(payload)
  const total = 16 + hb.length + body.length
  const msg = Buffer.alloc(total)
  msg.writeUInt32BE(total, 0)
  msg.writeUInt32BE(hb.length, 4)
  msg.writeUInt32BE(crc32(msg.subarray(0, 8)), 8)
  hb.copy(msg, 12)
  body.copy(msg, 12 + hb.length)
  msg.writeUInt32BE(crc32(msg.subarray(0, total - 4)), total - 4)
  return msg
}

function replyTextFor(inner, text) {
  if (inner.type === "session_connect") return [{ type: "connected", payload: { user: { email: "test@example.com" } } }]
  if (inner.type !== "user_message") return []
  const tid = inner.payload.thread_id
  return [
    { type: "text_delta", thread_id: tid, payload: { delta: text } },
    { type: "turn_usage", thread_id: tid, payload: { input_tokens: 10, output_tokens: 5, total_tokens: 15, cache_read_tokens: 2 } },
    { type: "message_complete", thread_id: tid, payload: {} },
  ]
}

class FakeSocket {
  constructor(url, options) {
    this.url = url
    this.options = options
    this.sent = []
    this.binaryType = "blob"
    FakeSocket.last = this
    setTimeout(() => this.onopen?.(), 0)
  }
  send(data) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data)
    const env = JSON.parse(text)
    const inner = JSON.parse(Buffer.from(env.payload.payload, "base64").toString("utf8"))
    this.sent.push(inner)
    const frames = inner.type === "session_connect"
      ? [{ type: "connected", payload: { user: { email: "test@example.com" } } }]
      : FakeSocket.reply(inner)
    for (const frame of frames) setTimeout(() => this.emit(frame), 0)
  }
  emit(frame) {
    const outer = Buffer.from(JSON.stringify({ payload: Buffer.from(JSON.stringify(frame)).toString("base64") }))
    const msg = eventStream({ ":message-type": "event", ":event-type": "rawOutputEvent" }, outer)
    const copy = msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength)
    this.onmessage?.({ data: copy })
  }
  close() { this.closed = true }
}
FakeSocket.reply = (inner) => replyTextFor(inner, "Hello from Quick")

test("a whole turn runs over the AIDP socket and keeps the safety flags", async () => {
  globalThis.WebSocket = FakeSocket
  const got = await collectCompletion({ auth, body: { model: "quick-balanced", messages: [{ role: "system", content: "terse" }, { role: "user", content: "hi" }] } })
  expect(got.choices[0].message.content).toBe("Hello from Quick")
  expect(got.choices[0].finish_reason).toBe("stop")
  expect(got.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 2 } })
  const user = FakeSocket.last.sent.find((f) => f.type === "user_message")
  expect(user.payload.auto_routing).toBe(false)
  expect(user.payload.web_search_enabled).toBe(false)
  expect(user.payload.custom_prompt).toContain("terse")
  expect(FakeSocket.last.url).toContain("/streaming/quickwork-chat-bidirectional-stream")
  expect(FakeSocket.last.options.headers.Authorization).toBe("Bearer aoa_1234567890abcdef")
  expect(FakeSocket.last.sent.some((f) => f.type === "session_delete")).toBe(true)
})

test("a streamed turn emits OpenAI chunks and one DONE", async () => {
  globalThis.WebSocket = FakeSocket
  const res = await streamCompletion({ auth, body: { model: "quick-balanced", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "hi" }] } })
  expect(res.status).toBe(200)
  const text = await res.text()
  expect(text).toContain('"content":"Hello from Quick"')
  expect(text).toContain('"finish_reason":"stop"')
  expect(text).toContain('"usage"')
  expect(text.match(/\[DONE\]/g)).toHaveLength(1)
})

test("a caller tool call comes back as a tool_calls finish", async () => {
  globalThis.WebSocket = FakeSocket
  FakeSocket.reply = (inner) => [
    { type: "text_delta", thread_id: inner.payload.thread_id, payload: { delta: 'Let me check. <quick_tool_call>{"name":"weather","arguments":{"city":"HK"}}</quick_tool_call>' } },
    { type: "message_complete", thread_id: inner.payload.thread_id, payload: {} },
  ]
  const got = await collectCompletion({
    auth,
    body: {
      model: "quick-smart",
      messages: [{ role: "user", content: "weather?" }],
      tools: [{ type: "function", function: { name: "weather", parameters: { type: "object" } } }],
    },
  })
  expect(got.choices[0].finish_reason).toBe("tool_calls")
  expect(got.choices[0].message.content).toBe("Let me check. ")
  expect(got.choices[0].message.tool_calls).toMatchObject([{ type: "function", function: { name: "weather", arguments: '{"city":"HK"}' } }])
  FakeSocket.reply = (inner) => replyTextFor(inner, "Hello from Quick")
})

test("a guardrail block is an error response, not an empty answer", async () => {
  globalThis.WebSocket = FakeSocket
  FakeSocket.reply = (inner) => [
    { type: "guardrail_blocked", thread_id: inner.payload.thread_id, payload: { message: "blocked", reason: "policy" } },
  ]
  await expect(collectCompletion({ auth, body: { model: "quick-balanced", messages: [{ role: "user", content: "hi" }] } }))
    .rejects.toMatchObject({ status: 400, code: "guardrail_blocked" })
  expect(FakeSocket.last.sent.some((f) => f.type === "stop_generation")).toBe(true)
  FakeSocket.reply = (inner) => replyTextFor(inner, "Hello from Quick")
})

test("a reply that keeps streaming is not cut off by the idle limit", async () => {
  // 12 deltas 100 ms apart (1.2 s) against a 300 ms idle limit: an idle
  // limit resets on every frame, a per-part total limit would fail at 300 ms.
  _internal.setIdleTimeout(300)
  class DripSocket extends FakeSocket {
    send(data) {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data)
      const inner = JSON.parse(Buffer.from(JSON.parse(text).payload.payload, "base64").toString("utf8"))
      this.sent.push(inner)
      if (inner.type === "session_connect") { setTimeout(() => this.emit({ type: "connected", payload: {} }), 0); return }
      const tid = inner.payload.thread_id
      for (let i = 0; i < 12; i++) setTimeout(() => this.emit({ type: "text_delta", thread_id: tid, payload: { delta: "x" } }), i * 100)
      setTimeout(() => this.emit({ type: "message_complete", thread_id: tid, payload: {} }), 12 * 100)
    }
  }
  globalThis.WebSocket = DripSocket
  try {
    const got = await collectCompletion({ auth, body: { model: "quick-balanced", messages: [{ role: "user", content: "hi" }] } })
    expect(got.choices[0].message.content).toBe("x".repeat(12))
  } finally {
    _internal.setIdleTimeout(0)
  }
})

test("a socket dropped mid-turn is the turn's error, not the sign-in's", async () => {
  class DropSocket extends FakeSocket {
    send(data) {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data)
      const inner = JSON.parse(Buffer.from(JSON.parse(text).payload.payload, "base64").toString("utf8"))
      this.sent.push(inner)
      if (inner.type === "session_connect") { setTimeout(() => this.emit({ type: "connected", payload: {} }), 0); return }
      const tid = inner.payload.thread_id
      setTimeout(() => this.emit({ type: "text_delta", thread_id: tid, payload: { delta: "par" } }), 0)
      setTimeout(() => this.onclose?.({ code: 1006 }), 30)
    }
  }
  globalThis.WebSocket = DropSocket
  await expect(collectCompletion({ auth, body: { model: "quick-balanced", messages: [{ role: "user", content: "hi" }] } }))
    .rejects.toMatchObject({ code: "closed", retryable: true })
})
