// Model requests: OpenAI chat completions translated for the IDE agent's
// llm_utils_chat, and its SSE events back into an OpenAI answer.
import "./nonet.mjs"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

// the tools named natively in the body: past calls then go back as Trae's own turns
const TOOLS_ON = [{ type: "function", function: { name: "read", parameters: { type: "object" } } }]

let f
afterEach(() => f?.close())
// the llm_utils_chat requests a test asked: a 4011 also asks Trae CN's
// agent task once (agentv3.test.mjs), which these tests aren't about
const chatsAsked = () => f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat")

async function ask(body, auth = signedIn()) {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => auth)
  return opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}

test("chatDevice makes a stable 15/64 from a 16/32 sign-in without changing it", () => {
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  const site = _internal.SITES["trae-cn"]
  const shaped = _internal.chatDevice(auth, site)
  expect(shaped).not.toBe(auth)
  expect(shaped.deviceId).toMatch(/^[1-9]\d{14}$/)
  expect(shaped.machineId).toMatch(/^[0-9a-f]{64}$/)
  expect(_internal.chatDevice(auth, site)).toEqual(shaped)
  expect(auth.deviceId).toBe("1234567890123456")
  expect(auth.machineId).toBe("ab".repeat(16))
  const kept = signedIn({ deviceId: "123456789012345", machineId: "cd".repeat(32) })
  expect(_internal.chatDevice(kept, site)).toBe(kept)
  expect(_internal.chatDevice(auth, _internal.SITES["trae-global"])).toBe(auth)
})

test("a working 16/32 sign-in is asked as the device it signed in with", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  const res = await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, auth)
  expect(res.status).toBe(200)
  expect(f.seen).toHaveLength(1)
  expect(f.seen[0].headers.get("x-device-id")).toBe(auth.deviceId)
  expect(f.seen[0].headers.get("x-machine-id")).toBe(auth.machineId)
})

test("a 16/32 sign-in answered 4011 is asked once more as a stable 15/64, and stays there when that answers", async () => {
  f = fakeTrae()
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  const shaped = _internal.chatDevice(auth, _internal.SITES["trae-cn"])
  let n = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    n++
    if (n === 1) return sse([["error", { code: 4011, message: "limited" }]])
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  const send = await plugin(auth)
  const res = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(200)
  expect(f.seen[0].headers.get("x-device-id")).toBe(auth.deviceId)
  expect(f.seen[1].headers.get("x-device-id")).toBe(shaped.deviceId)
  expect(f.seen[1].headers.get("x-machine-id")).toBe(shaped.machineId)
  expect(auth.deviceId).toBe("1234567890123456")
  const again = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(again.status).toBe(200)
  expect(f.seen).toHaveLength(3)
  expect(f.seen[2].headers.get("x-device-id")).toBe(shaped.deviceId)
})

test("a 1001 on the derived device is answered as the stored 4011, and is not asked that way again", async () => {
  f = fakeTrae()
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  const shaped = _internal.chatDevice(auth, _internal.SITES["trae-cn"])
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    if (r.headers.get("x-device-id") === shaped.deviceId) return sse([["error", { code: 1001, message: "not signed in" }]])
    return sse([["error", { code: 4011, message: "limited" }]])
  })
  const send = await plugin(auth)
  const res = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(429)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error.message).toBe("Trae CN: limited (code 4011)")
  expect(chatsAsked().map((r) => r.headers.get("x-device-id"))).toEqual([auth.deviceId, shaped.deviceId])
  const again = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(again.status).toBe(429)
  expect(chatsAsked()).toHaveLength(3)
  expect(chatsAsked()[2].headers.get("x-device-id")).toBe(auth.deviceId)
})

test("both devices answered 4011: the next chat asks the stored device first", async () => {
  f = fakeTrae()
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  const shaped = _internal.chatDevice(auth, _internal.SITES["trae-cn"])
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: "limited" }]]))
  const send = await plugin(auth)
  const first = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(first.status).toBe(429)
  expect(chatsAsked().map((r) => r.headers.get("x-device-id"))).toEqual([auth.deviceId, shaped.deviceId])
  const second = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(second.status).toBe(429)
  expect(chatsAsked()[2].headers.get("x-device-id")).toBe(auth.deviceId)
  expect(chatsAsked().map((r) => r.headers.get("x-device-id"))).toEqual([auth.deviceId, shaped.deviceId, auth.deviceId, shaped.deviceId])
})

