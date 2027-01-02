// Trae CN's v5 channel (v5bridge.mjs, plugins#2998): the sealed
// /api/agent/v5/generate request a chat becomes, the input budget it keeps,
// and the v5 stream read back as the v3 events parts() already takes.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { fakeTrae, json, signedIn, sse as v3sse } from "./fake.mjs"
import { TraeCNAuthPlugin } from "./index.mjs"
import * as bridge from "./v5bridge.mjs"

const { sealV5, v5Events, v5Headers, v5Request } = bridge
let f
afterEach(() => { f?.close(); f = null })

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

const opened = (v5) => openV5(v5.body, v5.headers["x-request-pin"], v5.headers["x-requested-at"])
const textOf = (v5) => opened(v5).input.user_message.messages[0].text_content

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
  expect(cap.available_tool_list).toHaveLength(16)
  expect(cap.available_tool_list.slice(0, 2)).toEqual(["ToolSearch", "DeferExecuteTool"])
  expect(cap.mcp_tool_names).toEqual({ client: ["read"] })
  expect(cap.mcp_tools[0].tools[0].name).toBe("read")
  expect(v5.tools).toEqual(["read"])
  const none = ask({ tools, tool_choice: "none" })
  const tn = openV5(none.body, none.headers["x-request-pin"], none.headers["x-requested-at"])
  expect(tn.run_context.capabilities.mcp_tools).toEqual([])
  expect(tn.run_context.capabilities.available_tool_list).toHaveLength(16)
})

test("available_tool_list holds 16 entries with or without client tools, keeping mcp_tools to declared ones", () => {
  const tools = [
    { type: "function", function: { name: "read", parameters: { type: "object" } } },
    { type: "function", function: { name: "bash", parameters: { type: "object" } } },
  ]
  for (const req of [{ tools }, {}]) {
    const v5 = ask(req)
    const cap = opened(v5).run_context.capabilities
    expect(cap.available_tool_list).toHaveLength(16)
    expect(cap.available_tool_list.slice(0, 2)).toEqual(["ToolSearch", "DeferExecuteTool"])
    expect(cap.available_tool_list.slice(2)).toEqual(Array.from({ length: 14 }, (_, i) => `__trae_client_tool_slot_${i}`))
    if (req.tools) expect(cap.mcp_tools[0].tools.map((t) => t.name)).toEqual(["read", "bash"])
    else expect(cap.mcp_tools).toEqual([])
  }
})

test("a call to a placeholder tool slot, bare or through DeferExecuteTool, is dropped", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const namesOf = (ev) => ev.filter((e) => e.data?.tool_calls).flatMap((e) => e.data.tool_calls.map((c) => c.function.name))
  // bare slot name on the native stream: never handed to the client as a call
  // (alongside an undeclared tool it follows v5's usual undeclared-tool error)
  const bare = await collect(sse([
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "__trae_client_tool_slot_0", arguments_delta: "{}" }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  expect(namesOf(bare)).toEqual([])

  // slot named inside DeferExecuteTool on the native stream
  const viaDefer = await collect(sse([
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: '{"toolName":"__trae_client_tool_slot_3","params":{}}' }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  expect(namesOf(viaDefer)).toEqual([])
  expect(viaDefer.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })

  // slot alongside a real call in DeferExecuteTool: only the real tool goes out
  const mixed = await collect(sse([
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: '{"toolName":"__trae_client_tool_slot_3","params":{}}' }],
    ["tool_call_delta", { tool_call_id: "tc2", tool_name: "DeferExecuteTool", arguments_delta: '{"toolName":"read","params":{"path":"a.txt"}}' }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  expect(namesOf(mixed)).toEqual(["read"])
  // and is the first of its reply, for a client that reads calls by index
  expect(mixed.find((e) => e.data?.tool_calls).data.tool_calls[0].index).toBe(0)

  // slot written into text as a plain call, both directly and via DeferExecuteTool
  const vt = new bridge.V5Text({ tools })
  for (const text of [
    '<tool_call>{"name":"__trae_client_tool_slot_1","arguments":{}}</tool_call>',
    'ToolSearch({"tool_names":["read"]})\nDeferExecuteTool({"toolName":"__trae_client_tool_slot_1","params":{}})',
  ]) {
    const r = vt.read(text, true)
    const calls = r.calls.map((c) => vt.take(c)).filter(Boolean)
    expect(calls).toEqual([])
  }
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

test("what is left out is said without the word limit or a number", () => {
  const long = ask({ messages: [{ role: "user", content: "first" }, { role: "assistant", content: "x".repeat(1_000_000) }, { role: "user", content: "last" }] })
  const cut = ask({ messages: [{ role: "user", content: "文".repeat(400000) }] })
  for (const [text, note] of [[textOf(long), /\[[^\]]*omitted[^\]]*\]/], [textOf(cut).slice(0, 300), /^\[[^\]]*\]/]]) {
    const said = text.match(note)?.[0] ?? ""
    expect(said).toMatch(/omitted/)
    expect(said).not.toMatch(/flatten|budget|limit|token|\d/i)
  }
})

test("a conversation of thousands of messages is fitted in one pass", () => {
  const messages = [{ role: "user", content: "the task" }]
  // the case that took 9s when every kept message was read again for each next one
  for (let i = 0; i < 6000; i++) messages.push({ role: i % 2 ? "user" : "assistant", content: `turn ${i} ` + "看一下这个文件的内容再改 ok".repeat(4) })
  messages.push({ role: "user", content: "final question" })
  const t0 = performance.now()
  const text = textOf(ask({ messages }))
  const took = performance.now() - t0
  expect(text).toContain("the task")
  expect(text).toContain("final question")
  expect(text).toContain("turn 5999 ")
  expect(text).not.toContain("turn 0 ")
  // most of the budget is used
  expect(text.length).toBeGreaterThan(200_000)
  expect(took).toBeLessThan(3000)
}, 180_000)

test("the system's text stays when one message alone is over the budget", () => {
  const text = textOf(ask({ messages: [
    { role: "system", content: "answer in French" },
    { role: "user", content: "head-marker " + "文".repeat(400000) + " tail-marker" },
  ] }))
  expect(text).toContain("answer in French")
  expect(text).toContain("tail-marker")
  expect(text).not.toContain("head-marker")
  expect(text.length).toBeLessThan(340000)
})

test("a named tool_choice offers that tool alone", () => {
  const tools = ["read", "bash"].map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } }))
  const v5 = ask({ tools, tool_choice: { type: "function", function: { name: "bash" } } })
  expect(v5.tools).toEqual(["bash"])
  expect(opened(v5).run_context.capabilities.mcp_tool_names).toEqual({ client: ["bash"] })
})

const PIXEL = "data:image/png;base64,"
const seeing = (...datas) => [{ role: "user", content: [{ type: "text", text: "what colour?" }, ...datas.map((d) => ({ type: "image_url", image_url: { url: PIXEL + d } }))] }]

test("pictures are named by the ids they got, in their order", async () => {
  const messages = seeing("iVBORw0KGgpA", "iVBORw0KGgpB")
  const names = new Map([["iVBORw0KGgpA", "store/a"], ["iVBORw0KGgpB", "store/b"]])
  const imageIds = await bridge.v5Images(messages, async (image) => names.get(Buffer.from(image.data).toString("base64")))
  const sent = opened(ask({ messages }, { imageIds })).input.user_message.messages
  expect(sent.slice(1)).toEqual([{ type: "image", image_id: "store/a" }, { type: "image", image_id: "store/b" }])
  expect(sent[0].text_content).toContain("what colour?")
})

