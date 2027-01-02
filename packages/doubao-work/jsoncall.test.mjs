// plugins#1114, the sibling of qoder's #1113: a reply that is one JSON
// object in OpenAI's own wire shape, {"tool_calls":[{"name","arguments"}]},
// written as text, went out as the answer with "stop". The object is the
// issue's, byte for byte; it is now those calls, finished tool_calls, and
// it is never shown as text while the reply streams. JSON in prose or code,
// an empty list and one that can't be read stay text.
import { expect, test } from "bun:test"
import { CUT_SHORT, UNREADABLE, heldFrom, parse, repairJson } from "./prompt.mjs"
import { Streamer, completion, sse } from "./openai.mjs"
import { createPlugin } from "./index.mjs"

const BARE = '{"tool_calls":[{"name":"read_file","arguments":{"path":"a.go"}},{"name":"viking_search","arguments":{"query":"x"}}]}'
const CALLS = [["read_file", { path: "a.go" }], ["viking_search", { query: "x" }]]
let n = 0
const id = () => "call_" + ++n
const named = (calls) => calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])

test("a bare {\"tool_calls\":[…]} reply is its calls", () => {
  const p = parse(BARE, id)
  expect(named(p.calls)).toEqual(CALLS)
  expect(p.text).toBe("")
  // after a line of text, and with arguments as a JSON string (OpenAI's own)
  const q = parse('I will read it.\n  {"tool_calls": [{"type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.go\\"}"}}]}\n', id)
  expect(named(q.calls)).toEqual([CALLS[0]])
  expect(q.text).toBe("I will read it.")
  const c = completion({ id: "x", model: "m", final: { text: BARE }, promptTokens: 1, newId: id })
  expect(c.choices[0].finish_reason).toBe("tool_calls")
  expect(c.choices[0].message.content).toBeNull()
  expect(named(c.choices[0].message.tool_calls)).toEqual(CALLS)
})

test("JSON that isn't such an object stays text", () => {
  for (const t of [
    'The API answers {"tool_calls":[{"name":"a","arguments":{}}]} here.',
    '```json\n' + BARE + '\n```',
    '{"tool_calls":[]}',
    '{"tool_calls":[{"name":"","arguments":{}}]}',
    '{"tool_calls":[{"name":"a","arguments":"not json"}]}',
    '{"other":1}',
    '{"tool_calls":[{"name":"a","arguments":{"x":1}}',
  ]) {
    const p = parse(t, id)
    expect(p.calls).toEqual([])
    expect(p.text).toBe(t)
  }
})

test("the object is held, never shown, while the reply streams", () => {
  const st = new Streamer()
  const full = "Reading.\n" + BARE
  let shown = ""
  for (let k = 1; k <= full.length; k++) shown += st.update({ text: full.slice(0, k) }).content ?? ""
  expect(shown).toBe("Reading.\n")
  const f = st.finish({ text: full }, id)
  expect(f.content).toBe("")
  expect(named(f.calls)).toEqual(CALLS)
  // a line that only began like one is shown once it isn't
  expect(heldFrom('{"tool')).toBe(0)
  expect(heldFrom('a\n{"to')).toBe(2)
  expect(heldFrom('{"total": 3}')).toBe(12)
  const st2 = new Streamer()
  let out = ""
  const t = '{"total": 3}'
  for (let k = 1; k <= t.length; k++) out += st2.update({ text: t.slice(0, k) }).content ?? ""
  out += st2.finish({ text: t }, id).content
  expect(out).toBe(t)
  // in code it is text as it comes
  expect(heldFrom("```\n" + BARE)).toBe(4 + BARE.length)
})

const SHELL = {
  type: "function",
  function: {
    name: "shell",
    parameters: { type: "object", properties: { command: { type: "array", items: { type: "string" } } }, required: ["command"] },
  },
}
const GREP = {
  type: "function",
  function: {
    name: "grep",
    parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  },
}
const TOOLS = [SHELL, GREP]

test("#2790: mends all three fixtures with no stray text, and enforces repair bounds", () => {
  const p1 = parse('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}]}}', id)
  expect(named(p1.calls)).toEqual([["shell", { command: ["ls"] }]])
  expect(p1.text).toBe("")
  expect(p1.broken).toBeNull()

  const p2 = parse('{"tool_calls":[{"name":"grep","arguments":{"pattern":"\\d+\\.mjs$"}}]}', id)
  expect(named(p2.calls)).toEqual([["grep", { pattern: "\\d+\\.mjs$" }]])
  expect(p2.text).toBe("")
  expect(p2.broken).toBeNull()

  const p3 = parse('<tool_call>\n{"name":"shell","arguments":{"command":["ls"]}}\n</tool_ca', id)
  expect(named(p3.calls)).toEqual([["shell", { command: ["ls"] }]])
  expect(p3.text).toBe("")
  expect(p3.broken).toBeNull()

  // Missing closing brackets repaired only when declared tool & required args match
  const p4 = parse('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}', id, { tools: TOOLS })
  expect(named(p4.calls)).toEqual([["shell", { command: ["ls"] }]])
  expect(p4.broken).toBeNull()

  // Unknown tool, non-object args, missing required arg, or >6 bracket fixes refused
  expect(parse('{"tool_calls":[{"name":"other","arguments":{"command":["ls"]}}]}}', id, { tools: TOOLS }).broken).toBe("unreadable")
  expect(parse('{"tool_calls":[{"name":"shell","arguments":{}}]}}', id, { tools: TOOLS }).broken).toBe("unreadable")
  expect(parse('{"tool_calls":[{"name":"shell","arguments":"ls"}]}}', id, { tools: TOOLS }).broken).toBe("unreadable")
  expect(repairJson('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}}}}}}}}', true)).toBeNull()

  // Never closes replies cut inside a string, after a key/comma, or inside arguments
  for (const cut of [
    '{"tool_calls":[{"name":"shell","arguments":{"command":["rm","-rf","/tmp/a"',
    '{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]',
    '{"tool_calls":[{"name":"shell","arguments":',
    '{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}},',
    '<tool_call>{"name":"shell","arguments":{"command":["unterminated',
  ]) {
    const p = parse(cut, id, { tools: TOOLS })
    expect(p.calls).toEqual([])
    expect(p.broken).toBe("cut")
  }
})