test("a 16/32 sign-in is not asked as another device for a refusal that isn't 4011", async () => {
  const auth = signedIn({ deviceId: "1234567890123456", machineId: "ab".repeat(16) })
  for (const answer of [
    () => sse([["error", { code: 1001, message: "not signed in" }]]),
    () => sse([["error", { code: 4008, message: "quota exceeded" }]]),
    () => new Response("down", { status: 500 }),
  ]) {
    f?.close()
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", answer)
    const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, auth)
    const chats = f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat")
    expect(res.status).not.toBe(200)
    expect(chats).toHaveLength(1)
    expect(chats[0].headers.get("x-device-id")).toBe(auth.deviceId)
  }
})

test("a sign-in that isn't the old 16/32 shape answered 4011 is not asked as another device", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: "limited" }]]))
  const auth = signedIn()
  const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, auth)
  expect(res.status).toBe(429)
  expect(chatsAsked()).toHaveLength(1)
  expect(chatsAsked()[0].headers.get("x-device-id")).toBe(auth.deviceId)
})

test("a 15/64 sign-in answered 4011 is not asked as another device", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: "limited" }]]))
  const auth = signedIn({ deviceId: "123456789012345", machineId: "ab".repeat(32) })
  const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }, auth)
  expect(res.status).toBe(429)
  expect(chatsAsked()).toHaveLength(1)
  expect(chatsAsked()[0].headers.get("x-device-id")).toBe(auth.deviceId)
})

test("a new 15/64 Trae CN device is not blocked and sends its shape", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const auth = signedIn({ deviceId: "123456789012345", machineId: "ab".repeat(32) })
  const res = await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, auth)
  expect(res.status).toBe(200)
  expect(f.seen[0].headers.get("x-device-id")).toBe(auth.deviceId)
  expect(f.seen[0].headers.get("x-machine-id")).toBe(auth.machineId)
})

async function chunks(res) {
  const out = []
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ")) continue
    const d = line.slice(6)
    out.push(d === "[DONE]" ? d : JSON.parse(d))
  }
  return out
}

const TOOLS = [{ type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }]

test("the request is the IDE's: its headers, the device, text parts, the tools natively", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["done", {}]]))
  await ask({ model: "glm-5", max_tokens: 100, tools: TOOLS, messages: [{ role: "system", content: "be brief" }, { role: "user", content: [{ type: "text", text: "hi" }] }] })
  const r = f.seen[0]
  expect(r.headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
  expect(r.headers.get("x-cloudide-token")).toBe("jwt-1")
  expect(r.headers.get("x-device-id")).toBe("1234567890123456789")
  expect(r.headers.get("x-machine-id")).toBe("ab".repeat(16))
  expect(r.headers.get("x-uid")).toBe("u-1")
  expect(r.headers.get("accept")).toBe("text/event-stream")
  const b = r.json
  expect(b.function).toBe("chat_v3")
  expect(b.config_name).toBe("glm-5")
  expect(b.model).toBe("glm-5")
  expect(b.max_tokens).toBe(100)
  expect(b.stream).toBe(true)
  expect(b.messages.map((m) => m.role)).toEqual(["system", "user"])
  expect(b.messages[0].content[0].text).toBe("be brief")
  expect(b.messages[1].content).toEqual([{ type: "text", text: "hi" }])
  expect(b.tools[0].function.name).toBe("read")
  expect(typeof b.tools[0].function.parameters).toBe("string")
})

test("tool history goes back as the turns Trae made: a call and its result", () => {
  const m = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "read a" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"path\":\"a\"}" } }] },
    { role: "tool", tool_call_id: "c1", content: "AAA" },
    { role: "user", content: "and b" },
  ] })
  expect(m.map((x) => x.role)).toEqual(["user", "assistant", "tool", "user"])
  expect(m[1].tool_calls).toEqual([{ id: "c1", type: "function", function_call: { name: "read", arguments: "{\"path\":\"a\"}" } }])
  expect(m[1].content).toBe(null)
  expect(m[2]).toEqual({ role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "AAA" }] })
})

