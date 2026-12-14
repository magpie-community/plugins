// A step that calls the caller's tools has no TurnEndedUpdate before the
// Run is closed, so its usage is the dashboard's usage event of the Run's
// conversation (yetone/magpie#676): read, not guessed with no cache.
import "./nonet.mjs" // first: no request leaves this machine
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"
import { setEstimateSteps, StepScale, stepScale } from "./native-session.mjs"

const { pb, decode, stepUsage, usageKey, STEP_WAIT } = _internal

const real = globalThis.fetch
const wait = { ...STEP_WAIT }
afterEach(() => {
  globalThis.fetch = real
  Object.assign(STEP_WAIT, wait)
  for (const map of [_internal.owed, _internal.flights, _internal.misses, _internal.unreadable]) map.clear()
  _internal.countMisses.n = 0
  setEstimateSteps(false)
  stepScale.clear()
})

const update = (num, body) => ({ data: pb().bytes(1, pb().bytes(num, body)).done() })
// the server's call of the caller's tool cache_probe, as Cursor sends it
const call = {
  data: pb()
    .bytes(2, pb().varint(1, 7).str(15, "x1").bytes(11, pb().str(1, "magpie-cache_probe").str(3, "call_1").str(5, "cache_probe").done()).done())
    .done(),
}
const listed = update(27, pb().varint(1, 1).done())

async function run(frames, opts) {
  const out = []
  for await (const p of decode(frames, { send() {}, blobs: new Map(), tools: [], estimate: 2395, ...opts })) out.push(p)
  return out
}

test("a step that calls tools takes the dashboard's count of its Run", async () => {
  const seen = []
  const out = await run([update(1, pb().str(1, "probing").done()), listed, call], {
    close: () => seen.push("close"),
    stepUsage: async () => (seen.push("usage"), { input: 41, output: 133, cacheRead: 4224, cacheWrite: 0, reasoning: 0 }),
  })
  // the Run closed before the count is asked for
  expect(seen).toEqual(["close", "usage"])
  expect(out.at(-1)).toEqual({
    stop: "tool_calls",
    usage: {
      prompt_tokens: 4265,
      completion_tokens: 133,
      total_tokens: 4398,
      prompt_tokens_details: { cached_tokens: 4224, cache_write_tokens: 0 },
    },
  })
})

test("a count Cursor gave, or none to be had, is as before", async () => {
  let asked = 0
  const stepUsage = async () => (asked++, null)
  // the turn ended with fewer calls than listed: its own count
  const two = update(27, pb().varint(1, 2).done())
  const end = { end: true, data: Buffer.from("{}") }
  let out = await run([two, call, update(14, pb().varint(1, 900).varint(2, 3).varint(3, 800).done()), end], { stepUsage })
  expect(asked).toBe(0)
  expect(out.at(-1).usage.prompt_tokens_details.cached_tokens).toBe(800)
  // ModelCallCompletedUpdate (31) before the step seals gives the step its count without polling the dashboard
  out = await run([update(31, pb().str(1, "mc-1").varint(2, 950).varint(3, 12).varint(4, 900).varint(5, 40).varint(6, 5).done()), listed, call], { stepUsage })
  expect(asked).toBe(0)
  expect(out.at(-1).usage).toEqual({
    prompt_tokens: 950,
    completion_tokens: 12,
    total_tokens: 962,
    prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: 5 },
  })
  // no event in time: the guess
  out = await run([listed, call], { stepUsage })
  expect(asked).toBe(1)
  expect(out.at(-1).usage.prompt_tokens).toBe(2395)
  // a text turn never asks
  out = await run([update(1, pb().str(1, "READY").done()), update(14, pb().varint(1, 10).varint(2, 1).done())], { stepUsage })
  expect(asked).toBe(1)
  expect(out.at(-1).stop).toBe("stop")
})

