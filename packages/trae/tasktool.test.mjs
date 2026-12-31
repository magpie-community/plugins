// Trae's own Task on Trae CN's agent task: its server gives the model
// Trae's built-in tools beside the request's, and deepseek-v4.1-flash kept
// calling Task where DeepSeek Harness has subagent, each call answered
// `Error: unknown tool "Task"` (riciruci40885 on X, Trae CN). The shapes:
// Task's arguments are the ones Trae's solo agent prompt teaches (as others
// published it), dsh's tools are read off @deepseek-ai/dsh 0.3.0-rc.4. No
// real account answered any of this.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, signedIn, sse } from "./fake.mjs"
import { unseal, v3Body, v3Parts, V3_PATH } from "./agentv3.mjs"

let f
afterEach(() => f?.close())

const S = { type: "string" }
const N = { type: "number" }
const B = { type: "boolean" }
const tool = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } } })
const said = (description) => ({ type: "string", description })

// dsh's two: spawn's child knows its prompt alone, fork's the conversation
const SUBAGENT = tool("subagent", "Delegate a self-contained task to a subagent (a separate agent that works in its own context) to offload focused, independent work — research, a scoped implementation, an analysis — so it does not consume this conversation's context. The subagent returns its result, not its intermediate steps. This tool starts an independently managed subagent and immediately returns its name.", {
  description: said("A short (3-5 word) description of the delegated task, for display."),
  name: said("Optional short name for the subagent, unique among the subagents you create."),
  prompt: said("The complete, self-contained task for the subagent. It does not share this conversation's context, so include everything it needs."),
}, ["description", "prompt"])
const FORK = tool("subagent_fork", "Delegate a task to a subagent that inherits this conversation: a child agent seeded with all completed turns so far (it does not see the current in-flight turn). Use this when the subtask builds on this conversation's context.", {
  description: said("A short (3-5 word) description of the delegated task, for display."),
  name: said("Optional short name for the subagent, unique among the subagents you create."),
  prompt: said("The task for the subagent. It already sees this conversation's completed turns, so build on them freely and state only what is new."),
}, ["description", "prompt"])
const DSH = [
  tool("bash", "Run a bash command.", { description: S, command: S, timeoutMs: N, workdir: S, run_in_background: B }, ["command"]),
  tool("job_output", "Read a job's output.", { job_id: S }, ["job_id"]),
  tool("job_list", "List jobs."),
  tool("job_kill", "Stop a job.", { job_id: S }, ["job_id"]),
  tool("read", "Read a UTF-8 text file and return line-numbered content.", { file_path: S, offset: N, limit: N }, ["file_path"]),
  tool("write", "Create or fully replace a UTF-8 text file.", { file_path: S, content: S }, ["file_path", "content"]),
  tool("edit", "Edit an existing UTF-8 text file by replacing literal text.", { file_path: S, old_string: S, new_string: S, replace_all: B }, ["file_path", "old_string", "new_string"]),
  tool("glob", "Find files, not directories, whose paths match a glob pattern.", { pattern: S, path: S }, ["pattern"]),
  tool("grep", "Search file contents with a ripgrep regular expression.", { pattern: S, path: S, include: S }, ["pattern"]),
  tool("skill", "Load a skill.", { name: S }, ["name"]),
  tool("team_task_create", "Create one unowned pending task on the shared Team task board.", { subject: S, description: S, blocked_by: { type: "array", items: S }, write_scopes: { type: "array", items: S } }, ["subject", "description"]),
  tool("team_task_list", "List shared tasks.", { status: S }),
  tool("team_task_get", "Read one shared task.", { task_id: S }, ["task_id"]),
  tool("team_task_update", "Update one shared task.", { task_id: S }, ["task_id"]),
  tool("send_message", "Send a message to an agent.", { agent: S, message: S }, ["agent", "message"]),
  tool("list_agents", "List your entire subagent tree."),
  tool("wait_agent", "Wait for input at your next step.", { timeout_ms: { type: "integer" } }),
  SUBAGENT,
  FORK,
  tool("workflow", "Run a workflow script.", { script: S, meta: { type: "object" } }, ["script", "meta"]),
  tool("todo_write", "Replace the task list.", { todos: { type: "array", items: { type: "object", properties: { content: S, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["content", "status"] } } }, ["todos"]),
  tool("get_goal", "Read the goal."),
  tool("create_goal", "Set the goal.", { objective: S }, ["objective"]),
  tool("update_goal", "Update the goal.", { status: S }, ["status"]),
  tool("web_fetch", "Fetch the content of a specific HTTP(S) URL and return it decoded to text.", { url: S }, ["url"]),
  tool("web_search", "Search the web for current information.", { queries: { type: "array", items: S } }, ["queries"]),
]
const without = (...names) => DSH.filter((t) => !names.includes(t.function.name))
const only = (...names) => DSH.filter((t) => names.includes(t.function.name))

// Trae's Task as its prompt teaches it
const TASK_ARGS = { description: "Find the callers", query: "List every caller of openai() in packages/trae.", subagent_type: "search", response_language: "zh-CN" }
const AS_SUBAGENT = { description: "Find the callers", prompt: "List every caller of openai() in packages/trae." }

const end = ["turn_completion", { task_completion: true }]
const native = (name, args, id = "c1") => ["tool_call", { toolcall_id: id, tool_name: name, arguments: JSON.stringify(args) }]
const helpers = { tokensOf: _internal.tokensOf, callId: () => "call_new", TextTools: _internal.TextTools }
async function called(tools, name, args, more) {
  const out = []
  const events = async function* () {
    for (const [event, data] of [native(name, args), end]) yield { event, data }
  }
  for await (const p of v3Parts(events(), tools, { ...helpers, ...more })) out.push(p)
  const calls = out.filter((p) => p.call).map((p) => [p.call.name, JSON.parse(p.call.arguments)])
  expect(calls).toHaveLength(1)
  return calls[0]
}

test("Trae's Task is dsh's subagent, the work in its prompt, never the fork", async () => {
  for (const name of ["Task", "task"]) expect(await called(DSH, name, TASK_ARGS)).toEqual(["subagent", AS_SUBAGENT])
  // the fork first in the list, and the call through run_mcp
  expect(await called([FORK, ...without("subagent_fork")], "Task", TASK_ARGS)).toEqual(["subagent", AS_SUBAGENT])
  expect(await called(DSH, "run_mcp", { server_name: "client", tool_name: "task", args: TASK_ARGS })).toEqual(["subagent", AS_SUBAGENT])
  // the work already called prompt, as dsh's own is
  expect(await called(DSH, "task", { description: "Find the callers", prompt: AS_SUBAGENT.prompt })).toEqual(["subagent", AS_SUBAGENT])
  // a schema sent as text
  const text = DSH.map((t) => ({ ...t, function: { ...t.function, parameters: JSON.stringify(t.function.parameters) } }))
  expect(await called(text, "Task", TASK_ARGS)).toEqual(["subagent", AS_SUBAGENT])
})

test("Trae's Task is left as called when nothing declared is plainly it", async () => {
  const left = async (tools, args = TASK_ARGS, more) => expect(await called(tools, "Task", args, more)).toEqual(["Task", args])
  // no tool for it, or the fork alone, whatever the fork is named
  await left(without("subagent", "subagent_fork"))
  await left(without("subagent"))
  await left([...without("subagent", "subagent_fork"), { type: "function", function: { ...FORK.function, name: "subagent" } }])
  // one that may carry the conversation along by an argument
  await left([tool("spawn_agent", "Spawns an agent.", { prompt: S, description: S, fork_turns: S }, ["prompt"])])
  // two that start a fresh agent, an MCP server's among them
  const agent = (name) => tool(name, "Starts an agent.", { description: S, prompt: S }, ["prompt"])
  await left([...DSH, agent("spawn_agent")])
  await left([...DSH, agent("mcp__other__agent")])
  // an MCP server's alone isn't the agent's own
  await left([agent("mcp__other__agent")])
  // no work said, two said, or one that isn't words
  await left(DSH, { description: "x", subagent_type: "search" })
  await left(DSH, { ...TASK_ARGS, prompt: "something else" })
  await left(DSH, { ...TASK_ARGS, query: ["a"] })
  // a value the tool needs that the call hasn't
  await left(DSH, { query: "do it" })
  // an argument with no place in the tool: an earlier agent resumed
  await left(DSH, { ...TASK_ARGS, task_id: "t-1" })
  // the tools the request holds back
  await left(DSH, TASK_ARGS, { offered: [] })
})

test("an agent type goes on only when the declared tool takes it", async () => {
  const typed = (name, field, p, required) => [tool(name, "Launch a new agent to handle complex, multi-step tasks.", { description: S, prompt: S, [field]: p }, required ? ["description", "prompt", field] : ["description", "prompt"])]
  const one = { type: "string", enum: ["explore", "review"] }
  const has = { type: "string", enum: ["search", "review"] }
  expect(await called(typed("Agent", "subagent_type", one), "Task", TASK_ARGS)).toEqual(["Agent", AS_SUBAGENT])
  expect(await called(typed("Agent", "subagent_type", has), "Task", TASK_ARGS)).toEqual(["Agent", { ...AS_SUBAGENT, subagent_type: "search" }])
  expect(await called(typed("subagent", "agent_preset", has), "Task", TASK_ARGS)).toEqual(["subagent", { ...AS_SUBAGENT, agent_preset: "search" }])
  // needed, and Trae's isn't one of them, or can't be known to be (OpenCode's)
  expect(await called(typed("Agent", "subagent_type", one, true), "Task", TASK_ARGS)).toEqual(["Task", TASK_ARGS])
  expect(await called(typed("subagent", "agent", S, true), "Task", TASK_ARGS)).toEqual(["Task", TASK_ARGS])
  // a language it has a place for
  expect(await called(typed("agent", "response_language", S), "Task", TASK_ARGS)).toEqual(["agent", { ...AS_SUBAGENT, response_language: "zh-CN" }])
})

// Claude Code's Agent, by its sdk-tools.d.ts: it answers to Task as well, so
// a call in its own words has to reach it unchanged
const CLAUDE = tool("Agent", 'Launch a new agent to handle complex, multi-step tasks.\n\n"fork" forks yourself; any other type — or omitting it — starts a fresh agent.', { description: S, prompt: S, subagent_type: S, model: { type: "string", enum: ["sonnet", "opus"] }, run_in_background: B }, ["description", "prompt"])

test("Claude Code's Agent keeps the agent type of its own, and drops Trae's", async () => {
  const own = { ...AS_SUBAGENT, subagent_type: "Explore", run_in_background: false }
  expect(await called([CLAUDE], "Task", own)).toEqual(["Agent", own])
  expect(await called([CLAUDE], "Task", TASK_ARGS)).toEqual(["Agent", AS_SUBAGENT])
  // a tool that forks when no type is given isn't a fresh agent
  const forks = { ...CLAUDE, function: { ...CLAUDE.function, description: "Launch a new agent.\nPick a subagent_type, or omit it to fork yourself." } }
  expect(await called([forks], "Task", TASK_ARGS)).toEqual(["Task", TASK_ARGS])
})

test("an agent with a Task of its own gets the calls it always got", async () => {
  // Claude Code's before Agent, OpenCode's, and omp's, which has no prompt
  const claude = tool("Task", "Launch a new agent.", { description: S, prompt: S, subagent_type: S }, ["description", "prompt", "subagent_type"])
  const opencode = tool("task", "Launch a new agent.", { description: S, prompt: S, subagent_type: S, task_id: S, command: S }, ["description", "prompt", "subagent_type"])
  const omp = tool("task", "Launch a subagent.", { name: S, agent: S, task: S, solutionSpace: S }, ["task", "solutionSpace"])
  const own = { ...AS_SUBAGENT, subagent_type: "general" }
  for (const [t, args] of [[claude, own], [claude, TASK_ARGS], [opencode, own], [opencode, { ...own, task_id: "ses_1" }], [opencode, TASK_ARGS], [omp, { task: "x", solutionSpace: "y" }], [omp, TASK_ARGS]]) {
    const name = t.function.name
    expect(await called([t, SUBAGENT], name, args)).toEqual([name, args])
    expect(await called([t], "run_mcp", { server_name: "client", tool_name: name, args })).toEqual([name, args])
  }
  // under the other case, only a call that is its own as it stands
  expect(await called([opencode], "Task", { ...own, task_id: "ses_1" })).toEqual(["task", { ...own, task_id: "ses_1" }])
  expect(await called([opencode], "Task", TASK_ARGS)).toEqual(["Task", TASK_ARGS])
  expect(await called([omp], "Task", TASK_ARGS)).toEqual(["Task", TASK_ARGS])
})

test("Trae's other tools are dsh's only under the same name with the same arguments", async () => {
  const same = [
    ["Read", "read", { file_path: "/a", offset: 1, limit: 20 }],
    ["Write", "write", { file_path: "/a", content: "x" }],
    ["Glob", "glob", { pattern: "*.ts" }],
    ["Grep", "grep", { pattern: "x", path: "/a" }],
    ["WebFetch", "web_fetch", { url: "https://example.com" }],
    ["Skill", "skill", { name: "pdf" }],
  ]
  for (const [name, to, args] of same) expect(await called(DSH, name, args)).toEqual([to, args])
  const other = [
    // an argument dsh's hasn't, or one it needs under another name
    ["Grep", { pattern: "x", output_mode: "content", "-n": true }],
    ["TodoWrite", { todos: [{ id: "1", content: "a", status: "pending" }], merge: true }],
    ["WebSearch", { query: "x" }],
    ["web_search", { query: "x" }],
    ["Read", { offset: 1 }],
    ["Read", { file_path: 7 }],
    // another tool's work: no edit, command or deletion is made of these
    ["SearchReplace", { file_path: "/a", old_str: "a", new_str: "b" }],
    ["RunCommand", { command: "rm -rf x", blocking: true, requires_approval: false }],
    ["DeleteFile", { file_paths: ["/a"] }],
    ["LS", { path: "/a" }],
  ]
  for (const [name, args] of other) expect(await called(DSH, name, args)).toEqual([name, args])
  // two names alike are neither
  const two = [...only("read"), tool("Re_ad", "", { file_path: S }, ["file_path"])]
  expect(await called(two, "READ", { file_path: "/a" })).toEqual(["READ", { file_path: "/a" }])
})

const account = { uid: "u-1", deviceId: "123456789012345", token: "jwt" }
const prompts = (req) => {
  const b = v3Body({ model: "m", ...req }, account, "m", { conv: "c" })
  const v = JSON.parse(b.render_context.variables)
  const all = [JSON.parse(b.query)[0].data.content, JSON.parse(b.user_input.query)[0].data.content, b.user_input.messages[0].text_content, v.input, v.raw_input]
  expect(new Set(all).size).toBe(1)
  return all[0]
}
test("the prompt is the system's words and the conversation: tools go as the MCP list, not a note", () => {
  const messages = [{ role: "system", content: "rules" }, { role: "user", content: "hi" }]
  // 0.2.89-0.2.93 ended the prompt with an "Available tools" note; a model
  // could read it as conversation text and repeat it, and its run_mcp
  // instruction contradicted the client's own prompt (plugins#2956, 0.2.94)
  for (const req of [{ messages, tools: DSH }, { messages, tools: DSH, tool_choice: { type: "function", function: { name: "read" } } }]) {
    const p = prompts(req)
    expect(p).toBe("rules\n\nUser: hi")
    expect(p).not.toMatch(/Available tools|run_mcp/)
  }
  // the tools are still declared as the client's MCP server
  const b = v3Body({ model: "m", messages, tools: DSH }, account, "m")
  expect(b.mcp_tool_name).toEqual({ client: DSH.map((t) => t.function.name) })
  expect(b.mcp_tool_list[0].server_name).toBe("client")
  expect(b.mcp_tool_list[0].tools.map((t) => t.name)).toEqual(DSH.map((t) => t.function.name))
  // the system prompt leads the prompt, not raw_rules: Trae drops raw_rules
  // past its size limit, and a coding agent's system prompt is past it
  expect(b.raw_rules).toEqual([])
  expect(prompts({ messages })).toBe("rules\n\nUser: hi")
  expect(prompts({ messages, tools: [] })).toBe("rules\n\nUser: hi")
  expect(prompts({ messages, tools: DSH, tool_choice: "none" })).toBe("rules\n\nUser: hi")
})

test("the system's words lead every turn's prompt, once and as they are", () => {
  // each turn is a task of its own, so they go again; lines of theirs that
  // look like turns stay in their place, before the first real one
  const system = "rules\n\nUser: an example\nAssistant: its answer"
  const turn = [{ role: "system", content: system }, { role: "user", content: "a" }]
  const first = prompts({ messages: turn, tools: DSH })
  expect(first).toBe(system + "\n\nUser: a")
  const after = prompts({ messages: [...turn, { role: "assistant", content: "b" }, { role: "user", content: "c" }], tools: DSH })
  expect(after).toBe(first + "\n\nAssistant: b\n\nUser: c")
  // two system messages, one of them later on, lead it together
  expect(prompts({ messages: [...turn, { role: "developer", content: "more" }, { role: "user", content: "c" }] })).toBe(system + "\n\nmore\n\nUser: a\n\nUser: c")
  // nothing but a system message is no task
  expect(v3Body({ model: "m", messages: turn.slice(0, 1) }, account, "m")).toBeNull()
})

test("a conversation with failed Task calls keeps them as they were, the next turn building on it", () => {
  // the reporter's, from before: Task called, refused, called again
  const refused = 'Error: unknown tool "Task"'
  const failed = (id) => [
    { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "Task", arguments: JSON.stringify(TASK_ARGS) } }] },
    { role: "tool", tool_call_id: id, content: refused },
  ]
  const before = [{ role: "user", content: "use a subagent" }, ...failed("c1"), ...failed("c2")]
  const first = prompts({ messages: before, tools: DSH })
  for (const id of ["c1", "c2"]) expect(first).toContain(`[Assistant called tool Task (call_id=${id}) with arguments: ${JSON.stringify(TASK_ARGS)}]\n\nTool result (call_id=${id}, name=Task):\n${refused}`)
  // the next turn: the call made as subagent is shown as subagent, and
  // everything that was sent before is what the next prompt starts with
  const after = prompts({ messages: [...before, { role: "assistant", content: null, tool_calls: [{ id: "c3", type: "function", function: { name: "subagent", arguments: JSON.stringify(AS_SUBAGENT) } }] }, { role: "tool", tool_call_id: "c3", content: "started subagent agent-1" }], tools: DSH })
  expect(after).toContain("[Assistant called tool subagent (call_id=c3)")
  expect(after.startsWith(first)).toBe(true)
  expect(after).not.toMatch(/Available tools|run_mcp/)
})

