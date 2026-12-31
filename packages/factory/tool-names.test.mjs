import { afterEach, expect, test } from "bun:test"
import { FactoryAuthPlugin, _internal } from "./index.mjs"
import { calledIn, DROID_NAMES, nameless, refusedName } from "./tool-names.mjs"

const real = globalThis.fetch
afterEach(() => { globalThis.fetch = real; _internal.renamedInFull.clear() })
const A = "https://api.factory.ai/api/llm/a/v1/messages"
const R = "https://api.factory.ai/api/llm/o/v1/responses"
const C = "https://api.factory.ai/api/llm/o/v1/chat/completions"
const G = "https://api.factory.ai/api/llm/g/v1/models/gemini-helium:streamGenerateContent?alt=sse"
const schema = { type: "object", properties: { command: { type: "string" } }, required: ["command"] }
const sse = (events) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })

// SEEN_REFUSED is what real accounts saw Factory refuse as a declared tool
// name (plugins#1291, #1306, can1357/oh-my-pi#19553), kept apart from the
// plugin's own list so a name it misses shows here.
const SEEN_REFUSED = new Set([
  "Agent", "Bash", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "Write", "Shell", "StrReplace",
  "agent", "bash", "edit", "glob", "grep", "read", "run_shell", "task", "write",
  "AgentTool", "BashTool", "WriteTool", "bash_tool", "edit_tool", "read_tool", "write_tool",
  "web_search", "read_file", "execute_command",
  // plugins#2882 (poer2023), 2026-12-23
  "AskUserQuestion", "ReportFindings", "ScheduleWakeup",
  // plugins#2921 (gengyubo, lin-jona), 2026-12-24
  "tool_search", "exec_command", "write_stdin", "ReviewFindings", "WakeTimer",
])
// SEEN_REFUSED_PREFIX is what Factory refuses as a prefix (plugins#1676,
// hahhforest, 2026-11-28): advisor and advisor_tool refused, ADVISOR and
// Advisor taken, and the full-rename retry's advisor_3f9a refused again.
// On plugins#2882 ASKUSERQUESTION_3f9a and SCHEDULEWAKEUP_3f9a were refused
// too, and the capitals alone taken; on plugins#2921 the retry's
// TOOL_SEARCH_3f9a, then REPORTFINDINGS_4d48, Tool_1234, Tool_ab12,
// Tool_0eb8 and Fn_1234, with Op_1234 and Act_1234 taken.
const SEEN_REFUSED_PREFIX = ["advisor", "ASKUSERQUESTION_", "SCHEDULEWAKEUP_", "TOOL_SEARCH_", "REPORTFINDINGS_", "Tool_", "Fn_"]
const seenRefused = (n) => typeof n === "string" && (SEEN_REFUSED.has(n) || SEEN_REFUSED.has(n.replace(/^_+/, "")) ||
  SEEN_REFUSED_PREFIX.some((p) => n.replace(/^_+/, "").startsWith(p)))

// refusing stands in for Factory: a declared refused name is a 403.
function refusing(names) {
  return names.some((n) => seenRefused(n))
    ? Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 })
    : null
}

async function loaded(serve) {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), ...init })
    return serve(JSON.parse(init.body), init)
  }
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async () => { throw new Error("unexpected auth write") } } } })
  const auth = { type: "oauth", access: "test-token", expires: Date.now() + 3_600_000, activeOrganizationId: "test-org" }
  return { l: await hooks.auth.loader(async () => auth), seen }
}

test("Claude Code's Bash goes out as droid's Execute everywhere and its call comes back as Bash", async () => {
  const body = {
    model: "claude-opus-5-5", max_tokens: 64, system: [{ type: "text", text: _internal.DROID_LINE }],
    tools: [{ name: "Bash", input_schema: schema }, { name: "Read", input_schema: schema }, { type: "web_search_20250305", name: "web_search" }],
    tool_choice: { type: "tool", name: "Bash" },
    messages: [
      { role: "user", content: "list files" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }, { type: "text", text: "Use the Bash tool again." }] },
    ],
  }
  // Anthropic's server tool keeps the name Anthropic gives it; whether
  // Factory's check reads a server tool's name was not probed
  const { l, seen } = await loaded((sent) => refusing(sent.tools.filter((t) => !t.type).map((t) => t.name)) ?? Response.json({
    id: "m1", type: "message", role: "assistant", stop_reason: "tool_use",
    content: [{ type: "text", text: "Running Execute" }, { type: "tool_use", id: "t2", name: "Execute", input: { command: "pwd" } }],
  }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify(body) })
  expect(res.status).toBe(200)
  const sent = JSON.parse(seen[0].body)
  expect(sent.tools.map((t) => t.name)).toEqual(["Execute", "Read", "web_search"])
  expect(sent.tool_choice).toEqual({ type: "tool", name: "Execute" })
  expect(sent.messages[1].content[0].name).toBe("Execute")
  expect(sent.messages[2].content[1].text).toBe("Use the Bash tool again.")
  const answer = await res.json()
  expect(answer.content[1]).toEqual({ type: "tool_use", id: "t2", name: "Bash", input: { command: "pwd" } })
  // only names are restored, never text
  expect(answer.content[0].text).toBe("Running Execute")
})

test("a streamed tool call is restored across chunk boundaries, and the stream's text is untouched", async () => {
  const events = [
    { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "I'll call Create" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Create", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"command\":\"x\"}" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_stop" },
  ]
  const wire = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")
  const { l } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? new Response(new ReadableStream({
    start(c) {
      const bytes = new TextEncoder().encode(wire)
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7))
      c.close()
    },
  }), { headers: { "content-type": "text/event-stream" } }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 64, stream: true, tools: [{ name: "write", input_schema: schema }], messages: [{ role: "user", content: "hi" }] }) })
  const got = (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)))
  expect(got[4].content_block.name).toBe("write")
  expect(got[2].delta.text).toBe("I'll call Create")
  expect(got.length).toBe(events.length)
})

