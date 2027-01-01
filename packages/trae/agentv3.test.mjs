// Trae CN's agent task (plugins#2204): the sealed body, the task asked
// for a chat, its events read back, and the plugin asking it once
// llm_utils_chat answers 4011.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"
import { flatten, seal, toolsOf, unseal, v3Body, v3Parts, V3_PATH } from "./agentv3.mjs"

let f
afterEach(() => f?.close())

const CHAT = "POST /api/agent/v3/llm_utils_chat"
const TASK = "POST " + V3_PATH
const WEATHER = [{ type: "function", function: { name: "weather", description: "the weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }]

async function* events(list) {
  for (const [event, data] of list) yield { event, data }
}
const helpers = { tokensOf: _internal.tokensOf ?? ((u) => u), callId: () => "call_new", TextTools: _internal.TextTools }
async function read(list, tools = []) {
  const out = []
  for await (const p of v3Parts(events(list), tools, helpers)) out.push(p)
  return out
}

test("seal is the client's wire format: pin the salt, the nonce first, the time its AAD", () => {
  const salt = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7])
  const nonce = Buffer.from([...Array(12).keys()])
  const s = seal('{"hello":"world"}', { salt, nonce, at: 1700000000 })
  expect(s.pin).toBe("0001020304050607")
  expect(s.at).toBe("1700000000")
  const blob = Buffer.from(s.body, "base64")
  expect(blob.subarray(0, 12)).toEqual(nonce)
  expect(blob.length).toBe(12 + 17 + 16)
  expect(unseal(s.body, s.pin, s.at)).toBe('{"hello":"world"}')
  expect(() => unseal(s.body, s.pin, "1700000001")).toThrow()
  expect(() => unseal(s.body, "0001020304050608", s.at)).toThrow()
  // a fresh salt and nonce each time
  expect(seal("x").body).not.toBe(seal("x").body)
})

test("flatten: the system apart, the turns as the client writes them, a tool's call and result named", () => {
  const flat = flatten([
    { role: "system", content: "be brief" },
    { role: "developer", content: [{ type: "text", text: "and kind" }] },
    { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "weather", arguments: '{"city":"Rome"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "sunny" },
  ])
  expect(flat.system).toBe("be brief\n\nand kind")
  expect(flat.prompt).toBe([
    "User: look\n[Image #1]",
    'Assistant:\n[Assistant called tool weather (call_id=c1) with arguments: {"city":"Rome"}]',
    "Tool result (call_id=c1, name=weather):\nsunny",
  ].join("\n\n"))
  expect(flat.images).toEqual([{ data: Buffer.from("AA", "base64"), mime: "image/png" }])
  expect(flatten([])).toBeNull()
})

const picture = (b64, mime = "image/png") => ({ type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } })

test("flatten: the user's newest images and those since the model last spoke go along, an earlier one as a placeholder", () => {
  const OLD = "[历史图片（早前轮次已发过，本轮未重新附上）]"
  const call = (id) => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "shot", arguments: "{}" } }] })
  const flat = flatten([
    { role: "user", content: [{ type: "text", text: "first" }, picture("AAAA")] },
    { role: "assistant", content: "seen" },
    { role: "user", content: [picture("BBBB"), { type: "text", text: "fix this" }] },
    call("c1"),
    { role: "tool", tool_call_id: "c1", content: [picture("CCCC")] },
    call("c2"),
    { role: "tool", tool_call_id: "c2", content: [{ type: "text", text: "now" }, picture("DDDD", "image/jpeg")] },
  ])
  expect(flat.images.map((i) => [i.mime, i.data.toString("base64")])).toEqual([["image/png", "BBBB"], ["image/jpeg", "DDDD"]])
  expect(flat.prompt).toContain("User: first\n" + OLD)
  expect(flat.prompt).toContain("User: [Image #1]\nfix this")
  expect(flat.prompt).toContain("(call_id=c1, name=shot):\n" + OLD)
  expect(flat.prompt).toContain("(call_id=c2, name=shot):\nnow\n[Image #2]")
  // a link isn't uploaded: asked about, it is the chat's to send; from
  // before the model spoke, it is a placeholder
  const link = { role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }
  expect(flatten([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, link])).toBeNull()
  expect(flatten([link, call("c1"), { role: "tool", tool_call_id: "c1", content: "ok" }]).prompt).toContain("User: " + OLD)
  // a model that takes no images is told one was there
  const blind = flatten([link], { sees: false })
  expect(blind.prompt).toBe("User: [an image, which this model can't see]")
  expect(blind.images).toEqual([])
})