// the plugin on Trae CN with llm_utils_chat answering 4011, the way the
// agent task is come to
async function plugin(...events) {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["error", { code: 4011, message: "limited" }]]))
  f.route("POST " + V3_PATH, () => sse([...events, end]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "use a subagent" }], ...body }) })
}
const streamed = (text) => {
  const calls = []
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: {")) continue
    for (const c of JSON.parse(line.slice(6)).choices?.[0]?.delta?.tool_calls ?? []) {
      const at = (calls[c.index ?? 0] ??= { name: "", arguments: "" })
      at.name += c.function?.name ?? ""
      at.arguments += c.function?.arguments ?? ""
    }
  }
  return calls.map((c) => [c.name, JSON.parse(c.arguments)])
}

test("through the plugin, streamed and whole: dsh gets a subagent call, and the task is told dsh's tools", async () => {
  const send = await plugin(["thought", { thought: "I'll delegate." }], native("Task", TASK_ARGS), native("Read", { file_path: "/a" }, "c2"))
  const want = [["subagent", AS_SUBAGENT], ["read", { file_path: "/a" }]]
  const whole = await send({ tools: DSH })
  expect(whole.status).toBe(200)
  const choice = (await whole.json()).choices[0]
  expect(choice.finish_reason).toBe("tool_calls")
  expect(choice.message.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual(want)
  const stream = await send({ tools: DSH, stream: true })
  expect(stream.status).toBe(200)
  expect(streamed(await stream.text())).toEqual(want)
  const asked = f.seen.filter((r) => r.path === V3_PATH).map((r) => JSON.parse(unseal(r.text, r.headers.get("x-request-pin"), r.headers.get("x-requested-at"))))
  expect(asked).toHaveLength(2)
  for (const b of asked) {
    expect(JSON.parse(b.render_context.variables).input).toBe("User: use a subagent")
    expect(b.mcp_tool_name).toEqual({ client: DSH.map((t) => t.function.name) })
  }
})

test("through the plugin: a request with no subagent tool, or one that holds it back, gets the call as made", async () => {
  const send = await plugin(native("Task", TASK_ARGS))
  const got = async (body) => (await (await send(body)).json()).choices[0].message.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])
  expect(await got({ tools: without("subagent", "subagent_fork") })).toEqual([["Task", TASK_ARGS]])
  expect(await got({ tools: DSH, tool_choice: { type: "function", function: { name: "read" } } })).toEqual([["Task", TASK_ARGS]])
})