test("stepUsage finds the Run's event by its conversation and time, once", async () => {
  Object.assign(STEP_WAIT, { first: 0, every: 10, until: 200 })
  const since = Date.now()
  const conv = "3ca0f6c1-b4a9-4991-9ae4-349bb3951caa"
  const ev = (dt, c, t) => ({ timestamp: String(since + dt), model: "grok-4.7-medium-fast", conversationId: c, tokenUsage: t })
  let shows = 2 // the event shows on the third ask
  const asks = []
  globalThis.fetch = async (url, init) => {
    asks.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization })
    return Response.json({
      usageEventsDisplay: [
        ev(2500, "another-conversation", { inputTokens: 9, outputTokens: 9 }),
        ev(-30_000, conv, { inputTokens: 8, outputTokens: 8 }), // an earlier Run of it
        ...(shows-- > 0 ? [] : [ev(2600, conv, { inputTokens: 41, outputTokens: 261, cacheReadTokens: 4224 })]),
      ],
    })
  }
  expect(await stepUsage("tok", conv, since)).toEqual({ input: 41, output: 261, cacheRead: 4224, cacheWrite: 0, reasoning: 0 })
  expect(asks.length).toBe(3)
  expect(asks[0].url).toBe("https://api2.cursor.sh/aiserver.v1.DashboardService/GetFilteredUsageEvents")
  expect(asks[0].auth).toBe("Bearer tok")
  expect(Number(asks[0].body.startDate)).toBeLessThan(since)
  // counted once: another step of the conversation doesn't take it again
  expect(await stepUsage("tok", conv, since)).toBe(null)
  // an account that can't read the events isn't asked again
  asks.length = 0
  globalThis.fetch = async () => (asks.push(1), new Response("{}", { status: 403 }))
  expect(await stepUsage("tok", conv, since)).toBe(null)
  expect(asks.length).toBe(1)
})

// yetone/magpie#1053: a step's count can be owed to a later step of its
// conversation (ledger); latency.test.mjs runs whole conversations
test("an account that can't read its events is guessed as before, and owes nothing", async () => {
  const { ledger, owed, unreadable, misses } = _internal
  Object.assign(STEP_WAIT, { first: 0, every: 10, until: 60 })
  const conv = "6b5568d9-0000-4000-8000-000000000003"
  let asks = 0
  globalThis.fetch = async () => (asks++, new Response("{}", { status: 403 }))
  const out = await run([listed, call], { stepUsage: ledger("tok-403", conv, Date.now(), undefined, true).own })
  expect(out.at(-1).usage.prompt_tokens).toBe(2395)
  expect(owed.has(usageKey("tok-403", conv))).toBe(false)
  // nor asked again for a while
  expect(await ledger("tok-403", conv, Date.now(), undefined, true).own()).toBe(null)
  expect(asks).toBe(1)
  unreadable.clear()
  misses.clear()
})

test("what a Run collected and never gave out goes to the conversation's next step", async () => {
  const { ledger, owed } = _internal
  Object.assign(STEP_WAIT, { first: 0, every: 10, until: 60 })
  const conv = "6b5568d9-0000-4000-8000-000000000004"
  const since = Date.now()
  globalThis.fetch = async () =>
    Response.json({ usageEventsDisplay: [{ timestamp: String(since + 4000), conversationId: conv, tokenUsage: { inputTokens: 2, outputTokens: 621, cacheReadTokens: 63457, cacheWriteTokens: 3081 } }] })
  owed.set(usageKey("tok", conv), { since, n: 1, ready: since, carry: null })
  // the Run collects the debt, then fails before its step is counted
  const failed = ledger("tok", conv, Date.now(), undefined, true)
  await new Promise((r) => setTimeout(r, 30))
  failed.done()
  expect(owed.get(usageKey("tok", conv)).carry).toEqual({ input: 2, output: 621, cacheRead: 63457, cacheWrite: 3081, reasoning: 0 })
  // the next step that ends the turn has it, once
  const next = ledger("tok", conv, Date.now(), undefined, true)
  expect(await next.owed(true)).toEqual({ input: 2, output: 621, cacheRead: 63457, cacheWrite: 3081, reasoning: 0 })
  expect(owed.has(usageKey("tok", conv))).toBe(false)
  expect(await ledger("tok", conv, Date.now(), undefined, true).owed(true)).toBe(null)
})

