import * as mod from "./multi-path-router.middleware.js"
import { check } from "../../scripts/middleware.mjs"
import { test, expect } from "bun:test"

// 1. Run standard cases.json through the magpie middleware runner
check(import.meta.dir, mod)

// 3. The schedule is opt-in: offpeak_mapping only fires inside a
// user-given offpeak window, and schedule.enabled: false turns it off.
const at = (now, schedule) => {
  const body = { model: "smart-router", messages: [] }
  const options = { schedule, mapping: { "smart-router": "plain" } }
  mod.onRequest(body, { now, options, state: {} })
  return body.model
}

test("offpeak_mapping needs an explicit offpeak window", () => {
  const mapping = { "smart-router": "cheap" }
  const sat = "2026-10-24T07:00:00Z"
  const weekend = { days: [0, 6], start: "00:00", end: "00:00", tz: 8 }
  expect(at(sat, { offpeak_mapping: mapping })).toBe("plain")
  expect(at(sat, { offpeak: weekend, offpeak_mapping: mapping })).toBe("cheap")
  expect(at(sat, { enabled: false, offpeak: weekend, offpeak_mapping: mapping })).toBe("plain")
  expect(at(sat, { enabled: false, offpeak_mapping: mapping })).toBe("plain")
})

test("a user window sets its own days, hours and offset", () => {
  const monday = { "smart-router": "cheap" }
  // Monday 2026-10-19 07:00 CST, inside 00:30-08:30 in UTC+8
  expect(at("2026-10-18T23:00:00Z", { offpeak: { start: "00:30", end: "08:30", tz: 8 }, offpeak_mapping: monday })).toBe("cheap")
  // same clock time, other offset
  expect(at("2026-10-18T23:00:00Z", { offpeak: { start: "00:30", end: "08:30", tz: -5 }, offpeak_mapping: monday })).toBe("plain")
  // Sunday is not in the window's days
  expect(at("2026-10-18T23:00:00Z", { offpeak: { days: [0], start: "00:30", end: "08:30", tz: 8 }, offpeak_mapping: monday })).toBe("plain")
  // a window crossing midnight owns the early hours of the next day
  expect(at("2026-10-18T21:00:00Z", { offpeak: { days: [0], start: "22:00", end: "06:00", tz: 8 }, offpeak_mapping: monday })).toBe("cheap")
  // several windows may be listed
  expect(at("2026-10-18T23:00:00Z", { offpeak: [{ start: "10:00", end: "11:00" }, { start: "00:30", end: "08:30" }], offpeak_mapping: monday })).toBe("cheap")
  // a malformed window never matches
  expect(at("2026-10-18T23:00:00Z", { offpeak: { start: "25:00", end: "08:30" }, offpeak_mapping: monday })).toBe("plain")
})

// 4. The schedule clock comes from the call context, not the options:
// a date in options.now must never freeze the schedule.
test("options.now does not freeze the schedule", () => {
  const weekend = { days: [0, 6], start: "00:00", end: "00:00", tz: 8 }
  const at2 = (ctxNow, optionsNow) => {
    const body = { model: "smart-router", messages: [] }
    const options = {
      now: optionsNow,
      schedule: { offpeak: weekend, offpeak_mapping: { "smart-router": "cheap" } },
      mapping: { "smart-router": "plain" },
    }
    mod.onRequest(body, { now: ctxNow, options, state: {} })
    return body.model
  }
  const sat = "2026-10-24T07:00:00Z" // Saturday 15:00 CST, inside the weekend window
  const mon = "2026-10-19T02:00:00Z" // Monday 10:00 CST, outside it
  expect(at2(sat, mon)).toBe("cheap")
  expect(at2(mon, sat)).toBe("plain")
})

// 5. The token gate counts every system prompt and tool-call arguments,
// not just Anthropic `system` and message text.
test("the token gate counts system prompts and tool-call arguments", () => {
  const big = "x".repeat(400000) // 100000 tokens at the default 64000 threshold
  const routed = (body) => {
    const b = { model: "smart-router", ...body }
    mod.onRequest(b, {
      options: {
        constraints: { tokens_gte: { threshold: 64000, target: "long" } },
        mapping: { "smart-router": "plain" },
      },
      state: {},
    })
    return b.model
  }
  // a small payload stays on the plain mapping
  expect(routed({ system: "hi", messages: [] })).toBe("plain")
  // Responses instructions (Codex's system prompt)
  expect(routed({ instructions: big, messages: [] })).toBe("long")
  // Gemini systemInstruction
  expect(routed({ systemInstruction: { parts: [{ text: big }] }, contents: [{ parts: [{ text: "hi" }] }] })).toBe("long")
  // Anthropic tool_use.input
  expect(routed({ messages: [{ role: "assistant", content: [{ type: "tool_use", id: "1", name: "t", input: { q: big } }] }] })).toBe("long")
  // Responses function_call.arguments, as an input item
  expect(routed({ input: [{ type: "function_call", call_id: "1", name: "t", arguments: big }] })).toBe("long")
  // a plain-string Responses input
  expect(routed({ input: big })).toBe("long")
})

test("mapping reads own string targets only", () => {
  const run = (model, mapping) => {
    const body = { model, messages: [] }
    mod.onRequest(body, { options: { mapping }, state: {} })
    return body.model
  }
  expect(run("constructor", { "smart-router": "plain" })).toBe("constructor")
  expect(run("__proto__", { "smart-router": "plain" })).toBe("__proto__")
  expect(run("toString", { "smart-router": "plain" })).toBe("toString")
  expect(run("toString", { "*": "plain" })).toBe("plain")
  expect(run("claude-3", { "/^claude-(.*)$/": "plain" })).toBe("plain")
  expect(run("claude-3", { "/^claude-(.*)$/": { nested: true } })).toBe("claude-3")
})
