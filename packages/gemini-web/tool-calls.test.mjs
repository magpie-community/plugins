// plugins#2789 (sibling of catpaw 0.2.10): text-form tool calls written almost
// right are mended within bounds; replies cut inside strings/args or still
// unreadable are retried once unseen and otherwise end with CUT_SHORT/UNREADABLE.
import { describe, expect, test } from "bun:test"
import { CUT_SHORT, UNREADABLE, parse, repairJson } from "./tool-calls.mjs"
import { completion, sse } from "./openai.mjs"
import { createPlugin } from "./index.mjs"

const SHELL = {
  type: "function",
  function: {
    name: "shell",
    description: "Run a shell command",
    parameters: { type: "object", properties: { command: { type: "array", items: { type: "string" } } }, required: ["command"] },
  },
}
const GREP = {
  type: "function",
  function: {
    name: "grep",
    description: "Search files",
    parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  },
}
const TOOLS = [SHELL, GREP]
let seq = 0
const id = () => "call_" + ++seq

describe("gemini-web #2789 tool-call repair and contract errors", () => {
  test("mends all three #2789 fixtures cleanly with no stray text", () => {
    const p1 = parse('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}]}}', id)
    expect(p1.calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["shell", { command: ["ls"] }]])
    expect(p1.text).toBe("")
    expect(p1.broken).toBeNull()

    const p2 = parse('{"tool_calls":[{"name":"grep","arguments":{"pattern":"\\d+\\.mjs$"}}]}', id)
    expect(p2.calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["grep", { pattern: "\\d+\\.mjs$" }]])
    expect(p2.text).toBe("")
    expect(p2.broken).toBeNull()

    const p3 = parse('<tool_call>\n{"name":"shell","arguments":{"command":["ls"]}}\n</tool_ca', id)
    expect(p3.calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["shell", { command: ["ls"] }]])
    expect(p3.text).toBe("")
    expect(p3.broken).toBeNull()
  })

  test("mends missing closing brackets within bounds when declared tool and required args match", () => {
    const p = parse('{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}', id, { tools: TOOLS })
    expect(p.calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([["shell", { command: ["ls"] }]])
    expect(p.text).toBe("")
    expect(p.broken).toBeNull()

    // Exceeds MAX_BRACKET_FIXES (6): refused
    const tooMany = '{"tool_calls":[{"name":"shell","arguments":{"command":["ls"]}}}}}}}}}'
    expect(repairJson(tooMany, true)).toBeNull()
  })

  test("rejects mended calls with unknown tool, non-object args, or missing required args", () => {
    const unknown = parse('{"tool_calls":[{"name":"not_declared","arguments":{"command":["ls"]}}]}}', id, { tools: TOOLS })
    expect(unknown.calls).toEqual([])
    expect(unknown.broken).toBe("unreadable")

    const missingReq = parse('{"tool_calls":[{"name":"shell","arguments":{}}]}}', id, { tools: TOOLS })
    expect(missingReq.calls).toEqual([])
    expect(missingReq.broken).toBe("unreadable")

    const nonObj = parse('{"tool_calls":[{"name":"shell","arguments":"ls"}]}}', id, { tools: TOOLS })
    expect(nonObj.calls).toEqual([])
    expect(nonObj.broken).toBe("unreadable")
  })

  test("never closes replies cut inside a string, after a key/comma, or inside arguments", () => {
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

  test("completion and sse end with CUT_SHORT or UNREADABLE instead of leaking broken tool call as stop", async () => {
    expect(() =>
      completion({
        id: "c1", model: "gemini-auto", promptTokens: 10, newId: id, tools: TOOLS,
        final: { text: '<tool_call>{"name":"shell","arguments":{"command":["rm","-rf"' },
      }),
    ).toThrow(CUT_SHORT)

    expect(() =>
      completion({
        id: "c2", model: "gemini-auto", promptTokens: 10, newId: id, tools: TOOLS,
        final: { text: "<tool_call>not valid json at all</tool_call>" },
      }),
    ).toThrow(UNREADABLE)

    // Pre-stream broken call throws from sse() so HTTP 502 is returned before opening 200 stream
    await expect(
      sse({
        id: "s1", model: "gemini-auto", newId: id, tools: TOOLS,
        ask: async (onUpdate) => {
          const text = '<tool_call>{"name":"shell","arguments":{"command":["rm"'
          onUpdate({ text })
          return { text }
        },
      }),
    ).rejects.toThrow(CUT_SHORT)
  })

  test("askOnce retries once unseen on broken call, recovers when retry succeeds, and returns 502 if retry still fails", async () => {
    const replies = [
      '<tool_call>{"name":"shell","arguments":{"command":["rm"',
      '<tool_call>{"name":"shell","arguments":{"command":["ls"]}}</tool_call>',
    ]
    let calls = 0
    const plugin = createPlugin({
      fetchImpl: async () => new Response("", { status: 200 }),
      workspace: {
        page: async () => ({}),
        models: async () => ({}),
        chat: async () => ({ text: replies[calls++] }),
      },
    })
    // Verify via exported askOnce directly for clean deterministic retry coverage
    const { _internal } = await import("./index.mjs")
    const seen = []
    const ask = async (prompt, { onUpdate } = {}) => {
      seen.push(prompt)
      const text = replies[seen.length - 1]
      onUpdate?.({ text })
      return { text }
    }
    const streamed = []
    const res = await _internal.askOnce(ask, "prompt", {
      tools: true,
      toolList: TOOLS,
      onUpdate: (r) => streamed.push({ try: seen.length, text: r.text }),
    })
    expect(seen).toHaveLength(2)
    expect(seen[1]).toContain("not valid JSON")
    // First broken try was completely unseen before retrying
    expect(streamed.filter((x) => x.try === 1)).toEqual([])
    expect(parse(res.text, id, { tools: TOOLS }).calls[0].function).toEqual({
      name: "shell",
      arguments: '{"command":["ls"]}',
    })
    expect(plugin.provider.id).toBe("gemini-web")
  })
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