test("v3Body asks the base model as a SOLO task, the tools as the client's MCP server", () => {
  const req = { model: "glm-5", messages: [{ role: "system", content: "rules" }, { role: "user", content: "hi" }], tools: WEATHER }
  const b = v3Body(req, { uid: "u-1", deviceId: "123456789012345", token: "jwt" }, "glm-5", { conv: "conv-1", effort: "high", now: new Date("2026-12-22T08:00:00Z") })
  expect(b.config_name).toBe("glm-5")
  expect(b.model_name).toBe("glm-5")
  expect(b.agent_version).toBe("v3")
  expect(b.agent_type).toBe("solo_agent")
  expect(b.conversation_id).toBe("conv-1")
  expect(b.session_id).toMatch(/^[0-9a-f]{24}$/)
  expect(b.user_id).toBe("u-1")
  expect(b.device_id).toBe("123456789012345")
  expect(b.extra).toEqual({ auth_token: "jwt", user_scope: "marscode" })
  // the system prompt leads the prompt; the tools go as the MCP list, not
  // a note after the prompt (plugins#2956, tasktool.test.mjs)
  const prompt = "rules\n\nUser: hi"
  expect(JSON.parse(b.query)).toEqual([{ type: "text", data: { content: prompt } }])
  expect(b.user_input.messages).toEqual([{ type: "text", text_content: prompt }])
  // a map: a list here is a 400. Fewer than 10 entries are refused with 4011,
  // so the declarations are padded to 16: the client's own tools, then
  // placeholder slots (fillTaskTools), every name in available_tool_list as
  // client_<name>.
  expect(b.mcp_tool_name.client[0]).toBe("weather")
  expect(b.mcp_tool_name.client).toHaveLength(16)
  expect(b.mcp_tool_name.client.slice(1)).toEqual(Array.from({ length: 15 }, (_, i) => `__trae_client_tool_slot_${i}`))
  expect(b.available_tool_list).toEqual(b.mcp_tool_name.client.map((n) => `client_${n}`))
  expect(b.mcp_tool_list[0].server_name).toBe("client")
  expect(b.mcp_tool_list[0].tools[0]).toEqual({ name: "weather", full_label: "weather", description: "the weather", input_schema: JSON.stringify(WEATHER[0].function.parameters) })
  expect(b.mcp_tool_list[0].tools[1]).toEqual({ name: "__trae_client_tool_slot_0", full_label: "client___trae_client_tool_slot_0", description: "预留槽位，仅供协议对齐，不提供任何功能，禁止调用。", input_schema: '{"type":"object","properties":{}}' })
  expect(b.raw_rules).toEqual([])
  expect(b.reasoning_effort_level).toBe("high")
  const vars = JSON.parse(b.render_context.variables)
  expect(vars.custom_agent_prompt).toBe("rules")
  expect(vars.powered_by).toBe("glm-5")
  expect(vars.date).toBe("2026-12-22")
  expect(vars.current_time).toBe("20261222 00:00:00, Tuesday")
  expect(vars.input).toBe(prompt)
  // tool_choice none sends no tools; a named one only that one
  expect(toolsOf({ tools: WEATHER, tool_choice: "none" })).toEqual({ list: [], names: {} })
  expect(toolsOf({ tools: [...WEATHER, { type: "function", function: { name: "calc" } }], tool_choice: { type: "function", function: { name: "calc" } } }).names).toEqual({ client: ["calc"] })
  expect(v3Body({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { uid: "u" }, "glm-5").raw_rules).toEqual([])
  // a long system prompt (a coding agent's system prompt, a classifier's
  // rules) is past Trae's raw_rules size limit: it goes in the prompt itself
  const long = "r".repeat(150000)
  const big = v3Body({ model: "glm-5", messages: [{ role: "system", content: long }, { role: "user", content: "hi" }] }, { uid: "u" }, "glm-5")
  expect(JSON.parse(big.render_context.variables).input).toBe(`${long}\n\nUser: hi`)
  expect(big.raw_rules).toEqual([])
  expect(v3Body({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }, { uid: "u" }, "glm-5").reasoning_effort_level).toBeUndefined()
})

test("v3Parts: thought is the answer, reasoning_content the reasoning, the bookkeeping left out", async () => {
  const out = await read([
    ["task_created", { task_id: "t", agent_run_id: "r" }],
    ["model_config", { model_name: "deepseek-v4.1-flash-1214__max" }],
    ["thought", { reasoning_content: "think-1" }],
    ["thought", { thought: "Hel" }],
    ["thought", { thought: "lo" }],
    ["thought", { reasoning_content: "think-2" }],
    ["token_usage", { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }],
    ["turn_completion", { task_completion: true }],
  ])
  expect(out.filter((p) => p.text).map((p) => p.text).join("")).toBe("Hello")
  expect(out.filter((p) => p.reasoning).map((p) => p.reasoning).join("")).toBe("think-1think-2")
  expect(out.some((p) => p.usage)).toBe(true)
  expect(out.at(-1)).toEqual({ finish: "stop" })
})

// the two token_usage events of one turn of plugins#2860
const counted = (prompt, completion, reasoning, more = {}) => ["token_usage", {
  name: "", prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0, reasoning_tokens: reasoning, prompt_tokens_total: 0, completion_tokens_total: 0, cluster: "normal_context", ...more,
}]
const usageOf = async (...counts) => (await read([["thought", { thought: "ok" }], ...counts, ["turn_completion", { task_completion: true }]])).find((p) => p.usage)?.usage

test("v3Parts: a turn of several model calls counts what each of them wrote, on the first one's prompt", async () => {
  expect(await usageOf(counted(198631, 5377, 5332), counted(204168, 10901, 9713))).toEqual({
    prompt_tokens: 198631,
    completion_tokens: 16278,
    total_tokens: 214909,
    completion_tokens_details: { reasoning_tokens: 15045 },
    magpie_cache_unknown: true,
  })
  // what the cache read is said of the first prompt, so it's no more than it
  const cached = await usageOf(counted(1000, 200, 0, { cache_read_input_tokens: 900 }), counted(1210, 50, 0, { cache_read_input_tokens: 1200 }))
  expect(cached).toEqual({ prompt_tokens: 1000, completion_tokens: 250, total_tokens: 1250, cache_read_input_tokens: 900 })
})

test("v3Parts: one call's count, said once or again, is that call's", async () => {
  const one = { prompt_tokens: 5480, completion_tokens: 44056, total_tokens: 49536, completion_tokens_details: { reasoning_tokens: 42350 }, magpie_cache_unknown: true }
  expect(await usageOf(counted(5480, 44056, 42350))).toEqual(one)
  expect(await usageOf(counted(5480, 100, 90), counted(5480, 44056, 42350))).toEqual(one)
  expect(await usageOf()).toBeUndefined()
})

test("v3Parts: run_mcp's calls unwrapped, their pieces put together, in order", async () => {
  const mcp = (id, name, args) => ["tool_call", { toolcall_id: id, tool_name: "run_mcp", arguments: JSON.stringify({ server_name: "client", tool_name: name, args }) }]
  const out = await read([
    ["task_created", { task_id: "t" }],
    mcp("call_1", "weather", { city: "Par" }),
    mcp("call_1", "weather", { city: "Paris" }),
    mcp("call_2", "calc", '{"expr":"1'),
    mcp("call_2", "calc", '+1"}'),
    mcp("call_3", "client_weather", { city: "Rome" }),
    ["tool_call", { toolcall_id: "c4", tool_name: "web_search", arguments: { query: "x" } }],
    ["turn_completion", { task_completion: true }],
  ], [...WEATHER, { type: "function", function: { name: "calc" } }])
  const calls = out.filter((p) => p.call).map((p) => p.call)
  expect(calls.map((c) => [c.id, c.name, JSON.parse(c.arguments)])).toEqual([
    ["call_1", "weather", { city: "Paris" }],
    ["call_2", "calc", { expr: "1+1" }],
    ["call_3", "weather", { city: "Rome" }],
    ["c4", "web_search", { query: "x" }],
  ])
  expect(out.at(-1)).toEqual({ finish: "tool_calls" })
})

test("v3Parts: a call a model wrote as DSML text at the turn's end is read as a call", async () => {
  const payload = '继续收尾。第 2 步已过：`sync-ui` 生成的 `ui/index.html` 已含 `ui-build content="1.2.5"` 与页脚戳，clippy 零警告。现在补 CHANGELOG、准备提交信息，然后构建安装包。\n\n<｜tool invokes>\n<invoke name="todo">\n<parameter name="todos">[{"content":"构建标记单一化：sync-ui.js 从 tauri.conf.json 注入版本，去掉 ui.html 硬编码","priority":"high","status":"completed"},{"content":"sync-ui + build.rs 校验通过（stamp==1.2.5）+ clippy","priority":"high","status":"completed"},{"content":"tauri build 1.2.5 安装包并静默安装本机","priority":"high","status":"in_progress"},{"content":"清 WebView2 缓存，启动，真机截图验收：标题雅黑/编号01/Dirac音效/点降噪生效","priority":"high","status":"pending"},{"content":"提交 1.2.5、打 v1.2.5 tag、push、确认 CI 与 Release 资产","priority":"high","status":"pending"}]</parameter>\n</invoke'
  const TODO = [{ type: "function", function: { name: "todo", description: "the todo list", parameters: { type: "object", properties: { todos: { type: "array" } } } } }]
  const out = await read([
    ["output", { response: payload }],
    ["turn_completion", { task_completion: true, finish_reason: "stop" }],
  ], TODO)
  const calls = out.filter((p) => p.call).map((p) => p.call)
  expect(calls).toHaveLength(1)
  expect(calls[0].name).toBe("todo")
  const args = JSON.parse(calls[0].arguments)
  expect(args.todos).toHaveLength(5)
  expect(args.todos[2]).toMatchObject({ content: "tauri build 1.2.5 安装包并静默安装本机", status: "in_progress" })
  const text = out.filter((p) => p.text).map((p) => p.text).join("")
  expect(text).toContain("继续收尾")
  expect(text).not.toContain("<invoke")
  expect(out.at(-1)).toEqual({ finish: "tool_calls" })
})

test("v3Parts: an <invoke> block quoted in code is an example, not a call; the real one at the end still is", async () => {
  const TODO = [{ type: "function", function: { name: "todo", description: "the todo list", parameters: { type: "object", properties: { todos: { type: "array" } } } } }]
  const block = '<invoke name="todo">\n<parameter name="todos">[{"content":"x","status":"pending"}]</parameter>\n</invoke>'
  const flat = block.replace(/\n/g, " ")
  for (const example of ["Example of the format:\n\n```xml\n" + block + "\n```\n\nThat is how it looks.", "The model writes `" + flat + "` when it calls the tool."]) {
    const out = await read([["output", { response: example }], ["turn_completion", { task_completion: true, finish_reason: "stop" }]], TODO)
    expect(out.filter((p) => p.call)).toEqual([])
    expect(out.filter((p) => p.text).map((p) => p.text).join("")).toBe(example)
    expect(out.at(-1)).toEqual({ finish: "stop" })
  }
  // not quoted: the call the turn means to end with, read as one
  const out = await read([["output", { response: "working on it\n\n" + block }], ["turn_completion", { task_completion: true, finish_reason: "stop" }]], TODO)
  expect(out.filter((p) => p.call).map((p) => [p.call.name, JSON.parse(p.call.arguments)])).toEqual([["todo", { todos: [{ content: "x", status: "pending" }] }]])
  expect(out.filter((p) => p.text).map((p) => p.text).join("").trim()).toBe("working on it")
})

// Trae's own agent loop runs inside the task beside the client's turn: a
// discovery step (ToolSearch, then DeferExecuteTool to load the client's
// tools), sub-agents, and tools its cloud executes itself. The shapes are
// trae2api-hub's ToolHistoryTests and DeltaParserTests captures.
const history = (hid, role, more = {}) => ["history", { history_data: { history_id: hid, messages: JSON.stringify({ raw_messages: [{ role, ...more }] }) } }]
const mcpCall = (id, name, args, more = {}) => ["tool_call", { toolcall_id: id, tool_name: "run_mcp", require_local_execution: true, arguments: JSON.stringify({ server_name: "client", tool_name: name, args }), ...more }]

test("v3Parts: Trae's discovery and dispatch steps are not the answer: their reasoning is dropped, the progress kept", async () => {
  const WRITE = [{ type: "function", function: { name: "write", parameters: { type: "object", properties: { v: { type: "number" } } } } }]
  const out = await read([
    history("u", "user"),
    ["thought", { thought: "discovery", reasoning_content: "lookup" }],
    history("a", "assistant", { tool_calls: [{ id: "q", function_call: { name: "ToolSearch" } }] }),
    history("t", "tool", { tool_call_id: "q" }),
    ["thought", { thought: "working", reasoning_content: "dispatch" }],
    mcpCall("c", "write", { v: 1 }),
    history("b", "assistant", { tool_calls: [{ id: "c", function_call: { name: "DeferExecuteTool" } }] }),
    ["turn_completion", { task_completion: true }],
  ], WRITE)
  expect(out.filter((p) => p.text).map((p) => p.text).join("")).toBe("working")
  expect(out.filter((p) => p.reasoning)).toEqual([])
  expect(out.filter((p) => p.call).map((p) => [p.call.id, p.call.name, JSON.parse(p.call.arguments)])).toEqual([["c", "write", { v: 1 }]])
  expect(out.at(-1)).toEqual({ finish: "tool_calls" })
})

test("v3Parts: a long thought streams at once, not held for the next history step", async () => {
  const long = "a".repeat(160)
  const out = await read([history("u", "user"), ["thought", { thought: long }], ["turn_completion", { task_completion: true }]], WEATHER)
  expect(out.filter((p) => p.text).map((p) => p.text).join("")).toBe(long)
})

test("v3Parts: a sub-agent's own run, a call Trae's cloud runs, and Trae's loop tools are not the client's", async () => {
  const out = await read([
    ["thought", { thought: "mine", parent_agent_run_id: "sub-1" }],
    mcpCall("sub", "weather", { city: "x" }, { parent_agent_run_id: "sub-1" }),
    mcpCall("cloud", "weather", { city: "x" }, { require_local_execution: false }),
    ["tool_call", { toolcall_id: "own", tool_name: "Agent", arguments: "{}" }],
    ["tool_call", { toolcall_id: "own2", tool_name: "ToolSearch", arguments: "{}" }],
    ["tool_call", { toolcall_id: "other", tool_name: "run_mcp", arguments: JSON.stringify({ server_name: "other", tool_name: "weather", args: {} }) }],
    ["thought", { thought: "visible" }],
    ["turn_completion", { task_completion: true }],
  ], WEATHER)
  expect(out.filter((p) => p.text).map((p) => p.text).join("")).toBe("visible")
  expect(out.filter((p) => p.call)).toEqual([])
  expect(out.at(-1)).toEqual({ finish: "stop" })
})

test("v3Parts: a call to one of fillTaskTools' placeholders is dropped, and the turn doesn't end on a call (#3140)", async () => {
  const slot = "__trae_client_tool_slot_3"
  const said = ["thought", { thought: "hello" }]
  const end = ["turn_completion", { finish_reason: "tool_use" }]
  const call = (id, tool_name, args = {}) => ["tool_call", { toolcall_id: id, tool_name, arguments: args }]
  const ways = [call("a", slot), call("a", "client_" + slot), call("a", "run_mcp", { server_name: "client", tool_name: "client_" + slot, args: {} })]
  for (const tools of [[], WEATHER])
    for (const way of ways) {
      const out = await read([said, way, end], tools)
      expect(out.map((p) => p.text ?? "").join("")).toBe("hello")
      expect(out.filter((p) => p.call)).toEqual([])
      expect(out.at(-1)).toEqual({ finish: "stop" })
    }
  // the client's own call beside it goes on
  const both = await read([said, ways[1], call("b", "weather", { city: "Paris" }), end], WEATHER)
  expect(both.filter((p) => !p.text)).toEqual([{ call: { id: "b", name: "weather", arguments: '{"city":"Paris"}' } }, { finish: "tool_calls" }])
  // a tool the client did declare by such a name is its own
  const own = { type: "function", function: { name: slot, parameters: { type: "object", properties: {} } } }
  expect((await read([said, ways[0], end], [own])).some((p) => p.call?.name === slot)).toBe(true)
})

test("toolsOf: a declared tool keeps its name; only one colliding with Trae's dispatch names is labelled client_", async () => {
  const AGENT = { type: "function", function: { name: "Agent", description: "claude code's agent", parameters: { type: "object", properties: { prompt: { type: "string" } } } } }
  const NEW = { type: "function", function: { name: "new_context", description: "codex's", parameters: { type: "object", properties: {} } } }
  const list = toolsOf({ tools: [...WEATHER, AGENT, NEW] }).list[0].tools
  expect(list.map((t) => [t.name, t.full_label])).toEqual([["weather", "weather"], ["Agent", "client_Agent"], ["new_context", "client_new_context"]])
  // the client's Agent is reached through run_mcp by its label, or by the
  // label itself; Trae's own Agent call is not the client's
  const out = await read([
    ["tool_call", { toolcall_id: "c1", tool_name: "run_mcp", arguments: JSON.stringify({ server_name: "client", tool_name: "client_Agent", args: { prompt: "go" } }) }],
    ["tool_call", { toolcall_id: "c2", tool_name: "client_Agent", arguments: JSON.stringify({ prompt: "again" }) }],
    ["tool_call", { toolcall_id: "c3", tool_name: "Agent", arguments: JSON.stringify({ description: "x", query: "trae's own" }) }],
    ["turn_completion", { task_completion: true }],
  ], [AGENT])
  expect(out.filter((p) => p.call).map((p) => [p.call.id, p.call.name, JSON.parse(p.call.arguments)])).toEqual([
    ["c1", "Agent", { prompt: "go" }],
    ["c2", "Agent", { prompt: "again" }],
  ])
})

test("v3Parts: dispatch collisions resolve only the client's own calls (trae2api-hub's case)", async () => {
  // the client declared both Agent and a tool named client_Agent: Agent's
  // label is doubled (client_client_Agent), client_Agent keeps its name, and
  // Trae's own Agent call, another server's and a cloud-run call are dropped
  const names = ["Agent", "client_Agent"]
  const tools = names.map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } }))
  expect(toolsOf({ tools }).list[0].tools.map((t) => [t.name, t.full_label])).toEqual([["Agent", "client_client_Agent"], ["client_Agent", "client_Agent"]])
  const call = (id, name, server = "client", local = true) => ["tool_call", { toolcall_id: id, tool_name: "run_mcp", require_local_execution: local, arguments: JSON.stringify({ server_name: server, tool_name: name, args: {} }) }]
  const out = await read([
    ["tool_call", { toolcall_id: "builtin", tool_name: "Agent" }],
    call("other", "Agent", "other"),
    call("remote", "Agent", "client", false),
    call("first", "client_client_Agent"),
    call("second", "client_Agent"),
    ["turn_completion", { task_completion: true }],
  ], tools)
  expect(out.filter((p) => p.call).map((p) => [p.call.id, p.call.name])).toEqual([["first", "Agent"], ["second", "client_Agent"]])
})

