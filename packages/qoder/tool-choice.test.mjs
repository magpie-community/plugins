// Qoder takes no tool_choice, so the tools it is given are what one allows:
// before this a request that named the one tool to call still gave Qoder
// every tool, and it could call any of them.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { formatted, qoderBody } = _internal

const tool = (name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } })
const chat = (tool_choice) => ({ messages: [{ role: "user", content: "hi" }], tools: [tool("read_file"), tool("run")], tool_choice })
const body = (tool_choice) => qoderBody(chat(tool_choice), { key: "m" })
const sent = (tool_choice) => (body(tool_choice).tools ?? []).map((t) => t.function.name)

test("Qoder is given the tools tool_choice allows", () => {
  for (const c of [undefined, "auto", "required"]) expect(sent(c)).toEqual(["read_file", "run"])
  expect(sent({ type: "function", function: { name: "read_file" } })).toEqual(["read_file"])
  expect(sent("none")).toEqual([])
})

test("a named tool is one Qoder is told to call", () => {
  const told = (c) => JSON.stringify(body(c).messages[0]).includes("You must call an available function")
  expect(told("auto")).toBe(false)
  expect(told("required")).toBe(true)
  expect(told({ type: "function", function: { name: "read_file" } })).toBe(true)
})

test("a structured answer's own tool is still the one asked for", () => {
  const f = formatted({
    messages: [{ role: "user", content: "hi" }],
    response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object", properties: { a: { type: "string" } } } } },
  })
  expect((qoderBody(f, { key: "m" }).tools ?? []).length).toBe(1)
})
