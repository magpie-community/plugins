// aaron0x10 (on X, 0.1.9): with Codex on OrcaTerm, a turn ended on text like
// `n/Desktop/aaron/arunbot","yield_time_ms":30000})` and Codex stopped. That is
// an exec_command call written as text, in the `name({…})` shape this plugin
// showed the agent's past calls in: nothing read it back, so it went out as the
// answer with finish_reason stop, and an agent that gets no call ends its task.
//
// The tools are Codex's exec_command (its function schema, from magpie's
// internal/redact/testdata/codex-0.162.1-request.json) and apply_patch as
// magpie's Responses translation offers a custom tool (customSchema in magpie's
// internal/gateway/responses.go). The reporter posted only the tail; the call
// around it is that tail completed in exec_command's own arguments.
import { test, expect } from "bun:test"
import { _internal, OrcaTermAuthPlugin } from "./index.mjs"

process.env.ORCATERM_NO_PACE = "1"

const EXEC = {
  type: "function",
  function: {
    name: "exec_command",
    description: "Runs a command in a PTY, returning output or a session ID for ongoing interaction.",
    parameters: {
      type: "object",
      properties: {
        cmd: { type: "string" },
        workdir: { type: "string" },
        yield_time_ms: { type: "number" },
        max_output_tokens: { type: "number" },
      },
      required: ["cmd"],
    },
  },
}
const PATCH = {
  type: "function",
  function: {
    name: "apply_patch",
    description: "The `apply_patch` tool can be used to edit files.",
    parameters: {
      type: "object",
      properties: { input: { type: "string" } },
      required: ["input"],
      additionalProperties: false,
    },
  },
}
const TOOLS = { tools: [EXEC, PATCH] }

const ARGS = { cmd: "ls -la", workdir: "/Users/aaron/Desktop/aaron/arunbot", yield_time_ms: 30000 }
// The reporter's tail is the end of this line.
const CALL = `exec_command(${JSON.stringify(ARGS)})`
const PROSE = "我先看看项目结构。\n"

const frame = (content, reasoningContent = "") =>
  `data: ${JSON.stringify({ content, reasoningContent, type: "ai", code: 0 })}\n\n`
const sse = (frames) =>
  new ReadableStream({
    start(c) {
      for (const f of frames) c.enqueue(new TextEncoder().encode(f))
      c.close()
    },
  })
const pieces = (s, n) => Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.slice(i * n, (i + 1) * n))

function read(text) {
  let content = ""
  let error = null
  let finish = null
  const calls = []
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ") || line.trim() === "data: [DONE]") continue
    const j = JSON.parse(line.slice(6))
    if (j.error) error = j.error
    const ch = j.choices?.[0]
    content += ch?.delta?.content ?? ""
    for (const c of ch?.delta?.tool_calls ?? []) calls.push(c)
    if (ch?.finish_reason) finish = ch.finish_reason
  }
  return { content, error, finish, calls }
}

const streamed = async (parts, tools = TOOLS) =>
  read(await _internal.upstreamToOpenAI(sse(parts.map((p) => frame(p))), { model: "m", tools }).text())
const buffered = async (text, tools = TOOLS) =>
  (await _internal.upstreamToJSON(sse([frame(text)]), { model: "m", tools })).json()

const argsOf = (c) => JSON.parse(c.function.arguments)

function expectExec(got, prose) {
  expect(got.error).toBeNull()
  expect(got.content).toBe(prose)
  expect(got.finish).toBe("tool_calls")
  expect(got.calls.length).toBe(1)
  expect(got.calls[0].function.name).toBe("exec_command")
  expect(argsOf(got.calls[0])).toEqual(ARGS)
}

test("the reporter's exec_command after prose is a call, whatever frames it comes in", async () => {
  for (const reply of [PROSE + CALL, PROSE + "[called tool]\n" + CALL, PROSE + `  ${CALL};\n`]) {
    for (const n of [1, 2, 3, 7, 13, 4096]) expectExec(await streamed(pieces(reply, n)), PROSE)
  }
})

