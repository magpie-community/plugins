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

test("the request carries the tools as instructions, and past calls with their results", () => {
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
  // the past call is not an assistant text turn; its result brings it (#2025)
  expect(input).toContain(`[result of the assistant's call exec_command ${JSON.stringify(ARGS)} (c1)]\nREADME.md`)
  expect(input).not.toContain(JSON.stringify({ tool_calls: [{ name: "exec_command", arguments: ARGS }] }))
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

// ---- plugins#2788: a call written almost right (sibling of catpaw 0.2.10) ---
{
  const SHELL = {
    type: "function",
    function: {
      name: "shell",
      parameters: {
        type: "object",
        properties: {
          command: { type: "array", items: { type: "string" } },
          workdir: { type: "string" },
        },
        required: ["command"],
      },
    },
  }
  const GREP = {
    type: "function",
    function: {
      name: "grep",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string" },
          path: { type: "string" },
        },
        required: ["pattern"],
      },
    },
  }
  const REPAIR_TOOLS_RAW = [SHELL, GREP]
  const REPAIR_TOOLS = _internal.toolsOf({ tools: REPAIR_TOOLS_RAW })
  const makeCall = (name, args) => JSON.stringify({ tool_calls: [{ name, arguments: args }] })
  const LS = makeCall("shell", { command: ["ls", "-la"] })
  const LS_ARGS = { command: ["ls", "-la"] }
  const CUT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
  const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"

  const runPlugin = async (replies, { stream = false, chunkSize = 7, tools = REPAIR_TOOLS_RAW } = {}) => {
    const realFetch = globalThis.fetch
    const sent = []
    let turn = 0
    globalThis.fetch = async (url, init) => {
      sent.push(JSON.parse(init.body))
      const reply = replies[Math.min(turn, replies.length - 1)]
      turn++
      const chunks = reply ? pieces(reply, chunkSize) : [""]
      return new Response(chunks.map((p) => frame(p)).join("") + "data: [DONE]\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })
    }
    try {
      const plugin = await OrcaTermAuthPlugin({ client: { app: { log: () => {} } } })
      const loader = await plugin.auth.loader(async () => ({ type: "api", key: "uin=12345; skey=SECRET123456" }))
      const res = await loader.fetch("https://lightai.cloud.tencent.com/assistant/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "TokenHub/glm-5.3",
          stream,
          tools,
          messages: [{ role: "user", content: "list the files" }],
        }),
      })
      const text = await res.text()
      return { status: res.status, text, json: stream ? null : JSON.parse(text), sent, turns: turn }
    } finally {
      globalThis.fetch = realFetch
    }
  }

  const mended = [
    ["a closing brace too many", LS + "}", LS_ARGS],
    ["closing brackets too many", LS + "]}", LS_ARGS],
    ["the last brace left out", LS.slice(0, -1), LS_ARGS],
    ["a brace left out before a bracket", LS.replace("]}}]}", "]}]}"), LS_ARGS],
    ["a <longcat_tool_call> tag around it", `<longcat_tool_call>${LS}</longcat_tool_call>`, LS_ARGS],
    ["tags on lines of their own", `<tool_call>\n${LS}\n</tool_call>`, LS_ARGS],
    ["a <|tool_call_begin|> pair around it", `<|tool_call_begin|>${LS}<|tool_call_end|>`, LS_ARGS],
    ["a closing tag cut short after it", `${LS}</longcat_tool_ca`, LS_ARGS],
    ["a closing tag's tail after it", `${LS}call>`, LS_ARGS],
    ["a brace too many and a closing tag", `<longcat_tool_call>${LS}}</longcat_tool_call>`, LS_ARGS],
    [
      "escapes JSON doesn't have",
      String.raw`{"tool_calls":[{"name":"grep","arguments":{"pattern":"\d+\.mjs$","path":"C:\Users\dev"}}]}`,
      { pattern: String.raw`\d+\.mjs$`, path: String.raw`C:\Users\dev` },
    ],
  ]

  for (const [label, reply, expectedArgs] of mended) {
    test(`#2788 buffered: ${label} is read as the call`, async () => {
      const { status, json: body, turns } = await runPlugin([reply], { stream: false })
      expect(status).toBe(200)
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls).toHaveLength(1)
      expect(argsOf(body.choices[0].message.tool_calls[0])).toEqual(expectedArgs)
      expect(body.choices[0].message.content).toBeNull()
      expect(turns).toBe(1)
    })

    test(`#2788 stream: ${label} is read as the call, and none of it goes out as text`, async () => {
      for (const n of [1, 5, 4096]) {
        const { text, turns } = await runPlugin([reply], { stream: true, chunkSize: n })
        const got = read(text)
        expect(got.error).toBeNull()
        expect(got.finish).toBe("tool_calls")
        expect(got.calls).toHaveLength(1)
        expect(argsOf(got.calls[0])).toEqual(expectedArgs)
        expect(got.content).toBe("")
        expect(turns).toBe(1)
      }
    })
  }

  test("#2788 mended call inside OrcaTerm action envelope is read as the call", async () => {
    const env = JSON.stringify({
      action: "completion",
      ph_1: "--",
      taskCompletion: `<longcat_tool_call>${LS}}</longcat_tool_call>`,
    })
    for (const n of [1, 13, 4096]) {
      const { text, turns } = await runPlugin([env], { stream: true, chunkSize: n })
      const got = read(text)
      expect(got.error).toBeNull()
      expect(got.finish).toBe("tool_calls")
      expect(got.calls).toHaveLength(1)
      expect(argsOf(got.calls[0])).toEqual(LS_ARGS)
      expect(got.content).toBe("")
      expect(turns).toBe(1)
    }
  })

  for (const [label, reply] of [
    ["a tagged call with a brace too many", "Listing the files.\n<longcat_tool_call>\n" + LS + "}\n</longcat_tool_call>\nThen I'll read them."],
    ["a call with its last brace left out", "Listing the files.\n" + LS.slice(0, -1)],
    [
      "a call with an escape JSON doesn't have",
      "Listing the files.\n" + makeCall("grep", { pattern: "PLACEHOLDER" }).replace("PLACEHOLDER", String.raw`\w+`) + "\nThen I'll read them.",
    ],
  ]) {
    test(`#2788 stream: ${label} after prose is a call; tags and JSON never leak`, async () => {
      for (const n of [1, 7, 4096]) {
        const { text, turns } = await runPlugin([reply], { stream: true, chunkSize: n })
        const got = read(text)
        expect(got.error).toBeNull()
        expect(got.finish).toBe("tool_calls")
        expect(got.calls).toHaveLength(1)
        expect(got.content).toContain("Listing the files.")
        expect(got.content).not.toContain("tool_call")
        expect(got.content).not.toContain("{")
        if (reply.endsWith("read them.")) expect(got.content).toContain("Then I'll read them.")
        expect(turns).toBe(1)
      }
    })

    test(`#2788 buffered: ${label} after prose is a call, and the prose stays the content`, async () => {
      const { json: body, turns } = await runPlugin([reply], { stream: false })
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.tool_calls).toHaveLength(1)
      expect(body.choices[0].message.content).toStartWith("Listing the files.")
      expect(body.choices[0].message.content).not.toContain("tool_call")
      expect(turns).toBe(1)
    })
  }

  test("#2788 closing tag on its own line, streamed char-by-char, never goes out", async () => {
    const reply = `Reading.\n<tool_call>\n${LS}\n</tool_call>\nDone.`
    const { text } = await runPlugin([reply], { stream: true, chunkSize: 1 })
    const got = read(text)
    expect(got.error).toBeNull()
    expect(got.calls).toHaveLength(1)
    expect(got.content.replace(/\n+/g, "\n")).toBe("Reading.\nDone.")
  })

  test("#2788 closing tag in the answer's own XML, with no call before it, goes out as written", async () => {
    const reply = "The plugin's manifest:\n<tool>\n  <name>shell</name>\n</tool>\n</function>\nThat's all."
    for (const stream of [false, true]) {
      const { text, json: body, turns } = await runPlugin([reply], { stream, chunkSize: 1 })
      expect(turns).toBe(1)
      if (stream) {
        const got = read(text)
        expect(got.error).toBeNull()
        expect(got.calls).toHaveLength(0)
        expect(got.finish).toBe("stop")
        expect(got.content).toBe(reply)
      } else {
        expect(body.choices[0].finish_reason).toBe("stop")
        expect(body.choices[0].message.content).toBe(reply)
      }
    }
  })

  test("#2788 many closing tags after a call are read at once, not tried every way", () => {
    const reply = LS + "</tool_call>".repeat(400)
    const bad = LS + "<a>".repeat(400) + " and words"
    const t0 = performance.now()
    expect(_internal.callsOfBody(reply, REPAIR_TOOLS, false).calls).toHaveLength(1)
    expect(_internal.callsOfBody(bad, REPAIR_TOOLS, false).calls).toHaveLength(0)
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  const refused = [
    ["a tool the request didn't declare", makeCall("rm_rf", { path: "/" }) + "}", UNREADABLE],
    ["arguments that aren't an object", '{"tool_calls":[{"name":"shell","arguments":"ls -la"}]}}', UNREADABLE],
    ["a required argument left out", makeCall("shell", { workdir: "/tmp" }) + "}", UNREADABLE],
    ["a comma left out (nothing to mend)", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}', UNREADABLE],
    ["a reply cut inside a string", LS.slice(0, 50), CUT],
    ["a reply cut after a key", '{"tool_calls":[{"name":"shell","arguments":{"command":', CUT],
    ["a reply cut after a comma", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls",', CUT],
    ["a reply cut after a whole value inside the arguments", '{"tool_calls":[{"name":"shell","arguments":{"command":["rm","-rf","/tmp/a"', CUT],
    ["a reply cut after the name, before any arguments", '{"tool_calls":[{"name":"shell"', CUT],
    ["a reply cut on an escape's backslash", '{"tool_calls":[{"name":"shell","arguments":{"command":["ls\\', CUT],
    ["a call tag and nothing after it", "<longcat_tool_call>", CUT],
  ]

  for (const [label, reply, said] of refused) {
    test(`#2788 buffered: ${label} is no call, and twice over is a 502 the gateway asks again on`, async () => {
      const { status, json: body, turns } = await runPlugin([reply, reply], { stream: false })
      expect(status).toBe(502)
      expect(body.error.code).toBe("text_tool_call")
      expect(body.error.message).toContain(said)
      expect(body.error.message).not.toMatch(/invalid|malformed|overloaded|rate/i)
      expect(turns).toBe(2)
    })

    test(`#2788 stream: ${label} ends with the error event, nothing of it sent as text`, async () => {
      const { text, turns } = await runPlugin([reply, reply], { stream: true, chunkSize: 3 })
      const got = read(text)
      expect(got.error?.code).toBe("text_tool_call")
      expect(got.error?.message).toContain(said)
      expect(got.error?.message).not.toMatch(/invalid|malformed|overloaded|rate/i)
      expect(got.calls).toHaveLength(0)
      expect(got.finish).toBeNull()
      expect(got.content).toBe("")
      expect(turns).toBe(2)
    })
  }

  for (const stream of [false, true]) {
    test(`#2788 ${stream ? "stream" : "buffered"}: an unreadable call is asked for again unseen, and the second answer is the call`, async () => {
      const broken = '{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}'
      const { text, json: body, sent, turns } = await runPlugin([broken, LS], { stream, chunkSize: 4 })
      expect(turns).toBe(2)
      if (stream) {
        const got = read(text)
        expect(got.error).toBeNull()
        expect(got.finish).toBe("tool_calls")
        expect(got.calls).toHaveLength(1)
        expect(argsOf(got.calls[0])).toEqual(LS_ARGS)
        expect(got.content).toBe("")
      } else {
        expect(body.choices[0].finish_reason).toBe("tool_calls")
        expect(body.choices[0].message.tool_calls).toHaveLength(1)
        expect(argsOf(body.choices[0].message.tool_calls[0])).toEqual(LS_ARGS)
        expect(body.choices[0].message.content).toBeNull()
      }
      // The failed reply rides along, and the model is told what was wrong.
      expect(sent[1].input.input).toContain(broken)
      expect(sent[1].input.input).toContain("was not valid JSON")
    })
  }

  test("#2788 stream: a broken call after streamed prose ends with UNREADABLE without retrying", async () => {
    const reply = 'Let me look.\n{"tool_calls":[{"name":"shell","arguments":{"command":["ls" "-la"]}}]}\n'
    const { text, turns } = await runPlugin([reply], { stream: true, chunkSize: 5 })
    const got = read(text)
    expect(got.content.trim()).toBe("Let me look.")
    expect(got.calls).toHaveLength(0)
    expect(got.finish).toBeNull()
    expect(got.error?.code).toBe("text_tool_call")
    expect(got.error?.message).toContain(UNREADABLE)
    expect(turns).toBe(1)
  })

  test("#2788 stream: a cut call fence after streamed prose ends with CUT_SHORT without retrying", async () => {
    const reply = 'Partial output before running the command.\n```json\n{"tool_calls":[{"name":"shell","arguments":{"command":["ls"'
    const { text, turns } = await runPlugin([reply], { stream: true, chunkSize: 5 })
    const got = read(text)
    expect(got.content).toBe("Partial output before running the command.\n")
    expect(got.calls).toHaveLength(0)
    expect(got.finish).toBeNull()
    expect(got.error?.code).toBe("text_tool_call")
    expect(got.error?.message).toContain(CUT)
    expect(turns).toBe(1)
  })

  test("#2788 stream: an unclosed JSON fence that is no call still goes out as text", async () => {
    const reply = 'Partial:\n```json\n{"files": ["a", "b"'
    const { text, turns } = await runPlugin([reply], { stream: true, chunkSize: 4 })
    const got = read(text)
    expect(got.error).toBeNull()
    expect(got.calls).toHaveLength(0)
    expect(got.finish).toBe("stop")
    expect(got.content).toBe(reply)
    expect(turns).toBe(1)
  })

  for (const [label, reply] of [
    ["prose with braces and backslashes", "Match it with \\d+ and wrap it in {braces}.\n{not json}\nThat's all."],
    ["a JSON example that is no call", 'The config looks like:\n{"name": "demo", "port": 8080}}\nEdit it.'],
    ["an empty reply", ""],
  ]) {
    test(`#2788 ${label} with no tool-call wrapper stays text, asked once`, async () => {
      const sRun = await runPlugin([reply, reply], { stream: true, chunkSize: 3 })
      const s = read(sRun.text)
      expect(s.error).toBeNull()
      expect(s.finish).toBe("stop")
      expect(s.content).toBe(reply)
      expect(sRun.turns).toBe(1)

      const bRun = await runPlugin([reply, reply], { stream: false })
      expect(bRun.json.choices[0].finish_reason).toBe("stop")
      expect(bRun.json.choices[0].message.content).toBe(reply || "(OrcaTerm returned an empty reply)")
      expect(bRun.turns).toBe(1)
    })
  }
}