test("v3Parts: the task's error, an empty turn and a stream cut before its end are errors", async () => {
  expect(await read([["error", { code: 4026, message: "context too long" }]])).toEqual([{ error: "context too long", code: 4026 }])
  const silent = await read([["obtain_context", { contexts: ["chat_memory"] }], ["turn_completion", { task_completion: false }]])
  expect(silent).toHaveLength(1)
  expect(silent[0].error).toContain("nothing said")
  const cut = await read([["thought", { thought: "partial" }]])
  expect(cut.at(-1).error).toContain("ended before its turn did")
})

// the plugin: llm_utils_chat answers 4011 on every device, the task answers
async function plugin(auth = signedIn(), magpie) {
  const hooks = await TraeCNAuthPlugin({ client: {}, ...(magpie ? { magpie } : {}) })
  const opts = await hooks.auth.loader(async () => auth)
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}
const opened = (r) => JSON.parse(unseal(r.text, r.headers.get("x-request-pin"), r.headers.get("x-requested-at")))

test("a 4011 on llm_utils_chat is asked of the agent task, which then goes first for the account", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["task_created", { task_id: "t" }], ["thought", { thought: "hi from v3" }], ["token_usage", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }], ["turn_completion", { task_completion: true }]]))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect((await res.json()).choices[0].message.content).toBe("hi from v3")
  const tasks = f.seen.filter((r) => r.path === V3_PATH)
  expect(tasks).toHaveLength(1)
  const t = tasks[0]
  expect(t.headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
  expect(t.headers.get("x-device-id")).toMatch(/^[1-9]\d{14}$/)
  expect(t.headers.get("x-machine-id")).toMatch(/^[0-9a-f]{64}$/)
  const body = opened(t)
  expect(body.model_name).toBe("glm-5")
  expect(body.user_id).toBe("u-1")
  expect(body.device_id).toBe(t.headers.get("x-device-id"))
  const chats = f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").length
  expect(chats).toBeGreaterThan(0)
  // the next chat goes to the task first, llm_utils_chat not asked
  const again = await send({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] })
  expect(again.status).toBe(200)
  expect(await again.text()).toContain("hi from v3")
  expect(f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").length).toBe(chats)
  expect(f.seen.filter((r) => r.path === V3_PATH)).toHaveLength(2)
})