test("an assistant turn folds into the calls turn after it, and parallel calls join one list", () => {
  // what agents send: a "let me read" turn, then the call
  const a = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "read a" },
    { role: "assistant", content: "let me read" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"path\":\"a\"}" } }] },
    { role: "tool", tool_call_id: "c1", content: "AAA" },
  ] })
  expect(a.map((x) => x.role)).toEqual(["user", "assistant", "tool"])
  expect(a[1].content[0].text).toBe("let me read")
  expect(a[1].tool_calls.map((c) => c.id)).toEqual(["c1"])

  // parallel calls split over two assistant turns (magpie#1275)
  const b = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "read a and b" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"path\":\"a\"}" } }] },
    { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "read", arguments: "{\"path\":\"b\"}" } }] },
    { role: "tool", tool_call_id: "c1", content: "AAA" },
    { role: "tool", tool_call_id: "c2", content: "BBB" },
  ] })
  expect(b.map((x) => x.role)).toEqual(["user", "assistant", "tool", "tool"])
  expect(b[1].tool_calls.map((c) => c.id)).toEqual(["c1", "c2"])
  expect(b[1].tool_calls[1].function_call).toEqual({ name: "read", arguments: "{\"path\":\"b\"}" })
})

test("a call with no name is dropped, and the result it would answer", () => {
  const a = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "do it" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "  ", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "RESULT" },
    { role: "user", content: "next" },
  ] })
  // no empty tool_calls list, and no result naming a call that isn't there;
  // the two user turns either side of the dropped pair fold together
  expect(a.map((x) => x.role)).toEqual(["user"])
  expect(a[0].content[0].text).toBe("do it\n\nnext")
  expect(a.some((x) => x.role === "tool")).toBe(false)

  // a named call beside an unnamed one keeps its own
  const b = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "do both" },
    { role: "assistant", content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "", arguments: "{}" } },
      { id: "c2", type: "function", function: { name: "read", arguments: "{\"path\":\"b\"}" } },
    ] },
    { role: "tool", tool_call_id: "c1", content: "DROPPED" },
    { role: "tool", tool_call_id: "c2", content: "KEPT" },
  ] })
  expect(b.map((x) => x.role)).toEqual(["user", "assistant", "tool"])
  expect(b[1].tool_calls.map((c) => c.id)).toEqual(["c2"])
  expect(b[2].tool_call_id).toBe("c2")
})

test("an assistant turn that loses every call keeps its text", () => {
  const m = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "hi" },
    { role: "assistant", content: "thinking out loud", tool_calls: [{ id: "c1", type: "function", function: { name: "", arguments: "{}" } }] },
    { role: "user", content: "ok" },
  ] })
  expect(m.map((x) => x.role)).toEqual(["user", "assistant", "user"])
  expect(m[1].content[0].text).toBe("thinking out loud")
  expect(m[1].tool_calls).toBeUndefined()
})

test("a result for a call the history doesn't carry goes as text, after the results that answer calls", () => {
  const m = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "AAA" },
    { role: "tool", tool_call_id: "c2", content: "BBB" },
  ] })
  // a tool turn naming no call sent is not a turn Trae takes
  expect(m.map((x) => x.role)).toEqual(["assistant", "tool", "user"])
  expect(m[1].content[0].text).toBe("AAA")
  expect(m[2].content[0].text).toBe("Result of the tool (call c2):\nBBB")
})

test("a result with no output says so: Trae refuses an empty one (4027)", () => {
  const m = _internal.traeMessages({ tools: TOOLS_ON, messages: [
    { role: "user", content: "touch a and b" },
    { role: "assistant", content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "read", arguments: "{}" } },
      { id: "c2", type: "function", function: { name: "read", arguments: "{}" } },
    ] },
    { role: "tool", tool_call_id: "c1", content: "" },
    { role: "tool", tool_call_id: "c2", content: [] },
  ] })
  expect(m.map((x) => x.role)).toEqual(["user", "assistant", "tool", "tool"])
  expect(m[2].content).toEqual([{ type: "text", text: "(no output)" }])
  expect(m[3].content).toEqual([{ type: "text", text: "(no output)" }])
})

