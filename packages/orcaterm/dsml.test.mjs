// DeepSeek can ignore the instructed JSON shape and write its native DSML
// tool call instead. When the named tool is one the request declared, it must
// reach the agent as a normal tool call, not cut the answer off as text.
import { test, expect } from "bun:test"
import { _internal } from "./index.mjs"

process.env.ORCATERM_NO_PACE = "1"

const BAR = "\uFF5C\uFF5C"
const CALL = [
  `<${BAR}DSML${BAR} calls>`,
  `<${BAR}DSML${BAR} invoke name="pwsh">`,
  `<${BAR}DSML${BAR} parameter name="command" string="true">Get-ChildItem</${BAR}DSML${BAR} parameter>`,
  `<${BAR}DSML${BAR} parameter name="description" string="true">List files</${BAR}DSML${BAR} parameter>`,
  `</${BAR}DSML${BAR} invoke>`,
  `</${BAR}DSML${BAR} calls>`,
  "",
  "```json",
  '{"action": "review", "ph_1": "--"}',
  "```",
].join("\n")

const TOOLS = {
  tools: [
    {
      type: "function",
      function: {
        name: "pwsh",
        description: "Run PowerShell",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, description: { type: "string" } },
          required: ["command"],
        },
      },
    },
  ],
}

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

for (const size of [1, 7, 50, 4096]) {
  test(`a declared-tool DSML call in ${size}-character frames becomes a tool call`, async () => {
    const res = _internal.upstreamToOpenAI(sse(pieces(CALL, size).map((p) => frame(p))), { model: "m", tools: TOOLS })
    const got = read(await res.text())
    expect(got.content).toBe("")
    expect(got.error).toBeNull()
    expect(got.finish).toBe("tool_calls")
    expect(got.calls).toHaveLength(1)
    expect(got.calls[0].function.name).toBe("pwsh")
    expect(JSON.parse(got.calls[0].function.arguments)).toEqual({
      command: "Get-ChildItem",
      description: "List files",
    })
  })
}

test("the same DSML call becomes a tool call through upstreamToJSON", async () => {
  const res = await _internal.upstreamToJSON(sse([frame(CALL)]), { model: "m", tools: TOOLS })
  const body = await res.json()
  expect(res.status).toBe(200)
  expect(body.choices[0].finish_reason).toBe("tool_calls")
  expect(body.choices[0].message.content).toBeNull()
  expect(body.choices[0].message.tool_calls).toHaveLength(1)
  expect(body.choices[0].message.tool_calls[0].function.name).toBe("pwsh")
  expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({
    command: "Get-ChildItem",
    description: "List files",
  })
})

test("prose before a declared-tool DSML call stays the answer", async () => {
  const prose = "我先看看当前目录。\n"
  const res = _internal.upstreamToOpenAI(sse([frame(prose + CALL)]), { model: "m", tools: TOOLS })
  const got = read(await res.text())
  expect(got.content).toBe(prose)
  expect(got.error).toBeNull()
  expect(got.finish).toBe("tool_calls")
  expect(got.calls).toHaveLength(1)
  expect(got.calls[0].function.name).toBe("pwsh")
})

test("a DSML call to an undeclared tool is still refused", async () => {
  const unknown = CALL.replace('name="pwsh"', 'name="other_tool"')
  const res = _internal.upstreamToOpenAI(sse([frame(unknown)]), { model: "m", tools: TOOLS })
  const got = read(await res.text())
  expect(got.calls).toEqual([])
  expect(got.error?.code).toBe("text_tool_call")
})

test("DeepSeek's pwsh alias maps to a declared powershell tool", async () => {
  const tools = {
    tools: [
      {
        type: "function",
        function: {
          name: "powershell",
          description: "Run PowerShell",
          parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
        },
      },
    ],
  }
  const res = _internal.upstreamToOpenAI(sse([frame(CALL)]), { model: "m", tools })
  const got = read(await res.text())
  expect(got.error).toBeNull()
  expect(got.finish).toBe("tool_calls")
  expect(got.calls).toHaveLength(1)
  expect(got.calls[0].function.name).toBe("powershell")
  expect(JSON.parse(got.calls[0].function.arguments)).toEqual({
    command: "Get-ChildItem",
    description: "List files",
  })
})