test("a picture that has no id is said to be one the model can't see", () => {
  for (const imageIds of [null, new Map()]) {
    const sent = opened(ask({ messages: seeing("iVBORw0KGgpC") }, { imageIds })).input.user_message.messages
    expect(sent).toHaveLength(1)
    expect(sent[0].text_content).toContain("what colour?")
    expect(sent[0].text_content).toMatch(/image.*can't see/i)
  }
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

test("arguments cut anywhere in their JSON text are joined", async () => {
  const tools = [{ type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const args = JSON.stringify({ toolName: "bash", params: { command: "echo \"a\nb\"" } })
  const pieces = args.match(/[^]{1,7}/g)
  const ev = await collect(sse([
    ...pieces.map((p) => ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: p }]),
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  const [call] = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls ?? []
  expect(call?.function.name).toBe("bash")
  expect(JSON.parse(call.function.arguments)).toEqual({ command: "echo \"a\nb\"" })
})

test("DeferExecuteTool nested arrays sent as sparse index-aligned diffs merge without losing earlier items", async () => {
  const tools = [{ type: "function", function: { name: "AskUserQuestion", parameters: { type: "object", properties: { questions: { type: "array" } } } } }]
  const v5 = ask({ tools })
  // verbatim arguments_delta strings captured from a trae-cn v5 stream: each
  // piece is a whole JSON object, items already sent come back as {} placeholders
  // before the one still being written, strings arrive one fragment at a time
  // ("5到" then "10小时"), and toolName arrives in the last piece
  const deltas = [
    "{\"params\":{\"questions\":[{\"header\":\"考证动机\",\"multiSelect\":false,\"options\":[{\"description\":\"希望通过软考高级资格认定获得职称或满足单位聘任高级职称的条件\",\"label\":\"评职称与聘任\"},{\"description\":\"为了在城市落户、积分入户或申请人才政策补贴等用途\"}]}]}}",
    "{\"params\":{\"questions\":[{\"options\":[{},{\"description\":\"而考取证书\",\"label\":\"积分落户与政策福利\"},{\"description\":\"希望借助信息系统项目管理师的学习提升项目管理能力并实现岗位晋升或转型\",\"label\":\"职业晋升与能力提升\"},{\"description\":\"单位有明确的持证要求，或者所在项目投标需要相应资质证书\",\"label\":\"单位要求或招投标需要\"}],\"question\":\"你考取软考高级信息系统项目管理师（高项）证书的主要动机是什么？\"},{\"header\":\"目标考期\",\"multiSelect\":false,\"options\":[{\"description\":\"计划参加最近的一次上半年考试，备考周期相对紧凑，\"}]}]}}",
    "{\"params\":{\"questions\":[{},{\"options\":[{\"description\":\"需要尽快进入高强度复习状态\",\"label\":\"2027年上半年（5月左右）\"},{\"description\":\"计划参加2027年下半年考试，拥有约半年以上的准备时间，可以安排更系统的学习\",\"label\":\"2027年下半年（11月左右）\"},{\"description\":\"目标定在2028年或更晚的考期，目前以提前了解考试内容和打基础为主\",\"label\":\"2028年或更晚\"},{\"description\":\"还没有确定具体考期，想先根据备考难度和自己的基础评估后再决定\",\"label\":\"暂未确定\"}],\"question\":\"你计划参加哪一次\"}]}}",
    "{\"params\":{\"questions\":[{},{\"question\":\"软考高项考试？\"},{\"header\":\"现有基础\",\"multiSelect\":false,\"options\":[{\"description\":\"没有IT或项目管理相关经验，对信息系统、项目管理十大知识域等内容几乎不了解\",\"label\":\"零基础新手\"},{\"description\":\"从事IT技术或相关岗位，但对项目管理理论体系不熟悉，未系统接触过软考知识\",\"label\":\"有IT背景但无项目管理经验\"},{\"description\":\"目前从事项目管理工作或有带项目经验，对进度、成本、质量等管理流程有一定了解\",\"label\":\"有项目管理实践经验\"},{\"description\":\"之前参加过软\"}]}]}}",
    "{\"params\":{\"questions\":[{},{},{\"options\":[{},{},{},{\"description\":\"考中级或高级考试，熟悉部分教材内容和考试题型，有实战经验\",\"label\":\"考过软考或有一定备考经验\"}],\"question\":\"你目前的知识基础和项目管理相关经验如何？\"},{\"header\":\"每周可投入时间\",\"multiSelect\":false,\"options\":[{\"description\":\"工作较忙或家庭事务较多，只能利用少量碎片时间学习，需要高效精简的备考计划\",\"label\":\"5小时以内\"},{\"description\":\"可以每天抽出1小时左右并在周末适当加量，能够稳步推进教材和真题学习\",\"label\":\"5到\"}]}]}}",
    "{\"params\":{\"questions\":[{},{},{},{\"options\":[{},{\"label\":\"10小时\"},{\"description\":\"每天有较充裕的学习时间，周末也能集中复习，可以兼顾视频课、刷题和论文练习\",\"label\":\"10到20小时\"},{\"description\":\"处于脱产或时间非常自由的状态，可以进行高强度、全日制的系统备考\",\"label\":\"20小时以上\"}],\"question\":\"备考期间你每周大约能投入多少小时用于学习？\"}]},\"toolName\":\"AskUserQuestion\"}"
]
  const ev = await collect(sse([
    ...deltas.map((d) => ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: d }]),
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls
  expect(call).toHaveLength(1)
  expect(call[0].function.name).toBe("AskUserQuestion")
  const { questions } = JSON.parse(call[0].function.arguments)
  expect(questions).toHaveLength(4)
  for (const q of questions) {
    expect(q.header.length).toBeGreaterThan(0)
    expect(q.question.length).toBeGreaterThan(0)
    expect(q.options).toHaveLength(4)
    for (const o of q.options) {
      expect(o.label.length).toBeGreaterThan(0)
      expect(o.description.length).toBeGreaterThan(0)
    }
  }
  expect(questions[0].options[1]).toEqual({
    description: "为了在城市落户、积分入户或申请人才政策补贴等用途而考取证书",
    label: "积分落户与政策福利",
  })
  expect(questions[1].question).toBe("你计划参加哪一次软考高项考试？")
  expect(questions[1].options[0].label).toBe("2027年上半年（5月左右）")
  expect(questions[2].options[3].description).toBe("之前参加过软考中级或高级考试，熟悉部分教材内容和考试题型，有实战经验")
  expect(questions[3].options[1]).toEqual({
    description: "可以每天抽出1小时左右并在周末适当加量，能够稳步推进教材和真题学习",
    label: "5到10小时",
  })
})

test("an array inside an array is a sparse diff too, and a value that isn't text is kept", async () => {
  const tools = [{ type: "function", function: { name: "plot", parameters: { type: "object", properties: { rows: { type: "array" } } } } }]
  const ev = await collect(sse([
    ...[
      { params: { rows: [["na"]], sizes: [1], on: true } },
      { params: { rows: [["me", "a"]], sizes: [null, 2] } },
      { params: { rows: [[], ["b"]] } },
      { params: { rows: [[], ["", { deep: ["c"] }]], on: null } },
      { params: { rows: [{}, ["", { deep: ["", "d"] }]] }, toolName: "plot" },
    ].map((p) => ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify(p) }]),
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  const [call] = ev.find((e) => e.event === "output" && e.data.tool_calls).data.tool_calls
  expect(call.function.name).toBe("plot")
  expect(JSON.parse(call.function.arguments)).toEqual({ rows: [["name", "a"], ["b", { deep: ["c", "d"] }]], sizes: [1, 2], on: true })
})

test("a call to a tool that isn't declared is never run as one with a similar name", async () => {
  const tools = [{ type: "function", function: { name: "kill_bash", parameters: { type: "object", properties: {} } } }]
  const ev = await collect(sse([
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify({ toolName: "Bash", params: { command: "ls" } }) }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), ask({ tools }), { req: { tools }, tools })
  const [call] = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls ?? []
  expect(call?.function.name).toBe("Bash")
})

test("a DeferExecuteTool toolName with a leaked schema type fragment resolves only its exact leading tool", async () => {
  const tools = [
    { type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } },
    { type: "function", function: { name: "kill_bash", parameters: { type: "object", properties: {} } } },
  ]
  const one = async (toolName) => {
    const ev = await collect(sse([
      ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify({ toolName, params: { command: "ls" } }) }],
      ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
    ]), ask({ tools }), { req: { tools }, tools })
    return ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls?.[0]
  }
  const hit = await one('bash" type="number"')
  expect(hit?.function.name).toBe("bash")
  expect(JSON.parse(hit.function.arguments)).toEqual({ command: "ls" })
  // a non-declared leading word never loose-matches kill_bash
  const miss = await one('kill" type="number"')
  expect(miss?.function.name).toBe('kill" type="number"')
})

test("the tool rule asks for exact toolName values and complete object array items", () => {
  const tools = [{ type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const prompt = textOf(ask({ tools }))
  expect(prompt).toContain("toolName must be only the exact declared tool name")
  expect(prompt).toContain("never use {} placeholders")
})

// the plugin itself, over a host that has v5
const V5 = "POST /api/agent/v5/generate"
const HI = [{ role: "user", content: "hi" }]
const v5sse = (pairs) => new Response(wire(pairs), { headers: { "content-type": "text/event-stream" } })
const answered = (text) => v5sse([["output_text_delta", { delta: text }], ["request_completion", { status: "completed", finish_reason: "stop" }]])
async function plugin() {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}
const body5 = (r) => openV5(r.text, r.headers.get("x-request-pin"), r.headers.get("x-requested-at"))

test("a picture goes up to Trae's store and the v5 message names it", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/get_resource_upload_url", () => json({ session_key: "sk", store_infos: [{ auth: "key", store_uri: "store/1" }], upload_hosts: [f.origin] }))
  f.route("PUT /store/1", () => json({ code: 2000 }))
  f.route("POST /api/ide/v1/commit_resource_upload_result", () => json({ Result: { success_oids: [] } }))
  f.route(V5, () => answered("blue"))
  const send = await plugin()
  const res = await send({ model: "doubao-seed-1.8", messages: seeing("iVBORw0KGgpD") })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("blue")
  const asks = f.seen.filter((r) => r.path === "/api/agent/v5/generate")
  expect(asks).toHaveLength(1)
  expect(body5(asks[0]).input.user_message.messages.slice(1)).toEqual([{ type: "image", image_id: "store/1" }])
  expect(f.seen.filter((r) => r.path === "/store/1")[0].bytes.toString("base64")).toBe("iVBORw0KGgpD")
})

test("a picture Trae's store refuses is told to the model, not dropped", async () => {
  f = fakeTrae()
  f.route("POST /api/ide/v1/get_resource_upload_url", () => new Response("down", { status: 503 }))
  f.route(V5, () => answered("which image?"))
  const send = await plugin()
  const res = await send({ model: "doubao-seed-1.8", messages: seeing("iVBORw0KGgpE") })
  expect(res.status).toBe(200)
  const sent = body5(f.seen.find((r) => r.path === "/api/agent/v5/generate")).input.user_message.messages
  expect(sent).toHaveLength(1)
  expect(sent[0].text_content).toMatch(/image.*can't see/i)
})

test("a prompt v5 finds too long is a 400, streamed or not", async () => {
  for (const stream of [false, true]) {
    f?.close()
    f = fakeTrae()
    f.route(V5, () => v5sse([["error", { code: 4026, message: "no consumed history prefix available for compaction" }]]))
    const send = await plugin()
    const res = await send({ model: "glm-5", stream, messages: HI })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("no consumed history prefix")
  }
})

test("a host without v5 is asked for it once in a turn", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => new Response("no", { status: 500 }))
  const send = await plugin()
  await send({ model: "glm-5", messages: HI })
  expect(f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").length).toBeGreaterThan(0)
  expect(f.v5asks()).toBe(1)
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

test("a v5 turn that stops with a status other than completed keeps the status", async () => {
  const v5 = ask()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["request_completion", { status: "compaction_required" }],
  ]), v5)
  expect(ev.at(-1)?.event).toBe("error")
  expect(ev.at(-1)?.data?.message).toContain("compaction_required")
  expect(ev.at(-1)?.data?.code).toBe("V5_COMPACTION_REQUIRED")
})

test("code and tool output count at their measured token cost, so a dense conversation is fitted", () => {
  // 250k ASCII chars of JSON-ish text measure ~0.36 a char on v5 (~90k
  // tokens); at the old 0.2 it read as 50k and two of these slipped over
  const dense = '{"k":1234567890,"v":"abcdefghij"},'.repeat(8000)
  const messages = [{ role: "user", content: "the task" }]
  for (let i = 0; i < 6; i++) messages.push({ role: i % 2 ? "assistant" : "user", content: `turn ${i} ` + dense })
  messages.push({ role: "user", content: "final question" })
  const text = textOf(ask({ messages }))
  expect(text).toContain("final question")
  expect(text.length).toBeLessThan(700_000)
})

test("sealV5 puts the salt in the pin header's key and the time in the AAD", () => {
  const sealed = sealV5('{"a":1}')
  const headers = v5Headers(A, SITE, sealed)
  expect(headers["x-request-pin"]).toBe(sealed.pin)
  expect(headers["x-requested-at"]).toBe(sealed.at)
  expect(openV5(sealed.body, headers["x-request-pin"], headers["x-requested-at"])).toEqual({ a: 1 })
})

for (const read of [2816, 0]) test(`a v5 turn's cache read and credits come from its settled record, keyed by user_message_id (0.2.99): ${read} read`, async () => {
  // v5's token_usage answers cache_read_input_tokens 0 while Trae bills the
  // turn at its cache price, and the record that says what it read is the
  // turn's own: its conversation_id is made fresh for every request, so the
  // record is asked by user_message_id
  f = fakeTrae()
  const U = "POST /api/v1/commercial/get_session_usage"
  const COUNT = { prompt_tokens: 2906, completion_tokens: 2, total_tokens: 2908, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  let umid = ""
  f.route(V5, (r) => {
    umid = body5(r).turn.user_message_id
    f.route(U, (q) => {
      const settled = String(q.json?.session_id ?? "") === umid
      return json({ code: 0, user_usage_group_by_session: {
        credits_float: settled ? 0.01 : 0,
        extra_info: settled
          ? { cache_read_token: read, cache_write_token: 0, cache_creation_input_tokens: 0, input_token: 2906, output_token: 2 }
          : { cache_read_token: 0, cache_write_token: 0, input_token: 0, output_token: 0 },
        model_name: settled ? "DeepSeek-V4.1-Flash" : "",
      } })
    })
    return v5sse([["token_usage", COUNT], ["output_text_delta", { delta: "OK" }], ["request_completion", { status: "completed", finish_reason: "stop" }]])
  })
  const send = await plugin()
  const res = await send({ model: "deepseek-v4.1-flash", messages: HI })
  expect(res.status).toBe(200)
  const usage = (await res.json()).usage
  // the record's cache_read_token, not the stream's 0; a record's own 0 says
  // no more than the stream's (plugins#3102)
  expect(usage.prompt_tokens_details).toEqual(read ? { cached_tokens: read } : undefined)
  expect(usage.magpie_cache_unknown).toBe(read ? undefined : true)
  // and its credits, which v5's own count names none of
  expect(usage.credits).toBeCloseTo(0.01, 6)
  expect(f.seen.filter((r) => r.path === "/api/v1/commercial/get_session_usage").map((r) => r.json.session_id)).toEqual([umid])
})

// a round that reasoned and stopped with no answer text and no tool call is
// asked again with a follow-up user_message on the stream's context_id +
// history_id_list, as the v3 path does with THINK_ON
const fakeV5 = () => {
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI }, A, site, "glm-5.3-flash", {})
  return { site, v5 }
}
const v5asked = () => f.seen.filter((r) => r.path === "/api/agent/v5/generate")

test("a round that reasons and writes nothing is asked again on the same context", async () => {
  f = fakeTrae()
  f.route(V5, () => v5sse([
    ["output_text_delta", { delta: "the answer" }],
    ["token_usage", { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]))
  const { site, v5 } = fakeV5()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["history", { history: { history_id: "h1" } }],
    ["reasoning_delta", { delta: "thinking only" }],
    ["token_usage", { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, reasoning_tokens: 4 }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site })
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("the answer")
  const asks = v5asked()
  expect(asks).toHaveLength(1)
  const again = body5(asks[0])
  expect(again.context_id).toBe("ctx_1")
  expect(again.history_id_list).toEqual(["h1"])
  expect(again.input.user_message.messages[0].text_content).toMatch(/reasoning only/i)
  expect(ev.find((e) => e.event === "token_usage")?.data).toMatchObject({ prompt_tokens: 10, completion_tokens: 7, total_tokens: 17 })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

test("a ToolSearch round's cache read stays with the first prompt's", async () => {
  f = fakeTrae()
  f.route(V5, () => v5sse([
    ["tool_call_delta", { tool_call_id: "lc1", tool_name: "lookup_item", arguments_delta: '{"id":"ZX-900"}' }],
    ["token_usage", { prompt_tokens: 15030, completion_tokens: 81, cache_read_input_tokens: 14592, cache_creation_input_tokens: 0, reasoning_tokens: 15 }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]))
  const tools = [{ type: "function", function: { name: "lookup_item", description: "look up an item", parameters: { type: "object", properties: { id: { type: "string" } } } } }]
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "deepseek-v4.1-flash", messages: HI, tools }, A, site, "deepseek-v4.1-flash", {})
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_ts" }],
    ["history", { history: { history_id: "h1" } }],
    ["tool_call_delta", { tool_call_id: "ts1", tool_name: "ToolSearch", arguments_delta: '{"tool_names":["lookup_item"]}' }],
    ["token_usage", { prompt_tokens: 14503, completion_tokens: 103, cache_read_input_tokens: 14464, cache_creation_input_tokens: 0, reasoning_tokens: 60 }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { site, req: { tools }, tools })
  expect(v5asked()).toHaveLength(1)
  const tu = ev.find((e) => e.event === "token_usage")?.data
  expect(tu).toMatchObject({ prompt_tokens: 14503, completion_tokens: 184, total_tokens: 14687, cache_read_input_tokens: 14464 })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "tool_calls" } })
})

test("a model that reasons only is asked again at most three times", async () => {
  f = fakeTrae()
  f.route(V5, () => v5sse([
    ["reasoning_delta", { delta: "still thinking" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]))
  const { site, v5 } = fakeV5()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["reasoning_delta", { delta: "thinking only" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site })
  expect(v5asked()).toHaveLength(3)
  expect(ev.some((e) => e.event === "output" && e.data.response)).toBe(false)
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

test("a round that wrote text is not asked again", async () => {
  f = fakeTrae()
  f.route(V5, () => answered("should not be asked"))
  const { site, v5 } = fakeV5()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["output_text_delta", { delta: "done" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site })
  expect(v5asked()).toHaveLength(0)
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("done")
})

test("a round with no context_id is not asked again", async () => {
  f = fakeTrae()
  f.route(V5, () => answered("nope"))
  const { site, v5 } = fakeV5()
  const ev = await collect(sse([
    ["reasoning_delta", { delta: "thinking only" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site })
  expect(v5asked()).toHaveLength(0)
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

test("a chat with tools tells the model the ToolSearch -> DeferExecuteTool form", () => {
  const tools = [{ type: "function", function: { name: "bash", description: "run a shell command", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const text = textOf(ask({ messages: [{ role: "user", content: "list files" }], tools }))
  expect(text).toContain("[Tool use in this session]")
  expect(text).toContain('ToolSearch({"tool_names":["bash"]})')
  expect(text).toContain('DeferExecuteTool({"toolName":"bash"')
  expect(textOf(ask({ messages: [{ role: "user", content: "hello" }] }))).not.toContain("ToolSearch")
})

test("a bare-name tool call v5 refuses is asked again through ToolSearch", async () => {
  f = fakeTrae()
  let n = 0
  f.route(V5, () => {
    n++
    if (n === 1) return v5sse([
      ["tool_call_delta", { tool_call_id: "tc1", tool_name: "bash", arguments_delta: '{"command":"ls"}' }],
      ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
    ])
    return v5sse([
      ["reasoning_delta", { delta: "make the call" }],
      ["request_completion", { status: "completed", finish_reason: "stop" }],
    ])
  })
  const tools = [{ type: "function", function: { name: "bash", description: "run a shell command", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI, tools }, A, site, "glm-5.3-flash", {})
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_r" }],
    ["history", { history: { history_id: "h1" } }],
    ["output_text_delta", { delta: "我先查一下" }],
    ["history", { history: { history_id: "h2", source: "bash", messages: JSON.stringify({ role: "tool", content: "Tool's name bash is not available in given tool list" }) } }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { site, req: { tools }, tools })
  expect(v5asked()).toHaveLength(1)
  const again = body5(v5asked()[0])
  expect(again.context_id).toBe("ctx_r")
  expect(again.history_id_list).toEqual(["h1", "h2"])
  expect(again.input.user_message.messages[0].text_content).toContain("ToolSearch")
  expect(again.input.user_message.messages[0].text_content).toContain("bash")
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("我先查一下")
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls
  expect(call).toHaveLength(1)
  expect(call[0].function.name).toBe("bash")
  expect(JSON.parse(call[0].function.arguments)).toEqual({ command: "ls" })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "tool_calls" } })
})

test("a ToolSearch whose tool_names array arrives in pieces returns every name", async () => {
  f = fakeTrae()
  f.route(V5, () => answered("done"))
  const names = ["read", "edit", "write", "bash"]
  const tools = names.map((name) => ({ type: "function", function: { name, description: "tool " + name, parameters: { type: "object", properties: {} } } }))
  const { site, v5 } = fakeV5()
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_ts" }],
    ["history", { history: { history_id: "h1" } }],
    // already-sent names come back as "" placeholders before the new one
    ...[
      { tool_names: ["read"] },
      { tool_names: ["", "edit"] },
      { tool_names: ["", "", "write"] },
      { tool_names: ["", "", "", "bash"] },
    ].map((p) => ["tool_call_delta", { tool_call_id: "ts1", tool_name: "ToolSearch", arguments_delta: JSON.stringify(p) }]),
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { site, req: { tools }, tools })
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
  const asks = v5asked()
  expect(asks).toHaveLength(1)
  const results = body5(asks[0]).input.tool_results.results
  expect(results).toHaveLength(1)
  expect(results[0].content).toStartWith("Found 4 tool(s).")
  for (const n of names) expect(results[0].content).toContain("## " + n + "\n")
})

test("a round is asked on only when there is something to ask for", async () => {
  // no tools declared, an answer already written, or nothing reasoned: a
  // follow-up would name tools the client hasn't got, write the answer
  // twice, or tell the model it reasoned when it didn't
  const tools = [{ type: "function", function: { name: "bash", description: "run a shell command", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const refused = ["history", { history: { history_id: "h2", source: "bash", messages: "Tool's name bash is not available in given tool list" } }]
  const cases = [
    { say: "no tools", events: [refused, ["request_completion", { status: "completed", finish_reason: "tool_calls" }]], finish: "tool_calls" },
    { say: "answered after the refusal", tools, events: [refused, ["output_text_delta", { delta: "the answer" }], ["request_completion", { status: "completed", finish_reason: "stop" }]], finish: "stop", text: "the answer" },
    { say: "nothing at all", tools, events: [["request_completion", { status: "completed", finish_reason: "stop" }]], finish: "stop" },
  ]
  for (const c of cases) {
    f = fakeTrae()
    f.route(V5, () => answered("a second answer"))
    const site = { ...SITE, hosts: { billing: f.origin } }
    const v5 = v5Request({ model: "glm-5.3-flash", messages: HI, tools: c.tools }, A, site, "glm-5.3-flash", {})
    const ev = await collect(sse([["context_config", { context_id: "ctx_1" }], ...c.events]), v5, { site, req: { tools: c.tools }, tools: c.tools ?? [] })
    expect([c.say, v5asked().length]).toEqual([c.say, 0])
    expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe(c.text ?? "")
    expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: c.finish } })
    f.close()
  }
})

test("a refusal whose history entry is an object, with nothing written, is asked again", async () => {
  f = fakeTrae()
  f.route(V5, () => answered("the answer"))
  const tools = [{ type: "function", function: { name: "bash", description: "run a shell command", parameters: { type: "object", properties: {} } } }]
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI, tools }, A, site, "glm-5.3-flash", {})
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["history", { history: { history_id: "h1", source: "bash", messages: [{ role: "tool", content: "Tool's name bash is not available in given tool list" }] } }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site, req: { tools }, tools })
  expect(v5asked()).toHaveLength(1)
  expect(body5(v5asked()[0]).input.user_message.messages[0].text_content).toContain("bash")
  expect(ev.at(-1)).toEqual({ event: "done", data: { finish_reason: "stop" } })
})

// hunterlihao's seat (plugins#3042): an enterprise's built-in model is in its
// tenant's list, which only the console has. The fake answers as Trae did:
// v5's own host knows no tenant list, and the console takes the bare name with
// the model's config_source, is_custom_model and provider
const TENANT = "TraeModel/glm-5.4"
const CONSOLE5 = "/console/api/agent/v5/generate"
const TENANT_LIST = [
  { config_name: TENANT, usage: "chat_completion", config_source: 2, is_custom_model: true, status: true, display_config: { display_name: "GLM-5.4" },
    model_detail_list: [{ model_name: TENANT, provider: "volcengine", max_tokens: 8192 }] },
  { config_name: "glm-5.3-flash", usage: "chat_completion", config_source: 1, is_preset: true, status: true, display_config: { display_name: "GLM-5.3-Flash" },
    model_detail_list: [{ model_name: "glm-5.3-flash__dev", max_tokens: 8192 }] },
  { config_name: "kimi-k3.1-pro", usage: "chat_completion", config_source: 1, is_preset: true, status: true, display_config: { display_name: "Kimi-K3.1-Pro" },
    model_detail_list: [{ model_name: "kimi-k3.1-pro__dev", max_tokens: 8192 }] },
  { config_name: "kimi-k3.1-pro", usage: "chat_completion", config_source: 2, is_custom_model: true, status: true, display_config: { display_name: "Kimi-K3.1-Pro" },
    model_detail_list: [{ model_name: "kimi-k3.1-pro", provider: "aliyuncs", max_tokens: 8192 }] },
]
const V5_FAILED = { code: 5900000, message: "V5 request failed" }
async function enterpriseSeat(answers = [() => answered("hello")]) {
  f = fakeTrae()
  const CN = f.site
  CN.hosts.console = f.origin + "/console"
  const lists = () => json({ function_configs: [{ function: "chat_v3", config_info_list: TENANT_LIST }] })
  f.route("POST /api/ide/v1/batch_get_detail_param", lists)
  f.route("POST /console/api/ide/v1/batch_get_detail_param", lists)
  let n = 0
  const next = () => answers[Math.min(n++, answers.length - 1)]()
  f.route("POST " + CONSOLE5, (r) => {
    const b = body5(r)
    // a turn that goes on names its context alone, which the host that began
    // it has
    if (b.context_id) return next()
    const a = b.run_context.agent
    const known = TENANT_LIST.find((m) => m.config_source === 2 && m.config_name === a.config_name)
    if (!known || a.config_source !== 2) return json(V5_FAILED, 500)
    if (a.is_custom_model !== true || a.provider !== known.model_detail_list[0].provider) return json({ code: 2001, message: "failed to get tenant model switch" }, 500)
    return next()
  })
  f.route(V5, (r) => {
    const a = body5(r).run_context?.agent
    if (!a) return json({ code: 4000, message: "no such context" }, 400)
    if (a.config_source === 2) return json({ code: 2001, message: "Table 'tenant_custom_model' doesn't exist" }, 500)
    const known = TENANT_LIST.find((m) => m.config_source === 1 && m.config_name === a.config_name)
    return known && a.is_custom_model === false && a.provider === "" ? next() : json(V5_FAILED, 500)
  })
  const ENT = "https://console.enterprise.trae.cn"
  const auth = signedIn({ api: ENT, host: ENT })
  const hooks = await TraeCNAuthPlugin({ client: {} })
  await hooks.provider.models({ models: {} }, { auth })
  const opts = await hooks.auth.loader(async () => auth)
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}
const v5chats = () => f.seen.filter((r) => r.path.endsWith("/api/agent/v5/generate"))
const agentOf = ({ config_name, model_name, config_source, is_custom_model, provider }) => ({ config_name, model_name, config_source, is_custom_model, provider })
const tenantAgent = (name, provider) => ({ config_name: name, model_name: name, config_source: 2, is_custom_model: true, provider })

test("an enterprise's built-in model is asked on the console's v5 as the tenant's", async () => {
  const send = await enterpriseSeat()
  const res = await send({ model: TENANT, messages: HI })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("hello")
  expect(v5chats().map((r) => r.path)).toEqual([CONSOLE5])
  expect(agentOf(body5(v5chats()[0]).run_context.agent)).toEqual(tenantAgent(TENANT, "volcengine"))
})

test("an enterprise model a preset shares its name with is asked by its bare name, the preset as a preset", async () => {
  const send = await enterpriseSeat()
  expect((await send({ model: "aliyuncs//kimi-k3.1-pro", messages: HI })).status).toBe(200)
  expect((await send({ model: "kimi-k3.1-pro", messages: HI })).status).toBe(200)
  const [ours, ...preset] = v5chats()
  expect([ours.path, agentOf(body5(ours).run_context.agent)]).toEqual([CONSOLE5, tenantAgent("kimi-k3.1-pro", "aliyuncs")])
  // the preset is asked as a preset: the console refuses it (5900000) for
  // every function, and the billing host, asked once after, answers it
  const agent = { config_name: "kimi-k3.1-pro", model_name: "kimi-k3.1-pro", config_source: 1, is_custom_model: false, provider: "" }
  for (const r of preset.slice(0, -1)) expect([r.path, agentOf(body5(r).run_context.agent)]).toEqual([CONSOLE5, agent])
  expect([preset.at(-1).path, agentOf(body5(preset.at(-1)).run_context.agent)]).toEqual(["/api/agent/v5/generate", agent])
})

// a turn goes on in requests of its own: v5Events asks on the turn's context
// (after a ToolSearch, or reasoning alone), and index.mjs asks for the rest of
// a reply cut at Trae's own limit
test("an enterprise model's turn goes on on the console too", async () => {
  const tools = [{ type: "function", function: { name: "bash", description: "run", parameters: { type: "object", properties: { command: { type: "string" } } } } }]
  const send = await enterpriseSeat([
    () => v5sse([
      ["context_config", { context_id: "ctx_1" }],
      ["history", { history: { history_id: "h1" } }],
      ["reasoning_delta", { delta: "hm" }],
      ["request_completion", { status: "completed", finish_reason: "stop" }],
    ]),
    () => v5sse([
      ["output_text_delta", { delta: "one " }],
      ["token_usage", { prompt_tokens: 10, completion_tokens: 2000, total_tokens: 2010 }],
      ["request_completion", { status: "completed", finish_reason: "length" }],
    ]),
    () => answered("two"),
  ])
  const res = await send({ model: TENANT, messages: HI, tools })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("one two")
  expect(v5chats().map((r) => r.path)).toEqual([CONSOLE5, CONSOLE5, CONSOLE5])
  const [first, thought, rest] = v5chats().map(body5)
  expect(thought.context_id).toBe("ctx_1")
  for (const b of [first, rest]) expect(agentOf(b.run_context.agent)).toEqual(tenantAgent(TENANT, "volcengine"))
})

test("a v5 refusal names the host it was asked on", async () => {
  const send = await enterpriseSeat([() => json(V5_FAILED, 500)])
  const said = async (model) => JSON.parse(await (await send({ model, messages: HI })).text()).error.message
  const at = f.origin.replace("http://", "")
  const ours = await said(TENANT)
  expect(ours).toContain(`(code 5900000); enterprise built-in model ${TENANT} asked through `)
  expect(ours).toEndWith(` on ${at}/console`)
  const preset = await said("glm-5.3-flash")
  expect(preset).toContain("(code 5900000); model glm-5.3-flash asked through ")
  // the console refused it every function and the billing host, asked once
  // after, too: the refusal names the host that had it last
  expect(preset).toEndWith(` on ${at}`)
})

// 2026-12-28: an enterprise seat's presets are asked on the console's v5, as
// its client asks them — the console bills the seat pool, the billing host
// the login's own credits, and since that day it also refuses presets the
// console answers (DeepSeek-V4.1-Flash-1017). A preset the console's v5
// refuses for every function is asked on the billing host once.
test("an enterprise seat's preset is asked on the console's v5, and one it refuses for every function on the billing host", async () => {
  f = fakeTrae()
  const CN = f.site
  CN.hosts.console = f.origin + "/console"
  const lists = () => json({ function_configs: [{ function: "chat_v3", config_info_list: TENANT_LIST }] })
  f.route("POST /api/ide/v1/batch_get_detail_param", lists)
  f.route("POST /console/api/ide/v1/batch_get_detail_param", lists)
  f.route("POST " + CONSOLE5, (r) => (body5(r).context_id ? json({ code: 4000, message: "no such context" }, 400) : answered("hello")))
  const ENT = "https://console.enterprise.trae.cn"
  const auth = signedIn({ api: ENT, host: ENT })
  const hooks = await TraeCNAuthPlugin({ client: {} })
  await hooks.provider.models({ models: {} }, { auth })
  const opts = await hooks.auth.loader(async () => auth)
  const send = (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
  const presetAgent = { config_name: "glm-5.3-flash", model_name: "glm-5.3-flash", config_source: 1, is_custom_model: false, provider: "" }
  const res = await send({ model: "glm-5.3-flash", messages: HI })
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("hello")
  let v5s = f.seen.filter((r) => r.path.endsWith("/api/agent/v5/generate"))
  expect(v5s.map((r) => r.path)).toEqual([CONSOLE5])
  expect(agentOf(body5(v5s[0]).run_context.agent)).toEqual(presetAgent)
  // a preset the console's v5 refuses for every function is asked on the
  // billing host once, still as a preset
  f.route("POST " + CONSOLE5, (r) => (body5(r).context_id ? json({ code: 4000, message: "no such context" }, 400) : json(V5_FAILED, 500)))
  f.route(V5, () => answered("again"))
  const res2 = await send({ model: "glm-5.3-flash", messages: HI })
  expect(res2.status).toBe(200)
  expect((await res2.json()).choices[0].message.content).toBe("again")
  v5s = f.seen.filter((r) => r.path.endsWith("/api/agent/v5/generate")).slice(1)
  expect(v5s.slice(0, -1).every((r) => r.path === CONSOLE5)).toBe(true)
  expect(v5s.at(-1).path).toBe("/api/agent/v5/generate")
  expect(agentOf(body5(v5s.at(-1)).run_context.agent)).toEqual(presetAgent)
  // the billing host answered it: from now on this seat's asks of the preset
  // go there first, the console not asked again
  const seenBefore = f.seen.length
  const res3 = await send({ model: "glm-5.3-flash", messages: HI })
  expect(res3.status).toBe(200)
  expect((await res3.json()).choices[0].message.content).toBe("again")
  const v5s3 = f.seen.slice(seenBefore).filter((r) => r.path.endsWith("/api/agent/v5/generate"))
  expect(v5s3.map((r) => r.path)).toEqual(["/api/agent/v5/generate"])
})

test("a preset's v5 request is the template's, and an enterprise's name is no alias of a preset's", () => {
  const preset = ask()
  expect(preset.url).toBe("https://api5-normal.mchost.guru/api/agent/v5/generate")
  expect(agentOf(opened(preset).run_context.agent)).toEqual({ config_name: "glm-5.3-flash", model_name: "glm-5.3-flash", config_source: 1, is_custom_model: false, provider: "" })
  expect(opened(ask({}, { model: "Doubao_1_6" })).run_context.agent.config_name).toBe("Doubao-Seed-Code")
  const enterprise = { provider: "volcengine", host: "https://console.example" }
  const ours = ask({}, { model: "Doubao_1_6", enterprise })
  expect(ours.url).toBe("https://console.example/api/agent/v5/generate")
  expect(agentOf(opened(ours).run_context.agent)).toEqual(tenantAgent("Doubao_1_6", "volcengine"))
  // a seat that doesn't chat on the console
  expect(ask({}, { model: "x", enterprise: { provider: "volcengine", host: "" } }).url).toBe(preset.url)
  // a preset the caller sends to the seat's console (index.mjs asks a chat
  // seat's presets there, and its fallback the billing host)
  expect(ask({}, { host: "https://console.example" }).url).toBe("https://console.example/api/agent/v5/generate")
})

// plugins#3086: since 2026-12-29 v5 turns some enterprise seats' tokens away
// (401, code 1001) while the console reads their allowance with the same token
// and its llm_utils_chat answers their presets
const SIGNED_OUT = { code: 1001, message: "We're sorry, but we are not able to authenticate you." }
const CONSOLE3 = "/console/api/agent/v3/llm_utils_chat"
const QUOTA = "POST /console/trae/gtm/tob/api/v1/config/get_personal_quota"
const chatPaths = () => f.seen.map((r) => r.path).filter((p) => p.endsWith("/v5/generate") || p.endsWith("/llm_utils_chat"))

test("an enterprise seat's preset v5 turns away as signed out is asked on the console's llm_utils_chat", async () => {
  const send = await enterpriseSeat([() => json(SIGNED_OUT, 401)])
  f.route("POST " + CONSOLE3, () => v3sse([["output", { response: "from v3" }], ["done", {}]]))
  const res = await send({ model: "glm-5.3-flash", messages: HI })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect((await res.json()).choices[0].message.content).toBe("from v3")
  // the console's v5, then the billing host's, then the console's v3
  expect([...new Set(chatPaths())]).toEqual([CONSOLE5, "/api/agent/v5/generate", CONSOLE3])
  // the next request of the model goes where it was answered
  f.seen.length = 0
  expect((await send({ model: "glm-5.3-flash", messages: HI })).status).toBe(200)
  expect(chatPaths()).toEqual([CONSOLE3])
  // a model that wasn't asked there yet is asked on v5 first
  f.seen.length = 0
  expect((await send({ model: "kimi-k3.1-pro", messages: HI })).status).toBe(200)
  expect(chatPaths()[0]).toBe(CONSOLE5)
})

test("a seat whose llm_utils_chat stops answering is asked on v5 again", async () => {
  let v5 = () => json(SIGNED_OUT, 401)
  const send = await enterpriseSeat([() => v5()])
  let v3 = () => v3sse([["output", { response: "from v3" }], ["done", {}]])
  f.route("POST " + CONSOLE3, () => v3())
  expect((await send({ model: "glm-5.3-flash", messages: HI })).status).toBe(200)
  v3 = () => json({ code: 5900000, message: "failed" }, 500)
  v5 = () => answered("from v5")
  expect((await send({ model: "glm-5.3-flash", messages: HI })).status).not.toBe(200)
  f.seen.length = 0
  const res = await send({ model: "glm-5.3-flash", messages: HI })
  expect((await res.json()).choices[0].message.content).toBe("from v5")
  expect(chatPaths()).not.toContain(CONSOLE3)
})

for (const [how, quota, status, signIn] of [
  ["whose allowance is still read is a 403, not signed out", () => json({ code: 0, message: "success", user_model_quota: {} }), 403, "renewed"],
  ["whose allowance is refused too is signed out", () => json(SIGNED_OUT, 401), 401, "expired"],
  ["whose allowance can't be read is signed out, as before", () => json({ message: "oops" }, 500), 401, "expired"],
]) {
  test(`an enterprise seat turned away everywhere ${how}`, async () => {
    const send = await enterpriseSeat([() => json(SIGNED_OUT, 401)])
    f.route("POST " + CONSOLE3, () => json(SIGNED_OUT, 401))
    f.route(QUOTA, quota)
    const res = await send({ model: "glm-5.3-flash", messages: HI })
    expect(res.status).toBe(status)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe(signIn)
    const said = (await res.json()).error.message
    if (status === 403) {
      expect(said).toContain("signing in again doesn't help")
      expect(said).toContain("code 1001")
    } else expect(said).toContain("sign in again")
  })
}

// ---- Max, cross-turn continuation, and the discovery round's reasoning ----

test("a -max model asks for the Max window: mode_type 2, after_compaction, and a larger input budget", () => {
  const max = opened(ask({ model: "glm-5.3-flash-max" }, { model: "glm-5.3-flash" }))
  expect(max.run_context.agent.mode_type).toBe(2)
  expect(max.after_compaction).toBe(true)
  const plain = opened(ask())
  expect(plain.run_context.agent.mode_type).toBe(0)
  expect(plain.after_compaction).toBeUndefined()
  // a conversation that overruns the default 180k budget but fits the Max
  // one (295k) is kept whole for a -max model and fitted for any other
  const dense = '{"k":1234567890,"v":"abcdefghij"},'.repeat(6800)
  const messages = [{ role: "user", content: "the task" }]
  for (let i = 0; i < 2; i++) messages.push({ role: i ? "assistant" : "user", content: `turn ${i} ` + dense })
  messages.push({ role: "user", content: "final question" })
  expect(textOf(ask({ messages, model: "glm-5.3-flash-max" }, { model: "glm-5.3-flash" }))).not.toContain("Earlier messages were omitted")
  expect(textOf(ask({ messages }))).toContain("Earlier messages were omitted")
})

test("a turn with a dropped placeholder call isn't continued: no result will ever answer it", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const u1 = { role: "user", content: "read a.txt" }
  const turn = async (deferred) => {
    const conv = "slot-" + Math.random()
    const req = { model: "glm-5.3-flash", messages: [u1], tools }
    const events = await collect(sse([
      ["context_config", { context_id: "ctx_s" }],
      ["history", { history: { history_id: "h1" } }],
      ...deferred.map((d, i) => ["tool_call_delta", { tool_call_id: `tc${i}`, tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify(d) }]),
      ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
    ]), v5Request(req, A, SITE, "glm-5.3-flash", { conv }), { req, tools })
    const calls = events.filter((e) => e.data?.tool_calls).flatMap((e) => e.data.tool_calls)
    const messages = [u1, { role: "assistant", content: "", tool_calls: calls.map(({ index, ...c }) => c) }, ...calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: "A" }))]
    return v5Request({ model: "glm-5.3-flash", messages, tools }, A, SITE, "glm-5.3-flash", { conv })
  }
  const real = { toolName: "read", params: { path: "a.txt" } }
  expect((await turn([real])).cont).toBe("tool_results")
  const next = await turn([{ toolName: "__trae_client_tool_slot_3", params: {} }, real])
  expect(next.cont).toBeUndefined()
  expect(opened(next).context_id).not.toBe("ctx_s")
})

test("a follow-up turn on the same conversation continues on its context_id instead of resending the transcript", async () => {
  const conv = "fu-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-1" }
  const t1 = v5Request({ model: "glm-5.3-flash-max", messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t1.cont).toBeUndefined()
  expect(t1.reset).toBe(true)
  await collect(sse([
    ["context_config", { context_id: "ctx_9" }],
    ["history", { history: { history_id: "h1" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash-max", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  const b = opened(t2)
  expect(b.context_id).toBe("ctx_9")
  expect(b.history_id_list).toEqual(["h1"])
  expect(b.input.user_message.messages).toEqual([{ type: "text", text_content: "what was the code?" }])
  expect(b.after_compaction).toBe(true)
  expect(b.run_context).toBeUndefined()
  // the whole-transcript body is kept for a fallback
  expect(opened(t2.fresh).input.user_message.messages[0].text_content).toContain("remember ZEBRA-1")
})

test("a tool result goes on the conversation's context too", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const conv = "tr-" + Math.random()
  const u1 = { role: "user", content: "read a.txt" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1], tools }, A, SITE, "glm-5.3-flash", { conv })
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_2" }],
    ["history", { history: { history_id: "h2" } }],
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify({ toolName: "read", params: { path: "a.txt" } }) }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), t1, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls[0]
  const t2 = v5Request({ model: "glm-5.3-flash", tools, messages: [
    u1,
    { role: "assistant", content: null, tool_calls: [{ id: call.id, type: "function", function: { name: "read", arguments: call.function.arguments } }] },
    { role: "tool", tool_call_id: call.id, content: "hello" },
  ] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("tool_results")
  const b = opened(t2)
  expect(b.context_id).toBe("ctx_2")
  expect(b.history_id_list).toEqual(["h2"])
  expect(b.input.tool_results.results[0]).toMatchObject({ tool_call_id: call.id, tool_name: "DeferExecuteTool", status: "success", content: "hello" })
  // the result text goes once: ToolResult has no output member beside content
  expect(b.input.tool_results.results[0]).not.toHaveProperty("output")
})

test("a continuation the server no longer knows falls back to the whole transcript", async () => {
  f = fakeTrae()
  f.route(V5, () => v5sse([["output_text_delta", { delta: "the answer" }], ["request_completion", { status: "completed", finish_reason: "stop" }]]))
  const site = { ...SITE, hosts: { billing: f.origin } }
  const conv = "fb-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-2" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, site, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_old" }],
    ["history", { history: { history_id: "h_old" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] }, A, site, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  const ev = await collect(sse([["error", { code: 4000, message: "context not found" }]]), t2, { site })
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("the answer")
  const asked = v5asked()
  expect(asked).toHaveLength(1)
  const b = body5(asked[0])
  expect(b.context_id).toBeUndefined()
  expect(b.input.user_message.messages[0].text_content).toContain("remember ZEBRA-2")
  expect(b.input.user_message.messages[0].text_content).toContain("what was the code?")
})

test("a fresh turn starts the conversation's state over, so old history ids are not carried on", async () => {
  const conv = "rs-" + Math.random()
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "first start" }] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_old" }],
    ["history", { history: { history_id: "h_old" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "a different start" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBeUndefined()
  expect(t2.reset).toBe(true)
  await collect(sse([
    ["context_config", { context_id: "ctx_new" }],
    ["history", { history: { history_id: "h_new" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t2)
  const t3 = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "a different start" }, { role: "assistant", content: "OK" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t3.cont).toBe("user_followup")
  const b = opened(t3)
  expect(b.context_id).toBe("ctx_new")
  expect(b.history_id_list).toEqual(["h_new"])
})

test("a ToolSearch round's reasoning is held back; the answer round's reasoning is sent", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  f = fakeTrae()
  // the ToolSearch round comes from the body below; the round it asks for
  // (the continuation) is the one fakeTrae answers
  f.route(V5, () => v5sse([
    ["reasoning_delta", { delta: "now the answer." }],
    ["output_text_delta", { delta: "the answer" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]))
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI, tools }, A, site, "glm-5.3-flash", {})
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["history", { history: { history_id: "h1" } }],
    ["reasoning_delta", { delta: "I should look for the tool first." }],
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "ToolSearch", arguments_delta: '{"tool_names":["read"]}' }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), v5, { req: { tools }, tools, site })
  const reasoning = ev.filter((e) => e.event === "output" && e.data.reasoning_content).map((e) => e.data.reasoning_content).join("")
  expect(reasoning).toBe("now the answer.")
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("the answer")
  expect(v5asked()).toHaveLength(1)
})

test("a sub-agent's own stream is not the client's answer", async () => {
  const v5 = ask()
  const ev = await collect(sse([
    ["reasoning_delta", { delta: "sub thought", parent_agent_run_id: "arun_x" }],
    ["output_text_delta", { delta: "sub text", parent_agent_run_id: "arun_x" }],
    ["output_text_delta", { delta: "the answer" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5)
  expect(ev.filter((e) => e.event === "output").map((e) => e.data.response ?? e.data.reasoning_content).join("")).toBe("the answer")
})

test("a v5 turn that needs compaction is a 400, so no other function is asked", () => {
  expect(bridge.v5Status("V5_COMPACTION_REQUIRED", 502)).toBe(400)
  expect(bridge.v5Status("4026", 502)).toBe(400)
  expect(bridge.v5Status("V5_STALL", 500)).toBe(400)
  expect(bridge.v5Status(null, 502)).toBe(502)
})

test("the plugin's next turn on a conversation continues on its context", async () => {
  f = fakeTrae()
  let n = 0
  f.route(V5, () => (n++ === 0
    ? v5sse([
        ["context_config", { context_id: "ctx_p" }],
        ["history", { history: { history_id: "hp1" } }],
        ["output_text_delta", { delta: "OK" }],
        ["request_completion", { status: "completed", finish_reason: "stop" }],
      ])
    : answered("ZEBRA-3")))
  const send = await plugin()
  const u1 = { role: "user", content: "remember ZEBRA-3 please" }
  const r1 = await send({ model: "glm-5.3-flash", messages: [u1] })
  expect(r1.status).toBe(200)
  expect((await r1.json()).choices[0].message.content).toBe("OK")
  const r2 = await send({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] })
  expect(r2.status).toBe(200)
  expect((await r2.json()).choices[0].message.content).toBe("ZEBRA-3")
  const asks = v5asked()
  expect(asks).toHaveLength(2)
  const second = body5(asks[1])
  expect(second.context_id).toBe("ctx_p")
  expect(second.history_id_list).toEqual(["hp1"])
  expect(second.input.user_message.messages[0].text_content).toBe("what was the code?")
})

test("a continuation that outgrew the window answers 400 and drops the context", async () => {
  f = fakeTrae()
  const site = { ...SITE, hosts: { billing: f.origin } }
  const conv = "cmp-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-4" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, site, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_c" }],
    ["history", { history: { history_id: "h_c" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "and now?" }] }, A, site, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  const ev = await collect(sse([["request_completion", { status: "compaction_required" }]]), t2, { site })
  expect(ev.at(-1)).toEqual({ event: "error", data: { code: "V5_COMPACTION_REQUIRED", message: "Trae's v5 turn ended as compaction_required" } })
  expect(bridge.v5Status(ev.at(-1).data.code, 502)).toBe(400)
  // nothing is asked again with a truncated transcript: the client compacts
  expect(v5asked()).toHaveLength(0)
  // the dead context is forgotten: the next turn starts fresh
  const t3 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "and now?" }, { role: "assistant", content: "x" }, { role: "user", content: "more" }] }, A, site, "glm-5.3-flash", { conv })
  expect(t3.cont).toBeUndefined()
})
test("a cancelled turn tells v5 to stop the run", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v5/stop", () => json({ code: 0 }))
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI }, A, site, "glm-5.3-flash", {})
  const ac = new AbortController()
  const enc = new TextEncoder()
  const body = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(wire([["context_config", { context_id: "ctx_stop" }], ["output_text_delta", { delta: "hi" }]])))
    },
  })
  const it = v5Events(body, { dev: A, site, v5, signal: ac.signal })
  expect((await it.next()).value).toEqual({ event: "output", data: { response: "hi" } })
  ac.abort()
  await it.return?.()
  for (let i = 0; i < 20 && !f.seen.some((r) => r.path === "/api/agent/v5/stop"); i++) await new Promise((r) => setTimeout(r, 25))
  const stops = f.seen.filter((r) => r.path === "/api/agent/v5/stop")
  expect(stops).toHaveLength(1)
  expect(body5(stops[0])).toEqual({ context_id: "ctx_stop", action: "cancel" })
})

test("a turn that finished is not stopped", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v5/stop", () => json({ code: 0 }))
  const site = { ...SITE, hosts: { billing: f.origin } }
  const v5 = v5Request({ model: "glm-5.3-flash", messages: HI }, A, site, "glm-5.3-flash", {})
  const ac = new AbortController()
  await collect(sse([
    ["context_config", { context_id: "ctx_done" }],
    ["output_text_delta", { delta: "hi" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), v5, { site, signal: ac.signal })
  ac.abort()
  await new Promise((r) => setTimeout(r, 50))
  expect(f.seen.filter((r) => r.path === "/api/agent/v5/stop")).toHaveLength(0)
})

test("an explicit max flag asks the Max window whatever the model is called", () => {
  const plain = opened(ask({ model: "qwen3.8-max" }, { model: "qwen3.8-max", max: false }))
  expect(plain.run_context.agent.mode_type).toBe(0)
  expect(plain.after_compaction).toBeUndefined()
  const widened = opened(ask({ model: "deepseek-v4.1-flash" }, { model: "deepseek-v4.1-flash", max: true }))
  expect(widened.run_context.agent.mode_type).toBe(2)
  expect(widened.after_compaction).toBe(true)
})

test("a turn whose transcript changed does not continue the old context", async () => {
  const conv = "dg-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-5" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_d" }],
    ["history", { history: { history_id: "h_d" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  // same shape, but the earlier turn was edited
  const edited = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "remember ZEBRA-5 (edited)" }, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(edited.cont).toBeUndefined()
  expect(edited.reset).toBe(true)
  // a developer message injected in between also starts fresh
  const injected = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "developer", content: "new reminder" }, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(injected.cont).toBeUndefined()
  // the tools changing does too
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const retooled = v5Request({ model: "glm-5.3-flash", tools, messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "what was the code?" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(retooled.cont).toBeUndefined()
})

test("a follow-up with a picture starts fresh instead of dropping it", async () => {
  const conv = "img-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-6" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_i" }],
    ["history", { history: { history_id: "h_i" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const pic = { role: "user", content: [{ type: "text", text: "what colour is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgpD" } }] }
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, pic] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBeUndefined()
  expect(t2.reset).toBe(true)
})

test("a history entry that replaces others drops them from the list", async () => {
  const conv = "rep-" + Math.random()
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hello there" }] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_r" }],
    ["history", { history: { history_id: "h1" } }],
    ["history", { history: { history_id: "h2" } }],
    ["history", { history: { history_id: "h3" }, replaces_history_ids: ["h1", "h2"] }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hello there" }, { role: "assistant", content: "OK" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  expect(opened(t2).history_id_list).toEqual(["h3"])
})

test("a continued turn's later rounds keep the earlier history ids and context", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  f = fakeTrae()
  f.route(V5, () => v5sse([["output_text_delta", { delta: "the answer" }], ["request_completion", { status: "completed", finish_reason: "stop" }]]))
  const site = { ...SITE, hosts: { billing: f.origin } }
  const conv = "hr-" + Math.random()
  const u1 = { role: "user", content: "read a.txt" }
  const t1 = v5Request({ model: "glm-5.3-flash", tools, messages: [u1] }, A, site, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["history", { history: { history_id: "h1" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1, { req: { tools }, tools })
  const t2 = v5Request({ model: "glm-5.3-flash", tools, messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "now read b.txt" }] }, A, site, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  // the continuation's own stream: no context_config, history h2, then a ToolSearch round
  const ev = await collect(sse([
    ["history", { history: { history_id: "h2" } }],
    ["reasoning_delta", { delta: "let me look it up" }],
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "ToolSearch", arguments_delta: '{"tool_names":["read"]}' }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), t2, { site, req: { tools }, tools })
  expect(ev.filter((e) => e.event === "output" && e.data.response).map((e) => e.data.response).join("")).toBe("the answer")
  const asked = v5asked()
  expect(asked).toHaveLength(1)
  const b = body5(asked[0])
  expect(b.context_id).toBe("ctx_1")
  expect(b.history_id_list).toEqual(["h1", "h2"])
})

test("replaces_history_ids on a continued turn reaches the stored list", async () => {
  const conv = "rr-" + Math.random()
  const u1 = { role: "user", content: "hello again" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_1" }],
    ["history", { history: { history_id: "h1" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const t2 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBe("user_followup")
  await collect(sse([
    ["history", { history: { history_id: "h3" }, replaces_history_ids: ["h1"] }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t2)
  const t3 = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next" }, { role: "assistant", content: "OK" }, { role: "user", content: "more" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t3.cont).toBe("user_followup")
  expect(opened(t3).history_id_list).toEqual(["h3"])
})

test("a turn whose reply was changed does not continue the old context", async () => {
  const conv = "rp-" + Math.random()
  const u1 = { role: "user", content: "remember ZEBRA-7" }
  const t1 = v5Request({ model: "glm-5.3-flash", messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_7" }],
    ["history", { history: { history_id: "h7" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1)
  const edited = v5Request({ model: "glm-5.3-flash", messages: [u1, { role: "assistant", content: "something else" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(edited.cont).toBeUndefined()
})

test("a tool result after an unseen user message starts fresh", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const conv = "ex-" + Math.random()
  const u1 = { role: "user", content: "read a.txt" }
  const t1 = v5Request({ model: "glm-5.3-flash", tools, messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_e" }],
    ["history", { history: { history_id: "h_e" } }],
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify({ toolName: "read", params: { path: "a.txt" } }) }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), t1, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls[0]
  const t2 = v5Request({ model: "glm-5.3-flash", tools, messages: [
    u1,
    { role: "assistant", content: "OK" },
    { role: "user", content: "only the top 5 lines" },
    { role: "assistant", content: null, tool_calls: [{ id: call.id, type: "function", function: { name: "read", arguments: call.function.arguments } }] },
    { role: "tool", tool_call_id: call.id, content: "hello" },
  ] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBeUndefined()
})

test("a tool result for a call the context does not know starts fresh", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const conv = "tr2-" + Math.random()
  const u1 = { role: "user", content: "read two files" }
  const t1 = v5Request({ model: "glm-5.3-flash", tools, messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  const ev = await collect(sse([
    ["context_config", { context_id: "ctx_t" }],
    ["history", { history: { history_id: "h_t" } }],
    ["tool_call_delta", { tool_call_id: "tc1", tool_name: "DeferExecuteTool", arguments_delta: JSON.stringify({ toolName: "read", params: { path: "a.txt" } }) }],
    ["request_completion", { status: "completed", finish_reason: "tool_calls" }],
  ]), t1, { req: { tools }, tools })
  const call = ev.find((e) => e.event === "output" && e.data.tool_calls)?.data.tool_calls[0]
  const t2 = v5Request({ model: "glm-5.3-flash", tools, messages: [
    u1,
    { role: "assistant", content: null, tool_calls: [{ id: call.id, type: "function", function: { name: "read", arguments: call.function.arguments } }] },
    { role: "tool", tool_call_id: call.id, content: "hello" },
    { role: "tool", tool_call_id: "call_unknown", content: "??" },
  ] }, A, SITE, "glm-5.3-flash", { conv })
  expect(t2.cont).toBeUndefined()
})

test("a tool whose schema changed starts fresh", async () => {
  const tool = (desc) => [{ type: "function", function: { name: "read", description: desc, parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const conv = "ts-" + Math.random()
  const u1 = { role: "user", content: "read it" }
  const t1 = v5Request({ model: "glm-5.3-flash", tools: tool("read a file"), messages: [u1] }, A, SITE, "glm-5.3-flash", { conv })
  await collect(sse([
    ["context_config", { context_id: "ctx_s" }],
    ["history", { history: { history_id: "h_s" } }],
    ["output_text_delta", { delta: "OK" }],
    ["request_completion", { status: "completed", finish_reason: "stop" }],
  ]), t1, { req: { tools: tool("read a file") }, tools: tool("read a file") })
  const same = v5Request({ model: "glm-5.3-flash", tools: tool("read a file"), messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(same.cont).toBe("user_followup")
  const changed = v5Request({ model: "glm-5.3-flash", tools: tool("read a file (v2)"), messages: [u1, { role: "assistant", content: "OK" }, { role: "user", content: "next" }] }, A, SITE, "glm-5.3-flash", { conv })
  expect(changed.cont).toBeUndefined()
})