test("without tools in the body, past calls and results go back as text, as they always did", () => {
  const msgs = [
    { role: "user", content: "read a" },
    { role: "assistant", content: "let me read", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"path\":\"a\"}" } }] },
    { role: "tool", tool_call_id: "c1", content: "AAA" },
    { role: "user", content: "sum it up" },
  ]
  for (const req of [{ messages: msgs }, { tools: TOOLS_ON, tool_choice: "none", messages: msgs }]) {
    const m = _internal.traeMessages(req)
    expect(m.map((x) => x.role)).toEqual(["user", "assistant", "user"])
    expect(m.some((x) => x.tool_calls || x.role === "tool")).toBe(false)
    expect(m[1].content[0].text).toBe('let me read\n<tool_call>{"name":"read","arguments":{"path":"a"}}</tool_call>')
    expect(m[2].content[0].text).toBe("Result of read (call c1):\nAAA\n\nsum it up")
  }
})

test("a stream: text, reasoning, a tool block split across events, a native call, usage", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["request_wait_in_queue", { position: 3 }],
    ["output", { reasoning_content: "think" }],
    ["output", { response: "Let me look. <tool" }],
    ["output", { response: '_call>{"name":"read","arguments":{"path":"a"}}</tool_call>' }],
    ["output", { tool_calls: [{ id: "n1", function: { name: "read", arguments: { path: "b" } } }] }],
    ["token_usage", { usage: { prompt_tokens: 10, completion_tokens: 5 } }],
    ["done", { finish_reason: "stop" }],
  ]))
  const res = await ask({ model: "glm-5", stream: true, tools: TOOLS, messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  const c = await chunks(res)
  const deltas = c.filter((x) => x !== "[DONE]" && x.choices?.length).map((x) => x.choices[0].delta)
  expect(deltas.map((d) => d.content ?? "").join("")).toBe("Let me look. ")
  expect(deltas.find((d) => d.reasoning_content).reasoning_content).toBe("think")
  const calls = deltas.flatMap((d) => d.tool_calls ?? [])
  expect(calls.map((t) => [t.index, t.function.name, t.function.arguments])).toEqual([[0, "read", '{"path":"a"}'], [1, "read", '{"path":"b"}']])
  expect(calls[1].id).toBe("n1")
  expect(c.at(-3).choices[0].finish_reason).toBe("tool_calls")
  expect(c.at(-2).usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, magpie_cache_unknown: true })
  expect(c.at(-1)).toBe("[DONE]")
})

// A working chat reply on Trae's endpoint proves the account JWT works, so
// it says X-Magpie-Sign-In: renewed even when the token did not just refresh
// (plugins#2749). A non-streaming mid-stream error keeps expired (1001) or
// kept (other failures) instead of saying renewed or overwriting expired.
test("a working chat reply says renewed, while a mid-stream error keeps its sign-in state (#2749)", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["output", { response: "ok" }],
    ["done", { finish_reason: "stop" }],
  ]))
  const streamed = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(streamed.status).toBe(200)
  expect(streamed.headers.get("X-Magpie-Sign-In")).toBe("renewed")

  const whole = await ask({ model: "glm-5", stream: false, messages: [{ role: "user", content: "hi" }] })
  expect(whole.status).toBe(200)
  expect(whole.headers.get("X-Magpie-Sign-In")).toBe("renewed")

  // non-streaming mid-stream 1001 arrives after an initial output event
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["output", { response: "partial" }],
    ["error", { code: 1001, message: "not login" }],
  ]))
  const lapsed = await ask({ model: "glm-5", stream: false, messages: [{ role: "user", content: "hi" }] })
  expect(lapsed.status).toBe(401)
  expect(lapsed.headers.get("X-Magpie-Sign-In")).toBe("expired")

  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["output", { response: "partial" }],
    ["error", { code: 5000, message: "backend hiccup" }],
  ]))
  const failed = await ask({ model: "glm-5", stream: false, messages: [{ role: "user", content: "hi" }] })
  expect(failed.status).toBe(502)
  expect(failed.headers.get("X-Magpie-Sign-In")).toBe("kept")
})