test("usage events with the same conversation and time are counted once per account, including zero", async () => {
  Object.assign(STEP_WAIT, { first: 0, every: 5, until: 20 })
  const since = Date.now()
  const conv = "synthetic-account-claims"
  globalThis.fetch = async (_url, init) => Response.json({
    usageEventsDisplay: [{ timestamp: String(since + 2000), conversationId: conv,
      tokenUsage: init.headers.Authorization === "Bearer synthetic-claims-a"
        ? { inputTokens: 11, outputTokens: 3, cacheReadTokens: 100, cacheWriteTokens: 7 }
        : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }],
  })
  expect(await stepUsage("synthetic-claims-a", conv, since)).toEqual({ input: 11, output: 3, cacheRead: 100, cacheWrite: 7, reasoning: 0 })
  const zero = await stepUsage("synthetic-claims-b", conv, since)
  expect(zero).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
  // A dashboard zero is authoritative, rather than missing usage to estimate.
  const out = await run([listed, call], { stepUsage: async () => zero })
  expect(out.at(-1).usage).toEqual({
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  })
  expect(await stepUsage("synthetic-claims-a", conv, since)).toBe(null)
  expect(await stepUsage("synthetic-claims-b", conv, since)).toBe(null)
})

test("ledger debt for the same conversation is collected only by its account", async () => {
  const { ledger, owed } = _internal
  Object.assign(STEP_WAIT, { first: 0, every: 5, until: 20, owedAt: 60_000 })
  const since = Date.now() - 30_000
  const conv = "synthetic-account-debt"
  const keyA = usageKey("synthetic-debt-a", conv)
  const keyB = usageKey("synthetic-debt-b", conv)
  const usageA = { input: 11, output: 3, cacheRead: 100, cacheWrite: 7, reasoning: 0 }
  const usageB = { input: 22, output: 5, cacheRead: 200, cacheWrite: 9, reasoning: 0 }
  let shown = false
  globalThis.fetch = async (_url, init) => {
    const u = init.headers.Authorization === "Bearer synthetic-debt-a" ? usageA : usageB
    return Response.json({ usageEventsDisplay: shown ? [{ timestamp: String(since + 2000), conversationId: conv,
      tokenUsage: { inputTokens: u.input, outputTokens: u.output, cacheReadTokens: u.cacheRead, cacheWriteTokens: u.cacheWrite } }] : [] })
  }
  const a = ledger("synthetic-debt-a", conv, since, undefined, true)
  const b = ledger("synthetic-debt-b", conv, since, undefined, true)
  let nextA, nextB
  try {
    for (const book of [a, b]) {
      const out = await run([listed, call], { stepUsage: book.own, owedUsage: book.owed })
      // An unpaid Run reports zero now, then its own account collects it later.
      expect(out.at(-1).usage.total_tokens).toBe(0)
      book.done()
    }
    expect(owed.get(keyA)).toMatchObject({ since, n: 1, carry: null })
    expect(owed.get(keyB)).toMatchObject({ since, n: 1, carry: null })
    shown = true
    nextB = ledger("synthetic-debt-b", conv, Date.now(), undefined, true)
    expect(await nextB.owed(true)).toEqual(usageB)
    expect(owed.has(keyB)).toBe(false)
    expect(owed.get(keyA)).toMatchObject({ since, n: 1, carry: null })
    nextA = ledger("synthetic-debt-a", conv, Date.now(), undefined, true)
    expect(await nextA.owed(true)).toEqual(usageA)
    expect(owed.has(keyA)).toBe(false)
    expect(await nextA.owed(true)).toBe(null)
    expect(await nextB.owed(true)).toBe(null)
  } finally {
    for (const book of [a, b, nextA, nextB]) book?.done()
  }
})

