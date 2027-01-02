// package.json's "hooksRead": "last" tells magpie that the gateway's hooks
// need no more of a conversation than its last item, so magpie hands them
// no more than that. What they keep of a request must then be the same as
// from the whole one.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createTracker } from "./lib/track.mjs"

const tools = [{ name: "Bash" }]
const shell = { functionDeclarations: [{ name: "run_shell_command" }] }

// each: protocol, the conversation's key, the rest of the request, its items,
// and what its last item says of the session
const cases = {
  "Anthropic, a question": ["anthropic", "messages", { tools, system: "s" }, [
    { role: "user", content: "first" },
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "Bash", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] },
    { role: "user", content: "next" },
  ], { turn: "user", turns: 1, steps: 0 }],
  "Anthropic, a tool's result": ["anthropic", "messages", { tools }, [
    { role: "user", content: "first" },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] },
  ], { turn: "tool", turns: 0, steps: 1 }],
  "Chat, a tool's result": ["chat", "messages", { functions: tools }, [
    { role: "user", content: "first" },
    { role: "tool", tool_call_id: "a", content: "ok" },
  ], { turn: "tool", turns: 0, steps: 1 }],
  "Chat, without tools": ["chat", "messages", {}, [
    { role: "tool", tool_call_id: "a", content: "ok" },
    { role: "user", content: "next" },
  ], { turn: "user", turns: 1, steps: 0, tools: false }],
  "Responses, a call's output": ["responses", "input", { tools }, [
    { type: "message", role: "user", content: "first" },
    { type: "function_call_output", call_id: "a", output: "ok" },
  ], { turn: "tool", turns: 0, steps: 1 }],
  "Responses, a question": ["responses", "input", { tools }, [
    { type: "function_call_output", call_id: "a", output: "ok" },
    { type: "message", role: "user", content: "next" },
  ], { turn: "user", turns: 1, steps: 0 }],
  "Gemini, a tool's result": ["gemini", "contents", { config: { tools: [shell] } }, [
    { role: "user", parts: [{ text: "first" }] },
    { role: "user", parts: [{ functionResponse: { name: "run_shell_command" } }] },
  ], { turn: "tool", turns: 0, steps: 1 }],
}

// seen is what the page shows of a session after one request and its reply
function seen(body, protocol) {
  const t = createTracker()
  const ctx = { origin: "local", protocol, agent: "cursor", session: "s1", cwd: "/x/app", model: "m", query: "next", state: {} }
  const now = 1_700_000_000_000
  ctx.state.office = t.request(body, ctx, now)
  const during = t.snapshot(now + 1000)
  t.response({ text: "done" }, ctx, now + 2000, true)
  return { session: { ...t.sessions.get(ctx.state.office) }, during, after: t.snapshot(now + 3000) }
}

test("the package says its hooks read the last item only", () => {
  const pj = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pj.magpie.hooksRead).toBe("last")
})

for (const [name, [protocol, key, rest, items, want]] of Object.entries(cases)) {
  test(`${name}: the last item says as much as the whole conversation`, () => {
    const whole = seen({ model: "m", ...rest, [key]: items }, protocol)
    const last = seen({ model: "m", ...rest, [key]: items.slice(-1) }, protocol)
    expect(last).toEqual(whole)
    expect(whole.session).toMatchObject({ tools: true, ...want })
  })
}