test("a native call streamed over several events goes on whole (#799)", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    // the arguments so far, each event
    ["output", { tool_calls: [{ id: "b1", index: 0, function: { name: "bash", arguments: "" } }] }],
    ["output", { tool_calls: [{ id: "b1", index: 0, function: { name: "bash", arguments: '{"command":"echo \\"T' } }] }],
    ["output", { tool_calls: [{ id: "b1", index: 0, function: { name: "bash", arguments: '{"command":"echo \\"Trae\\""}' } }] }],
    // only the new piece, the name only at first
    ["output", { tool_calls: [{ id: "r1", index: 1, function: { name: "read", arguments: '{"filePath":"C:/Users/j' } }] }],
    ["output", { tool_calls: [{ index: 1, function: { arguments: 'oe/a.txt"}' } }] }],
    // a whole call sent again
    ["output", { tool_calls: [{ id: "r1", index: 1, function: { name: "read", arguments: '{"filePath":"C:/Users/joe/a.txt"}' } }] }],
    ["done", {}],
  ]))
  const res = await ask({ model: "glm-5", stream: true, tools: TOOLS, messages: [{ role: "user", content: "hi" }] })
  const c = await chunks(res)
  const calls = c.filter((x) => x !== "[DONE]" && x.choices?.length).flatMap((x) => x.choices[0].delta.tool_calls ?? [])
  expect(calls.map((t) => [t.id, t.function.name, JSON.parse(t.function.arguments)])).toEqual([
    ["b1", "bash", { command: 'echo "Trae"' }],
    ["r1", "read", { filePath: "C:/Users/joe/a.txt" }],
  ])
})

test("no stream asked: one chat completion", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { content: "Hel" }], ["output", { content: "lo" }], ["done", {}]]))
  const res = await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  const b = await res.json()
  expect(b.object).toBe("chat.completion")
  expect(b.choices[0].message).toEqual({ role: "assistant", content: "Hello" })
  expect(b.choices[0].finish_reason).toBe("stop")
})

test("a text like a tag that isn't one goes through whole", () => {
  const t = new _internal.TextTools()
  expect(t.push("a <to").text).toBe("a ")
  expect(t.push("p> b").text).toBe("<top> b")
  expect(t.push("", true).text).toBe("")
})

test("a model chat_v3 doesn't know is asked of SOLO's function, which is kept for the account", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => (r.json.function === "chat_v3"
    ? sse([["error", { code: 4023, message: "model is unknown" }]])
    : sse([["output", { response: "solo" }], ["done", {}]])))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  const body = JSON.stringify({ model: "kimi-k3", messages: [{ role: "user", content: "hi" }] })
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body })
  expect((await res.json()).choices[0].message.content).toBe("solo")
  // (kimi-k3 isn't in the fallback list, so the list is read for it first)
  expect(f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").map((r) => r.json.function)).toEqual(["chat_v3", "solo_work_lite"])
  await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body })
  expect(f.seen.at(-1).json.function).toBe("solo_work_lite")
})

test("signed out (1001, or a 401) is a 401 that marks the account", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 1001, message: "not login" }]]))
  let res = await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect((await res.json()).error.message).toContain("sign in again")
  f.route("POST /api/agent/v3/llm_utils_chat", () => json({ code: 401, message: "unauthorized" }, 401))
  res = await ask({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
})

test("out of quota (4008) is a 429, the account kept", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4008, message: "quota exceeded" }]]))
  const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(429)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error.message).toBe("Trae CN: quota exceeded")
})

test("Trae CN's rate limit (4011) is a 429 that reads as a rate limit, the account kept", async () => {
  // the words Trae CN answered (orange27 on Discord), in the stream and as
  // a JSON error in a 200: a 502 had magpie treat a rate limit as trouble
  const said = "We're sorry, your requests have exceeded the rate limit. Please wait and try again later."
  f = fakeTrae()
  for (const answer of [() => sse([["error", { code: 4011, message: said }]]), () => json({ code: 4011, message: said })]) {
    f.route("POST /api/agent/v3/llm_utils_chat", answer)
    const res = await ask({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
    expect(res.status).toBe(429)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    const e = (await res.json()).error
    expect(e.type).toBe("rate_limit_error")
    expect(e.message).toBe(`Trae CN: ${said} (code 4011)`)
    expect(res.headers.get("retry-after")).toBeNull()
  }
})

// one plugin, as magpie's host keeps it, asked again and again: the state
// of an account's 4011s lives across its requests
async function plugin(auth = signedIn()) {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => auth)
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}
const HI = { model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }
const SAID = "We're sorry, your requests have exceeded the rate limit. Please wait and try again later."
const MIN = 60_000

test("Trae CN's 4011 for half an hour with nothing answered says it isn't a short limit, and asks to be left (#2409)", async () => {
  const t0 = Date.now()
  try {
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: SAID }]]))
    // a sign-in good for the two days the test passes through
    const ask = await plugin(signedIn({ expires: t0 + 48 * 60 * MIN }))
    // the first, and those within the half hour: Trae's words, a short rest
    for (const at of [0, 1, 10, 29]) {
      setSystemTime(new Date(t0 + at * MIN))
      const res = await ask(HI)
      expect(res.status).toBe(429)
      expect(res.headers.get("retry-after")).toBeNull()
      expect((await res.json()).error.message).toBe(`Trae CN: ${SAID} (code 4011)`)
    }
    setSystemTime(new Date(t0 + 31 * MIN))
    const res = await ask(HI)
    expect(res.status).toBe(429)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(res.headers.get("retry-after")).toBe("1800")
    const e = (await res.json()).error
    expect(e.type).toBe("rate_limit_error")
    expect(e.message).toStartWith("Trae CN: every request from this account for 31 minutes was answered 4011")
    expect(e.message).toContain(SAID)
    expect(e.message).toContain("isn't a short rate limit")
    expect(e.message).toContain("signing in again didn't help (plugins#2409)")
    // it still reads as a rate limit to magpie, never as money or a plan
    // used up, which would rest it otherwise
    expect(e.message).not.toMatch(/quota|credit|balance|billing|usage.?limit|daily|额度/i)
    // a day on, in hours
    setSystemTime(new Date(t0 + 26 * 60 * MIN))
    expect((await (await ask(HI)).json()).error.message).toContain("for 26 hours")
  } finally {
    setSystemTime()
  }
})

