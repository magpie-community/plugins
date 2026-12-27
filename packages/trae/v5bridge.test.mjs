// Trae CN's v5 channel (v5bridge.mjs, plugins#2998): the sealed
// /api/agent/v5/generate request a chat becomes, the input budget it keeps,
// and the v5 stream read back as the v3 events parts() already takes.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { sealV5, v5Events, v5Headers, v5Request } from "./v5bridge.mjs"

const A = { token: "jwt-1", uid: "u-1", deviceId: "123456789012345", machineId: "ab".repeat(32) }
const SITE = { id: "trae-cn", appId: "app", brand: "All Series", hosts: { billing: "https://api5-normal.mchost.guru" } }
const KEY = Buffer.from("6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955", "hex")

// the client's own opening of a sealed v5 body: same key, the first 8 bytes
// XORed with the pin, 12-byte nonce, the request time as additional data
function openV5(body, pin, at) {
  const raw = Buffer.from(body, "base64")
  const key = Buffer.from(KEY)
  const salt = Buffer.from(pin, "hex")
  for (let i = 0; i < 8; i++) key[i] ^= salt[i]
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
  d.setAAD(Buffer.from(String(at), "ascii"))
  d.setAuthTag(raw.subarray(raw.length - 16))
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8"))
}

const ask = (over = {}, opts = {}) => v5Request(
  { model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }], ...over },
  A, SITE, opts.model ?? over.model ?? "glm-5.3-flash", opts,
)

test("a chat is sealed into a v5 solo_agent request the captured key opens", () => {
  const req = {
    model: "glm-5.3-flash",
    reasoning_effort: "max",
    messages: [{ role: "system", content: "be brief" }, { role: "user", content: "say hi" }],
  }
  const v5 = ask(req, { effort: "max" })
  expect(v5.url).toBe("https://api5-normal.mchost.guru/api/agent/v5/generate")
  expect(v5.headers["x-app-version"]).toBe("3.4.44")
  expect(v5.headers["x-app-version-code"]).toBe("20261222")
  expect(v5.headers["x-request-pin"]).toMatch(/^[0-9a-f]{16}$/)
  expect(v5.headers["x-requested-at"]).toMatch(/^\d+$/)
  // v5 does not ask for the v3 risk-control headers
  expect(v5.headers["X-Helios"]).toBeUndefined()
  expect(v5.headers["X-Medusa"]).toBeUndefined()
  const t = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"])
  expect(t.run_context.agent.agent_type).toBe("solo_agent")
  expect(t.run_context.agent.function).toBe("solo_agent")
  expect(t.run_context.agent.model_name).toBe("glm-5.3-flash")
  expect(t.run_context.agent.config_name).toBe("glm-5.3-flash")
  expect(t.options.reasoning_effort_level).toBe("extra_high")
  expect(t.input.user_message.messages[0].text_content).toContain("be brief")
  expect(t.input.user_message.messages[0].text_content).toContain("say hi")
  expect(t.history_id_list).toEqual([])
  const vars = JSON.parse(t.run_context.base_render_context.render_context.variables)
  expect(vars.unique_user_id).toBe(A.deviceId)
  expect(vars.input).toContain("say hi")
})

test("effort names map onto v5's three levels", () => {
  const level = (effort) => {
    const v5 = ask({}, { effort })
    return openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"]).options.reasoning_effort_level
  }
  expect(level("max")).toBe("extra_high")
  expect(level("low")).toBe("light")
  expect(level("medium")).toBe("high")
  expect(level("")).toBe("high")
})

test("a function other than solo_agent names the agent v5 routes by", () => {
  const v5 = ask({}, { fn: "solo_work_lite" })
  const t = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"])
  expect(t.run_context.agent.agent_type).toBe("solo_work_lite")
  expect(t.run_context.agent.agent_name).toBe("solo_work_lite")
})

