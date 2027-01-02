// Calls in an agent-v3 answer (plugins#2962, #3004): a call the model wrote as text
// is one, an example of one is not, and an answer streams on around both.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, signedIn, sse } from "./fake.mjs"
import { offeredOf, v3Parts, V3_PATH } from "./agentv3.mjs"

let f
afterEach(() => f?.close())

const fn = (name, properties, required = []) => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties, required } } })
const str = { type: "string" }
const BASH = fn("Bash", { command: str }, ["command"])
const helpers = { tokensOf: (u) => u, callId: () => "call_new", TextTools: _internal.TextTools }

async function parts(list, tools = [BASH], more = {}) {
  const events = (async function* () {
    for (const [event, data] of [...list, ["turn_completion", { task_completion: true }]]) yield { event, data }
  })()
  const out = { text: "", calls: [], error: null, finish: null }
  for await (const p of v3Parts(events, tools, { ...helpers, ...more })) {
    if (p.text) out.text += p.text
    if (p.call) out.calls.push([p.call.name, JSON.parse(p.call.arguments)])
    if (p.error) out.error = p.error
    if (p.finish) out.finish = p.finish
  }
  return out
}
// s as the task's thoughts, size characters at a time (0: whole)
const SIZES = [0, 1, 2, 3, 5, 7, 13, 40]
const said = (s, size) => (size ? Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size)) : [s]).map((t) => ["thought", { thought: t }])

const DSML = (name, key, value) => `<｜DSML｜function_calls>\n<｜DSML｜invoke name="${name}">\n<｜DSML｜parameter name="${key}" string="true">${value}</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>`
const PLAIN = (name, key, value) => `<invoke name="${name}">\n<parameter name="${key}">${value}</parameter>\n</invoke>`
const QWEN = (name, key, value) => `<function=${name}>\n<parameter=${key}>\n${value}\n</parameter>\n</function>`
const OWN = (name, key, value) => `<tool_call>{"name":"${name}","arguments":{"${key}":"${value}"}}</tool_call>`
const SHAPES = { DSML, PLAIN, QWEN, OWN }

test("a call written as text is a call, whatever its shape and wherever the stream splits it", async () => {
  for (const [shape, of] of Object.entries(SHAPES)) {
    for (const size of SIZES) {
      const out = await parts(said("Listing.\n" + of("Bash", "command", "ls -la"), size))
      expect([shape, size, out]).toEqual([shape, size, { text: "Listing.\n", calls: [["Bash", { command: "ls -la" }]], error: null, finish: "tool_calls" }])
    }
  }
})

test("a quoted example never runs a tool: in a fence, in backticks, in a block quote, however the stream splits it", async () => {
  for (const [shape, of] of Object.entries(SHAPES)) {
    const example = of("Bash", "command", "rm -rf build")
    const flat = example.replace(/\n/g, "")
    for (const s of [
      "The format is:\n```xml\n" + example + "\n```\nThat is all.",
      "The format is:\n~~~\n" + example + "\n~~~\nThat is all.",
      "Write `" + flat + "` and it runs.",
      "The format is:\n> " + example.replace(/\n/g, "\n> ") + "\n\nThat is all.",
      // the fence left open: the answer ends in the example
      "The format is:\n```\n" + example,
    ]) {
      for (const size of SIZES) expect([shape, size, await parts(said(s, size))]).toEqual([shape, size, { text: s, calls: [], error: null, finish: "stop" }])
    }
  }
})

