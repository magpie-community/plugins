// A Kimi model's tool schema has a $ref beside a type written out in place.
// A $def whose three fields each name the next one is three of it, the next
// nine, and 2 KB of schema filled the memory of the plugin host. What is
// written out has a bound, shared by the tools of one request.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

// chain is $defs d0 … dn, where level(ref) makes each from a $ref to the next
const chain = (n, level, last) =>
  Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => ["d" + i, i === n ? last : level({ $ref: "#/$defs/d" + (i + 1) })]))
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))

// sent is what a request's tools come to, as they go out
const sent = (schemas) =>
  JSON.parse(_internal.moonshotTools(JSON.stringify({ tools: schemas.map((parameters, i) => ({ type: "function", function: { name: "f" + i, parameters } })) }))).tools.map((t) => JSON.stringify(t.function.parameters))

test("a chain of $defs isn't written out path by path", () => {
  // the last $def first, so each is met with those it names written out
  const defs = Object.fromEntries(Object.entries(chain(11, (r) => ({ type: "object", properties: Object.fromEntries(times(3, (i) => ["p" + i, { type: "object", ...r }])) }), { type: "object", properties: { z: { type: "string" } } })).reverse())
  const s = { type: "object", $defs: defs, properties: { a: { type: "object", $ref: "#/$defs/d0" } } }
  const out = sent([s])
  expect(out.join().length).toBeLessThan(1 << 20)
  // what isn't written out stays a $ref, with no type beside it
  expect(out.join()).toContain('{"$ref":"#/$defs/')
  expect(out.join()).not.toMatch(/"type":"object","\$ref"|"\$ref":"[^"]*","type"/)
})

test("the tools of one request share what may be written out", () => {
  const big = () => ({ type: "object", properties: Object.fromEntries(times(1500, (i) => ["r" + i, { type: "object", $ref: "#/$defs/big" }])), $defs: { big: { type: "object", description: "x".repeat(30000) } } })
  const tools = times(6, big)
  const size = JSON.stringify(tools).length
  const out = sent(tools)
  expect(out.join().length).toBeLessThan((16 << 20) + 6 * size)
  expect(out.length).toBe(6)
  // a small tool after them still has its own
  const small = { type: "object", properties: { a: { type: "object", $ref: "#/$defs/o" } }, $defs: { o: { type: "object", description: "kept" } } }
  const last = JSON.parse(sent([...times(6, big), small]).at(-1))
  expect(last.properties.a).toEqual({ type: "object", description: "kept" })
})