test("Trae CN's 4011 access_rejected says at once that it isn't a rate limit, and asks to be left (#2998)", async () => {
  // the answer of 2026-12-26: a 403, and the same as an error in a stream
  const said = "access_rejected [U002]"
  for (const answer of [() => json({ code: 4011, message: said }, 403), () => sse([["error", { code: 4011, message: said }]])]) {
    f?.close()
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", answer)
    f.route("POST /api/agent/v3/create_agent_task", answer)
    const res = await ask(HI)
    expect(res.status).toBe(429)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(res.headers.get("retry-after")).toBe("1800")
    const e = (await res.json()).error
    expect(e.type).toBe("rate_limit_error")
    expect(e.message).toStartWith("Trae CN: access_rejected [U002] (code 4011): ")
    expect(e.message).toContain("requests that don't come from its own app")
    expect(e.message).toContain("isn't a rate limit")
    expect(e.message).toContain("plugins#2998")
    // never read as money or a plan used up, as with the long 4011
    expect(e.message).not.toMatch(/quota|credit|balance|billing|usage.?limit|daily|额度/i)
  }
})

test("Trae CN's 4011 on the first request after half an hour with none asked says so at once (#2409)", async () => {
  const t0 = Date.now()
  try {
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["done", {}]]))
    const ask = await plugin(signedIn({ expires: t0 + 48 * 60 * MIN }))
    expect((await ask(HI)).status).toBe(200)
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: SAID }]]))
    setSystemTime(new Date(t0 + 45 * MIN))
    let res = await ask(HI)
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("1800")
    expect((await res.json()).error.message).toStartWith("Trae CN: this account's first request in 45 minutes, and every one since, was answered 4011")
    // magpie's retry a second later is the same run
    setSystemTime(new Date(t0 + 45 * MIN + 1000))
    res = await ask(HI)
    expect(res.headers.get("retry-after")).toBe("1800")
  } finally {
    setSystemTime()
  }
})

test("an answer between Trae CN's 4011s starts their count again: a burst limit stays a short one (#2409)", async () => {
  const t0 = Date.now()
  try {
    f = fakeTrae()
    const refuse = () => sse([["error", { code: 4011, message: SAID }]])
    f.route("POST /api/agent/v3/llm_utils_chat", refuse)
    const ask = await plugin(signedIn({ expires: t0 + 48 * 60 * MIN }))
    expect((await ask(HI)).status).toBe(429)
    setSystemTime(new Date(t0 + 20 * MIN))
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "ok" }], ["done", {}]]))
    expect((await ask(HI)).status).toBe(200)
    f.route("POST /api/agent/v3/llm_utils_chat", refuse)
    setSystemTime(new Date(t0 + 40 * MIN))
    const res = await ask(HI)
    expect(res.headers.get("retry-after")).toBeNull()
    expect((await res.json()).error.message).toBe(`Trae CN: ${SAID} (code 4011)`)
    // a first request since the plugin started says nothing of a wait it
    // didn't see
    const fresh = await plugin(signedIn({ uid: "u-2", expires: t0 + 48 * 60 * MIN }))
    setSystemTime(new Date(t0 + 90 * MIN))
    const r2 = await fresh(HI)
    expect(r2.status).toBe(429)
    expect(r2.headers.get("retry-after")).toBeNull()
    expect((await r2.json()).error.message).toBe(`Trae CN: ${SAID} (code 4011)`)
  } finally {
    setSystemTime()
  }
})

