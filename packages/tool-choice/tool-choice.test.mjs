import { expect, test, spyOn } from "bun:test"
import { check, run } from "../../scripts/middleware.mjs"
import * as mod from "./tool-choice.middleware.js"

check(import.meta.dir, mod)

const tools = ["read", "write"].map(name => ({ name, input_schema: { type: "object" } }))
const any = { type: "any" }
const none = { type: "none" }
const named = { type: "tool", name: "read" }
const call = name => ({ type: "tool_use", name, id: "call_" + name, input: {} })
const message = (content, stop_reason = "end_turn") => ({ type: "message", content, stop_reason })
const sample = (id, choice = any, model = "small") => ({
  provider: { id, model },
  request: { tools, tool_choice: choice },
})

test("a whole reply teaches only this provider, model and constraint", async () => {
  const c = sample("whole", named)
  const response = message([call("write")], "tool_use")
  expect(await run(mod, { ...c, response })).toEqual({ request: c.request, response })
  for (const other of [sample("next", named), sample("whole", named, "large"),
    sample("whole"), sample("whole", { ...named, disable_parallel_tool_use: true })]) {
    expect((await run(mod, other)).request).toEqual(other.request)
  }
  expect((await run(mod, c)).request.tools).toEqual([tools[0]])
  const another = sample("whole", { type: "tool", name: "write" })
  expect((await run(mod, another)).request.tools).toEqual([tools[1]])
})

const event = (type, data = {}) => ({ event: type, data: { type, ...data } })
const stream = (...names) => [
  event("message_start"),
  ...names.map((name, index) => event("content_block_start", { index, content_block: call(name) })),
  event("message_delta", { delta: { stop_reason: names.length ? "tool_use" : "end_turn" } }),
  event("message_stop"),
]

test("learns from complete streams only, never drops or edits a response", async () => {
  const c = sample("sse", none)
  const events = stream("read")
  const truncated = events.slice(0, -1)
  for (const input of [truncated, [...truncated, event("error"), event("message_stop")], events]) {
    const got = await run(mod, { ...c, events: input })
    expect(got.events).toEqual(input.map(e => e.data))
    expect(got.request).toEqual(c.request)
  }
  expect((await run(mod, c)).request.tools).toBeUndefined()
})

test("learned assistance keeps all declarations for either kind of tool history", async () => {
  for (const choice of [none, named]) {
    const c = sample("history", choice)
    await run(mod, { ...c, events: stream("write") })
    for (const prior of [
      { role: "assistant", content: [call("write")] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_write", content: "ok" }] },
    ]) {
      const request = { ...c.request, messages: [prior, { role: "user", content: "Continue" }] }
      const got = await run(mod, { ...c, request })
      expect(got.request).toEqual({ ...request, system: expect.any(String) })
    }
  }
})

test("data-only streams pass through without teaching auto mode", async () => {
  const c = sample("unnamed", none)
  const events = stream("read").map(({ data }) => ({ data }))
  expect((await run(mod, { ...c, events })).events).toEqual(events.map(e => e.data))
  expect((await run(mod, c)).request).toEqual(c.request)
})

test("missing required calls, unknown names and multiple calls are separate misses", async () => {
  for (const [id, choice, names] of [
    ["missing", any, []], ["unknown", any, ["other"]],
    ["parallel", { type: "auto", disable_parallel_tool_use: true }, ["read", "write"]],
  ]) {
    const c = sample(id, choice)
    await run(mod, { ...c, events: stream(...names) })
    expect((await run(mod, c)).request.system).toBeTruthy()
  }
})

test("HTTP errors, refusals, truncation and valid replies leave the next request alone", async () => {
  const c = sample("valid")
  for (const reply of [
    { response: message([]), status: 502 }, { response: message([], "refusal") },
    { response: message([], "max_tokens") }, { response: message([call("read")], "tool_use") },
    { events: stream("write") },
  ]) {
    await run(mod, { ...c, ...reply })
    expect((await run(mod, c)).request).toEqual(c.request)
  }
})

test("a reroute replaces the previous attempt's observation", async () => {
  const first = sample("first")
  const last = sample("last")
  const ctx = { protocol: "anthropic", state: {}, status: 200, options: {} }
  for (const c of [first, last]) mod.onProvider(c.request, { ...ctx, provider: c.provider })
  mod.onResponse(message([]), ctx)
  expect((await run(mod, first)).request).toEqual(first.request)
  expect((await run(mod, last)).request.system).toBeTruthy()
})

test("hints expire, do not refresh on an assisted request and are bounded", async () => {
  let now = 1
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  try {
    const c = sample("ttl")
    const miss = { ...c, response: message([]) }
    await run(mod, miss)
    now += 599999
    expect((await run(mod, miss)).request.system).toBeTruthy()
    now++
    expect((await run(mod, miss)).request).toEqual(c.request)
    for (let i = 0; i < 128; i++) await run(mod, { ...sample("limit" + i), response: message([]) })
    expect((await run(mod, c)).request).toEqual(c.request)
  } finally {
    clock.mockRestore()
  }
})

test("skips unsafe numbers, invalid tools and unsupported request shapes without reserializing", () => {
  const ctx = { protocol: "anthropic", state: {}, options: { strategy: "all" }, provider: sample("skip").provider }
  for (const request of [
    { tools }, { tools, tool_choice: { type: "auto" } }, { tools, tool_choice: { type: "unknown" } },
    { tools, tool_choice: { type: "tool", name: "missing" } },
    { tools, tool_choice: { type: "any", disable_parallel_tool_use: "false" } },
    { tools: [tools[0], tools[0]], tool_choice: named },
    { tools: [{ ...tools[0], defer_loading: true }], tool_choice: none },
    { tools: [{ type: "web_search_20250305", name: "web_search" }], tool_choice: none },
    { tools, tool_choice: none, messages: [{ content: [{ input: { id: 2 ** 53 } }] }] },
  ]) {
    const before = JSON.stringify(request)
    expect(mod.onProvider(request, ctx)).toBeUndefined()
    expect(JSON.stringify(request)).toBe(before)
  }
  const c = sample("other")
  for (const options of [{ strategy: "allowlist" }, { strategy: "invalid" },
    { strategy: "allowlist", targets: [{ provider: "wrong" }] }]) {
    expect(mod.onProvider(c.request, { ...ctx, options })).toBeUndefined()
  }
  expect(mod.onProvider(c.request, { ...ctx, protocol: "chat" })).toBeUndefined()
  expect(mod.onProvider({ ...c.request, messages: [{ id: "9007199254740993" }] }, ctx).system).toBeTruthy()
})
