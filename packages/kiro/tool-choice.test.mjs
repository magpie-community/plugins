// Kiro takes no tool_choice, so the tools it is given are what one allows:
// before this a request that turned tools off, or named the one tool to
// call, still gave Kiro every tool, and it could call any of them.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { buildKiro } = _internal

const tool = (name) => ({ name, description: name, input_schema: { type: "object", properties: {} } })
const sent = (more) => {
  const req = { model: "claude-opus-4.5", messages: [{ role: "user", content: "hi" }], tools: [tool("Read"), tool("Bash")], ...more }
  const s = JSON.parse(buildKiro(req, "claude-opus-4.5", "", 0)).conversationState
  return (s.currentMessage.userInputMessage.userInputMessageContext?.tools ?? []).map((t) => t.toolSpecification?.name)
}

test("Kiro is given the tools tool_choice allows", () => {
  expect(sent({})).toEqual(["Read", "Bash"])
  expect(sent({ tool_choice: { type: "auto" } })).toEqual(["Read", "Bash"])
  expect(sent({ tool_choice: { type: "any" } })).toEqual(["Read", "Bash"])
  expect(sent({ tool_choice: { type: "tool", name: "Read" } })).toEqual(["Read"])
  expect(sent({ tool_choice: { type: "none" } })).toEqual([])
})

test("the hosted web search is a tool tool_choice turns off too", () => {
  const tools = [{ type: "web_search_20250305", name: "web_search" }, tool("Read")]
  expect(sent({ tools })).toEqual(["web_search", "Read"])
  expect(sent({ tools, tool_choice: { type: "tool", name: "web_search" } })).toEqual(["web_search"])
  expect(sent({ tools, tool_choice: { type: "tool", name: "Read" } })).toEqual(["Read"])
  expect(sent({ tools, tool_choice: { type: "none" } })).toEqual([])
})