test("other refusals Trae CN words as limits (4008) are not counted as 4011s", async () => {
  const t0 = Date.now()
  try {
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4008, message: "quota exceeded" }]]))
    const ask = await plugin(signedIn({ expires: t0 + 48 * 60 * MIN }))
    await ask(HI)
    setSystemTime(new Date(t0 + 60 * MIN))
    const res = await ask(HI)
    expect(res.headers.get("retry-after")).toBeNull()
    expect((await res.json()).error.message).toBe("Trae CN: quota exceeded")
  } finally {
    setSystemTime()
  }
})

test("a tool block with a file's content written out raw, or its arguments beside the name, goes on whole (#799)", async () => {
  f = fakeTrae()
  const block = '<tool_call>{"name":"write","arguments":{"path":"a.py","content":"import sys\n\tprint(\\"hi\\")\n"}}</tool_call>'
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["output", { response: "Writing it. " + block }],
    ["output", { response: '<tool_call>{"name":"read","path":"a.py"}</tool_call>' }],
    ["done", {}],
  ]))
  const res = await ask({ model: "glm-5", stream: true, tools: TOOLS, messages: [{ role: "user", content: "hi" }] })
  const c = await chunks(res)
  const deltas = c.filter((x) => x !== "[DONE]" && x.choices?.length).map((x) => x.choices[0].delta)
  expect(deltas.map((d) => d.content ?? "").join("")).toBe("Writing it. ")
  const calls = deltas.flatMap((d) => d.tool_calls ?? [])
  expect(calls.map((t) => [t.function.name, JSON.parse(t.function.arguments)])).toEqual([
    ["write", { path: "a.py", content: 'import sys\n\tprint("hi")\n' }],
    ["read", { path: "a.py" }],
  ])
})

test("a native call's pieces that say neither id nor name join the call being written (#799)", () => {
  const nc = new _internal.NativeCalls()
  nc.push({ id: "w1", function: { name: "write", arguments: '{"path":"a.py",' } })
  nc.push({ index: 0, function: { arguments: '"content":"x\ny"' } })
  nc.push({ function: { arguments: "}" } })
  expect(nc.take().map((t) => [t.id, t.name, JSON.parse(t.arguments)])).toEqual([["w1", "write", { path: "a.py", content: "x\ny" }]])
})

test("a whole snapshot Trae sends again, written apart from the partial one, replaces it, not joins it (plugins#24)", () => {
  const nc = new _internal.NativeCalls()
  nc.push({ id: "b1", function: { name: "bash", arguments: '{"command":"git log -' } })
  // the same call again, whole, its punctuation not the partial one's
  nc.push({ id: "b1", function: { arguments: '{"command":"git log −1 --format=′%s′"}' } })
  expect(nc.take().map((t) => [t.name, JSON.parse(t.arguments)])).toEqual([["bash", { command: "git log −1 --format=′%s′" }]])
})

test("pieces that are JSON values of their own still join the call (plugins#24)", () => {
  for (const pieces of [
    ['{"n":', "12", "}"],
    ['{"cmd":', '"ls"', "}"],
    ['{"a":', "{}", "}"],
    ['{"a":{"b":1},', '"c":', '{"b":2}', "}"],
    ["{", "}"],
  ]) {
    const nc = new _internal.NativeCalls()
    nc.push({ id: "x", function: { name: "t", arguments: pieces[0] } })
    for (const p of pieces.slice(1)) nc.push({ id: "x", function: { arguments: p } })
    expect(JSON.parse(nc.take()[0].arguments)).toEqual(JSON.parse(pieces.join("")))
  }
  // snapshots as before: each the arguments so far
  const nc = new _internal.NativeCalls()
  for (const s of ['{"p', '{"path":"a', '{"path":"a.py"}']) nc.push({ id: "r", function: { name: "read", arguments: s } })
  expect(JSON.parse(nc.take()[0].arguments)).toEqual({ path: "a.py" })
})