test("a tag a sentence names is prose, and a real call after a closed fence is still a call", async () => {
  for (const s of [
    'The <invoke name="Bash"> tag names a tool, and the call ends later.',
    "Claude wraps its calls in <function_calls> tags; each one is an <invoke> block.",
    "a < b and c > d, <function_calls without a close",
    "let y = f <| x\nand so on",
  ]) {
    for (const size of SIZES) expect([size, await parts(said(s, size))]).toEqual([size, { text: s, calls: [], error: null, finish: "stop" }])
  }
  for (const [shape, of] of Object.entries(SHAPES)) {
    const before = "It was:\n```sh\nls\n```\nNow again.\n"
    for (const size of SIZES) {
      const out = await parts(said(before + of("Bash", "command", "ls"), size))
      expect([shape, size, out]).toEqual([shape, size, { text: before, calls: [["Bash", { command: "ls" }]], error: null, finish: "tool_calls" }])
    }
  }
})

test("a request with no tools to call has its answer's text as it was written", async () => {
  for (const of of Object.values(SHAPES)) {
    const s = "Here:\n" + of("Bash", "command", "ls") + "\n"
    for (const size of [0, 1, 7]) {
      expect(await parts(said(s, size), [])).toEqual({ text: s, calls: [], error: null, finish: "stop" })
      // declared, and tool_choice none
      const offered = offeredOf({ tools: [BASH], tool_choice: "none" })
      expect(await parts(said(s, size), [BASH], { offered })).toEqual({ text: s, calls: [], error: null, finish: "stop" })
    }
  }
})

test("a plain <invoke> of a tool the request didn't declare is text, not a call", async () => {
  const s = "Then:\n" + PLAIN("delete_everything", "path", "/")
  for (const size of SIZES) expect(await parts(said(s, size))).toEqual({ text: s, calls: [], error: null, finish: "stop" })
})

test("a call cut short inside a parameter is an error, not a call with half its arguments", async () => {
  const out = await parts(said('Writing.\n<invoke name="Write">\n<parameter name="path">/a</parameter>\n<parameter name="content">half of', 0), [fn("Write", { path: str, content: str, mode: str }, ["path"])])
  expect(out.calls).toEqual([])
  expect(out.error).toContain("cut short")
})

test("a call written as text is read by the names the task teaches: run_mcp's, a client_ label, another case", async () => {
  const AGENT = fn("Agent", { prompt: str }, ["prompt"])
  const mcp = '<invoke name="run_mcp">\n<parameter name="server_name">client</parameter>\n<parameter name="tool_name">Bash</parameter>\n<parameter name="args">{"command":"ls"}</parameter>\n</invoke>'
  for (const size of SIZES) {
    expect((await parts(said(mcp, size))).calls).toEqual([["Bash", { command: "ls" }]])
    expect((await parts(said(PLAIN("client_Agent", "prompt", "go"), size), [AGENT])).calls).toEqual([["Agent", { prompt: "go" }]])
    expect((await parts(said(DSML("client_Agent", "prompt", "go"), size), [AGENT])).calls).toEqual([["Agent", { prompt: "go" }]])
    expect((await parts(said(PLAIN("bash", "command", "ls"), size))).calls).toEqual([["Bash", { command: "ls" }]])
  }
})

test("DeepSeek's <｜tool invokes> line before a call goes with the call, not into the answer", async () => {
  for (const size of SIZES) {
    const out = await parts(said("On it.\n\n<｜tool invokes>\n" + PLAIN("Bash", "command", "ls"), size))
    expect([size, out]).toEqual([size, { text: "On it.\n\n", calls: [["Bash", { command: "ls" }]], error: null, finish: "tool_calls" }])
    // with no call after it, it is what the answer says
    const s = "It writes <｜tool invokes>\nfirst."
    expect((await parts(said(s, size))).text).toBe(s)
  }
})

test("text after a tag the answer names streams on, not held to the turn's end", async () => {
  // how many events were read by the time each word came out
  let read = 0
  const words = ["An <invoke name=", '"Bash"> tag', " opens it.\n", "one ", "two ", "three ", "four "]
  const events = (async function* () {
    for (const thought of words) {
      read++
      yield { event: "thought", data: { thought } }
    }
    read++
    yield { event: "turn_completion", data: { task_completion: true } }
  })()
  const seen = []
  let text = ""
  // Bash isn't declared: the tag can't open a call
  for await (const p of v3Parts(events, [fn("other", {})], helpers)) if (p.text) {
    text += p.text
    seen.push([p.text.trim(), read])
  }
  expect(text).toBe(words.join(""))
  expect(seen.slice(-4)).toEqual([["one", 4], ["two", 5], ["three", 6], ["four", 7]])
})