test("a refused name with a wrapped schema is renamed and unwrapped together", async () => {
  const union = { anyOf: [schema, { type: "object", properties: { script: { type: "string" } }, required: ["script"] }] }
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? sse([
    { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "Task", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"arguments\":{\"command\":\"go\"}}" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" },
  ]))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 64, stream: true, tools: [{ name: "Agent", input_schema: union }], messages: [{ role: "user", content: "hi" }] }) })
  expect(JSON.parse(seen[0].body).tools[0].name).toBe("Task")
  const got = (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)))
  expect(got.find((e) => e.type === "content_block_start").content_block.name).toBe("Agent")
  const json = got.filter((e) => e.delta?.type === "input_json_delta").map((e) => e.delta.partial_json).join("")
  expect(JSON.parse(json)).toEqual({ command: "go" })
})

test("OpenAI Responses: OpenCode's bash and its earlier call go out as Execute, the streamed call comes back as bash", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? sse([
    { type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc1", call_id: "c1", name: "Execute", arguments: "" } },
    { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id: "fc1", call_id: "c1", name: "Execute", arguments: "{}" } },
  ]))
  const body = {
    model: "gpt-6-luna", stream: true, instructions: "x",
    tools: [{ type: "function", name: "bash", parameters: schema }, { type: "function", name: "glob", parameters: schema }],
    input: [{ type: "function_call", call_id: "c0", name: "bash", arguments: "{}" }, { type: "function_call_output", call_id: "c0", output: "ok" }],
  }
  const res = await l.fetch(R, { method: "POST", body: JSON.stringify(body) })
  const sent = JSON.parse(seen[0].body)
  expect(sent.tools.map((t) => t.name)).toEqual(["Execute", "Glob"])
  expect(sent.input[0].name).toBe("Execute")
  const got = (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)))
  expect(got.map((e) => e.item.name)).toEqual(["bash", "bash"])
})

test("chat completions: a refused function name and its history are renamed and the reply restored", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.function.name)) ?? Response.json({
    object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: "c2", type: "function", function: { name: "Edit", arguments: "{}" } }] } }],
  }))
  const body = {
    model: "glm-5.3", tools: [{ type: "function", function: { name: "edit", parameters: schema } }], tool_choice: { type: "function", function: { name: "edit" } },
    messages: [{ role: "user", content: "hi" }, { role: "assistant", tool_calls: [{ id: "c1", type: "function", function: { name: "edit", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: "ok" }],
  }
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify(body) })
  const sent = JSON.parse(seen[0].body)
  expect(sent.tools[0].function.name).toBe("Edit")
  expect(sent.tool_choice.function.name).toBe("Edit")
  expect(sent.messages.find((m) => m.tool_calls).tool_calls[0].function.name).toBe("Edit")
  expect((await res.json()).choices[0].message.tool_calls[0].function.name).toBe("edit")
})

test("an alias never takes a name the request already declares: the droid name taken, the tool goes out nameless", async () => {
  const alias = nameless("Bash")
  expect(alias).toMatch(/^Op_[0-9a-f]{4}$/)
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({
    type: "message", content: [{ type: "tool_use", id: "a", name: alias, input: {} }, { type: "tool_use", id: "b", name: "Execute", input: {} }],
  }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8, tools: [{ name: "Bash", input_schema: schema }, { name: "Execute", input_schema: schema }], messages: [{ role: "user", content: "hi" }] }) })
  expect(JSON.parse(seen[0].body).tools.map((t) => t.name)).toEqual([alias, "Execute"])
  expect((await res.json()).content.map((b) => b.name)).toEqual(["Bash", "Execute"])
})

test("a refused tool droid has no name for goes out nameless, the same in every request of the process", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({ type: "message", content: [] }))
  const body = JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8, tools: [{ name: "TaskCreate", input_schema: schema }, { name: "bash", input_schema: schema }, { name: "run_shell", input_schema: schema }], messages: [{ role: "user", content: "hi" }] })
  for (let i = 0; i < 2; i++) expect((await l.fetch(A, { method: "POST", body })).status).toBe(200)
  const names = seen.map((s) => JSON.parse(s.body).tools.map((t) => t.name))
  // two refused tools with one droid name: the first takes it
  expect(names[0]).toEqual([nameless("TaskCreate"), "Execute", nameless("run_shell")])
  expect(names[1]).toEqual(names[0])
  expect(names[0].some((n) => seenRefused(n))).toBe(false)
})

test("a request without a refused name, and a refused reply, go on as they are", async () => {
  const body = JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8, system: [{ type: "text", text: _internal.DROID_LINE }], tools: [{ name: "Read", input_schema: schema }], messages: [{ role: "user", content: "hi" }] })
  const { l, seen } = await loaded(() => Response.json({ type: "error", error: { type: "overloaded_error", message: "busy" } }, { status: 529 }))
  const res = await l.fetch(A, { method: "POST", body })
  expect(seen[0].body).toBe(body)
  expect(res.status).toBe(529)
})

test("a call's own arguments are never renamed, even when one equals an alias", async () => {
  const { l } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({
    type: "message", content: [{ type: "tool_use", id: "a", name: "Execute", input: { name: "Execute", nested: { name: "Execute" } } }],
  }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8, tools: [{ name: "Bash", input_schema: schema }], messages: [{ role: "user", content: "hi" }] }) })
  expect((await res.json()).content[0]).toEqual({ type: "tool_use", id: "a", name: "Bash", input: { name: "Execute", nested: { name: "Execute" } } })
})