test("looseJSON reads raw control characters in strings only", () => {
  expect(_internal.looseJSON('{"a":"x\ny","b":"\\"q\\""}')).toEqual({ a: "x\ny", b: '"q"' })
  expect(_internal.looseJSON('{"a":\n1}')).toEqual({ a: 1 })
  expect(_internal.looseJSON('{"a":"x')).toBe(null)
})

test("a block DeepSeek closes with its own tags, or writes as its own invoke, is a call; its tags don't reach the agent (magpie#823)", async () => {
  // as Dazzle-sys' screenshot had it, in pieces
  const hermes = '<tool_call>{"name":"bash","arguments":{"command":"cd /e/Project && echo \\"### $spec\\"; done"}}</｜DSML｜parameter>\n</｜DSML｜invoke'
  const t = new _internal.TextTools()
  const out = [t.push("Checking. " + hermes.slice(0, 30)), t.push(hermes.slice(30, 95)), t.push(hermes.slice(95)), t.push("", true)]
  expect(out.map((o) => o.text).join("")).toBe("Checking. ")
  expect(out.flatMap((o) => o.calls).map((c) => [c.name, JSON.parse(c.arguments)])).toEqual([["bash", { command: 'cd /e/Project && echo "### $spec"; done' }]])

  f = fakeTrae()
  const dsml = '<｜DSML｜function_calls>\n<｜DSML｜invoke name="read">\n<｜DSML｜parameter name="path" string="true">a b.py</｜DSML｜parameter>\n<｜DSML｜parameter name="limit" string="false">20</｜DSML｜parameter>\n</｜DSML｜invoke>\n<|DSML|invoke name="read"><|DSML|parameter name="path" string="true">c</|DSML|parameter></|DSML|invoke>\n</｜DSML｜function_calls>'
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ["output", { response: "Reading. " + dsml.slice(0, 50) }],
    ["output", { response: dsml.slice(50, 140) }],
    ["output", { response: dsml.slice(140) }],
    ["done", {}],
  ]))
  const res = await ask({ model: "glm-5", stream: true, tools: TOOLS, messages: [{ role: "user", content: "hi" }] })
  const c = await chunks(res)
  const deltas = c.filter((x) => x !== "[DONE]" && x.choices?.length).map((x) => x.choices[0].delta)
  expect(deltas.map((d) => d.content ?? "").join("")).toBe("Reading. ")
  const calls = deltas.flatMap((d) => d.tool_calls ?? [])
  expect(calls.map((t) => [t.function.name, JSON.parse(t.function.arguments)])).toEqual([
    ["read", { path: "a b.py", limit: 20 }],
    ["read", { path: "c" }],
  ])
  expect(c.at(-2).choices[0].finish_reason).toBe("tool_calls")
})

test("a <tool_call> with only DeepSeek's closing tags after it says nothing; one wrapping its invoke is the call (magpie#823 again)", () => {
  // Dazzle-sys' pi screenshot: the whole reply, cut short
  const junk = "<tool_call>\n</｜DSML｜parameter>\n</｜DSML｜invoke>\n</"
  for (const cut of [5, 14, 30, junk.length]) {
    const t = new _internal.TextTools()
    const out = [t.push(junk.slice(0, cut)), t.push(junk.slice(cut)), t.push("", true)]
    expect(out.map((o) => o.text).join("")).toBe("")
    expect(out.flatMap((o) => o.calls)).toEqual([])
  }
  const wrapped = 'Looking.<tool_call>\n<｜DSML｜invoke name="bash">\n<｜DSML｜parameter name="command" string="true">ls</｜DSML｜parameter>\n</｜DSML｜invoke>\n</tool_call>'
  const t = new _internal.TextTools()
  const out = [t.push(wrapped.slice(0, 20)), t.push(wrapped.slice(20)), t.push("", true)]
  expect(out.map((o) => o.text).join("")).toBe("Looking.")
  expect(out.flatMap((o) => o.calls).map((c) => [c.name, JSON.parse(c.arguments)])).toEqual([["bash", { command: "ls" }]])
  // a block that's text, not tags, stays as it was
  const u = new _internal.TextTools()
  expect([u.push("<tool_call>hello</tool_call> ok"), u.push("", true)].map((o) => o.text).join("")).toBe("<tool_call>hello</tool_call> ok")
})