test("cut in two at every character, the call is still a call and none of it leaks", async () => {
  const reply = PROSE + CALL
  for (let i = 1; i < reply.length; i++) {
    const got = await streamed([reply.slice(0, i), reply.slice(i)])
    expectExec(got, PROSE)
    expect(got.content).not.toContain("yield_time_ms")
  }
})

test("the instructed {\"tool_calls\":[…]} after prose, bare or fenced, is a call at every cut", async () => {
  const payload = JSON.stringify({ tool_calls: [{ name: "exec_command", arguments: ARGS }] })
  for (const reply of [PROSE + payload, PROSE + "```json\n" + payload + "\n```", payload]) {
    const prose = reply === payload ? "" : PROSE
    for (let i = 1; i < reply.length; i += 3) expectExec(await streamed([reply.slice(0, i), reply.slice(i)]), prose)
    const b = await buffered(reply)
    expect(b.choices[0].finish_reason).toBe("tool_calls")
    expect(b.choices[0].message.tool_calls.map(argsOf)).toEqual([ARGS])
    expect(b.choices[0].message.content ?? "").toBe(prose.trimEnd())
  }
})

test("not streamed: the reporter's reply answers with the call", async () => {
  const b = await buffered(PROSE + CALL)
  expect(b.choices[0].finish_reason).toBe("tool_calls")
  expect(b.choices[0].message.content).toBe(PROSE.trimEnd())
  expect(b.choices[0].message.tool_calls.length).toBe(1)
  expect(b.choices[0].message.tool_calls[0].function.name).toBe("exec_command")
  expect(argsOf(b.choices[0].message.tool_calls[0])).toEqual(ARGS)
})

test("prose after a call still goes out, and two calls are both taken", async () => {
  const second = JSON.stringify({ tool_calls: [{ name: "exec_command", arguments: { cmd: "git status" } }] })
  const reply = PROSE + CALL + "\n" + second + "\n等结果。"
  for (const n of [1, 5, 4096]) {
    const got = await streamed(pieces(reply, n))
    expect(got.error).toBeNull()
    expect(got.finish).toBe("tool_calls")
    expect(got.calls.map(argsOf)).toEqual([ARGS, { cmd: "git status" }])
    expect(got.content).not.toContain("tool_calls")
    expect(got.content).toContain("等结果。")
    expect(new Set(got.calls.map((c) => c.id)).size).toBe(2)
  }
})

test("a call inside the assistant's envelope is a call", async () => {
  const env = JSON.stringify({ action: "completion", ph_1: "--", taskCompletion: PROSE + CALL })
  // held whole until it ends, so the blank after the prose is trimmed with the call
  for (const n of [1, 9, 4096]) expectExec(await streamed(pieces(env, n)), PROSE.trimEnd())
})

test("a call written only as thinking is a call", async () => {
  const out = await _internal
    .upstreamToOpenAI(sse([frame("", PROSE + CALL)]), { model: "m", tools: TOOLS })
    .text()
  const got = read(out)
  expect(got.error).toBeNull()
  expect(got.finish).toBe("tool_calls")
  expect(got.calls.map(argsOf)).toEqual([ARGS])
  const b = await (await _internal.upstreamToJSON(sse([frame("", PROSE + CALL)]), { model: "m", tools: TOOLS })).json()
  expect(b.choices[0].message.tool_calls.map(argsOf)).toEqual([ARGS])
})

test("apply_patch written with a string goes to its one argument", async () => {
  const patch = "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch\n"
  const reply = "改一下。\n" + JSON.stringify({ tool_calls: [{ name: "apply_patch", arguments: patch }] })
  const got = await streamed(pieces(reply, 4))
  expect(got.error).toBeNull()
  expect(got.calls.map(argsOf)).toEqual([{ input: patch }])
})

test("prose that only looks like a call's start, or quotes one in a sentence, is the answer", async () => {
  for (const reply of [
    "execute the plan step by step.\nexec_command is the tool for that.",
    `I would run ${CALL} here, but it is not needed.`,
    "[called it] done.\n{\"total\": 3}\n```js\nexec_command({})\n```",
    "exec_command({\"cmd\":\"ls\"}) and then nothing",
  ]) {
    for (const n of [1, 4096]) {
      const got = await streamed(pieces(reply, n))
      expect(got.error).toBeNull()
      expect(got.calls).toEqual([])
      expect(got.finish).toBe("stop")
      expect(got.content).toBe(reply)
    }
  }
})

