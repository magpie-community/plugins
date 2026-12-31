// The model answering as the OrcaTerm assistant instead of the OpenAI one it
// was asked to be: a whole agent turn came back as the terminal's own tool
// action envelope — a review with a `tool` payload — and reached the agent as
// the answer text with a 200, which nothing could fail over on. Measured
// 2026-11-19 on `auto/glm-5.3` through magpie; the bytes below are that
// reply's, opener for opener.
//
// Nothing here can honour it: the `tool` it asks for is that client's own
// protocol, not a call to a tool the request declared (those travel as
// instructions in the prompt, see toUpstreamBody), so it cannot be run, and the
// object is not an answer an OpenAI client can use either. The envelope
// never streams before it is whole, and the turn ends as the error frame
// magpie fails over on — the same treatment as TEXT_CALL (textcall.test.mjs),
// trae (plugins#38) and qoder (plugins#132).
//
// The same evening measured the run form: a model with more than one thing to
// ask for writes the envelopes one after another, back to back, and the stream
// can end inside any of them.
import { test, expect } from "bun:test"
import { OrcaTermAuthPlugin, _internal } from "./index.mjs"

process.env.ORCATERM_NO_PACE = "1"

// The reply as it arrived, with the Chinese kept as escapes so the file stays
// ASCII. The second one is from the run form: two envelopes, no separator.
const ENVELOPE = "{\"action\":\"review\",\"ph_1\":\"--\",\"tool\":{\"type\":\"mcp\",\"mcpServer\":\"mcp-server-orcaterm-oauth\",\"name\":\"execute_command\",\"description\":\"\u67e5\u770b codar \u4fee\u590d\u4efb\u52a1\u7559\u4e0b\u7684\u53ef\u590d\u73b0\u6253\u5305\u811a\u672c repack.py\uff0c\u51c6\u5907\u590d\u7528\u5b83\u7ed9\u8865\u4e01\u7248 catpaw \u63d2\u4ef6\u6253 tgz\",\"args\":{\"command\":\"ls \\\"F:/lifeuse/20261023-magpie\u63d2\u4ef6\u62a5\u9519\u6392\u67e5/repack.py\\\" \\\"F:/lifeuse/20261116-magpie-codar\u63d2\u4ef6\u6062\u590d/scripts/\\\" 2>&1; head -60 \\\"F:/lifeuse/20261023-magpie\u63d2\u4ef6\u62a5\u9519\u6392\u67e5/repack.py\\\"\"}}}"
const ENVELOPE2 = "{\"action\":\"review\",\"ph_1\":\"--\",\"tool\":{\"type\":\"mcp\",\"mcpServer\":\"billion-context\",\"name\":\"compress\",\"description\":\"\u538b\u7f29\u5df2\u6d88\u8d39\u7684\u4f1a\u8bdd\u6bb5\u843d\",\"args\":{\"content\":\"m00149\u2013m00165\"}}}"
const SYSTEM_ENVELOPE = JSON.stringify({
  action: "review",
  ph_1: "--",
  tool: { type: "system", name: "cloud_ai_assistant_search", description: "Search docs", args: { query: "pricing" } },
})

const frame = (content, reasoningContent = "") =>
  `data: ${JSON.stringify({ content, reasoningContent, type: "ai", code: 0 })}\n\n`

const sse = (frames) =>
  new ReadableStream({
    start(c) {
      for (const f of frames) c.enqueue(new TextEncoder().encode(f))
      c.close()
    },
  })

const pieces = (s, n) => {
  const out = []
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n))
  return out
}

/** What the client would read as the answer, and the error frame if one came. */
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

async function asked(content) {
  const res = _internal.upstreamToOpenAI(sse([frame(content)]), { model: "glm-5.3" })
  return read(await res.text())
}

test("a reply that is only the tool action envelope is not sent out as the answer", async () => {
  const { content, error } = await asked(ENVELOPE)
  expect(content).toBe("")
  expect(error?.code).toBe("text_tool_call")
})

test("a system-tool action envelope is recognized as tool traffic too", async () => {
  const { content, error } = await asked(SYSTEM_ENVELOPE)
  expect(content).toBe("")
  expect(error?.code).toBe("text_tool_call")
})