test("Responses: allowed_tools and custom tool calls follow the alias", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({ object: "response", output: [] }))
  await l.fetch(R, { method: "POST", body: JSON.stringify({
    model: "gpt-6-luna", instructions: "x",
    tools: [{ type: "function", name: "bash", parameters: schema }, { type: "custom", name: "write" }],
    tool_choice: { type: "allowed_tools", mode: "auto", tools: [{ type: "function", name: "bash" }, { type: "custom", name: "write" }] },
    input: [{ type: "custom_tool_call", call_id: "c0", name: "write", input: "x" }, { type: "custom_tool_call_output", call_id: "c0", output: "ok" }],
  }) })
  const sent = JSON.parse(seen[0].body)
  expect(sent.tools.map((t) => t.name)).toEqual(["Execute", "Create"])
  expect(sent.tool_choice.tools.map((t) => t.name)).toEqual(["Execute", "Create"])
  expect(sent.input[0].name).toBe("Create")
})

test("a stream event whose JSON spans several data lines is restored, CRLF kept", async () => {
  const event = { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "Execute", input: {} } }
  const lines = JSON.stringify(event, null, 1).split("\n").map((l) => "data: " + l).join("\r\n")
  const wire = "event: content_block_start\r\n" + lines + "\r\n\r\nevent: message_stop\r\ndata: {\"type\":\"message_stop\"}\r\n\r\n"
  const { l } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? new Response(wire, { headers: { "content-type": "text/event-stream" } }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8, stream: true, tools: [{ name: "Bash", input_schema: schema }], messages: [{ role: "user", content: "hi" }] }) })
  const text = await res.text()
  const frames = text.split("\r\n\r\n").filter(Boolean)
  expect(frames.length).toBe(2)
  expect(frames[0].split("\r\n")[0]).toBe("event: content_block_start")
  expect(JSON.parse(frames[0].split("\r\n")[1].slice(6)).content_block.name).toBe("Bash")
  expect(frames[1]).toBe("event: message_stop\r\ndata: {\"type\":\"message_stop\"}")
})

// @a1pha1nthefog (X, 2026-11-19): dsh (DeepSeek Harness) on Factory's Opus
// 5.5 got content_policy_rejected on its first turn, the user message "1",
// and again on 0.1.50: dsh declares web_search too, which two real accounts
// saw refused the same day (can1357/oh-my-pi#19553).
// The fixture is dsh 0.2.1-rc.2's own request (dsh headless, captured as it
// left dsh): its prompt is 2.5 KB, and it declares bash, edit, glob, grep,
// read and write, names Factory refuses. Through magpie it reaches Factory as
// chat completions or, for a Claude model, as Messages.
const dsh = JSON.parse(await Bun.file(new URL("./testdata/dsh-0.2.1-chat.json", import.meta.url)).text())
const dshNames = dsh.tools.map((t) => t.function.name)

test("dsh's own first request declares names Factory refuses", () => {
  expect(dshNames.filter((n) => seenRefused(n)).sort()).toEqual(["bash", "edit", "glob", "grep", "read", "web_search", "write"])
  // and the plugin's list holds every one of them
  expect(dshNames.filter((n) => seenRefused(n)).every(refusedName)).toBe(true)
})

test("dsh's request on chat completions goes out with no refused name, its prompt as dsh wrote it, and a streamed call comes back as bash", async () => {
  const chunk = (delta, extra = {}) => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, ...extra }] })
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.function.name)) ?? new Response(
    [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Execute", arguments: "" } }] }),
     chunk({ tool_calls: [{ index: 0, function: { arguments: "{\"command\":\"ls\"}" } }] }),
     chunk({}, { finish_reason: "tool_calls" })].map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } }))
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ ...dsh, model: "glm-5.3" }) })
  expect(res.status).toBe(200)
  // taken on the first try, not after a refusal
  expect(seen.length).toBe(1)
  const sent = JSON.parse(seen[0].body)
  const names = sent.tools.map((t) => t.function.name)
  expect(names.some((n) => seenRefused(n))).toBe(false)
  expect(names.filter((n, i) => n !== dshNames[i])).toEqual(["Execute", "Edit", "Glob", "Grep", "Read", "WebSearch", "Create"])
  // only the names change: descriptions (their "harness" read runtime), schemas and dsh's own text stay
  expect(sent.tools.map((t) => t.function.parameters)).toEqual(dsh.tools.map((t) => t.function.parameters))
  expect(sent.tools.map((t) => t.function.description)).toEqual(dsh.tools.map((t) => _internal.harnessText(t.function.description)))
  expect(sent.messages.slice(-2)).toEqual(dsh.messages.slice(-2))
  const text = await res.text()
  const calls = text.split("\n").filter((x) => x.startsWith("data: {")).map((x) => JSON.parse(x.slice(6)))
  expect(calls[0].choices[0].delta.tool_calls[0].function.name).toBe("bash")
  expect(text).toEndWith("data: [DONE]\n\n")
})

test("dsh's request translated to Messages for a Claude model goes out with no refused name", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({
    id: "m1", type: "message", role: "assistant", stop_reason: "tool_use",
    content: [{ type: "tool_use", id: "t1", name: "Create", input: { path: "a.txt", content: "x" } }],
  }))
  const body = {
    model: "claude-opus-5-5", max_tokens: 64,
    system: dsh.messages[0].content,
    tools: dsh.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })),
    messages: dsh.messages.slice(1).map((m) => ({ role: m.role, content: m.content })),
  }
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify(body) })
  expect(res.status).toBe(200)
  expect(JSON.parse(seen[0].body).tools.map((t) => t.name).some((n) => seenRefused(n))).toBe(false)
  expect((await res.json()).content[0].name).toBe("write")
})