test("the two channels are Plugin options (agent_v3 / agent_v5), both on, and each can be turned off", async () => {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  expect(hooks.auth.options.map((o) => [o.key, o.default])).toEqual([["agent_v3", true], ["agent_v5", true], ["cache_estimate", false]])
  expect(hooks.auth.options.map((o) => o.labels?.zh)).toEqual(["对话被拒时改走智能体通道", "先走 v5 通道", "按计费积分估算缓存命中"])
  expect(hooks.auth.options.every((o) => o.placement === undefined && o.descriptions?.zh)).toBe(true)
  // both off: llm_utils_chat's 4011 is the answer; neither v5 nor the task is asked
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  const send = await plugin(signedIn(), { option: () => false })
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(429)
  expect(f.seen.filter((r) => r.path === V3_PATH)).toHaveLength(0)
  expect(f.seen.some((r) => r.path.includes("/agent/v5/"))).toBe(false)
  f.close()
  // agent_v3 off, agent_v5 on (the fake has no v5 route, so the chat is asked): no task either
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  const send2 = await plugin(signedIn(), { option: (_p, key) => key !== "agent_v3" })
  const res2 = await send2({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res2.status).toBe(429)
  expect(f.seen.filter((r) => r.path === V3_PATH)).toHaveLength(0)
})

test("a -max model is asked of the task as its base model", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["thought", { thought: "ok" }], ["turn_completion", { task_completion: true }]]))
  const send = await plugin()
  const res = await send({ model: "glm-5-max", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(200)
  const tasks = f.seen.filter((r) => r.path === V3_PATH)
  expect(tasks).toHaveLength(1)
  expect(opened(tasks[0]).model_name).toBe("glm-5")
  expect(opened(tasks[0]).config_name).toBe("glm-5")
})