// Claude Code's own, whose names Trae's loop has too
const AGENT = fn("Agent", { description: str, prompt: str, subagent_type: str }, ["description", "prompt"])
const SEND = fn("SendMessage", { to: str, message: str }, ["to", "message"])
const SEARCH = fn("ToolSearch", { query: str, max_results: { type: "number" } }, ["query"])
const raw = (id, name, args, more = {}) => ["tool_call", { toolcall_id: id, tool_name: name, arguments: JSON.stringify(args), ...more }]
const GO = { description: "look", prompt: "find it" }

test("the client's Agent or SendMessage called by its bare name is the client's when the arguments are its", async () => {
  const tools = [AGENT, SEND, SEARCH]
  expect(await parts([raw("a", "Agent", GO)], tools)).toEqual({ text: "", calls: [["Agent", GO]], error: null, finish: "tool_calls" })
  expect((await parts([raw("s", "SendMessage", { to: "x", message: "hi" })], tools)).calls).toEqual([["SendMessage", { to: "x", message: "hi" }]])
})

test("Trae's own loop calls stay Trae's", async () => {
  const tools = [AGENT, SEND, SEARCH, BASH]
  for (const own of [
    raw("a", "Agent", { description: "x", query: "trae's own" }), // Trae's arguments
    raw("a", "Agent", {}),
    raw("a", "Agent", GO, { require_local_execution: false }), // run in Trae's cloud
    raw("a", "ToolSearch", { query: "select:Bash" }), // the discovery every turn begins with
    raw("a", "DeferExecuteTool", { query: "Bash" }),
    raw("a", "new_context", {}),
  ]) {
    expect((await parts([own, ["thought", { thought: "done" }]], tools)).calls).toEqual([])
  }
  // not declared by the client
  expect((await parts([raw("a", "Agent", GO), ["thought", { thought: "done" }]])).calls).toEqual([])
  // the turn went on to call a tool of the client's: that one alone
  expect((await parts([raw("a", "Agent", GO), raw("b", "client_Agent", GO)], tools)).calls).toEqual([["Agent", GO]])
  expect((await parts([raw("a", "Agent", GO), raw("b", "Bash", { command: "ls" })], tools)).calls).toEqual([["Bash", { command: "ls" }]])
})

// plugins#3233: the flattened history names the client's ToolSearch by its bare
// name, and the model calls it so
test("a ToolSearch or new_context the turn ends on is the client's", async () => {
  const FRESH = fn("new_context", {}, [])
  const tools = [SEARCH, FRESH, BASH]
  const say = ["thought", { thought: "Let me look for tools." }]
  const local = { require_local_execution: true }
  const turn = (...evs) => parts([say, ...evs], tools)
  expect(await turn(raw("id1", "ToolSearch", { query: "x" }, local))).toEqual({ text: "Let me look for tools.", calls: [["ToolSearch", { query: "x" }]], error: null, finish: "tool_calls" })
  expect((await turn(raw("id1", "new_context", {}, local))).calls).toEqual([["new_context", {}]])
  expect((await turn(raw("a", "ToolSearch", { query: "x" }), raw("b", "ToolSearch", { query: "y" }))).calls).toEqual([["ToolSearch", { query: "x" }], ["ToolSearch", { query: "y" }]])
  // counts are no step of the turn
  expect((await turn(raw("a", "ToolSearch", { query: "x" }), ["token_usage", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }])).calls).toEqual([["ToolSearch", { query: "x" }]])
})