test("an example among prose that lacks its required argument stays text", async () => {
  const reply = "例如：\nexec_command({\"workdir\":\"/tmp\"})\n就这样。"
  const got = await streamed(pieces(reply, 3))
  expect(got.calls).toEqual([])
  expect(got.content).toBe(reply)
})

test("a {\"tool_calls\"} naming no declared tool is still refused, not sent as the answer", async () => {
  const reply = PROSE + JSON.stringify({ tool_calls: [{ name: "read_file", arguments: { path: "a.go" } }] })
  const got = await streamed(pieces(reply, 5))
  expect(got.calls).toEqual([])
  expect(got.error?.code).toBe("text_tool_call")
  expect(got.content).toBe(PROSE)
})

test("with no tools, or tool_choice none, nothing is read as a call", async () => {
  for (const tools of [null, _internal.toolsOf({ tools: [EXEC], tool_choice: "none" })]) {
    const got = await streamed(pieces(PROSE + CALL, 7), tools)
    expect(got.calls).toEqual([])
    expect(got.content).toBe(PROSE + CALL)
  }
})

test("the request carries the tools as instructions, and past calls in the instructed shape", () => {
  const body = {
    tools: [EXEC, PATCH],
    messages: [
      { role: "system", content: "You are Codex." },
      { role: "user", content: "看看项目" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "exec_command", arguments: JSON.stringify(ARGS) } }],
      },
      { role: "tool", tool_call_id: "c1", content: "README.md" },
    ],
  }
  const up = _internal.toUpstreamBody(body, { conversationId: "c", userId: "u" })
  const input = up.input.input
  expect(input).toContain("Available tools:")
  expect(input).toContain("- exec_command:")
  expect(input).toContain("cmd: string*")
  expect(input).toContain('{"tool_calls":[{"name":"ToolName","arguments":{"arg":"value"}}]}')
  expect(input).toContain(JSON.stringify({ tool_calls: [{ name: "exec_command", arguments: ARGS }] }))
  expect(input).not.toContain("[called tool]")
  expect(input).not.toContain("exec_command({")
  // nothing goes up as tools: the chat takes none
  expect(up.user.setting.tools).toEqual([])
  const plain = _internal.toUpstreamBody({ messages: [{ role: "user", content: "hi" }] }, { conversationId: "c", userId: "u" })
  expect(plain.input.input).not.toContain("Available tools:")
})

test("through the plugin's fetch, a Codex request gets its call back, streamed and not", async () => {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body))
    return new Response(pieces(PROSE + CALL, 11).map((p) => frame(p)).join("") + "data: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }
  try {
    const plugin = await OrcaTermAuthPlugin({ client: { app: { log: () => {} } } })
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "uin=o1234567890; skey=SECRET123456" }))
    const ask = (stream) =>
      loader.fetch("https://lightai.cloud.tencent.com/assistant/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "TokenHub/glm-5.3", stream, tools: [EXEC, PATCH], messages: [{ role: "user", content: "看看项目" }] }),
      })
    expectExec(read(await (await ask(true)).text()), PROSE)
    const b = await (await ask(false)).json()
    expect(b.choices[0].finish_reason).toBe("tool_calls")
    expect(b.choices[0].message.tool_calls.map(argsOf)).toEqual([ARGS])
    expect(sent[0].input.input).toContain("- exec_command:")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("a closed object with words still to come on its line is held, then let go as prose", () => {
  const sc = _internal.createCallScanner(TOOLS)
  const payload = JSON.stringify({ tool_calls: [{ name: "exec_command", arguments: ARGS }] })
  expect(sc.step("例如\n" + payload, false)).toBe("例如\n")
  expect(sc.calls()).toEqual([])
  expect(sc.step("例如\n" + payload + " 之类", false)).toBe("例如\n" + payload + " 之类")
  expect(sc.step("例如\n" + payload + " 之类\n", true)).toBe("例如\n" + payload + " 之类\n")
  expect(sc.calls()).toEqual([])
})