test("a model whose own name ends in -max is asked of the task under that name, not cut to a model Trae doesn't have", async () => {
  // MingZee_mz on X: Trae CN lists qwen4-max as itself (not a Max of
  // "qwen4"); cut to "qwen4" the task refused it, and the chat's 4011
  // went out as a rate limit while deepseek answered on the same account
  f = fakeTrae()
  const listed = ["qwen4-max", "qwen3.8-max", "deepseek-v4.1-flash"]
  f.route("POST /api/ide/v1/batch_get_detail_param", () => json({ function_configs: [
    { function: "solo_agent", config_info_list: listed.map((n) => ({ config_name: n, usage: "chat_completion", display_config: { display_name: n }, model_detail_list: [{ model_name: n + "__dev", max_tokens: 32000 }] })) },
  ] }))
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, (r) => {
    const name = opened(r).config_name
    if (!listed.includes(name)) return sse([["error", { code: 4001, message: "config item is empty" }]])
    return sse([["thought", { thought: "from " + name }], ["turn_completion", { task_completion: true }]])
  })
  const send = await plugin()
  for (const model of listed) {
    const res = await send({ model, messages: [{ role: "user", content: "hi" }] })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("from " + model)
  }
  expect(f.seen.filter((r) => r.path === V3_PATH).map((r) => opened(r).config_name)).toEqual(listed)
})

test("the task refused too: the 4011 goes out as before, and the task isn't asked first next time", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["error", { code: 4011, message: "task limited" }]]))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(429)
  expect((await res.json()).error.message).toContain("limited (code 4011)")
  expect(f.seen.filter((r) => r.path === V3_PATH)).toHaveLength(1)
  const firstChat = f.seen.length
  await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  // llm_utils_chat first again
  expect(f.seen[firstChat].path).toBe("/api/agent/v3/llm_utils_chat")
})

test("the task refusing the request, not the account: its own refusal goes out, no rate limit, and the task stays first", async () => {
  // llm_utils_chat answers the account 4011 whatever it is asked; the
  // task answers deepseek and refuses a model it doesn't take with 4001.
  // That 4001 is the reason, and a 429 would rest an account that works
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, (r) => opened(r).config_name === "deepseek-v4.1-flash"
    ? sse([["thought", { thought: "ok" }], ["turn_completion", { task_completion: true }]])
    : sse([["error", { code: 4001, message: "config item is empty" }]]))
  const send = await plugin()
  expect((await send({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] })).status).toBe(200)
  const chats = () => f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat").length
  const before = chats()
  const res = await send({ model: "not-a-task-model", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).not.toBe(429)
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(res.headers.get("retry-after")).toBeNull()
  const said = (await res.json()).error.message
  expect(said).toContain("config item is empty (code 4001)")
  expect(said).toContain("agent task")
  // llm_utils_chat was still asked for it (it might have answered)
  expect(chats()).toBeGreaterThan(before)
  // the account still goes to the task first
  const after = chats()
  expect((await send({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] })).status).toBe(200)
  expect(chats()).toBe(after)
})