test("the names two real accounts saw refused on 11-19 go out as droid's, and any of them behind leading underscores is refused too", async () => {
  expect(["web_search", "read_file", "execute_command", "_read", "__bash", "_web_search"].every(refusedName)).toBe(true)
  expect(["omp_read", "readfile", "run_bash", "shell_command", "Read", "WebSearch", "web_fetch"].some(refusedName)).toBe(false)
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.function.name)) ?? Response.json({
    id: "c1", object: "chat.completion", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null,
      tool_calls: [{ id: "x", type: "function", function: { name: "WebSearch", arguments: "{}" } }] } }],
  }))
  const tools = ["web_search", "read_file", "execute_command", "_grep"].map((name) => ({ type: "function", function: { name, parameters: schema } }))
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "glm-5.3", tools, messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(1)
  expect(JSON.parse(seen[0].body).tools.map((t) => t.function.name)).toEqual(["WebSearch", "Read", "Execute", "Grep"])
  expect((await res.json()).choices[0].message.tool_calls[0].function.name).toBe("web_search")
})

// Factory's list grows without notice: a fake that refuses a name the
// plugin doesn't list stands in for the next one it adds.
const refusingAlso = (extra) => (names) => names.some((n) => seenRefused(n) || extra.includes(n))
  ? Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 })
  : null

test("a request refused for a name not listed yet goes once more with every tool renamed, and that tool set goes renamed from then on", async () => {
  const refuse = refusingAlso(["web_fetch"])
  const { l, seen } = await loaded((sent) => refuse(sent.tools.map((t) => t.function.name)) ?? Response.json({
    id: "c1", object: "chat.completion", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null,
      tool_calls: [{ id: "x", type: "function", function: { name: JSON.parse(seen.at(-1).body).tools[1].function.name, arguments: "{}" } }] } }],
  }))
  const body = JSON.stringify({ ...dsh, model: "glm-5.3", stream: false })
  const res = await l.fetch(C, { method: "POST", body })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(2)
  const first = JSON.parse(seen[0].body).tools.map((t) => t.function.name)
  const second = JSON.parse(seen[1].body).tools.map((t) => t.function.name)
  expect(first).toContain("web_fetch")
  expect(second).not.toContain("web_fetch")
  expect(second).toContain(nameless("web_fetch", true))
  // droid's names stay as they are; dsh's others are renamed too
  expect(second).toContain("Execute")
  expect(second.filter((n) => dshNames.includes(n))).toEqual([])
  // only names change, and a nameless tool's description says its own
  expect(JSON.parse(seen[1].body).tools.map((t) => t.function.description)).toEqual(dsh.tools.map((t, i) => {
    const description = _internal.harnessText(t.function.description)
    return second[i].startsWith("Act_") ? calledIn(t.function.name, description) : description
  }))
  expect((await res.json()).choices[0].message.tool_calls[0].function.name).toBe("create_goal")
  // the next turn of the same tool set is renamed in full at once
  const again = await l.fetch(C, { method: "POST", body })
  expect(again.status).toBe(200)
  expect(seen.length).toBe(3)
  expect(JSON.parse(seen[2].body).tools.map((t) => t.function.name)).toEqual(second)
})

test("refused again with every tool renamed, it is the request's content, and that refusal is the answer after two tries", async () => {
  const { l, seen } = await loaded(() => Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 }))
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ ...dsh, model: "glm-5.3", stream: false }) })
  expect(res.status).toBe(400)
  expect((await res.json()).error.code).toBe("content_policy_rejected")
  expect(seen.length).toBe(2)
  expect(_internal.renamedInFull.size).toBe(0)
})

// plugins#1446: these five built-in Cowork declarations were each refused
// by name on an Anthropic Messages request.
const COWORK_MCP_NAMES = [
  "mcp__cowork__present_files",
  "mcp__cowork__screenshot_artifact",
  "mcp__cowork__screenshot_file_preview",
  "mcp__workspace__bash",
  "mcp__workspace__web_fetch",
]

test("Cowork's five built-in MCP tool names go through full retry, and their call is restored", async () => {
  const refused = new Set(COWORK_MCP_NAMES)
  const { l, seen } = await loaded((sent) => {
    if (sent.tools.some((t) => refused.has(t.name))) {
      return Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 })
    }
    const called = JSON.parse(seen.at(-1).body).tools[0].name
    return Response.json({
      id: "m1", type: "message", role: "assistant", stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "t1", name: called, input: {} }],
    })
  })
  const body = JSON.stringify({
    model: "claude-opus-5-5", max_tokens: 128,
    tools: COWORK_MCP_NAMES.map((name) => ({ name, input_schema: { type: "object", properties: {} } })),
    messages: [{ role: "user", content: "请只回复 OK" }],
  })
  const res = await l.fetch(A, { method: "POST", body })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(2)
  const first = JSON.parse(seen[0].body).tools.map((t) => t.name)
  const second = JSON.parse(seen[1].body).tools.map((t) => t.name)
  expect(first).toEqual(COWORK_MCP_NAMES)
  expect(second).not.toEqual(first)
  expect(second).toEqual(COWORK_MCP_NAMES.map((n) => nameless(n, true)))
  expect(second.some((name, i) => name.startsWith(COWORK_MCP_NAMES[i]))).toBe(false)
  expect((await res.json()).content[0].name).toBe(COWORK_MCP_NAMES[0])
})

test("a refused request that declares no tools is not sent again", async () => {
  const { l, seen } = await loaded(() => Response.json({ code: "content_policy_rejected", detail: "blocked" }, { status: 403 }))
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(400)
  expect(seen.length).toBe(1)
})

