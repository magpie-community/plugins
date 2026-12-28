// Antigravity takes no $ref, so a tool's schema goes with them written out.
// A $def whose three fields each name the next one is three of it, the next
// nine, and 2 KB of schema filled the memory of the plugin host. What is
// written out has a bound, shared by the tools of one request.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { plainSchema, plainRoom } = _internal
// chain is $defs d0 … dn, where level(ref) makes each from a $ref to the next
const chain = (n, level, last) =>
  Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => ["d" + i, i === n ? last : level({ $ref: "#/$defs/d" + (i + 1) })]))
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const fields = (n, last) => ({
  type: "object",
  properties: { a: { $ref: "#/$defs/d0" } },
  $defs: chain(n, (r) => ({ type: "object", properties: Object.fromEntries(times(3, (i) => ["p" + i, { ...r }])) }), last),
})

test("a chain of $defs isn't written out path by path", () => {
  const got = plainSchema(fields(13, { type: "object", properties: { z: { type: "string" } } }))
  const out = JSON.stringify(got)
  expect(out.length).toBeLessThan(1 << 20)
  expect(out).not.toContain("$ref")
  expect(got.properties.a.type).toBe("object")
})

test("a few levels are written out whole", () => {
  const got = plainSchema(fields(3, { type: "string", description: "the end" }))
  expect(got.properties.a.properties.p2.properties.p1.properties.p0).toEqual({ type: "string", description: "the end" })
})

test("the tools of one request share what may be written out", () => {
  const room = plainRoom()
  const out = times(30, () => JSON.stringify(plainSchema(fields(8, { type: "string", description: "x".repeat(60) }), room)).length)
  expect(out[0]).toBeGreaterThan(1 << 19)
  expect(out.reduce((a, b) => a + b, 0)).toBeLessThan(16 << 20)
})
