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

test("group title inherits avatar via bounded longest-prefix match", () => {
  A.apply({ enabled: true, map: { "Chief": { color: "#4D6BFE", shape: "star" } } })
  const look = A.forTitle("Chief · 企微AI销售助手开发群")
  assert.equal(look.color, "#4D6BFE")
  assert.equal(look.shape, "star")
})

test("longest prefix wins over shorter keys", () => {
  A.apply({ enabled: true, map: {
    "Bot": { color: "#FF3E51", shape: "moon" },
    "Bot Manager": { color: "#10B981", shape: "sprout" },
  } })
  const look = A.forTitle("Bot Manager · project room")
  assert.equal(look.color, "#10B981")
  assert.equal(look.shape, "sprout")
})

test("exact match takes priority over prefix match", () => {
  A.apply({ enabled: true, map: {
    "My Agent": { color: "#4D6BFE", shape: "star" },
    "My Agent · group": { color: "#FF3E51", shape: "moon" },
  } })
  const exact = A.forTitle("My Agent")
  assert.equal(exact.color, "#4D6BFE")
  assert.equal(exact.shape, "star")
})

test("no arbitrary substring or unbounded matches", () => {
  A.apply({ enabled: true, map: { "Bot": { color: "#4D6BFE", shape: "star" } } })
  assert.equal(A.forTitle("Bot of Staff"), null)
  assert.equal(A.forTitle("Bot backup"), null)
  assert.equal(A.forTitle("XBot · group"), null)
})

test("punctuation boundaries are required after the prefix", () => {
  A.apply({ enabled: true, map: { "Bot": { color: "#4D6BFE", shape: "star" } } })
  assert.equal(A.forTitle("BotManager"), null)
  // inside a word a hyphen is part of the name
  assert.equal(A.forTitle("Bot-Manager"), null)
  assert.equal(A.forTitle("Bot-5 notes"), null)
  assert.notEqual(A.forTitle("Bot - group"), null)
  assert.notEqual(A.forTitle("Bot- group"), null)
  assert.notEqual(A.forTitle("Bot（群）"), null)
  assert.notEqual(A.forTitle("Bot【群】"), null)
  assert.notEqual(A.forTitle("Bot · group"), null)
  assert.notEqual(A.forTitle("Bot | group"), null)
  assert.notEqual(A.forTitle("Bot: group"), null)
  assert.notEqual(A.forTitle("Bot (group)"), null)
  assert.notEqual(A.forTitle("Bot [group]"), null)
})

test("disabled map keeps group titles at the ordinary mark", () => {
  A.apply({ enabled: false, map: { "Chief": { color: "#4D6BFE", shape: "star" } } })
  assert.equal(A.forTitle("Chief · group"), null)
})
