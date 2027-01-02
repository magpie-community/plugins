// The instructions go to Kiro as a turn of their own (#1774: the plugin
// still cost more than kiro2cc-proxy). Kiro's cache is read up to a
// message's end. At the head of the first message, the instructions ended
// with that message, so a one-off call (a title, a subagent's first turn,
// a new conversation) never read what an earlier call with the same
// instructions had cached. kiro2cc-proxy and AIClient2API send them as a
// user turn answered "I will follow these instructions.".
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { buildKiro, responsesBody } = _internal
const MODEL = "claude-sonnet-4.5"
const sent = (r, budget = 0, conversation) => JSON.parse(buildKiro(r, MODEL, "", budget, conversation)).conversationState
const ACK = "I will follow these instructions."
const SYSTEM = [
  { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.327.07e; cc_entrypoint=cli; cch=272b3;" },
  { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
  { type: "text", text: "\nYou are an interactive agent that helps users with software engineering tasks." },
]
const one = (question, conversation) => sent({ model: MODEL, system: SYSTEM, messages: [{ role: "user", content: question }] }, 0, conversation)

test("one-off calls with the same instructions open with the same turn, whatever they ask", () => {
  const a = one("Summarize this conversation in a title", "c1")
  const b = one("What is 2+2?", "c2")
  expect(a.history).toEqual([
    { userInputMessage: { content: "You are Claude Code, Anthropic's official CLI for Claude.\n\n\nYou are an interactive agent that helps users with software engineering tasks.", modelId: MODEL, origin: "AI_EDITOR" } },
    { assistantResponseMessage: { content: ACK } },
  ])
  expect(b.history).toEqual(a.history)
  expect(a.currentMessage.userInputMessage.content).toBe("Summarize this conversation in a title")
  expect(b.currentMessage.userInputMessage.content).toBe("What is 2+2?")
})

test("the next turn keeps the instructions' turn and this turn's question as sent", () => {
  const q = { role: "user", content: [{ type: "text", text: "<system-reminder>\n# Environment\n…</system-reminder>" }, { type: "text", text: "list the files" }] }
  const a = sent({ model: MODEL, system: SYSTEM, messages: [q] })
  const b = sent({ model: MODEL, system: SYSTEM, messages: [q, { role: "assistant", content: "a.txt" }, { role: "user", content: "and their sizes?" }] })
  expect(b.history.slice(0, 2)).toEqual(a.history)
  expect(b.history[2].userInputMessage).toEqual(a.currentMessage.userInputMessage)
  expect(b.history[3].assistantResponseMessage.content).toBe("a.txt")
})

test("a thinking budget opens the instructions' turn, and a budget alone is one", () => {
  const s = sent({ model: MODEL, system: "Be brief.", messages: [{ role: "user", content: "hi" }] }, 20000)
  expect(s.history[0].userInputMessage.content).toBe("<thinking_mode>enabled</thinking_mode><max_thinking_length>20000</max_thinking_length>\nBe brief.")
  const alone = sent({ model: MODEL, messages: [{ role: "user", content: "hi" }] }, 20000)
  expect(alone.history).toEqual([
    { userInputMessage: { content: "<thinking_mode>enabled</thinking_mode><max_thinking_length>20000</max_thinking_length>", modelId: MODEL, origin: "AI_EDITOR" } },
    { assistantResponseMessage: { content: ACK } },
  ])
})

test("no instructions, no turn for them", () => {
  for (const system of [undefined, "", [], [SYSTEM[0]]]) {
    const s = sent({ model: MODEL, system, messages: [{ role: "user", content: "hi" }] })
    expect(s.history).toBeUndefined()
    expect(s.currentMessage.userInputMessage.content).toBe("hi")
  }
})

test("the IDE's CreateResponse arm gets them at the head of the first message, as the IDE sends them", () => {
  const r = { model: MODEL, system: "Be brief.", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "again" }] }
  const body = responsesBody(JSON.parse(buildKiro(r, MODEL, "", 0, "c1")))
  expect(body.input).toEqual([
    { role: "user", content: "Be brief.\n\nhi" },
    { role: "assistant", content: "hello" },
    { role: "user", content: "again" },
  ])
  // and a conversation with none is sent as it is
  const plain = responsesBody(JSON.parse(buildKiro({ model: MODEL, messages: r.messages }, MODEL, "", 0, "c1")))
  expect(plain.input).toEqual([
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
    { role: "user", content: "again" },
  ])
})