test("ledger flights and late carry keep account and collection identity during cleanup", async () => {
  const { ledger, owed, flights } = _internal
  Object.assign(STEP_WAIT, { first: 0, every: 5, until: 20 })
  const since = Date.now() - 30_000
  const conv = "synthetic-account-flights"
  const keyA = usageKey("synthetic-flights-a", conv)
  const keyB = usageKey("synthetic-flights-b", conv)
  const usageA = { input: 11, output: 3, cacheRead: 100, cacheWrite: 7, reasoning: 0 }
  const usageB = { input: 22, output: 5, cacheRead: 200, cacheWrite: 9, reasoning: 0 }
  const response = (u) => Response.json({ usageEventsDisplay: [{ timestamp: String(since + 2000), conversationId: conv,
    tokenUsage: { inputTokens: u.input, outputTokens: u.output, cacheReadTokens: u.cacheRead, cacheWriteTokens: u.cacheWrite } }] })
  let startedA, startedB, releaseA, releaseB
  const askedA = new Promise((resolve) => { startedA = resolve })
  const askedB = new Promise((resolve) => { startedB = resolve })
  globalThis.fetch = async (_url, init) => new Promise((resolve) => {
    if (init.headers.Authorization === "Bearer synthetic-flights-a") { releaseA = resolve; startedA() }
    else { releaseB = resolve; startedB() }
  })
  const a = ledger("synthetic-flights-a", conv, since, undefined, true)
  const b = ledger("synthetic-flights-b", conv, since, undefined, true)
  const ownA = a.own(), ownB = b.own()
  let nextA, timeout
  try {
    await Promise.all([askedA, askedB])
    const inFlightA = flights.get(keyA), inFlightB = flights.get(keyB)
    expect(inFlightA?.size).toBe(1)
    expect(inFlightB?.size).toBe(1)
    expect(inFlightA).not.toBe(inFlightB)
    expect(owed.has(keyA)).toBe(false)
    expect(owed.has(keyB)).toBe(false)
    // A finishing collector must retain a replacement set under the same key.
    const replacement = new Set()
    flights.set(keyA, replacement)
    a.done()
    releaseA(response(usageA))
    expect(await ownA).toBe(false)
    expect(flights.get(keyA)).toBe(replacement)
    expect(flights.get(keyB)).toBe(inFlightB)
    expect(owed.get(keyA).carry).toEqual(usageA)
    flights.delete(keyA)
    nextA = ledger("synthetic-flights-a", conv, Date.now(), undefined, true)
    expect(await Promise.race([
      nextA.owed(true),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("waited for another account's collection")), 1000) }),
    ])).toEqual(usageA)
    clearTimeout(timeout)
    expect(owed.has(keyA)).toBe(false)
    expect(flights.has(keyA)).toBe(false)
    expect(flights.get(keyB)).toBe(inFlightB)
    releaseB(response(usageB))
    expect(await ownB).toEqual(usageB)
    expect(owed.has(keyB)).toBe(false)
    expect(flights.has(keyB)).toBe(false)
  } finally {
    clearTimeout(timeout)
    for (const book of [a, b, nextA]) book?.done()
    globalThis.fetch = async () => Response.json({ usageEventsDisplay: [] })
    releaseA?.(response(usageA))
    releaseB?.(response(usageB))
    await Promise.all([ownA, ownB])
  }
})

// plugins#1615 (easyku): a Cursor turn's tool steps said 0 used, input,
// output and cache alike, so a relay reading each step's usage (sub2api)
// billed them nothing. Cursor sends the step's own count, a
// ModelCallCompletedUpdate, a checkpoint after its tool count, about 10 ms
// later in plugins#635's traces: exec, tool count, checkpoint, count,
// checkpoint. The Run was closed at the tool count, before it came, and a
// step kept for its conversation said 0, owing its count to later steps.
const checkpoint = { data: pb().bytes(3, pb().str(22, "cli").done()).done() }
const count31 = (id, input, output, cacheRead, cacheWrite, reasoning) =>
  update(31, pb().str(1, id).varint(2, input).varint(3, output).varint(4, cacheRead).varint(5, cacheWrite).varint(6, reasoning).done())
// frames as a live stream sends them: each after its pause, then open until closed
function live(steps) {
  let closed = false, wake
  return {
    closed: () => closed,
    async *[Symbol.asyncIterator]() {
      try {
        for (const [ms, f] of steps) {
          await new Promise((r) => setTimeout(r, ms))
          if (closed) return
          yield f
        }
        await new Promise((r) => (wake = r))
      } finally {
        closed = true
      }
    },
    close: () => ((closed = true), wake?.()),
  }
}

