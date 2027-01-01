// Vibe takes no tool_choice, so the tools it is given are what one allows:
// before this a request that turned tools off, or named the one tool to
// call, still gave Vibe every tool, and it could call any of them.
import { expect, test } from "bun:test"
import { toolsOf } from "./anthropic.mjs"

const tools = ["Read", "my.tool"].map((name) => ({ name, input_schema: { type: "object" } }))
const given = (tool_choice) => toolsOf({ tools, tool_choice }).list.map((t) => t.name)

test("Vibe is given the tools tool_choice allows", () => {
  for (const c of [undefined, { type: "auto" }, { type: "any" }]) expect(given(c)).toEqual(["Read", "my_tool"])
  expect(given({ type: "tool", name: "my.tool" })).toEqual(["my_tool"])
  expect(given({ type: "none" })).toEqual([])
})
