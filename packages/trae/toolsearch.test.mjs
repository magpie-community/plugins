// Trae's v5 prompt has the model call Trae's own ToolSearch, then
// DeferExecuteTool. A model that writes those calls in its text had the agent
// asked to run a ToolSearch it doesn't have (plugins#3103, #3111).
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { fakeTrae, signedIn } from "./fake.mjs"
import { TraeCNAuthPlugin } from "./index.mjs"

// what an ask to v5 carries, opened as Trae's server does
const KEY = Buffer.from("6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955", "hex")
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

let f
afterEach(() => { f?.close(); f = null })

const V5 = "POST /api/agent/v5/generate"
const tool = (name, parameters = { type: "object", properties: {} }) => ({ type: "function", function: { name, description: `the ${name} tool`, parameters } })
const TIME = tool("get_time")
const SEARCH = '{"tool_names":["get_time"]}'
const sse = (pairs) => new Response(pairs.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ event, ...data })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
const round = (n, pairs, finish = "stop") => sse([
  ["context_config", { context_id: "ctx" }],
  ["history", { history: { history_id: `h${n}`, source: "assistant", messages: [] } }],
  ["reasoning_delta", { delta: "I need to ToolSearch first." }],
  ...pairs,
  ["request_completion", { status: "completed", finish_reason: finish }],
])
const says = (...parts) => parts.map((delta) => ["output_text_delta", { delta }])
const made = (name, args) => [["tool_call_delta", { tool_call_id: "t1", tool_name: name, arguments_delta: JSON.stringify(args) }]]

// turn asks once, with the rounds answered in order (the last one again and
// again), and gives the reply and what each ask to Trae carried
async function turn(rounds, { tools = [TIME], stream = false } = {}) {
  f = fakeTrae()
  let n = 0
  f.route(V5, () => { const [pairs, finish] = rounds[Math.min(n, rounds.length - 1)]; return round(++n, pairs, finish) })
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  const r = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5.3-flash", stream, messages: [{ role: "user", content: "time?" }], tools }) })
  const raw = await r.text()
  const asks = f.seen.filter((x) => x.path === "/api/agent/v5/generate").map((x) => openV5(x.text, x.headers.get("x-request-pin"), x.headers.get("x-requested-at")))
  const chunks = stream ? raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta ?? {}) : [JSON.parse(raw).choices?.[0]?.message ?? {}]
  return {
    status: r.status, raw, asks,
    text: chunks.map((c) => c.content ?? "").join(""),
    calls: chunks.flatMap((c) => c.tool_calls ?? []).filter((c) => c.function?.name).map((c) => c.function.name),
  }
}