test("a step that calls tools reports the count Cursor sends after its tool count (plugins#1615)", async () => {
  let asked = 0
  const s = live([[0, call], [0, listed], [0, checkpoint], [10, count31("mc-1", 61000, 700, 55000, 5980, 400)], [0, checkpoint]])
  const out = await run(s, { close: s.close, stepUsage: async () => (asked++, false) })
  // Cursor's count, not the dashboard's, and not 0
  expect(asked).toBe(0)
  expect(out.at(-1)).toEqual({
    stop: "tool_calls",
    usage: {
      prompt_tokens: 61000,
      completion_tokens: 700,
      total_tokens: 61700,
      prompt_tokens_details: { cached_tokens: 55000, cache_write_tokens: 5980 },
      completion_tokens_details: { reasoning_tokens: 400 },
    },
  })
})

test("a step whose count doesn't come in usageWait takes the dashboard's, as before (plugins#1615)", async () => {
  const seen = []
  const s = live([[0, call], [0, listed], [0, checkpoint], [300, count31("mc-1", 61000, 700, 55000, 5980, 400)]])
  const t0 = Date.now()
  const out = await run(s, {
    usageWait: 40,
    close: () => (seen.push("close"), s.close()),
    stepUsage: async () => (seen.push("usage"), { input: 41, output: 133, cacheRead: 4224, cacheWrite: 0, reasoning: 0 }),
  })
  expect(Date.now() - t0).toBeLessThan(290)
  expect(seen).toEqual(["close", "usage"])
  expect(out.at(-1).usage).toMatchObject({ prompt_tokens: 4265, completion_tokens: 133 })
})

test("after 3 steps in a row without their count in time, only every 10th waits for it (plugins#1615)", async () => {
  const step = async () => {
    const s = live([[0, call], [0, listed], [0, checkpoint]])
    const t0 = Date.now()
    await run(s, { usageWait: 30, close: s.close, stepUsage: async () => null })
    return Date.now() - t0 >= 25
  }
  const waited = []
  for (let i = 0; i < 11; i++) waited.push(await step())
  expect(waited).toEqual([true, true, true, false, false, false, false, false, false, false, true])
  // a count that comes resets it
  _internal.countMisses.n = 2
  const s = live([[0, call], [0, listed], [5, count31("mc-1", 10, 1, 0, 0, 0)]])
  await run(s, { usageWait: 30, close: s.close, stepUsage: async () => null })
  expect(_internal.countMisses.n).toBe(0)
})

// The "Estimate tool steps" switch (plugins#1615, off by default): a step
// owed to a later one (stepUsage false) says 0 off, byte for byte as
// before, and the conversation's estimate on, marked magpie_estimated;
// what it collected of an earlier step goes as magpie_deferred either way.
test("Estimate tool steps: an owed step says 0 off and the estimate on, marked (plugins#1615)", async () => {
  const owedUsage = async () => ({ input: 100, output: 50, cacheRead: 900, cacheWrite: 0, reasoning: 0 })
  const deferred = `"magpie_deferred":{"prompt_tokens":1000,"completion_tokens":50,"cached_tokens":900,"cache_write_tokens":0}`
  for (const [on, more, want] of [
    [false, null, `{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0}}`],
    [false, owedUsage, `{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},${deferred}}`],
    [true, null, `{"prompt_tokens":2395,"completion_tokens":0,"total_tokens":2395,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_estimated":{"prompt_tokens":2395,"completion_tokens":0}}`],
    [true, owedUsage, `{"prompt_tokens":2395,"completion_tokens":0,"total_tokens":2395,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},${deferred},"magpie_estimated":{"prompt_tokens":2395,"completion_tokens":0}}`],
  ]) {
    setEstimateSteps(on)
    const out = await run([listed, call], { stepUsage: async () => false, ...(more ? { owedUsage: more } : {}) })
    expect(out.at(-1).stop).toBe("tool_calls")
    expect(JSON.stringify(out.at(-1).usage)).toBe(want)
  }
})

