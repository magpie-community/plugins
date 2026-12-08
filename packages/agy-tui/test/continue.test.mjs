import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CONTINUE_NOTE, assistantTextOf, continued } from "../continue.mjs"
import { decodeMessages, legacyView } from "../messages-in.mjs"

const thinking = (text) => ({ type: "thinking", thinking: text, signature: "s" })
const redacted = { type: "redacted_thinking", data: "x" }
const text = (value) => ({ type: "text", text: value })
const call = { id: "c1", type: "function", function: { name: "read", arguments: "{}" } }

function appended(messages, content) {
  const out = continued(messages)
  expect(out).not.toBe(messages)
  expect(out.slice(0, -1)).toEqual([...messages.slice(0, -1), { role: "assistant", content }])
  expect(out.at(-1)).toEqual({ role: "user", content: CONTINUE_NOTE })
  return out
}

function unchanged(messages) {
  const before = structuredClone(messages)
  const out = continued(messages)
  expect(out).not.toBe(messages)
  expect(out).toEqual(before)
  expect(messages).toEqual(before)
  return out
}

test("thinking and redacted_thinking before visible text do not refuse the tail", () => {
  appended([{ role: "user", content: "q" }, { role: "assistant", content: [thinking("hmm"), text("half")] }], "half")
  appended([{ role: "user", content: "q" }, { role: "assistant", content: [redacted, text("half")] }], "half")
  appended([{ role: "user", content: "q" }, { role: "assistant", content: [thinking("hmm"), redacted, text("half")] }], "half")
})

test("a last assistant with no visible text gets no note", () => {
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: [thinking("only thinking")] }])
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: "" }])
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: "   " }])
  // earlier visible text does not turn a pure-thinking last message into a continuation
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: "first" }, { role: "assistant", content: [thinking("last")] }])
})

test("consecutive text-only assistant messages are one continuation carrier", () => {
  const chat = [
    { role: "user", content: "Write a poem." },
    { role: "assistant", content: "Roses are" },
    { role: "assistant", content: "red," },
  ]
  const out = continued(chat)
  expect(out).toEqual([
    chat[0],
    { role: "assistant", content: "Roses are red," },
    { role: "user", content: CONTINUE_NOTE },
  ])
  expect(out.filter((message) => message.role === "user")).toHaveLength(2)
  expect(continued(out)).toEqual(out)
})

test("the merge keeps a space only where neither side has whitespace", () => {
  const user = { role: "user", content: "Write a poem." }
  const merged = (first, second) => continued([user, { role: "assistant", content: first }, { role: "assistant", content: second }])[1].content
  expect(merged("Roses are", "red,")).toBe("Roses are red,")
  expect(merged("Roses are ", "red,")).toBe("Roses are red,")
  expect(merged("Roses are", " red,")).toBe("Roses are red,")
  expect(merged("Roses are\n", "red,")).toBe("Roses are\nred,")
  const blocks = continued([user, { role: "assistant", content: [text("Roses are"), thinking("hmm"), text("red,")] }])
  expect(blocks[1]).toEqual({ role: "assistant", content: "Roses are red," })
})

test("the merge does not change the input array or its messages", () => {
  const chat = [
    { role: "user", content: "q" },
    { role: "assistant", content: [thinking("hmm"), text("Roses are")] },
    { role: "assistant", content: [redacted, text("red,")] },
  ]
  const before = structuredClone(chat)
  const out = continued(chat)
  expect(chat).toEqual(before)
  expect(out).not.toEqual(chat)
  expect(out[0]).toBe(chat[0])
  expect(out[1].content).toBe("Roses are red,")
  expect(out[1]).not.toBe(chat[1])
  expect(out.at(-1)).toEqual({ role: "user", content: CONTINUE_NOTE })
})

test("an unanswered call anywhere in the trailing run keeps its semantics", () => {
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: "a", tool_calls: [call] }])
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: "a", tool_calls: [call] }, { role: "assistant", content: "b" }])
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: [{ type: "tool_use", id: "t", name: "read", input: {} }] }, { role: "assistant", content: "b" }])
})

test("a non-text block in the trailing run is not carried", () => {
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }])
  unchanged([{ role: "user", content: "q" }, { role: "assistant", content: [text("a"), { type: "unknown" }] }])
})

test("a chat without the user, a last user, or any message gets no note", () => {
  unchanged([])
  unchanged([{ role: "system", content: "S" }, { role: "assistant", content: "a" }])
  unchanged([{ role: "assistant", content: "a" }])
  unchanged([{ role: "user", content: "q" }])
  unchanged([{ role: "user", content: "q" }, { role: "tool", tool_call_id: "c1", content: "x" }])
  expect(continued(null)).toBeNull()
})

test("AGY_TUI_PREFILL=0 restores the old, refused tail", () => {
  const before = process.env.AGY_TUI_PREFILL
  process.env.AGY_TUI_PREFILL = "0"
  try {
    const chat = [{ role: "user", content: "q" }, { role: "assistant", content: "half" }]
    unchanged(chat)
  } finally {
    if (before === undefined) delete process.env.AGY_TUI_PREFILL
    else process.env.AGY_TUI_PREFILL = before
  }
})

test("the legacy view of the continue-tail fixture is carried with thinking first", () => {
  const body = JSON.parse(readFileSync(new URL("./fixtures/messages/continue-tail.json", import.meta.url), "utf8"))
  const view = legacyView(decodeMessages(body), new Map())
  // decodeMessages merges the two adjacent assistant messages; legacyView
  // drops their thinking, leaving one visible assistant text.
  expect(view.map((message) => message.role)).toEqual(["user", "assistant"])
  expect(view[1].content).toEqual([text("Roses are"), text("red,")])
  expect(assistantTextOf(view[1])).toBe("Roses arered,")
  const out = appended(view, "Roses are red,")
  expect(out[1].content).toBe("Roses are red,")
  expect(out.at(-1).content).toBe(CONTINUE_NOTE)
})

test("assistantTextOf skips thinking metadata and rejects anything else", () => {
  expect(assistantTextOf({ role: "assistant", content: [thinking("x"), text("a"), text("b")] })).toBe("ab")
  expect(assistantTextOf({ role: "assistant", content: [redacted, text("a")] })).toBe("a")
  expect(assistantTextOf({ role: "assistant", content: "a" })).toBe("a")
  expect(assistantTextOf({ role: "user", content: "a" })).toBeNull()
  expect(assistantTextOf({ role: "assistant", content: [{ type: "text", text: 1 }] })).toBeNull()
  expect(assistantTextOf({ role: "assistant", content: [null] })).toBeNull()
})
