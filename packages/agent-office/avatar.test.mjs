import { test } from "bun:test"
import assert from "node:assert/strict"
import "./page/avatar.js"

const A = globalThis.AgentOfficeAvatar

test("avatar overrides are off by default", () => {
  A.apply(null)
  assert.equal(A.forTitle("My Agent"), null)
})

test("a valid enabled map returns the configured color and shape", () => {
  A.apply({ enabled: true, map: { "My Agent": { color: "#4D6BFE", shape: "star" } } })
  const look = A.forTitle("My Agent")
  assert.equal(look.color, "#4D6BFE")
  assert.equal(look.shape, "star")
  assert.ok(look.clip.startsWith("polygon("))
})

test("title matching ignores case and repeated whitespace", () => {
  A.apply({ enabled: true, map: { "My Agent": { color: "#10B981", shape: "sprout" } } })
  assert.equal(A.forTitle("  my   agent ").shape, "sprout")
})

test("an unknown shape keeps the color and falls back to no clip", () => {
  A.apply({ enabled: true, map: { "My Agent": { color: "#FF3E51", shape: "unknown" } } })
  const look = A.forTitle("My Agent")
  assert.equal(look.color, "#FF3E51")
  assert.equal(look.clip, "")
})

test("an unknown shape without a color keeps the ordinary mark", () => {
  A.apply({ enabled: true, map: { "My Agent": { shape: "unknown" } } })
  assert.equal(A.forTitle("My Agent"), null)
})

test("prototype shape names do not resolve to inherited clips", () => {
  A.apply({ enabled: true, map: { "My Agent": { color: "#4D6BFE", shape: "toString" } } })
  const look = A.forTitle("My Agent")
  assert.equal(look.clip, "")
  assert.equal(look.shape, "toString")
})

test("prototype keys are not treated as configured titles", () => {
  A.apply({ enabled: true, map: {} })
  assert.equal(A.forTitle("toString"), null)
  assert.equal(A.forTitle("constructor"), null)
})

test("missing, disabled, array and malformed maps stay off", () => {
  for (const value of [null, {}, { enabled: false, map: { "My Agent": { shape: "star" } } }, { enabled: true }, { enabled: true, map: [] }, { enabled: true, map: "bad" }]) {
    A.apply(value)
    assert.equal(A.forTitle("My Agent"), null)
  }
})