test("declared tools ride as the client's deferred MCP tools", () => {
  const tools = [{ type: "function", function: { name: "read", description: "read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const v5 = ask({ tools })
  const t = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"])
  const cap = t.run_context.capabilities
  expect(cap.available_tool_list).toEqual(["ToolSearch", "DeferExecuteTool"])
  expect(cap.mcp_tool_names).toEqual({ client: ["read"] })
  expect(cap.mcp_tools[0].tools[0].name).toBe("read")
  expect(v5.tools).toEqual(["read"])
  const none = ask({ tools, tool_choice: "none" })
  const tn = openV5(none.body, none.headers["x-request-pin"], none.headers["x-requested-at"])
  expect(tn.run_context.capabilities.mcp_tools).toEqual([])
})

test("the hidden Seed-Code aliases are asked as Doubao-Seed-Code", () => {
  for (const name of ["Doubao_1_6", "doubao-for-auto"]) {
    const v5 = ask({ model: name }, { model: name })
    const t = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"])
    expect(t.run_context.agent.model_name).toBe("Doubao-Seed-Code")
  }
})

test("a conversation over v5's input budget drops the oldest turns, the newest stays", () => {
  const messages = [{ role: "system", content: "sys" }, { role: "user", content: "the task" }]
  for (let i = 0; i < 60; i++) {
    messages.push({ role: "user", content: `turn ${i} ` + "x".repeat(20000) })
    messages.push({ role: "assistant", content: `answer ${i} ` + "y".repeat(20000) })
  }
  messages.push({ role: "user", content: "final question" })
  const v5 = ask({ messages })
  const text = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"]).input.user_message.messages[0].text_content
  expect(text).toContain("Earlier messages were omitted")
  expect(text).toContain("the task")
  expect(text).toContain("final question")
  expect(text.length).toBeLessThan(1_200_000)
  expect(text).not.toContain("turn 0 ")
  // a short conversation is left whole
  const small = ask({ messages: [{ role: "user", content: "hello" }] })
  const st = openV5(small.body, small.headers["x-request-pin"], small.headers["x-requested-at"]).input.user_message.messages[0].text_content
  expect(st).toBe("User: hello")
})

test("a single message over the budget keeps its tail", () => {
  const v5 = ask({ messages: [{ role: "user", content: "head-marker " + "文".repeat(400000) + " tail-marker" }] })
  const text = openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"]).input.user_message.messages[0].text_content
  expect(text).toContain("tail-marker")
  expect(text).not.toContain("head-marker")
  expect(text.length).toBeLessThan(340000)
})

const wire = (pairs) => pairs.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ event, ...data })}\n\n`).join("")
// v5Events reads the response body (a byte stream), as res.body is
const sse = (pairs) => new Response(wire(pairs), { headers: { "content-type": "text/event-stream" } }).body
const collect = async (body, v5, extra = {}) => {
  const out = []
  for await (const e of v5Events(body, { dev: A, site: SITE, v5, ...extra })) out.push(e)
  return out
}

test("v5Events streams text and reasoning as they arrive, and ends with its usage and done", async () => {
  const v5 = ask()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["reasoning_delta", { delta: "thinking " }],
    ["output_text_delta", { delta: "Hel" }],
    ["output_text_delta", { delta: "lo" }],
    ["token_usage", { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5)
  expect(ev.filter((e) => e.event === "output" && e.data.response !== undefined).map((e) => e.data.response).join("")).toBe("Hello")
  expect(ev.find((e) => e.event === "output" && e.data.reasoning_content)?.data.reasoning_content).toBe("thinking ")
  expect(ev.find((e) => e.event === "token_usage")?.data).toMatchObject({ prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

test("a completed turn without a finish reason is a stop", async () => {
  const v5 = ask()
  const ev = await collect(sse([
    ["output_text_delta", { delta: "ok" }],
    ["request_completion", { status: "completed" }],
  ]), v5)
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

test("a declared tool called directly comes back as its tool call", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const v5 = ask({ tools })
  const ev = await collect(sse([
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "read", arguments_delta: '{"path":"a.txt"}' }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls
  expect(call).toHaveLength(1)
  expect(call[0].function.name).toBe("read")
  expect(JSON.parse(call[0].function.arguments)).toEqual({ path: "a.txt" })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "tool_calls" } })
})

test("DeferExecuteTool arguments split across tool_call_delta pieces are joined at any depth", async () => {
  const tools = [{ type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const v5 = ask({ tools })
  // the fragments the v5 stream sends for one multi-line bash command: one
  // delta per piece, each a whole object carrying a piece of params.command
  const pieces = [
    { params: "", toolName: "bash" },
    { params: { command: "python3 - <<'EOF" } },
    { params: { command: "'\nfor i in range(1," } },
    { params: { command: " 6):\n    print(i)\nEOF" } },
  ]
  const ev = await collect(sse([
    ...pieces.map((p) => ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify(p) }]),
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls
  expect(call).toHaveLength(1)
  expect(call[0].function.name).toBe("bash")
  expect(JSON.parse(call[0].function.arguments)).toEqual({ command: "python3 - <<'EOF'\nfor i in range(1, 6):\n    print(i)\nEOF" })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "tool_calls" } })
})

test("a v5 error event reaches the plugin with its code", async () => {
  const v5 = ask()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["error", { code: 4026, message: "no consumed history prefix available for compaction" }],
  ]), v5)
  expect(ev).toEqual([{ event: "error", data: { code: 4026, message: "no consumed history prefix available for compaction" } }])
})

test("a stream that ends before request_completion is an error, not an answer", async () => {
  const v5 = ask()
  const ev = await collect(sse([["output_text_delta", { delta: "cut" }]]), v5)
  expect(ev.at(-1)?.event).toBe("error")
})

test("sealV5 puts the salt in the pin header's key and the time in the AAD", () => {
  const sealed = sealV5('{"a":1}')
  const headers = v5Headers(A, SITE, sealed)
  expect(headers["x-request-pin"]).toBe(sealed.pin)
  expect(headers["x-requested-at"]).toBe(sealed.at)
  expect(openV5(sealed.body, headers["x-request-pin"], headers["x-requested-at"])).toEqual({ a: 1 })
})