for (const size of [1, 7, 4096]) {
  test(`a leading system envelope in ${size}-character frames is stripped, leaving the prose`, async () => {
    const prose = "根据文档内容：轻量应用服务器套餐如下。"
    const text = `\n\n\`\`\`json\n${SYSTEM_ENVELOPE}\n\`\`\`${prose}`
    const res = _internal.upstreamToOpenAI(sse(pieces(text, size).map(frame)), { model: "m" })
    const { content, error } = read(await res.text())
    expect(content).toBe(prose)
    expect(error).toBeNull()
  })
}

test("a leading system envelope is stripped through upstreamToJSON", async () => {
  const prose = "根据文档内容：轻量应用服务器套餐如下。"
  const text = `\n\n\`\`\`json\n${SYSTEM_ENVELOPE}\n\`\`\`${prose}`
  const res = await _internal.upstreamToJSON(sse([frame(text)]), { model: "m" })
  const body = await res.json()
  expect(res.status).toBe(200)
  expect(body.choices[0].message.content).toBe(prose)
  expect(body.error).toBeUndefined()
})

test("a tool envelope retries once through retryText, with no protocol in the answer", async () => {
  let retries = 0
  const res = _internal.upstreamToOpenAI(sse([frame(ENVELOPE)]), {
    model: "m",
    retryText: async () => {
      retries++
      return { body: sse([frame('{"action":"completion","taskCompletion":"Recovered answer."}')]) }
    },
  })
  const { content, error } = read(await res.text())
  expect(content).toBe("Recovered answer.")
  expect(error).toBeNull()
  expect(retries).toBe(1)
})

test("upstreamToJSON retries a tool envelope through retryText too", async () => {
  let retries = 0
  const res = await _internal.upstreamToJSON(sse([frame(SYSTEM_ENVELOPE)]), {
    model: "m",
    retryText: async () => {
      retries++
      return { body: sse([frame('{"action":"completion","taskCompletion":"Recovered answer."}')]) }
    },
  })
  const body = await res.json()
  expect(res.status).toBe(200)
  expect(body.choices[0].message.content).toBe("Recovered answer.")
  expect(retries).toBe(1)
})

test("a tool envelope after streamed prose errors without retrying", async () => {
  let retries = 0
  const res = _internal.upstreamToOpenAI(sse([frame(`Reading the script first.\n${ENVELOPE}`)]), {
    model: "m",
    retryText: async () => {
      retries++
      return { body: sse([frame("no")]) }
    },
  })
  const { content, error } = read(await res.text())
  expect(content).toBe("Reading the script first.\n")
  expect(error?.code).toBe("text_tool_call")
  expect(retries).toBe(0)
})

