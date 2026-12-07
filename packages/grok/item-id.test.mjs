import { noRealGrok } from "./nocli.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

noRealGrok()

// plugins#2150 (Kane-Kuroneko): Codex replayed an apply_patch call with its
// call_id only, and Grok answered 422 'input[1]: invalid "custom_tool_call"
// item: missing field `id`'. The same body with "id": "ctc_diag123" on
// input[1] got 200. Both are the issue's bytes.
const failing = `{
   "model": "grok/grok-4.7@500k",
   "stream": true,
   "input": [
      {"role": "user", "content": "Reply with OK."},
      {"type": "custom_tool_call", "call_id": "call_diag123", "name": "echo_text", "input": "OK"},
      {"type": "custom_tool_call_output", "call_id": "call_diag123", "output": "OK"}
   ],
   "tools": [
      {"type": "custom", "name": "echo_text", "description": "Echo a short text."}
   ]
}`
const passing = failing.replace(`{"type": "custom_tool_call", "call_id"`, `{"type": "custom_tool_call", "id": "ctc_diag123", "call_id"`)

const sent = (body) => JSON.parse(_internal.rewrite(body))

test("a replayed custom_tool_call without an id goes with the one Grok took", () => {
  const q = sent(failing)
  expect(q.input[1]).toEqual({ type: "custom_tool_call", id: "ctc_diag123", call_id: "call_diag123", name: "echo_text", input: "OK" })
  expect(q.input[2]).toEqual({ type: "custom_tool_call_output", call_id: "call_diag123", output: "OK" })
  expect(q.input[0]).toEqual({ role: "user", content: "Reply with OK." })
  // what Grok answered 200 to is what goes
  expect(q.input).toEqual(sent(passing).input)
})

test("an id the item has is kept", () => {
  expect(sent(passing).input[1].id).toBe("ctc_diag123")
  const own = JSON.stringify({ input: [{ type: "custom_tool_call", id: "ctc_theirs", call_id: "call_diag123", name: "echo_text", input: "OK" }] })
  expect(_internal.rewrite(own)).toBe(own)
})

test("a replay of the same history sends the same ids", () => {
  expect(_internal.rewrite(failing)).toBe(_internal.rewrite(failing))
  const odd = JSON.stringify({ input: [{ type: "custom_tool_call", call_id: "toolu_01:ab/c", name: "apply_patch", input: "x" }] })
  const a = sent(odd).input[0]
  expect(a.id).toMatch(/^ctc_[0-9a-f]{24}$/)
  expect(a.call_id).toBe("toolu_01:ab/c")
  expect(sent(odd).input[0].id).toBe(a.id)
})

test("every id given is unique in the request", () => {
  const q = sent(JSON.stringify({
    input: [
      { type: "custom_tool_call", id: "ctc_x", call_id: "call_q", name: "a", input: "1" },
      { type: "custom_tool_call", call_id: "call_x", name: "a", input: "2" },
      { type: "custom_tool_call", call_id: "x", name: "a", input: "3" },
      { type: "custom_tool_call", name: "a", input: "4" },
      { type: "custom_tool_call", name: "a", input: "4" },
    ],
  }))
  const ids = q.input.map((it) => it.id)
  expect(ids[0]).toBe("ctc_x")
  expect(new Set(ids).size).toBe(ids.length)
  for (const id of ids) expect(id).toMatch(/^ctc_[A-Za-z0-9_-]+$/)
  expect(q.input.map((it) => it.call_id)).toEqual(["call_q", "call_x", "x", undefined, undefined])
})

// xAI's schema requires an id on tool_search_call and tool_search_output
// too, which Codex keeps optional as it does a custom tool's call.
test("a tool search's call and output get an id", () => {
  const q = sent(JSON.stringify({
    input: [
      { type: "tool_search_call", call_id: "call_ts1", execution: "client", arguments: { query: "x" } },
      { type: "tool_search_output", call_id: "call_ts1", execution: "client", tools: [] },
    ],
  }))
  expect(q.input[0].id).toBe("tsc_ts1")
  expect(q.input[1].id).toBe("tso_ts1")
  expect(q.input.map((it) => it.call_id)).toEqual(["call_ts1", "call_ts1"])
})

// Grok's schema keeps these ids optional, so they go as the client sent them.
test("items Grok takes without an id are left as they are", () => {
  const body = JSON.stringify({
    input: [
      { type: "reasoning", summary: [], encrypted_content: "e" },
      { type: "function_call", call_id: "call_f", name: "exec_command", arguments: "{}" },
      { type: "function_call_output", call_id: "call_f", output: "ok" },
      { type: "custom_tool_call_output", call_id: "call_c", output: "ok" },
      { type: "web_search_call", action: { type: "search", query: "q" }, status: "completed" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] },
    ],
  })
  expect(_internal.rewrite(body)).toBe(body)
})
