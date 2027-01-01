// A Google model's tool schema has a $ref to a part of itself written out.
// Three fields that each name the next part are three of it, then nine, and
// 2 KB of schema filled the memory of the plugin host. What is written out
// has a bound, shared by the tools of one request.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { googleSchema, googleRoom } = _internal
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const parts = (n, last) => ({
  type: "object",
  properties: {
    a: { $ref: "#/properties/x/d0" },
    x: Object.fromEntries(times(n + 1, (i) => ["d" + i, i === n ? last : { type: "object", properties: Object.fromEntries(times(3, (j) => ["p" + j, { $ref: "#/properties/x/d" + (i + 1) }])) }])),
  },
})

test("parts that name each other aren't written out path by path", () => {
  const s = parts(12, { type: "object", properties: { z: { type: "string" } } })
  const got = googleSchema(s)
  expect(JSON.stringify(got).length).toBeLessThan(1 << 20)
  expect(JSON.stringify(got.properties.a)).not.toContain("$ref")
  expect(got.properties.a.type).toBe("object")
})

test("a few levels are written out whole", () => {
  const got = googleSchema(parts(3, { type: "string", description: "the end" }))
  expect(got.properties.a.properties.p2.properties.p1.properties.p0).toEqual({ type: "string", description: "the end" })
})

test("the tools of one request share what may be written out", () => {
  const room = googleRoom()
  const s = () => parts(8, { type: "string", description: "x".repeat(60) })
  const out = times(30, () => JSON.stringify(googleSchema(s(), room)).length)
  expect(out[0]).toBeGreaterThan(1 << 19)
  expect(out.reduce((a, b) => a + b, 0)).toBeLessThan(16 << 20)
})