test("the loader retries a tool envelope once with a text-only instruction", async () => {
  const realFetch = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    const raw = bodies.length === 1 ? ENVELOPE : '{"action":"completion","taskCompletion":"Text answer."}'
    return new Response(`data: ${JSON.stringify({ content: raw, reasoningContent: "", type: "ai", code: 0 })}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }
  try {
    const plugin = await OrcaTermAuthPlugin({ client: { app: { log: () => {} } } })
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "uin=o1; skey=AA" }))
    const res = await loader.fetch("https://lightai.cloud.tencent.com/assistant/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "TokenHub/glm-5.3", stream: false, messages: [{ role: "user", content: "帮我查看文件" }] }),
    })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("Text answer.")
    expect(bodies.length).toBe(2)
    expect(bodies[1].input.input).toContain("不要调用任何内置工具")
    expect(bodies[1].input.input).toContain("帮我查看文件")
  } finally {
    globalThis.fetch = realFetch
  }
})

for (const size of [1, 7, 50, 4096]) {
  test(`the same envelope, in ${size}-character frames, never reaches the answer`, async () => {
    const res = _internal.upstreamToOpenAI(sse(pieces(ENVELOPE, size).map(frame)), { model: "m" })
    const { content, error } = read(await res.text())
    expect(content).toBe("")
    expect(error?.code).toBe("text_tool_call")
  })
}

test("prose before the envelope is still the answer, and the envelope still ends the turn", async () => {
  const { content, error } = await asked(`Reading the script first.\n${ENVELOPE}`)
  expect(content).toBe("Reading the script first.\n")
  expect(error?.code).toBe("text_tool_call")
})

test("a fenced envelope after prose is cut with its fence", async () => {
  const { content, error } = await asked("Prose.\n```json\n" + ENVELOPE + "\n```")
  expect(content).toBe("Prose.\n")
  expect(error?.code).toBe("text_tool_call")
})

test("two envelopes back to back are tool traffic together", async () => {
  const { content, error } = await asked(ENVELOPE + ENVELOPE2)
  expect(content).toBe("")
  expect(error?.code).toBe("text_tool_call")
})

test("prose before two back to back keeps only the prose", async () => {
  const { content, error } = await asked(`Reading the script first.\n${ENVELOPE}${ENVELOPE2}`)
  expect(content).toBe("Reading the script first.\n")
  expect(error?.code).toBe("text_tool_call")
})

// The stream can end inside a later member of the run: the complete ones
// before it are tool traffic all the same, and must not go out as text.
test("the stream ending inside the second of two back to back still refuses them", async () => {
  const { content, error } = await asked(`Reading the script first.\n${ENVELOPE}{"action":"review","ph_1"`)
  expect(content).toBe("Reading the script first.\n")
  expect(error?.code).toBe("text_tool_call")
})

test("a whole-reply run the stream ended inside is refused too", async () => {
  const { content, error } = await asked(`${ENVELOPE}{"action":"review","ph_1"`)
  expect(content).toBe("")
  expect(error?.code).toBe("text_tool_call")
})

// The guard must not eat ordinary prose.
test("an envelope shown as an example, with text after it, stays prose", async () => {
  const text = `The format looks like ${ENVELOPE} and that is all.`
  const { content, error } = await asked(text)
  expect(content).toBe(text)
  expect(error).toBeNull()
})

test("a review that carries a taskCompletion is an answer, not tool traffic", async () => {
  const { content, error } = await asked('{"action":"review","ph_1":"--","taskCompletion":"Done."}')
  expect(content).toBe("Done.")
  expect(error).toBeNull()
})

// A truncated envelope on its own keeps the original treatment: nothing
// tool-shaped is visible in it yet, so it stays text, the same way a reply the
// stream ended inside an answer envelope does.
test("a truncated envelope on its own stays text", async () => {
  const text = ENVELOPE.slice(0, 120)
  const { content, error } = await asked(text)
  expect(content).toBe(text)
  expect(error).toBeNull()
})

// These ordinary action/tool answers were refused by the broad predicate at
// b73a11d1; neither is the client's measured review/MCP envelope.
const ordinaryReplies = [
  ["a fenced action runner config", 'Here is a config for the action runner:\n```json\n{"action":"deploy","tool":{"name":"docker","image":"nginx"}}\n```'],
  ["a bare action/tool JSON answer", '{"action":"deploy","tool":{"name":"docker"}}'],
]

// Each part of the measured shape is required, without case aliases or
// accepting any string action/type or any object as the tool payload.
const measured = JSON.parse(ENVELOPE)
const nearMisses = [
  ["a different action", { ...measured, action: "deploy" }],
  ["a non-MCP tool type", { ...measured, tool: { ...measured.tool, type: "function" } }],
  ["a tool with no type", { ...measured, tool: { name: "execute_command" } }],
  ["a non-string tool type", { ...measured, tool: { ...measured.tool, type: 1 } }],
  ["a tool with no name", { ...measured, tool: { type: "mcp" } }],
  ["a non-string tool name", { ...measured, tool: { ...measured.tool, name: 1 } }],
  ["an array tool", { ...measured, tool: [] }],
  ["a review without sibling ph_* fields", { action: "review", tool: measured.tool }],
  ["a review with ph_* only inside the tool", { action: "review", tool: { ...measured.tool, ph_1: "--" } }],
  ["an uppercase Action alias", { Action: "review", ph_1: "--", tool: measured.tool }],
  ["an uppercase Tool alias", { action: "review", ph_1: "--", Tool: measured.tool }],
].map(([name, obj]) => [name, JSON.stringify(obj)])

for (const [name, text] of [...ordinaryReplies, ...nearMisses]) {
  for (const size of [text.length, 7]) {
    test(`${name} stays an answer in ${size}-character streamed frames`, async () => {
      const res = _internal.upstreamToOpenAI(sse(pieces(text, size).map(frame)), { model: "m" })
      const { content, error } = read(await res.text())
      expect(content).toBe(text)
      expect(error).toBeNull()
    })
  }
  test(`${name} stays an answer through upstreamToJSON`, async () => {
    const res = await _internal.upstreamToJSON(sse([frame(text)]), { model: "m" })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe(text)
    expect(body.error).toBeUndefined()
  })
}

for (const [name, text] of [
  ["a bare envelope", ENVELOPE],
  ["prose plus an envelope", `Reading the script first.\n${ENVELOPE}`],
]) {
  test(`without tools declared, ${name} is refused through upstreamToJSON`, async () => {
    const res = await _internal.upstreamToJSON(sse([frame(text)]), { model: "m" })
    const body = await res.json()
    expect(res.status).toBe(502)
    expect(body.error.code).toBe("text_tool_call")
    expect(body.choices).toBeUndefined()
  })
}

// The tools a request declares travel in the prompt, and a call written back in
// that shape is lifted out of the text and handed over; this envelope is not
// that shape, so it is refused the same way rather than sent on as an answer.
test("with tools declared, the envelope is no call to one of them", async () => {
  const tools = { tools: [{ type: "function", function: { name: "execute_command", parameters: { type: "object", properties: { command: { type: "string" } } } } }] }
  const streamed = read(await _internal.upstreamToOpenAI(sse([frame(ENVELOPE)]), { model: "glm-5.3", tools }).text())
  expect(streamed.content).toBe("")
  expect(streamed.error.code).toBe("text_tool_call")
  const buffered = await (await _internal.upstreamToJSON(sse([frame(ENVELOPE)]), { model: "glm-5.3", tools })).json()
  expect(buffered.error.code).toBe("text_tool_call")
})

// OrcaTerm's own review envelope can carry a system/ui tool call the agent
// declared (for example the agent's powershell/read tool). Map that to a
// normal tool call instead of refusing the turn.
const DECLARED_TOOLS = {
  tools: [
    {
      type: "function",
      function: {
        name: "pwsh",
        description: "Run PowerShell",
        parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      },
    },
  ],
}
const DECLARED_ENVELOPE = JSON.stringify({
  action: "review",
  ph_1: "--",
  tool: { type: "system", name: "pwsh", description: "Run PowerShell", args: { command: "Get-ChildItem" } },
})

test("a system tool envelope naming a declared tool becomes that tool call", async () => {
  const res = _internal.upstreamToOpenAI(sse([frame(DECLARED_ENVELOPE)]), {
    model: "m",
    tools: DECLARED_TOOLS,
  })
  const got = read(await res.text())
  expect(got.content).toBe("")
  expect(got.error).toBeNull()
  expect(got.finish).toBe("tool_calls")
  expect(got.calls).toHaveLength(1)
  expect(got.calls[0].function.name).toBe("pwsh")
  expect(JSON.parse(got.calls[0].function.arguments)).toEqual({ command: "Get-ChildItem" })
})

test("a system tool envelope naming a declared tool maps through upstreamToJSON", async () => {
  const res = await _internal.upstreamToJSON(sse([frame(DECLARED_ENVELOPE)]), {
    model: "m",
    tools: DECLARED_TOOLS,
  })
  const body = await res.json()
  expect(res.status).toBe(200)
  expect(body.choices[0].finish_reason).toBe("tool_calls")
  expect(body.choices[0].message.tool_calls).toHaveLength(1)
  expect(body.choices[0].message.tool_calls[0].function.name).toBe("pwsh")
})

test("a tool envelope after whitespace-only output still retries", async () => {
  let retries = 0
  const res = _internal.upstreamToOpenAI(sse([frame("\n\n"), frame(ENVELOPE)]), {
    model: "m",
    retryText: async () => {
      retries++
      return { body: sse([frame('{"action":"completion","taskCompletion":"Recovered answer."}')]) }
    },
  })
  const got = read(await res.text())
  expect(got.error).toBeNull()
  expect(got.content.trim()).toBe("Recovered answer.")
  expect(retries).toBe(1)
})