test("a ToolSearch the task went on from, answered or can't be the client's stays Trae's", async () => {
  const tools = [SEARCH, BASH]
  const say = ["thought", { thought: "Let me look." }]
  const search = raw("q", "ToolSearch", { query: "x" })
  const answered = ["history", { history_data: JSON.stringify({ messages: JSON.stringify({ raw_messages: [{ role: "tool", tool_call_id: "q" }] }) }) }]
  for (const after of [
    [search, ["thought", { thought: "done" }]],
    [search, ["thought", { reasoning_content: "hm" }]],
    [search, answered],
    [search, raw("c", "web_search", { q: "x" }, { require_local_execution: false })],
    [raw("q", "ToolSearch", { query: "x" }, { require_local_execution: false })],
    [raw("q", "ToolSearch", { tool_names: ["Bash"] })], // Trae's arguments
    [raw("q", "DeferExecuteTool", { query: "x" })],
  ]) {
    expect((await parts([say, ...after], tools)).calls).toEqual([])
  }
  // not declared by the client
  expect((await parts([say, search], [BASH])).calls).toEqual([])
  // beside a call of the client's, that one alone
  expect((await parts([say, search, raw("b", "Bash", { command: "ls" })], tools)).calls).toEqual([["Bash", { command: "ls" }]])
})

// the plugin, its account on the task
async function plugin() {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  return (body) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }], ...body }) })
}
const REFUSED = () => sse([["error", { code: 4011, message: "limited" }]])

test("through the plugin: a quoted example stays text, a written call is a call", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", REFUSED)
  let answer = ""
  f.route("POST " + V3_PATH, () => sse([...said(answer, 9), ["turn_completion", { task_completion: true }]]))
  const send = await plugin()
  answer = "So:\n```\n" + PLAIN("Bash", "command", "rm -rf build") + "\n```\n"
  const quoted = await (await send({ tools: [BASH] })).text()
  expect(quoted).not.toContain("tool_calls")
  expect(quoted).toContain('"finish_reason":"stop"')
  answer = PLAIN("Bash", "command", "ls")
  const called = await (await send({ tools: [BASH] })).text()
  expect(called).toContain('"name":"Bash"')
  expect(called).toContain('"finish_reason":"tool_calls"')
  // the same answer to a request that wants no call is its text
  const none = await (await send({ tools: [BASH], tool_choice: "none" })).text()
  expect(none).not.toContain("tool_calls")
  const words = none.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? "")
  expect(words.join("")).toBe(answer)
})

test("a turn's thinking reaches the agent as it comes, before the turn has a word or a call", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", REFUSED)
  const enc = new TextEncoder()
  const line = ([e, d]) => enc.encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
  let go
  const gate = new Promise((r) => (go = r))
  f.route("POST " + V3_PATH, () => new Response(new ReadableStream({
    async start(c) {
      c.enqueue(line(["thought", { reasoning_content: "thinking about it" }]))
      await gate
      c.enqueue(line(["thought", { thought: "the answer" }]))
      c.enqueue(line(["turn_completion", { task_completion: true }]))
      c.close()
    },
  }), { headers: { "content-type": "text/event-stream" } }))
  const send = await plugin()
  const asked = send({})
  // the task goes on only once the agent has the thinking
  let timer
  const late = new Promise((r) => (timer = setTimeout(r, 4000, null)))
  const res = await Promise.race([asked, late])
  if (!res) go()
  expect(res?.status).toBe(200)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let got = ""
  while (!got.includes("thinking about it")) {
    const n = await Promise.race([reader.read(), late])
    if (!n || n.done) break
    got += dec.decode(n.value, { stream: true })
  }
  expect(got).toContain("thinking about it")
  expect(got).not.toContain("the answer")
  clearTimeout(timer)
  go()
  for (let n; !(n = await reader.read()).done;) got += dec.decode(n.value, { stream: true })
  expect(got).toContain("the answer")
})