// plugins#1676 (hahhforest): Factory refused a tool declared as advisor, on
// the Anthropic Messages route with claude-opus-5-5, and refused the
// full-rename retry's advisor_3f9a again, since it matches advisor as a
// prefix; ADVISOR and Advisor were taken.
const advisorTool = { name: "advisor", description: "", input_schema: { type: "object", properties: {} } }

test("advisor goes out nameless on the first try, and its call comes back as advisor, whole and streamed", async () => {
  const alias = nameless("advisor")
  for (const stream of [false, true]) {
    const { l, seen } = await loaded((sent) => {
      const names = sent.tools.map((t) => t.name)
      if (refusing(names)) return refusing(names)
      const block = { type: "tool_use", id: "t1", name: names[0], input: {} }
      return stream
        ? sse([
          { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [] } },
          { type: "content_block_start", index: 0, content_block: block },
          { type: "content_block_stop", index: 0 },
          { type: "message_stop" },
        ])
        : Response.json({ id: "m1", type: "message", role: "assistant", stop_reason: "tool_use", content: [block] })
    })
    const res = await l.fetch(A, { method: "POST", body: JSON.stringify({
      model: "claude-opus-5-5", max_tokens: 64, stream, tools: [advisorTool],
      messages: [{ role: "user", content: "ask" }, { role: "assistant", content: [{ type: "tool_use", id: "t0", name: "advisor", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "ok" }] }],
    }) })
    expect(res.status).toBe(200)
    expect(seen.length).toBe(1)
    const sent = JSON.parse(seen[0].body)
    expect(sent.tools.map((t) => t.name)).toEqual([alias])
    expect(sent.messages[1].content[0].name).toBe(alias)
    const name = stream
      ? (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6))).find((e) => e.type === "content_block_start").content_block.name
      : (await res.json()).content[0].name
    expect(name).toBe("advisor")
  }
})

// refusingPrefix stands in for Factory refusing a name the plugin doesn't
// list yet, matched as a prefix, as it matches advisor.
const refusingPrefix = (prefix) => (names) => names.some((n) => seenRefused(n) || n.startsWith(prefix))
  ? Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 })
  : null

test("a name Factory refuses as a prefix, not listed yet, is taken on the full-rename retry, since no alias begins with it", async () => {
  const refuse = refusingPrefix("consult")
  const { l, seen } = await loaded((sent) => refuse(sent.tools.map((t) => t.name)) ?? sse([
    { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: sent.tools[1].name, input: {} } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" },
  ]))
  const tools = ["consult", "consult_docs", "Read"].map((name) => ({ name, input_schema: schema }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 64, stream: true, tools, messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(2)
  expect(JSON.parse(seen[1].body).tools.map((t) => t.name)).toEqual([nameless("consult", true), nameless("consult_docs", true), "Read"])
  const got = (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)))
  expect(got.find((e) => e.type === "content_block_start").content_block.name).toBe("consult_docs")
})

test("tools that differ from advisor only by case, or are named as its alias, each keep a name of their own and come back as themselves", async () => {
  const declared = ["advisor", "Advisor", "ADVISOR", nameless("advisor"), "web_fetch"]
  // web_fetch, refused by this fake only, sends the request renamed in full
  for (const every of [false, true]) {
    _internal.renamedInFull.clear()
    const refuse = refusingAlso(every ? ["web_fetch"] : [])
    for (const stream of [false, true]) {
      const { l, seen } = await loaded((sent) => {
        const names = sent.tools.map((t) => t.name)
        if (refuse(names)) return refuse(names)
        const blocks = names.map((name, i) => ({ type: "tool_use", id: "t" + i, name, input: {} }))
        return stream
          ? sse([
            { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [] } },
            ...blocks.flatMap((b, i) => [{ type: "content_block_start", index: i, content_block: b }, { type: "content_block_stop", index: i }]),
            { type: "message_stop" },
          ])
          : Response.json({ id: "m1", type: "message", role: "assistant", stop_reason: "tool_use", content: blocks })
      })
      const res = await l.fetch(A, { method: "POST", body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 64, stream, tools: declared.map((name) => ({ name, input_schema: schema })), messages: [{ role: "user", content: "hi" }] }) })
      expect(res.status).toBe(200)
      const sent = JSON.parse(seen.at(-1).body).tools.map((t) => t.name)
      expect(new Set(sent).size).toBe(declared.length)
      expect(sent.some((n) => seenRefused(n))).toBe(false)
      expect(sent[0]).not.toStartWith("advisor")
      if (every) expect(sent.filter((n) => declared.includes(n))).toEqual([])
      else expect(sent.slice(1, 4)).toEqual(declared.slice(1, 4))
      const names = stream
        ? (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6))).filter((e) => e.type === "content_block_start").map((e) => e.content_block.name)
        : (await res.json()).content.map((b) => b.name)
      expect(names).toEqual(declared)
    }
  }
})

test("no name the plugin sends in a tool's place is one Factory refuses, on the first try or the second", () => {
  for (const alias of DROID_NAMES.values()) expect([alias, refusedName(alias), seenRefused(alias)]).toEqual([alias, false, false])
  for (const name of [...SEEN_REFUSED, "mcp__workspace__bash", "Op_1234", "Act_1234", "Tool_", "Fn_Tool_", ""]) {
    const [first, second] = [nameless(name), nameless(name, true)]
    expect(first).toMatch(/^Op_[0-9a-f]{4}$/)
    expect(second).toMatch(/^Act_[0-9a-f]{4}$/)
    for (const alias of [first, second]) expect([alias, refusedName(alias), seenRefused(alias)]).toEqual([alias, false, false])
    expect([nameless(name), nameless(name, true)]).toEqual([first, second])
  }
})

