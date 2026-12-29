import { expect, test } from "bun:test"
import { fitOf } from "./index.mjs"
import { mcpToolsOf } from "./tools.mjs"

// plugins#3041: the same tools, once as the client wrote them and once with
// every object's keys sorted, as magpie re-encodes a body when it lowers a
// group member's reply limit.
const asSent = {
  tools: [{
    type: "function",
    function: {
      name: "bash",
      description: "Run a command",
      parameters: { type: "object", required: ["command"], properties: { command: { type: "string", description: "The command" } } },
    },
  }],
}
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v

test("fitOf gives the same fit to the same tools whatever order their keys came in", () => {
  const a = fitOf("gemini-4-neon-medium", mcpToolsOf(asSent))
  const b = fitOf("gemini-4-neon-medium", mcpToolsOf(sorted(asSent)))
  expect(b).toBe(a)
})

test("fitOf still tells apart another model, another tool, a changed schema and another tool order", () => {
  const base = mcpToolsOf(asSent)
  const fit = fitOf("gemini-4-neon-medium", base)
  const other = { tools: [...asSent.tools, { type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }] }
  const changed = structuredClone(asSent)
  changed.tools[0].function.parameters.properties.command.description = "The shell command"
  const two = mcpToolsOf(other)
  expect(fitOf("gemini-4-neon-low", base)).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", two)).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", mcpToolsOf(changed))).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", [...two].reverse())).not.toBe(fitOf("gemini-4-neon-medium", two))
  // a key order change doesn't hide a real change either
  expect(fitOf("gemini-4-neon-medium", mcpToolsOf(sorted(changed)))).not.toBe(fit)
})

test("fitOf keeps an array's order inside a schema apart", () => {
  const one = { tools: [{ type: "function", function: { name: "f", parameters: { type: "object", required: ["a", "b"], properties: { a: { type: "string" }, b: { type: "string" } } } } }] }
  const two = structuredClone(one)
  two.tools[0].function.parameters.required = ["b", "a"]
  expect(fitOf("m", mcpToolsOf(two))).not.toBe(fitOf("m", mcpToolsOf(one)))
})