// the task as measured: a user_input over 256 KiB gets the 4011 it has for an
// account it turns away, whatever the prompt's length elsewhere (#3142)
const measured = () => (r) => {
  const b = opened(r)
  return Buffer.byteLength(JSON.stringify(b.user_input)) > 262144
    ? json({ code: 4011, message: "access_rejected [U002]" }, 403)
    : sse([["thought", { thought: "ok" }], ["turn_completion", { task_completion: true }]])
}

test("a conversation over what the task takes as user_input is asked with the whole of it in variables.input (#3142)", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, measured())
  const send = await plugin()
  const ask = (content) => send({ model: "glm-5", messages: [{ role: "system", content: "RULES" }, { role: "user", content }] })
  const last = () => opened(f.seen.filter((r) => "POST " + r.path === TASK).at(-1))
  const sizeOf = (b) => Buffer.byteLength(JSON.stringify(b.user_input))
  const chats = () => f.seen.filter((r) => "POST " + r.path === CHAT).length

  // one that fits says it in all four places, up to the last byte
  expect((await ask("x".repeat(10))).status).toBe(200)
  const room = 262144 - (sizeOf(last()) - 20)
  const after = chats()
  expect((await ask("x".repeat(room / 2))).status).toBe(200)
  expect(sizeOf(last())).toBe(262144)
  expect(last().user_input.messages[0].text_content).toBe(JSON.parse(last().render_context.variables).input)

  // one byte more, and a long one: short there, whole where the model reads
  for (const n of [room / 2 + 1, 600_000]) {
    const said = "x".repeat(n - 12) + "SECRET_CODE!"
    expect((await ask(said)).status).toBe(200)
    const b = last()
    const vars = JSON.parse(b.render_context.variables)
    expect(vars.input).toContain("RULES")
    expect(vars.input.endsWith(said)).toBe(true)
    expect(sizeOf(b)).toBeLessThan(4096)
    for (const short of [b.user_input.messages[0].text_content, JSON.parse(b.query)[0].data.content, JSON.parse(b.user_input.query)[0].data.content, vars.raw_input]) {
      expect(short.length).toBe(1000)
      expect(short.endsWith("SECRET_CODE!")).toBe(true)
    }
  }
  // the account stayed with the task throughout
  expect(chats()).toBe(after)
})

test("a long task keeps its images, and its short text starts at a whole character", () => {
  const messages = [{ role: "user", content: [{ type: "text", text: "\u{1f600}".repeat(80_000) + "z" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }]
  const b = v3Body({ model: "glm-5", messages }, { uid: "u" }, "glm-5", { imageIds: ["img-1"] })
  expect(b.user_input.messages[1]).toEqual({ type: "image", image_id: "img-1" })
  expect(JSON.parse(b.query)[1]).toEqual({ type: "image", data: { image_id: "img-1" } })
  const short = b.user_input.messages[0].text_content
  expect(short.length).toBeLessThan(1001)
  expect(short.isWellFormed()).toBe(true)
  expect(JSON.parse(b.render_context.variables).input.length).toBeGreaterThan(160_000)
})

// the task's refusals of a prompt too long: the 4026 as measured, in the
// stream of a 200, the same as a JSON body, and the 4011 others report (#3168)
const OVER = "We're sorry, your context length has exceeded the maximum limit."
for (const [name, refusal] of [
  ["a 4026 in the stream", () => sse([["error", { code: 4026, message: OVER }]])],
  ["a 4026 as text in the stream", () => sse([["error", { code: "4026", message: OVER }]])],
  ["a 4026 as a body", () => json({ code: 4026, message: OVER }, 400)],
  ["the words with no known code", () => sse([["error", { code: 5000, message: OVER }]])],
  ["a 4011 [U001]", () => json({ code: 4011, message: "access_rejected [U001]" }, 403)],
]) {
  test(`${name} from the task is told as too long, and the task stays first (#3168)`, async () => {
    f = fakeTrae()
    f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
    let over = true
    f.route(TASK, (r) => (over ? refusal(r) : measured()(r)))
    const send = await plugin()
    const ask = (stream) => send({ model: "glm-5", stream, messages: [{ role: "user", content: "x".repeat(20_000) }] })
    // from an account not yet known to go through the task, and from one that is
    for (const known of [false, true])
      for (const stream of [false, true]) {
        over = false
        if (known) expect((await ask(false)).status).toBe(200)
        over = true
        const res = await ask(stream)
        expect(res.status).toBe(400)
        expect(res.headers.get("retry-after")).toBeNull()
        const { error } = await res.json()
        expect(error.type).toBe("invalid_request_error")
        expect(error.code).toBe("context_length_exceeded")
        expect(error.message).toContain("prompt is too long")
        expect(error.message).toContain("agent task")
      }
    const chats = () => f.seen.filter((r) => "POST " + r.path === CHAT).length
    over = false
    const after = chats()
    expect((await ask(false)).status).toBe(200)
    expect(chats()).toBe(after)
  })
}

test("llm_utils_chat's own 4026 is told as too long", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4026, message: OVER }]]))
  const send = await plugin()
  for (const stream of [false, true]) {
    const res = await send({ model: "glm-5", stream, messages: [{ role: "user", content: "hi" }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe("context_length_exceeded")
  }
})

test("a 4011 [U002] is the account's however long the prompt is: 650,000 characters are a prompt the task answers (#3168)", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, measured())
  const send = await plugin()
  const ask = () => send({ model: "glm-5", messages: [{ role: "user", content: "x".repeat(650_000) }] })
  expect((await ask()).status).toBe(200)
  f.route(TASK, () => json({ code: 4011, message: "access_rejected [U002]" }, 403))
  const res = await ask()
  expect(res.status).toBe(429)
  const { error } = await res.json()
  expect(error.type).toBe("rate_limit_error")
  expect(error.message).toContain("limited (code 4011)")
})

test("a refusal of the request that is not its length stays what it was: a 4023 is a 502", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["error", { code: 4023, message: "model config not found" }]]))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(502)
  expect((await res.json()).error.message).toContain("(code 4023)")
})