test("the plugin's list holds every name and beginning seen refused, and none seen taken", () => {
  expect([...SEEN_REFUSED].filter((n) => !refusedName(n))).toEqual([])
  expect(["advisor_3f9a", "Tool_1234", "Tool_ab12", "Fn_1234", "_Tool_1234"].filter((n) => !refusedName(n))).toEqual([])
  expect(["Execute", "apply_patch", "search_available_tools", "AskUser", "Op_1234", "Act_1234", "Action_1234", "ADVISOR", "Toolbox", "exec_command_output"].filter(refusedName)).toEqual([])
})

// poer2023's Claude Code 2.1.357 (plugins#2882): thirteen tools, three of
// them refused since 2026-12-23, the full rename refused with them.
const CLAUDE_CODE_357 = ["Agent", "AskUserQuestion", "Bash", "Edit", "Glob", "Grep", "Read", "ReportFindings", "ScheduleWakeup", "Skill", "ToolSearch", "WebFetch", "Write"]
for (const stream of [false, true]) {
  test(`Claude Code's AskUserQuestion, ReportFindings and ScheduleWakeup go out on the first try, and their calls come back as declared (${stream ? "streamed" : "whole"})`, async () => {
    const three = ["AskUserQuestion", "ReportFindings", "ScheduleWakeup"]
    const { l, seen } = await loaded((sent) => {
      const names = sent.tools.map((t) => t.name)
      const refused = refusing(names)
      if (refused) return refused
      const calls = three.map((n, i) => ({ type: "tool_use", id: "c" + i, name: names[CLAUDE_CODE_357.indexOf(n)], input: {} }))
      if (!stream) return Response.json({ id: "m", type: "message", role: "assistant", content: calls, stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } })
      return sse(calls.map((content_block, index) => ({ type: "content_block_start", index, content_block })))
    })
    const res = await l.fetch(A, { method: "POST", body: JSON.stringify({
      model: "claude-opus-5-6", max_tokens: 64, stream, system: [{ type: "text", text: _internal.DROID_LINE }],
      tools: CLAUDE_CODE_357.map((name) => ({ name, input_schema: schema })),
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "AskUserQuestion", input: { command: "x" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "yes" }] },
      ],
    }) })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(seen.length).toBe(1)
    const sent = JSON.parse(seen[0].body)
    const names = sent.tools.map((t) => t.name)
    expect(three.map((n) => names[CLAUDE_CODE_357.indexOf(n)])).toEqual(["AskUser", nameless("ReportFindings"), nameless("ScheduleWakeup")])
    expect(sent.tools[CLAUDE_CODE_357.indexOf("ReportFindings")].description).toBe(calledIn("ReportFindings"))
    expect(new Set(names).size).toBe(CLAUDE_CODE_357.length)
    expect(sent.messages[1].content.find((b) => b.type === "tool_use").name).toBe("AskUser")
    for (const n of three) expect(text).toContain(`"name":"${n}"`)
    expect(text).not.toMatch(/AskUser"|Op_/)
  })
}

test("tools declared as AskUser and WakeTimer beside AskUserQuestion and ScheduleWakeup: each has a name of its own that Factory takes", async () => {
  const tools = ["AskUser", "WakeTimer", "AskUserQuestion", "ScheduleWakeup", "_AskUserQuestion"]
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.name)) ?? Response.json({
    id: "m", type: "message", role: "assistant", stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 },
    content: sent.tools.map((t, i) => ({ type: "tool_use", id: "c" + i, name: t.name, input: {} })),
  }))
  const res = await l.fetch(A, { method: "POST", body: JSON.stringify({
    model: "claude-opus-5-6", max_tokens: 64, system: [{ type: "text", text: _internal.DROID_LINE }],
    tools: tools.map((name) => ({ name, input_schema: schema })), messages: [{ role: "user", content: "hi" }],
  }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(1)
  const names = JSON.parse(seen[0].body).tools.map((t) => t.name)
  expect(names[0]).toBe("AskUser")
  for (const n of names.slice(1)) expect(n).toMatch(/^Op_[0-9a-f]{4}_*$/)
  expect(new Set(names).size).toBe(tools.length)
  expect((await res.json()).content.map((c) => c.name)).toEqual(tools)
})

// plugins#2921 (gengyubo, Codex Desktop on deepseek-v4.1-flash-1017 and
// -1214, factory 0.1.74): Factory refused tool_search alone, and the other
// thirteen tools together, as written and with the retry's names in
// capitals. On 0.1.75, later the same day, exec_command was refused alone,
// and the set with write_stdin in it.
const CODEX_TOOLS = ["exec_command", "write_stdin", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
  "update_plan", "clock__sleep", "apply_patch", "view_image", "list_agent_models", "collaboration__spawn_agent", "mcp__cua_repl__js", "web_search"]
const functions = (names) => names.map((name) => ({ type: "function", function: { name, description: name + " does its job.", parameters: schema } }))
const calling = (sent) => Response.json({ id: "c1", object: "chat.completion", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null,
  tool_calls: sent.tools.map((t, i) => ({ id: "x" + i, type: "function", function: { name: t.function.name, arguments: "{}" } })) } }] })