test("Estimate tool steps leaves a counted step, a guessed one and a text turn as they were (plugins#1615)", async () => {
  setEstimateSteps(true)
  // Cursor's count
  let out = await run([update(31, pb().str(1, "mc-1").varint(2, 950).varint(3, 12).varint(4, 900).varint(5, 40).varint(6, 5).done()), listed, call], { stepUsage: async () => null })
  expect(out.at(-1).usage).toEqual({
    prompt_tokens: 950,
    completion_tokens: 12,
    total_tokens: 962,
    prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: 5 },
  })
  // no event in time: the guess as before, which magpie records
  out = await run([listed, call], { stepUsage: async () => null })
  expect(out.at(-1).usage.prompt_tokens).toBe(2395)
  expect(out.at(-1).usage.magpie_estimated).toBeUndefined()
  // a text turn
  out = await run([update(1, pb().str(1, "READY").done()), update(14, pb().varint(1, 10).varint(2, 1).done())], { stepUsage: async () => false })
  expect(out.at(-1).stop).toBe("stop")
  expect(out.at(-1).usage.magpie_estimated).toBeUndefined()
})

// The estimate scaled by the conversation's last counted step (plugins#1615,
// infinitr0us's table: gemini-4-hydrogen@300k in OpenCode, estimates about
// request bytes / 4). Turn 1's answer: 274,412 bytes, Cursor counted
// 111,075. Turn 2's first and last tool steps were estimated 70,147 and
// 115,340, and its answer, just after the last, counted 189,987.
test("a conversation's estimate is scaled by its last counted step, held to a sane range (plugins#1615)", () => {
  const s = new StepScale({ size: 2 })
  const conv = StepScale.key("tok-a", "conv-1")
  // none counted yet: the plain estimate
  expect(s.scaled(conv, 70147)).toBe(70147)
  s.learn(conv, 111075, Math.floor(274412 / 4))
  expect(s.factor(conv)).toBeCloseTo(1.619, 3)
  const first = s.scaled(conv, 70147)
  const last = s.scaled(conv, 115340)
  expect(first).toBe(113575)
  // within 3% of Cursor's count of the step just after it, where the
  // plain estimate is 39% under
  expect(Math.abs(last - 189987) / 189987).toBeLessThan(0.03)
  expect(Math.abs(115340 - 189987) / 189987).toBeGreaterThan(0.39)
  // another conversation, or the same one under another account, is apart
  expect(s.scaled(StepScale.key("tok-a", "conv-2"), 70147)).toBe(70147)
  expect(s.scaled(StepScale.key("tok-b", "conv-1"), 70147)).toBe(70147)
  // a request naming no conversation learns nothing and is never scaled
  expect(StepScale.key("tok-a", "")).toBe("")
  s.learn("", 111075, 68603)
  expect(s.scaled("", 70147)).toBe(70147)
  // held to [0.5, 4]: a count far off its estimate is no tokenizer
  s.learn(conv, 1_000_000, 10_000)
  expect(s.factor(conv)).toBe(4)
  s.learn(conv, 100, 10_000)
  expect(s.factor(conv)).toBe(0.5)
  // a small step (Cursor's own prompt weighs more there), a zero or a
  // missing estimate teach nothing: the last factor stays
  s.learn(conv, 30_000, 500)
  s.learn(conv, 0, 50_000)
  s.learn(conv, 30_000, 0)
  s.learn(conv, 30_000, undefined)
  expect(s.factor(conv)).toBe(0.5)
  // bounded: the least recently counted conversation goes first
  const two = StepScale.key("tok-a", "conv-2"), three = StepScale.key("tok-a", "conv-3")
  s.learn(two, 20_000, 10_000)
  s.learn(conv, 16_000, 10_000)
  s.learn(three, 30_000, 10_000)
  expect(s.factors.size).toBe(2)
  expect(s.factor(two)).toBe(1)
  expect(s.factor(conv)).toBe(1.6)
  expect(s.factor(three)).toBe(3)
})

