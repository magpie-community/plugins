import { expect, test } from "bun:test"
import { chatKey, fitOf, parkedPrefixMatches } from "./index.mjs"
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

// contentKey and argsKey: the same re-encoding also changes the key order of
// image parts and other non-text content in the chat's history (plugins#3041)
const nextCall = [
  { role: "assistant", content: "", tool_calls: [{ id: "call_2", type: "function", function: { name: "bash", arguments: "{}" } }] },
  { role: "tool", tool_call_id: "call_2", content: "done" },
]
const imageChat = (url = "data:image/png;base64,AAAA", detail = "high") => [
  { role: "system", content: "be helpful" },
  { role: "user", content: [
    { type: "text", text: "inspect screenshot" },
    { type: "image_url", image_url: { url, detail }, cache_control: { type: "ephemeral" } },
    { type: "file", file: { filename: "notes.txt", file_data: "data:text/plain;base64,AAAA" } },
  ] },
]

test("image and other non-text parts match whatever order their keys came in (#3041)", () => {
  const before = imageChat()
  const after = sorted(before)
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before))
  expect(chatKey(after)).toBe(chatKey(before))
  expect(parkedPrefixMatches(before, [...after, ...nextCall])).toBe(true)

  // another image, another detail or parts in another order are still a change
  expect(chatKey(sorted(imageChat("data:image/png;base64,BBBB")))).not.toBe(chatKey(before))
  expect(parkedPrefixMatches(before, [...sorted(imageChat("data:image/png;base64,BBBB")), ...nextCall])).toBe(false)
  expect(chatKey(imageChat(undefined, "low"))).not.toBe(chatKey(before))
  const reversed = structuredClone(before)
  reversed[1].content.reverse()
  expect(chatKey(reversed)).not.toBe(chatKey(before))
})

test("object content matches whatever order its keys came in (#3041)", () => {
  const before = [{ role: "user", content: { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "high" }, extra: undefined } }]
  const after = [{ role: "user", content: { image_url: { detail: "high", url: "data:image/png;base64,AAAA" }, type: "image_url" } }]
  expect(chatKey(after)).toBe(chatKey(before))
  expect(parkedPrefixMatches(before, [...after, ...nextCall])).toBe(true)
  const changed = structuredClone(after)
  changed[0].content.image_url.detail = "low"
  expect(chatKey(changed)).not.toBe(chatKey(before))
  expect(parkedPrefixMatches(before, [...changed, ...nextCall])).toBe(false)

  const scalar = (content) => chatKey([{ role: "user", content }])
  expect(scalar(null)).toBe(scalar(""))
  expect(scalar({ a: 1 })).not.toBe(scalar({ a: "1" }))
  expect(scalar({ a: null })).not.toBe(scalar({ a: false }))
})

test("tool call arguments match whatever order their keys came in (#3041)", () => {
  const chat = (args) => [
    { role: "user", content: "read a.ts" },
    { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: args } }] },
    { role: "tool", tool_call_id: "call_1", content: "ok" },
  ]
  const before = chat('{"path":"a.ts","options":{"limit":10,"lines":[1,2]}}')
  const after = chat('{"options":{"lines":[1,2],"limit":10},"path":"a.ts"}')
  expect(chatKey(after)).toBe(chatKey(before))
  expect(parkedPrefixMatches(before, [...sorted(after), ...nextCall])).toBe(true)

  for (const changed of [
    '{"options":{"lines":[1,2],"limit":11},"path":"a.ts"}',
    '{"options":{"lines":[2,1],"limit":10},"path":"a.ts"}',
    '{"options":{"lines":[1,2],"limit":10},"path":"b.ts"}',
  ]) {
    expect(chatKey(chat(changed))).not.toBe(chatKey(before))
    expect(parkedPrefixMatches(before, [...chat(changed), ...nextCall])).toBe(false)
  }

  // arguments that aren't JSON are still compared as written
  expect(chatKey(chat("not json"))).toBe(chatKey(chat("not json")))
  expect(chatKey(chat("not json"))).not.toBe(chatKey(chat("other text")))
  // an own __proto__ key stays a key
  expect(chatKey(chat('{"b":1,"__proto__":{"x":1}}'))).toBe(chatKey(chat('{"__proto__":{"x":1},"b":1}')))
  expect(chatKey(chat('{"__proto__":{"x":1},"b":1}'))).not.toBe(chatKey(chat('{"b":1}')))
})

test("fitOf serializes empty and primitive values as JSON does", () => {
  expect(fitOf("m", [{ name: "a", description: undefined }])).toBe(fitOf("m", [{ name: "a" }]))
  expect(fitOf("m", [{ enum: ["a", undefined, null, 1, true, false] }])).toBe(fitOf("m", [{ enum: ["a", null, null, 1, true, false] }]))
  expect(fitOf("m", [{ enum: ["a", null] }])).not.toBe(fitOf("m", [{ enum: [null, "a"] }]))
  expect(fitOf("m", [{ a: null }])).not.toBe(fitOf("m", [{ a: 0 }]))
})