test("Codex's tool_search goes as search_available_tools, its earlier calls with it, and comes back as tool_search", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.function.name)) ?? calling(sent))
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, tools: functions(["exec_command", "tool_search"]), messages: [
    { role: "user", content: "hi" },
    { role: "assistant", content: null, tool_calls: [{ id: "t0", type: "function", function: { name: "tool_search", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t0", content: "ok" },
  ] }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(1)
  const sent = JSON.parse(seen[0].body)
  expect(sent.tools.map((t) => t.function.name)).toEqual(["Execute", "search_available_tools"])
  expect(sent.messages.find((m) => m.tool_calls).tool_calls[0].function.name).toBe("search_available_tools")
  expect((await res.json()).choices[0].message.tool_calls.map((c) => c.function.name)).toEqual(["exec_command", "tool_search"])
})

test("tool_search beside a tool already named search_available_tools goes nameless, saying its own name", async () => {
  const { l, seen } = await loaded((sent) => refusing(sent.tools.map((t) => t.function.name)) ?? calling(sent))
  const names = ["search_available_tools", "tool_search"]
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", stream: false, tools: functions(names), messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(1)
  const [first, second] = JSON.parse(seen[0].body).tools.map((t) => t.function)
  expect(first).toMatchObject({ name: "search_available_tools", description: "search_available_tools does its job." })
  expect(second).toMatchObject({ name: nameless("tool_search"), description: "This is the tool `tool_search`. tool_search does its job." })
  expect((await res.json()).choices[0].message.tool_calls.map((c) => c.function.name)).toEqual(names)
})

test("one name refused as written and another only in capitals: the retry has neither, and each tool says its own name", async () => {
  // update_plan is refused as written, view_image only in capitals: what
  // would refuse the set in both tries while each passes one
  const refuse = (names) => names.some((n) => seenRefused(n) || n === "update_plan" || n.startsWith("VIEW_IMAGE"))
    ? Response.json({ code: "content_policy_rejected", detail: "This request was blocked by Factory's usage policy check." }, { status: 403 }) : null
  const { l, seen } = await loaded((sent) => refuse(sent.tools.map((t) => t.function.name)) ?? calling(sent))
  const tools = functions(CODEX_TOOLS)
  delete tools[1].function.description
  const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", stream: false, tools, messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(seen.length).toBe(2)
  const sent = JSON.parse(seen[1].body).tools.map((t) => t.function)
  // the two droid has a tool for keep its name on both tries
  expect([sent[0].name, sent.at(-1).name]).toEqual(["Execute", "WebSearch"])
  expect(sent.at(-1).description).toBe("web_search does its job.")
  for (const [i, t] of sent.entries()) {
    if (i === 0 || i === sent.length - 1) continue
    expect(t.name).toMatch(/^Act_[0-9a-f]{4}_*$/)
    expect(t.description).toBe("This is the tool `" + CODEX_TOOLS[i] + "`." + (i > 1 ? " " + CODEX_TOOLS[i] + " does its job." : ""))
  }
  expect(new Set(sent.map((t) => t.name)).size).toBe(CODEX_TOOLS.length)
  expect((await res.json()).choices[0].message.tool_calls.map((c) => c.function.name)).toEqual(CODEX_TOOLS)
})

// Each name reported on 0.1.75 (plugins#2921, #2882; hhchirou on X), alone,
// on the routes its agent uses: taken on the first try, and the call, whole
// and streamed, comes back as the agent declared it.
for (const [name, alias] of [["exec_command", "Execute"], ["write_stdin"], ["ReportFindings"], ["ScheduleWakeup"], ["ReviewFindings"], ["WakeTimer"], ["Tool_1234"], ["Fn_1234"]]) {
  test(`${name} alone goes out under a name Factory takes, with its earlier call and tool_choice, and comes back as ${name}`, async () => {
    const out = alias ?? nameless(name)
    for (const stream of [false, true]) {
      const messages = await loaded((sent) => {
        const block = { type: "tool_use", id: "t2", name: sent.tools[0].name, input: { command: name } }
        return refusing(sent.tools.map((t) => t.name)) ?? (stream
          ? sse([{ type: "content_block_start", index: 0, content_block: block }, { type: "message_stop" }])
          : Response.json({ id: "m", type: "message", role: "assistant", stop_reason: "tool_use", content: [block] }))
      })
      let res = await messages.l.fetch(A, { method: "POST", body: JSON.stringify({
        model: "claude-opus-5-6", max_tokens: 64, stream, tools: [{ name, input_schema: schema }], tool_choice: { type: "tool", name },
        messages: [{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input: { command: "x" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }],
      }) })
      expect([res.status, messages.seen.length]).toEqual([200, 1])
      let sent = JSON.parse(messages.seen[0].body)
      expect([sent.tools[0].name, sent.tool_choice.name, sent.messages[1].content[0].name]).toEqual([out, out, out])
      expect([sent.messages[1].content[0].id, sent.messages[2].content[0].tool_use_id]).toEqual(["t1", "t1"])
      let got = await res.text()
      expect(got).toContain(`"name":"${name}"`)
      expect(got).not.toContain(`"name":"${out}"`)

      const responses = await loaded((sent) => {
        const item = { type: "function_call", id: "fc1", call_id: "c1", name: sent.tools[0].name, arguments: "{}" }
        return refusing(sent.tools.map((t) => t.name)) ?? (stream
          ? sse([{ type: "response.output_item.added", output_index: 0, item }, { type: "response.completed", response: { object: "response", output: [item] } }])
          : Response.json({ object: "response", output: [item] }))
      })
      res = await responses.l.fetch(R, { method: "POST", body: JSON.stringify({
        model: "gpt-6-luna", stream, instructions: "x", tools: [{ type: "function", name, parameters: schema }], tool_choice: { type: "function", name },
        input: [{ type: "function_call", call_id: "c0", name, arguments: "{}" }, { type: "function_call_output", call_id: "c0", output: "ok" }],
      }) })
      expect([res.status, responses.seen.length]).toEqual([200, 1])
      sent = JSON.parse(responses.seen[0].body)
      expect([sent.tools[0].name, sent.tool_choice.name, sent.input.find((i) => i.type === "function_call").name]).toEqual([out, out, out])
      got = await res.text()
      expect(got).toContain(`"name":"${name}"`)
      expect(got).not.toContain(`"name":"${out}"`)

      const gemini = await loaded((sent) => {
        const names = sent.tools[0].functionDeclarations.map((d) => d.name)
        const reply = { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: names[0], args: {} } }] } }] }
        return refusing(names) ?? (stream
          ? new Response("data: " + JSON.stringify(reply) + "\n\n", { headers: { "content-type": "text/event-stream" } })
          : Response.json(reply))
      })
      res = await gemini.l.fetch(G, { method: "POST", body: JSON.stringify({
        tools: [{ functionDeclarations: [{ name, parameters: schema }] }], toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [name] } },
        contents: [{ role: "user", parts: [{ text: "hi" }] }, { role: "model", parts: [{ functionCall: { name, args: {} } }] },
          { role: "user", parts: [{ functionResponse: { name, response: { output: "ok" } } }] }],
      }) })
      expect([res.status, gemini.seen.length]).toEqual([200, 1])
      sent = JSON.parse(gemini.seen[0].body)
      expect([sent.tools[0].functionDeclarations[0].name, sent.toolConfig.functionCallingConfig.allowedFunctionNames[0],
        sent.contents[1].parts[0].functionCall.name, sent.contents[2].parts[0].functionResponse.name]).toEqual([out, out, out, out])
      got = await res.text()
      expect(got).toContain(`"name":"${name}"`)
      expect(got).not.toContain(`"name":"${out}"`)
    }
  })
}