test("Estimate tool steps: an owed step's estimate is scaled by the conversation's counted step, only under the switch (plugins#1615)", async () => {
  const scaleKey = StepScale.key("tok-a", "conv-1")
  // a counted step, its estimate 68,603: Cursor's 111,075
  let out = await run([count31("mc-1", 111075, 40, 100000, 0, 0), listed, call], { estimate: 68603, scaleKey, stepUsage: async () => null })
  expect(out.at(-1).usage.prompt_tokens).toBe(111075)
  // a later step owed to a later one, estimated 70,147
  const owed = async (on) => {
    setEstimateSteps(on)
    return (await run([listed, call], { estimate: 70147, scaleKey, stepUsage: async () => false })).at(-1).usage
  }
  expect(JSON.stringify(await owed(false))).toBe(`{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0}}`)
  expect(JSON.stringify(await owed(true))).toBe(`{"prompt_tokens":113575,"completion_tokens":0,"total_tokens":113575,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_estimated":{"prompt_tokens":113575,"completion_tokens":0}}`)
  // the guess (no event in time), which magpie records, is not scaled,
  // and teaches nothing
  out = await run([listed, call], { estimate: 70147, scaleKey, stepUsage: async () => null })
  expect(out.at(-1).usage.prompt_tokens).toBe(70147)
  expect((await owed(true)).prompt_tokens).toBe(113575)
  // a one-call turn's end is that call's count, and teaches too
  out = await run([update(1, pb().str(1, "READY").done()), update(14, pb().varint(1, 160000).varint(2, 1).done())], { estimate: 100000, scaleKey, stepUsage: async () => false })
  expect(out.at(-1).usage.prompt_tokens).toBe(160000)
  expect((await owed(true)).prompt_tokens).toBe(Math.round(70147 * 1.6))
  // another conversation goes on the plain estimate
  setEstimateSteps(true)
  out = await run([listed, call], { estimate: 70147, scaleKey: StepScale.key("tok-a", "conv-2"), stepUsage: async () => false })
  expect(out.at(-1).usage.prompt_tokens).toBe(70147)
})

// infinitr0us's fake-server run on plugins#1615: opencode 2.4.3 sent the
// same session headers on every request, and after each compaction a new
// first user message, a <conversation-checkpoint> holding that compaction's
// summary (as OpenCode's compaction message makes it). So each compaction
// is a new conversation to conversationID, under the same session.
const OPENCODE_SESSION = "ses_1e5b2f7a9c04ffd3QkR8mZ2xTnW4"
const checkpointOf = (summary) =>
  [
    "<conversation-checkpoint>",
    "The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.",
    "",
    `<summary>\n${summary}\n</summary>`,
    "</conversation-checkpoint>",
  ].join("\n")
const opencodeSystem = { role: "system", content: "You are opencode, an interactive CLI agent that helps users with software engineering tasks." }
const stretches = [
  [{ role: "user", content: "Port the request parser to the new wire format and run its tests." }],
  [{ role: "user", content: checkpointOf("## Goal\nPort the request parser.\n## Progress\nwire.ts rewritten; 3 tests red.") }],
  [{ role: "user", content: checkpointOf("## Goal\nPort the request parser.\n## Progress\nAll tests pass; docs left.") }],
  [{ role: "user", content: checkpointOf("## Goal\nPort the request parser.\n## Progress\nDocs written; release notes left.") }],
].map((msgs) => ({ model: "gemini-4-hydrogen-high", messages: [opencodeSystem, ...msgs] }))