const written = {
  "a tool_call block": `<tool_call>\n{"name":"ToolSearch","arguments":${SEARCH}}\n</tool_call>`,
  "a named tool_call block": `<tool_call name="ToolSearch">${SEARCH}</tool_call>`,
  "an invoke block": `<function_calls>\n<invoke name="ToolSearch">\n<parameter name="tool_names">["get_time"]</parameter>\n</invoke>\n</function_calls>`,
  "DeepSeek's markers": `<｜DSML｜tool_calls>\n<｜DSML｜invoke name="ToolSearch">\n<｜DSML｜parameter name="tool_names" string="false">["get_time"]</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>`,
  "the prompt's own form": `ToolSearch(${SEARCH})`,
  "the prompt's numbered form": `1. ToolSearch(${SEARCH})\n`,
}
for (const [form, text] of Object.entries(written)) for (const finish of ["stop", "tool_calls"])
  test(`a ToolSearch written as ${form} (${finish}) is answered, not sent on`, async () => {
    const got = await turn([[says(text), finish], [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"]])
    expect(got.calls).toEqual(["get_time"])
    expect(got.raw).not.toContain("tool_names")
    expect(got.text.trim()).toBe("")
    expect(got.asks).toHaveLength(2)
    expect(got.asks[1].context_id).toBe("ctx")
    expect(JSON.stringify(got.asks[1].input)).toContain("the get_time tool")
  })

test("the search and the call written together are the one call, asked once", async () => {
  const got = await turn([[says(`1. ToolSearch(${SEARCH})\n2. DeferExecuteTool({"toolName":"get_time","params":{"zone":"a) {b"}})`), "stop"]])
  expect(got.calls).toEqual(["get_time"])
  expect(got.raw).toContain("a) {b")
  expect(got.text.trim()).toBe("")
  expect(got.asks).toHaveLength(1)
})

test("streamed a character at a time, nothing of the search is shown", async () => {
  const got = await turn([[says("Let me look.\n", ...`ToolSearch(${SEARCH})`), "stop"], [says(...`DeferExecuteTool({"toolName":"get_time","params":{}})`), "stop"]], { stream: true })
  expect(got.calls).toEqual(["get_time"])
  expect(got.text.trim()).toBe("Let me look.")
  expect(got.asks).toHaveLength(2)
})

test("a declared tool called in the text of a tool_calls round isn't asked for again", async () => {
  const got = await turn([[says('<tool_call>\n{"name":"get_time","arguments":{}}\n</tool_call>'), "tool_calls"]])
  expect(got.calls).toEqual(["get_time"])
  expect(got.asks).toHaveLength(1)
})

test("a DeferExecuteTool that names ToolSearch is answered as the search", async () => {
  const got = await turn([[made("DeferExecuteTool", { toolName: "ToolSearch", params: { tool_names: ["get_time"] } }), "tool_calls"], [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"]])
  expect(got.calls).toEqual(["get_time"])
  expect(got.asks).toHaveLength(2)
})

test("an agent with a ToolSearch of its own gets the call it takes", async () => {
  const own = tool("ToolSearch", { type: "object", properties: { query: { type: "string" } } })
  const got = await turn([[says('<tool_call>\n{"name":"ToolSearch","arguments":{"query":"time"}}\n</tool_call>'), "stop"]], { tools: [TIME, own] })
  expect(got.calls).toEqual(["ToolSearch"])
  expect(got.asks).toHaveLength(1)
})

// WorkBuddy has its own ToolSearch and DeferExecuteTool for its deferred tools
// (MCP tools its agent cli runs only through them). A native call to them is
// the client's own, as a text-form one already is: unwrapping it to the tool
// it names reached the client as a tool outside its active list and failed
// with "Tool ... not found (deferred: false)" (2026-12-31, trae-cn/
// DeepSeek-V4.1-Flash-1214-max).
test("an agent with its own DeferExecuteTool gets that call, not the tool it names", async () => {
  const own = tool("DeferExecuteTool", { type: "object", properties: { toolName: { type: "string" }, params: { type: "object" } } })
  const got = await turn([[made("DeferExecuteTool", { toolName: "mcp__dbx__dbx_list_connections", params: { limit: 1 } }), "tool_calls"]], { tools: [TIME, own] })
  expect(got.calls).toEqual(["DeferExecuteTool"])
  expect(got.asks).toHaveLength(1)
})

test("an agent with its own ToolSearch gets a native ToolSearch call too", async () => {
  const ownSearch = tool("ToolSearch", { type: "object", properties: { tool_names: { type: "array" }, queries: { type: "array" } } })
  const ownDefer = tool("DeferExecuteTool", { type: "object", properties: { toolName: { type: "string" }, params: { type: "object" } } })
  const got = await turn([
    [made("ToolSearch", { tool_names: ["mcp__dbx__dbx_list_connections"] }), "tool_calls"],
    [made("DeferExecuteTool", { toolName: "mcp__dbx__dbx_list_connections", params: {} }), "tool_calls"],
  ], { tools: [TIME, ownSearch, ownDefer] })
  expect(got.calls).toEqual(["ToolSearch"])
  expect(got.asks).toHaveLength(1)
})

test("a native ToolSearch naming tool_names stays Trae's when the client's own takes query", async () => {
  const own = tool("ToolSearch", { type: "object", properties: { query: { type: "string" } } })
  const got = await turn([
    [made("ToolSearch", { tool_names: ["get_time"] }), "tool_calls"],
    [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"],
  ], { tools: [TIME, own] })
  expect(got.calls).toEqual(["get_time"])
  expect(got.asks).toHaveLength(2)
})

test("a model that only ever writes the search ends as a failure, not a call", async () => {
  const got = await turn([[says(written["DeepSeek's markers"]), "stop"]])
  expect(got.status).toBe(502)
  expect(got.calls).toEqual([])
  expect(got.asks).toHaveLength(3)
})

// Trae's v5 agent template carries new_context as its own loop tool, while
// this bridge only offers the client's declared tools. A prose preamble with
// a bare new_context (native, refused by v5, or written in text) must not
// end the turn as the answer: ask the same context to use a declared tool or
// answer directly, at most REJECT_ROUNDS times.
const refusedNew = ["history", { history: { history_id: "h-new", source: "new_context", messages: JSON.stringify({ role: "tool", content: "Tool's name new_context is not available in given tool list" }) } }]
const madeNew = [["tool_call_delta", { tool_call_id: "nc1", tool_name: "new_context", arguments_delta: "{}" }]]

test("a prose answer that also calls new_context is asked again, and a later tool call ends it", async () => {
  const got = await turn([
    [[...says("我先调用 new_context 压缩上下文。"), ...madeNew], "stop"],
    [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"],
  ])
  expect(got.asks).toHaveLength(2)
  expect(got.asks[1].context_id).toBe("ctx")
  const fix = got.asks[1].input.user_message.messages[0].text_content
  expect(fix).toContain("new_context")
  expect(fix).toMatch(/not (?:declared|available)|does not declare/i)
  expect(fix).toContain("ToolSearch")
  expect(fix).toContain("DeferExecuteTool")
  expect(got.calls).toEqual(["get_time"])
})

test("a native new_context with a tool_calls finish and prose is asked again, not errored", async () => {
  const got = await turn([
    [[...says("我先调用 new_context 压缩上下文。"), ...madeNew], "tool_calls"],
    [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"],
  ])
  expect(got.status).toBe(200)
  expect(got.asks).toHaveLength(2)
  expect(got.calls).toEqual(["get_time"])
})

test("a v5 refusal of new_context is asked on even after prose, and a later answer ends it", async () => {
  const got = await turn([
    [[...says("我先调用 new_context 压缩上下文。"), refusedNew], "stop"],
    [says("直接回答：下午三点。"), "stop"],
  ])
  expect(got.status).toBe(200)
  expect(got.asks).toHaveLength(2)
  expect(got.asks[1].context_id).toBe("ctx")
  const fix = got.asks[1].input.user_message.messages[0].text_content
  expect(fix).toContain("new_context")
  expect(fix).toContain("ToolSearch")
  expect(fix).toContain("DeferExecuteTool")
  expect(got.calls).toEqual([])
  expect(got.text).toContain("下午三点")
  expect(JSON.parse(got.raw).choices[0].finish_reason).toBe("stop")
})

for (const [form, text] of [
  ["a plain call", "我现在调用 new_context({}) 压缩上下文。"],
  ["an XML invoke", '我现在调用 new_context。\n<function_calls><invoke name="new_context"></invoke></function_calls>'],
  ["a tool_call block", '我现在调用 new_context。\n<tool_call>{"name":"new_context","arguments":{}}</tool_call>'],
]) test(`new_context written as ${form} with prose is asked again`, async () => {
  const got = await turn([
    [says(text), "stop"],
    [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"],
  ])
  expect(got.asks).toHaveLength(2)
  const fix = got.asks[1].input.user_message.messages[0].text_content
  expect(fix).toContain("new_context")
  expect(fix).toContain("ToolSearch")
  expect(fix).toContain("DeferExecuteTool")
  expect(got.calls).toEqual(["get_time"])
})

test("a model that keeps calling new_context is asked at most twice and its text is returned", async () => {
  const got = await turn([[[...says("我先调用 new_context 压缩上下文。"), ...madeNew], "stop"]])
  expect(got.status).toBe(200)
  expect(got.asks).toHaveLength(3)
  expect(got.calls).toEqual([])
  expect(got.text).toContain("我先调用 new_context 压缩上下文。")
  expect(JSON.parse(got.raw).choices[0].finish_reason).toBe("stop")
})

test("a client that declares new_context gets its call, not the correction", async () => {
  const tools = [TIME, tool("new_context")]
  const native = await turn([[made("new_context", {}), "tool_calls"]], { tools })
  expect(native.asks).toHaveLength(1)
  expect(native.calls).toEqual(["new_context"])
  const writtenNew = await turn([[says('<tool_call>{"name":"new_context","arguments":{}}</tool_call>'), "stop"]], { tools })
  expect(writtenNew.asks).toHaveLength(1)
  expect(writtenNew.calls).toEqual(["new_context"])
})

test("new_context shown in code or inline code stays text", async () => {
  const text = 'Use `new_context({})` or:\n```\nnew_context({})\n```\nThat explains it.'
  const got = await turn([[says(text), "stop"]])
  expect(got.text).toBe(text)
  expect(got.calls).toEqual([])
  expect(got.asks).toHaveLength(1)
})

test("a sentence or a code block that shows the form stays text", async () => {
  const text = `Trae calls ToolSearch({"tool_names":["a"]}) first.\n\`\`\`\nToolSearch({"tool_names":["a"]})\n\`\`\`\n1. Done\n2. 12`
  const got = await turn([[says(...text), "stop"]])
  expect(got.text).toBe(text)
  expect(got.calls).toEqual([])
  expect(got.asks).toHaveLength(1)
})

test("a request with no tools keeps the form as text", async () => {
  const got = await turn([[says(`ToolSearch(${SEARCH})`), "stop"]], { tools: [] })
  expect(got.text).toBe(`ToolSearch(${SEARCH})`)
  expect(got.asks).toHaveLength(1)
})

test("a client's own tool_search gets the call under the name it declares", async () => {
  const own = tool("tool_search", { type: "object", properties: { query: { type: "string" } } })
  const got = await turn([[made("ToolSearch", { query: "calendar" }), "tool_calls"]], { tools: [TIME, own] })
  expect(got.calls).toEqual(["tool_search"])
  expect(got.asks).toHaveLength(1)
})

for (const [spelling, args] of [["names", { names: ["get_time"] }], ["tool_name", { tool_name: "get_time" }]]) {
  test(`a native ToolSearch asking by ${spelling} stays Trae's too`, async () => {
    const own = tool("ToolSearch", { type: "object", properties: { query: { type: "string" } } })
    const got = await turn([
      [made("ToolSearch", args), "tool_calls"],
      [made("DeferExecuteTool", { toolName: "get_time", params: {} }), "tool_calls"],
    ], { tools: [TIME, own] })
    expect(got.calls).toEqual(["get_time"])
    expect(got.asks).toHaveLength(2)
  })
}