test("a 4011 to a long prompt is still the account's", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => json({ code: 4011, message: "access_rejected [U002]" }, 403))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "x".repeat(300_000) }] })
  expect(res.status).toBe(429)
  expect((await res.json()).error.message).toContain("limited (code 4011)")
})

test("a conversation over what the task takes is still answered by llm_utils_chat where that answers", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["output", { response: "ok" }], ["done", { finish_reason: "stop" }]]))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "x".repeat(200_000) }] })
  expect(res.status).toBe(200)
  expect(f.seen.some((r) => "POST " + r.path === TASK)).toBe(false)
})

test("the task's 4011 or a server error is not taken for a refusal of the request: the 4011 goes out as before", async () => {
  for (const task of [
    () => sse([["error", { code: 4011, message: "task limited" }]]),
    () => sse([["error", { code: 4008, message: "no credits" }]]),
    () => new Response("upstream down", { status: 503 }),
    () => json({ code: 1001, message: "not logged in" }, 401),
  ]) {
    f?.close()
    f = fakeTrae()
    f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
    f.route(TASK, task)
    const send = await plugin()
    const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
    expect(res.status).toBe(429)
    expect((await res.json()).error.message).toContain("limited (code 4011)")
  }
})

test("the task answering 200 with a JSON error is a refusal, not an empty answer", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => new Response(JSON.stringify({ code: 4011, message: "rate limited" }), { headers: { "content-type": "application/json" } }))
  const send = await plugin()
  const res = await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })
  expect(res.status).toBe(429)
})

// where Trae takes a turn's images before the task is asked (plugins#2836)
const PLACE = "/api/ide/v1/get_resource_upload_url"
const THERE = "/api/ide/v1/commit_resource_upload_result"
function takesImages(over = {}) {
  let n = 0
  f.route("POST " + PLACE, () => json({ session_key: "sk", store_infos: [{ auth: "key-" + ++n, store_uri: "store/" + n }], upload_hosts: [f.origin] }))
  for (const i of [1, 2, 3]) f.route("PUT /store/" + i, over.put ?? (() => json({ code: 2000 })))
  f.route("POST " + THERE, over.there ?? (() => json({ Result: { success_oids: [] } })))
}
const limitedChat = () => {
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["thought", { thought: "blue" }], ["turn_completion", { task_completion: true }]]))
}
const seeing = (url) => ({ model: "doubao-seed-1.8", messages: [{ role: "user", content: [{ type: "text", text: "what colour?" }, { type: "image_url", image_url: { url } }] }] })
const PIXEL = "data:image/png;base64,"
const at = (path) => f.seen.filter((r) => r.path === path)

test("an image in the turn is uploaded as the account, and the task asked with its id", async () => {
  f = fakeTrae()
  limitedChat()
  takesImages()
  const send = await plugin()
  const res = await send(seeing(PIXEL + "iVBORw0KGgox"))
  expect(res.status).toBe(200)
  expect((await res.json()).choices[0].message.content).toBe("blue")
  const [place] = at(PLACE)
  expect(place.json.biz_type).toBe("image")
  expect(place.json.targets[0]).toMatch(/^[0-9a-f-]{36}\.png$/)
  expect(place.headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
  expect(place.headers.get("x-request-pin")).toBeNull()
  const [put] = at("/store/1")
  expect(put.bytes.toString("base64")).toBe("iVBORw0KGgox")
  expect(put.headers.get("authorization")).toBe("key-1")
  expect(put.headers.get("content-type")).toBe("image/png")
  expect(put.headers.get("content-crc32")).toBe("521d8f4f")
  expect(put.headers.get("x-cloudide-token")).toBeNull()
  expect(at(THERE)[0].json).toEqual({ oids: ["store/1"], success_oids: ["store/1"], session_key: "sk", biz_type: "image" })
  const task = opened(at(V3_PATH)[0])
  expect(task.user_input.messages[1]).toEqual({ type: "image", image_id: "store/1" })
  expect(task.user_input.messages[0].text_content).toContain("what colour?\n[Image #1]")
  expect(JSON.parse(task.user_input.query)[1]).toEqual({ type: "image", data: { image_id: "store/1" } })
  // the same image again goes by the id it has
  expect((await send(seeing(PIXEL + "iVBORw0KGgox"))).status).toBe(200)
  expect(at(PLACE)).toHaveLength(1)
  expect(at(V3_PATH)).toHaveLength(2)
})

test("an image Trae renames goes by its new name, and one it doesn't answer for by its place", async () => {
  for (const [bytes, there, id] of [
    ["iVBORw0KGgoy", () => json({ data: { results: [{ override_resource_id: "renamed" }] } }), "renamed"],
    ["iVBORw0KGgoz", () => new Response("down", { status: 503 }), "store/1"],
  ]) {
    f?.close()
    f = fakeTrae()
    limitedChat()
    takesImages({ there })
    const send = await plugin()
    expect((await send(seeing(PIXEL + bytes))).status).toBe(200)
    expect(opened(at(V3_PATH)[0]).user_input.messages[1].image_id).toBe(id)
  }
})

test("an image that can't be uploaded leaves the 4011 as it was, and the next words still go to the task first", async () => {
  f = fakeTrae()
  limitedChat()
  takesImages({ put: () => new Response("no", { status: 403 }) })
  const send = await plugin()
  const words = { model: "doubao-seed-1.8", messages: [{ role: "user", content: "hi" }] }
  expect((await send(words)).status).toBe(200)
  const chats = at(CHAT.slice(5)).length
  for (const url of [PIXEL + "iVBORw0KGgo0", "https://example.com/a.png"]) {
    const res = await send(seeing(url))
    expect(res.status).toBe(429)
    expect((await res.json()).error.message).toContain("limited (code 4011)")
  }
  expect(at(V3_PATH)).toHaveLength(1)
  const after = at(CHAT.slice(5)).length
  expect(after).toBeGreaterThan(chats)
  expect((await send(words)).status).toBe(200)
  expect(at(CHAT.slice(5))).toHaveLength(after)
})

test("Trae Global and an enterprise seat never ask the task", async () => {
  f = fakeTrae("trae-global")
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["thought", { thought: "ok" }], ["turn_completion", { task_completion: true }]]))
  const { TraeGlobalAuthPlugin: TraeAuthPlugin } = await import("./index.mjs")
  if (TraeAuthPlugin) {
    const hooks = await TraeAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => signedIn())
    await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) }).catch(() => null)
  }
  expect(f.seen.filter((r) => r.path === V3_PATH)).toHaveLength(0)
})