test("#2790: retries once unseen on broken call, and ends with 502 CUT_SHORT/UNREADABLE if still broken", async () => {
  expect(() =>
    completion({
      id: "c1", model: "auto", promptTokens: 10, newId: id, tools: TOOLS,
      final: { text: '<tool_call>{"name":"shell","arguments":{"command":["rm"' },
    }),
  ).toThrow(CUT_SHORT)

  expect(() =>
    completion({
      id: "c2", model: "auto", promptTokens: 10, newId: id, tools: TOOLS,
      final: { text: "<tool_call>not json</tool_call>" },
    }),
  ).toThrow(UNREADABLE)

  // Retry once unseen through plugin fetch (streaming) -> succeeds on 2nd try
  const replies1 = [
    '<tool_call>{"name":"shell","arguments":{"command":["rm"',
    '<tool_call>{"name":"shell","arguments":{"command":["ls"]}}</tool_call>',
  ]
  let n1 = 0
  const p1 = createPlugin({
    doubao: {
      ask: async (_prompt, { onUpdate }) => {
        const text = replies1[n1++]
        onUpdate?.({ text })
        return { text }
      },
      modelList: () => ({ auto: { name: "自动" } }),
      tableAt: 1,
    },
    newId: id,
  })
  const loader1 = await p1.auth.loader()
  const r1 = await loader1.fetch("https://doubao-work.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "auto", stream: true, tools: TOOLS, messages: [{ role: "user", content: "ls" }] }),
  })
  expect(r1.status).toBe(200)
  const sseText = await r1.text()
  expect(n1).toBe(2)
  expect(sseText).toContain('"finish_reason":"tool_calls"')
  expect(sseText).toContain('"name":"shell"')

  // Both tries cut short -> HTTP 502 with CUT_SHORT contract message (unseen before 200 stream)
  let n2 = 0
  const p2 = createPlugin({
    doubao: {
      ask: async (_prompt, { onUpdate }) => {
        n2++
        const text = '<tool_call>{"name":"shell","arguments":{"command":["rm"'
        onUpdate?.({ text })
        return { text }
      },
      modelList: () => ({ auto: { name: "自动" } }),
      tableAt: 1,
    },
    newId: id,
  })
  const loader2 = await p2.auth.loader()
  const r2 = await loader2.fetch("https://doubao-work.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "auto", stream: true, tools: TOOLS, messages: [{ role: "user", content: "ls" }] }),
  })
  expect(r2.status).toBe(502)
  expect(n2).toBe(2)
  const err2 = await r2.json()
  expect(err2.error.message).toContain(CUT_SHORT)

  await expect(
    sse({
      id: "s1", model: "auto", newId: id, tools: TOOLS,
      ask: async (onUpdate) => {
        const text = "<tool_call>not json</tool_call>"
        onUpdate({ text })
        return { text }
      },
    }),
  ).rejects.toThrow(UNREADABLE)
})

test("a mended call to 写入, with 读取 offered, is a call to a tool it wasn't given", () => {
  const fn = (name) => ({ type: "function", function: { name, parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } })
  // one bracket too many, so the payload is read mended
  const call = (name, ...offered) => {
    const p = parse(`{"tool_calls":[{"name":"${name}","arguments":{"path":"a"}}]}}`, id, { tools: offered.map(fn) })
    return p.broken ?? p.calls.map((c) => c.function.name).join()
  }
  expect(call("write", "读取", "read")).toBe("unreadable")
  expect(call("写入", "读取", "read")).toBe("unreadable")
  expect(call("写入", "读取", "写入")).toBe("写入")
  expect(call("读取", "读取", "写入")).toBe("读取")
  expect(call("写入2", "读取2")).toBe("unreadable")
  expect(call("读取2", "读取_2", "读取2_")).toBe("unreadable")
  expect(call("读取-2", "写入_2", "读取_2")).toBe("读取_2")
  expect(call("Read-File", "读取", "read_file")).toBe("read_file")
})
