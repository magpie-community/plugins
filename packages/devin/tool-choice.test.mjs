// Devin takes no tool_choice, so the tools it is given are what one allows:
// before this a request that named the one tool to call still gave Devin
// every tool, and it could call any of them.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { build, buildMessages, v2Chat } = _internal

const NAMES = ["alpha_tool", "beta_tool"]
const schema = { type: "object", properties: {} }
const named = (bytes) => NAMES.filter((n) => Buffer.from(bytes).includes(n))
const messages = [{ role: "user", content: "hi" }]
const chat = (tool_choice) => named(build({ messages, tools: NAMES.map((name) => ({ type: "function", function: { name, parameters: schema } })), tool_choice }, "swe-2", "k"))
const claude = (tool_choice) => named(buildMessages({ messages, tools: NAMES.map((name) => ({ name, input_schema: schema })), tool_choice }, "claude-haiku-5-5", "k"))

test("Devin is given the tools a Chat request's tool_choice allows", () => {
  for (const c of [undefined, "auto", "required"]) expect(chat(c)).toEqual(NAMES)
  expect(chat({ type: "function", function: { name: "beta_tool" } })).toEqual(["beta_tool"])
  expect(chat("none")).toEqual([])
})

test("Devin is given the tools a Messages request's tool_choice allows", () => {
  for (const c of [undefined, { type: "auto" }, { type: "any" }]) expect(claude(c)).toEqual(NAMES)
  expect(claude({ type: "tool", name: "alpha_tool" })).toEqual(["alpha_tool"])
  expect(claude({ type: "none" })).toEqual([])
})

test("OpenCode 2's named toolChoice reaches Devin", () => {
  const c = v2Chat({
    prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: NAMES.map((name) => ({ type: "function", name, inputSchema: schema })),
    toolChoice: { type: "tool", toolName: "beta_tool" },
  }, "swe-2")
  expect(named(build(c, "swe-2", "k"))).toEqual(["beta_tool"])
})