test("the agent task's answer is logged like a chat's, and its reply counts every model call", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["thought", { thought: "hi" }], counted(1000, 200, 150), counted(1210, 50, 10), ["turn_completion", { task_completion: true }]]))
  const said = []
  const was = console.error
  const debug = process.env.MAGPIE_TRAE_DEBUG
  process.env.MAGPIE_TRAE_DEBUG = "1"
  console.error = (...a) => said.push(a.join(" "))
  let body
  try {
    const send = await plugin()
    body = await (await send({ model: "glm-5", messages: [{ role: "user", content: "hi" }] })).json()
  } finally {
    console.error = was
    if (debug === undefined) delete process.env.MAGPIE_TRAE_DEBUG
    else process.env.MAGPIE_TRAE_DEBUG = debug
  }
  expect(body.usage).toMatchObject({ prompt_tokens: 1000, completion_tokens: 250, total_tokens: 1250, completion_tokens_details: { reasoning_tokens: 160 } })
  const id = said.find((l) => l.includes("(agent task, glm-5) answered"))?.match(/request (\S+)/)?.[1]
  expect(id).toBeTruthy()
  const reply = said.find((l) => l.includes(`reply ${id} `))
  expect(reply).toContain('"completion_tokens":250')
  expect(reply).toContain("text_chars=2")
})

// plugins#2904: Trae CN's agent task settles its credits and cache_read_token
// under task.session_id (not conversation_id); backfill both stream and body.
for (const stream of [false, true]) {
  test(`the agent task backfills credits and cache_read_token from task.session_id (${stream ? "streamed" : "one body"})`, async () => {
    f = fakeTrae()
    f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
    let taskSession = ""
    f.route(TASK, (r) => {
      taskSession = opened(r).session_id
      return sse([["thought", { thought: "ok" }], counted(8092, 3, 0), ["turn_completion", { task_completion: true }]])
    })
    f.route("POST /api/v1/commercial/get_session_usage", (r) => {
      expect(r.headers.get("authorization")).toBe("Cloud-IDE-JWT jwt-1")
      expect(r.json.session_id).toBe(taskSession)
      return json({
        user_usage_group_by_session: {
          session_id: taskSession,
          credits_float: 0.02,
          credits_by_source: { trae: "0.02000" },
          extra_info: { cache_read_token: 8064, input_token: 8092, output_token: 3 },
        },
      })
    })
    const send = await plugin()
    const res = await send({ model: "deepseek-v4.1-flash", stream, messages: [{ role: "user", content: "hi" }] })
    expect(res.status).toBe(200)
    const raw = await res.text()
    const usage = stream
      ? raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).filter((x) => x.usage).at(-1)?.usage
      : JSON.parse(raw).usage
    expect(usage.credit).toBe(0.02)
    expect(usage.credits).toBe(0.02)
    expect(usage.prompt_tokens_details.cached_tokens).toBe(8064)
    expect(usage.magpie_cache_unknown).toBeUndefined()
  })
}

// A multi-call agent-v3 turn (plugins#2860) sums both calls in its commercial
// record so record.input exceeds turnUsage's first prompt_tokens: fresh
// single-turn billing must still wait past a half-settled read, report the
// settled credits, and take cached_tokens at the first prompt's share.
test("the agent task's multi-call turn waits for settlement and shares cached_tokens out", async () => {
  f = fakeTrae()
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route(TASK, () => sse([["thought", { thought: "ok" }], counted(1000, 200, 150), counted(1210, 50, 10), ["turn_completion", { task_completion: true }]]))
  let asks = 0
  f.route("POST /api/v1/commercial/get_session_usage", () => {
    asks++
    if (asks === 1) {
      return json({
        user_usage_group_by_session: {
          credits_float: 0,
          extra_info: { cache_read_token: 0, input_token: 2210, output_token: 250 },
        },
      })
    }
    return json({
      user_usage_group_by_session: {
        credits_by_source: { trae: "0.18000" },
        extra_info: { cache_read_token: 1800, input_token: 2210, output_token: 250 },
      },
    })
  })
  const send = await plugin()
  const body = await (await send({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] })).json()
  expect(asks).toBe(2)
  expect(body.usage.credit).toBe(0.18)
  // 1800 of the 2210 both calls sent, at the first one's 1000
  expect(body.usage.prompt_tokens_details.cached_tokens).toBe(814)
  expect(body.usage.magpie_cache_unknown).toBeUndefined()
})

test("a loop tool of Trae's written as text isn't the client's call; the tool a DeferExecuteTool names is", async () => {
  const time = { type: "function", function: { name: "get_time", description: "", parameters: { type: "object", properties: {} } } }
  const wrote = (name, args) => ["thought", { thought: `<tool_call>\n${JSON.stringify({ name, arguments: args })}\n</tool_call>\n` }]
  const end = ["turn_completion", { task_completion: true, finish_reason: "stop" }]
  const calls = (parts) => parts.filter((p) => p.call).map((p) => [p.call.name, p.call.arguments])
  const search = wrote("ToolSearch", { tool_names: ["get_time"] })
  expect(calls(await read([search, wrote("DeferExecuteTool", { toolName: "get_time", params: { zone: "UTC" } }), end, ["done", {}]], [time]))).toEqual([["get_time", '{"zone":"UTC"}']])
  const alone = await read([search, end, ["done", {}]], [time])
  expect(calls(alone)).toEqual([])
  expect(alone.some((p) => p.error)).toBe(true)
  // one the client declares is its own
  const own = { type: "function", function: { name: "ToolSearch", description: "", parameters: { type: "object", properties: { query: { type: "string" } } } } }
  expect(calls(await read([wrote("ToolSearch", { query: "time" }), end, ["done", {}]], [time, own]))).toEqual([["ToolSearch", '{"query":"time"}']])
})
