// Claude Code's billing line never reaches Kiro (#1774: "kiro的插件，好像都
//没有命中缓存"). Claude Code 2.1.327, with a first-party base URL (or
// _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL), and earlier versions with any
// base URL (magpie #1600, 2.1.114), open the system with a line whose cch,
// cc_prompt_id and cc_turn_index change every turn. The plugin put it at
// the head of the first message, so the request differed from its 80th
// character on, and Kiro's prefix cache missed on every call.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { buildKiro } = _internal
const sent = (r) => JSON.parse(buildKiro(r, "claude-sonnet-4.5", "", 0, "session-1")).conversationState

// the lines of two turns of one Claude Code 2.1.327 -p session, as sent
const LINES = [
  "x-anthropic-billing-header: cc_version=2.1.327.07e; cc_entrypoint=sdk-cli; cch=272b3; cc_prompt_id=23a95644-0b75-48a5-a2a6-40a92d93e453; cc_turn_origin=sdk; cc_prompt_index=0; cc_turn_index=1;",
  "x-anthropic-billing-header: cc_version=2.1.327.07e; cc_entrypoint=sdk-cli; cch=5b041; cc_prompt_id=e36ce7fa-db48-4fda-afda-157fb2cf22a3; cc_turn_origin=sdk; cc_prompt_index=0; cc_turn_index=2;",
]
const EPH = { type: "ephemeral" }
const system = (line) => [
  { type: "text", text: line },
  { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK.", cache_control: EPH },
  { type: "text", text: "\nYou are an agent working with the user toward their goals …", cache_control: EPH },
]
const first = { role: "user", content: [{ type: "text", text: "<system-reminder>\n# Environment\n…</system-reminder>" }, { type: "text", text: "What is the capital of France?" }] }
const turn1 = { model: "claude-sonnet-4.5", system: system(LINES[0]), messages: [{ ...first, content: [first.content[0], { ...first.content[1], cache_control: EPH }] }] }
const turn2 = {
  model: "claude-sonnet-4.5",
  system: system(LINES[1]),
  messages: [first, { role: "assistant", content: [{ type: "text", text: "Paris." }] },
    { role: "user", content: [{ type: "text", text: "<system-reminder>\n<total_tokens>15000000 tokens left</total_tokens>\n</system-reminder>" }, { type: "text", text: "And of Italy?", cache_control: EPH }] }],
}

test("the next turn's request begins with this turn's, word for word", () => {
  const a = sent(turn1)
  const b = sent(turn2)
  // the instructions' own turn, then turn 1's question, as turn 1 sent them
  expect(b.history.slice(0, 2)).toEqual(a.history)
  expect(b.history[2].userInputMessage.content).toBe(a.currentMessage.userInputMessage.content)
  expect(a.history[0].userInputMessage.content.startsWith("You are a Claude agent, built on Anthropic's Claude Agent SDK.\n\n")).toBe(true)
})

test("the line goes, and only the line", () => {
  for (const s of [LINES[0], [{ type: "text", text: LINES[0] }], [{ type: "text", text: LINES[0] + "\nKeep it short." }], LINES[0] + "\nKeep it short."]) {
    const body = buildKiro({ model: "claude-sonnet-4.5", system: s, messages: [{ role: "user", content: "hi" }] }, "claude-sonnet-4.5", "", 0)
    expect(body).not.toContain("x-anthropic-billing-header")
    expect(body).not.toContain("cch=")
    const state = JSON.parse(body).conversationState
    expect(state.currentMessage.userInputMessage.content).toBe("hi")
    // a system of the line alone is no system at all
    expect(state.history?.[0].userInputMessage.content).toBe(JSON.stringify(s).includes("Keep it short.") ? "Keep it short." : undefined)
  }
  // a mention of it anywhere but the head of a block is the caller's text
  const quoted = "Explain this header:\nx-anthropic-billing-header: cc_version=1;"
  const body = sent({ model: "claude-sonnet-4.5", system: quoted, messages: [{ role: "user", content: "hi" }] })
  expect(body.history[0].userInputMessage.content).toBe(quoted)
})

test("the instructions' marks still reach Kiro with the line gone", () => {
  const u = sent(turn2).history[0].userInputMessage
  expect(u.cachePoint).toEqual({ type: "default" })
})