test("a compacted conversation is scaled by its session's last factor, else its model's (plugins#1615)", () => {
  const convs = stretches.map((chat) => _internal.conversationID(chat, OPENCODE_SESSION))
  // the shape: four conversations under one session
  expect(new Set(convs).size).toBe(4)
  const s = new StepScale()
  const scope = (conversation, { session = OPENCODE_SESSION, model = "gemini-4-hydrogen-high", tok = "tok-a" } = {}) => StepScale.scope(tok, { conversation, session, model })
  // the stretch's summary request is counted: turn 1's 111,075 for 68,603
  s.learn(scope(convs[0]), 111075, 68603)
  // the next stretch, none of its steps counted yet: the session's factor,
  // not the plain estimate
  expect(s.scaled(scope(convs[1]), 70147)).toBe(113575)
  // a counted step of the new stretch is its own factor, and the
  // session's from then on; the old stretch keeps its own
  s.learn(scope(convs[1]), 140000, 100000)
  expect(s.factor(scope(convs[1]))).toBe(1.4)
  expect(s.factor(scope(convs[2]))).toBe(1.4)
  expect(s.factor(scope(convs[0]))).toBeCloseTo(1.619, 3)
  // another session on the same account and model: the model's factor
  expect(s.factor(scope("conv-elsewhere", { session: "ses_other" }))).toBe(1.4)
  // the session's goes before the model's, though the model's is newer
  s.learn(scope("conv-x", { session: "ses_x" }), 180000, 100000)
  expect(s.factor(scope(convs[3]))).toBe(1.4)
  expect(s.factor(scope("conv-new", { session: "ses_new" }))).toBe(1.8)
  // another model under a new session, or another account: plain
  expect(s.scaled(scope("conv-new", { session: "ses_new", model: "claude-4.6-sonnet" }), 70147)).toBe(70147)
  expect(s.scaled(scope(convs[1], { tok: "tok-b" }), 70147)).toBe(70147)
  // no conversation: never scaled, teaches nothing
  const none = StepScale.scope("tok-a", { conversation: "", session: OPENCODE_SESSION, model: "gemini-4-hydrogen-high" })
  s.learn(none, 300000, 100000)
  expect(s.scaled(none, 70147)).toBe(70147)
  expect(s.factor(scope("conv-new", { session: "ses_new" }))).toBe(1.8)
  // the rules stand: a small step teaches no key, and the factor is held
  s.learn(scope("conv-y", { session: "ses_y" }), 30000, 500)
  expect(s.factor(scope("conv-new", { session: "ses_new" }))).toBe(1.8)
  s.learn(scope("conv-y", { session: "ses_y" }), 1_000_000, 10_000)
  expect(s.factor(scope("conv-z", { session: "ses_y" }))).toBe(4)
  expect(s.factor(scope("conv-new", { session: "ses_new" }))).toBe(4)
})

test("the session and model factors are bounded like the conversations' (plugins#1615)", () => {
  const s = new StepScale({ size: 2 })
  const scope = (n, model = "m") => StepScale.scope("tok-a", { conversation: "c" + n, session: "s" + n, model })
  s.learn(scope(1, "m1"), 11_000, 10_000)
  s.learn(scope(2, "m2"), 12_000, 10_000)
  s.learn(scope(1, "m1"), 13_000, 10_000)
  s.learn(scope(3, "m3"), 14_000, 10_000)
  expect([s.factors.size, s.sessions.size, s.models.size]).toEqual([2, 2, 2])
  // the least recently counted went first: 2's conversation, session and model
  expect(s.factor(scope(2, "m2"))).toBe(1)
  expect(s.factor({ ...scope(1, "m1"), conv: StepScale.key("tok-a", "c9") })).toBe(1.3)
  expect(s.factor(scope(3, "m3"))).toBe(1.4)
})

test("Estimate tool steps: the first owed step after a compaction is scaled by the session's counted step (plugins#1615)", async () => {
  setEstimateSteps(true)
  const scopeOf = (chat) => StepScale.scope("tok-a", { conversation: _internal.conversationID(chat, OPENCODE_SESSION), session: OPENCODE_SESSION, model: "gemini-4-hydrogen-high" })
  // the stretch's summary request, one call, counted 111,075 for 68,603
  let out = await run([count31("mc-1", 111075, 40, 100000, 0, 0), listed, call], { estimate: 68603, scaleKey: scopeOf(stretches[0]), stepUsage: async () => null })
  expect(out.at(-1).usage.prompt_tokens).toBe(111075)
  // the compacted stretch's first tool step, owed to a later one
  out = await run([listed, call], { estimate: 70147, scaleKey: scopeOf(stretches[1]), stepUsage: async () => false })
  expect(JSON.stringify(out.at(-1).usage)).toBe(`{"prompt_tokens":113575,"completion_tokens":0,"total_tokens":113575,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"magpie_estimated":{"prompt_tokens":113575,"completion_tokens":0}}`)
  // another session on the same model, before its own count: the model's
  out = await run([listed, call], { estimate: 70147, scaleKey: StepScale.scope("tok-a", { conversation: "other", session: "ses_other", model: "gemini-4-hydrogen-high" }), stepUsage: async () => false })
  expect(out.at(-1).usage.prompt_tokens).toBe(113575)
  // the switch off: 0, as before
  setEstimateSteps(false)
  out = await run([listed, call], { estimate: 70147, scaleKey: scopeOf(stretches[2]), stepUsage: async () => false })
  expect(out.at(-1).usage.prompt_tokens).toBe(0)
})
