// Each loop of $refs found in a tool's schema was looked for from its first
// schema again, so 200 KB with 1,500 loops was read 1,500 times over, and
// every agent waited on the plugin host meanwhile. The search goes on from
// where the last loop was found.
import "./network.mjs"
import assert from "node:assert/strict"
import test from "./serial.mjs"
import { breakRefLoops, refWork } from "../lib/ref-loops.mjs"

const times = (n, f) => Array.from({ length: n }, (_, i) => f(i))

test("a schema of many loops isn't read again for each of them", () => {
  const s = {
    type: "object",
    properties: Object.fromEntries(times(1500, (i) => ["l" + i, { $ref: "#/$defs/l" + i }])),
    $defs: Object.fromEntries(times(1500, (i) => ["l" + i, { type: "object", properties: { next: { $ref: "#/$defs/l" + i } }, required: ["next"] }])),
  }
  const real = Object.entries
  let reads = 0
  let r
  Object.entries = (o) => (reads++, real(o))
  try {
    r = breakRefLoops(s)
  } finally {
    Object.entries = real
  }
  assert.equal(r.changed, true)
  assert.equal(r.schema.$defs.l0.required, undefined)
  assert.equal(breakRefLoops(r.schema).changed, false)
  assert.ok(reads < 30_000, `${reads} reads`)
})

test("a request's schemas past the work a request may take go as they came", () => {
  const loop = { type: "object", properties: { next: { $ref: "#" } }, required: ["next"] }
  const work = refWork()
  assert.equal(breakRefLoops(loop, work).changed, true)
  work.left = 5
  const r = breakRefLoops(loop, work)
  assert.equal(r.changed, false)
  assert.equal(r.schema, loop)
})