test("the second try has no name from the first but droid's own, and none Factory is known to refuse, for every agent's tools", async () => {
  const claude = CLAUDE_CODE_357.concat("TaskCreate", "TaskUpdate", "NotebookEdit")
  const omp = ["read", "bash", "edit", "eval", "glob", "grep", "find", "task", "wait", "web_search", "write"]
  const gemini = ["run_shell_command", "read_file", "write_file", "replace", "glob", "grep_search", "ask_user"]
  const droid = ["Read", "Edit", "Glob", "Grep", "Task", "WebSearch", "Execute", "Create"]
  for (const names of [claude, CODEX_TOOLS.concat("tool_search"), dshNames, omp, gemini, ["Op_1234", "Act_1234", "tool_search"]]) {
    // Factory refuses the first try whatever its names are
    let tries = 0
    const { l, seen } = await loaded((sent) => ++tries === 1
      ? Response.json({ code: "content_policy_rejected", detail: "blocked" }, { status: 403 })
      : refusing(sent.tools.map((t) => t.function.name)) ?? calling(sent))
    const res = await l.fetch(C, { method: "POST", body: JSON.stringify({ model: "glm-5.3", stream: false, tools: functions(names), messages: [{ role: "user", content: "hi" }] }) })
    expect(res.status).toBe(200)
    const [first, second] = seen.map((s) => JSON.parse(s.body).tools.map((t) => t.function.name))
    expect(first.filter((n) => seenRefused(n))).toEqual([])
    expect(second.filter((n) => seenRefused(n))).toEqual([])
    expect(second.filter((n) => first.includes(n) && !droid.includes(n))).toEqual([])
    expect(new Set(second).size).toBe(names.length)
    expect((await res.json()).choices[0].message.tool_calls.map((c) => c.function.name)).toEqual(names)
  }
})

test("Codex's namespaces on Responses: a refused name inside one is renamed too, its call comes back as declared, and the second try renames the rest", async () => {
  const inner = (sent) => sent.tools.flatMap((t) => t.type === "namespace" ? t.tools : [t])
  const fn = (name) => ({ type: "function", name, description: name + " does its job.", parameters: schema })
  const tools = [fn("exec_command"), { type: "custom", name: "apply_patch" }, { type: "namespace", name: "mcp__fs", description: "files", tools: [fn("read_file"), fn("list_directory")] }]
  for (const also of [[], ["list_directory"]]) {
    _internal.renamedInFull.clear()
    const refuse = refusingAlso(also)
    const { l, seen } = await loaded((sent) => refuse(inner(sent).map((t) => t.name)) ?? sse(inner(sent).map((t, i) =>
      ({ type: "response.output_item.done", output_index: i, item: { type: "function_call", call_id: "c" + i, namespace: i > 1 ? "mcp__fs" : undefined, name: t.name, arguments: "{}" } }))))
    const res = await l.fetch(R, { method: "POST", body: JSON.stringify({ model: "gpt-6-luna", stream: true, instructions: "x", tools,
      input: [{ type: "function_call", call_id: "c0", namespace: "mcp__fs", name: "read_file", arguments: "{}" }, { type: "function_call_output", call_id: "c0", output: "ok" }] }) })
    expect(res.status).toBe(200)
    const sent = JSON.parse(seen.at(-1).body)
    expect(seen.length).toBe(also.length + 1)
    expect(inner(sent).map((t) => t.name)).toEqual(also.length
      ? ["Execute", nameless("apply_patch", true), "Read", nameless("list_directory", true)]
      : ["Execute", "apply_patch", "Read", "list_directory"])
    expect(sent.tools[2]).toMatchObject({ type: "namespace", name: "mcp__fs", description: "files" })
    expect(sent.input.find((i) => i.type === "function_call")).toMatchObject({ namespace: "mcp__fs", name: "Read" })
    const got = (await res.text()).split("\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)).item)
    expect(got.map((c) => c.name)).toEqual(["exec_command", "apply_patch", "read_file", "list_directory"])
    expect(got[2].namespace).toBe("mcp__fs")
  }
})
