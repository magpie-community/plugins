import test from "node:test"
import assert from "node:assert/strict"

import {
  DEFAULT_SETTINGS,
  conversationKey,
  createKeeper,
  keepaliveInterval,
  longTtl,
  normalizeSettings,
  replayBody,
  usageOf,
} from "../lib/keepalive.mjs"

function fakeTimers() {
  let now = 0
  let seq = 0
  const jobs = new Map()
  return {
    now: () => now,
    set(fn, ms) {
      const id = ++seq
      jobs.set(id, { at: now + ms, fn })
      return id
    },
    clear(id) { jobs.delete(id) },
    pending: () => jobs.size,
    async advance(ms) {
      const end = now + ms
      while (true) {
        let id = null
        let at = Infinity
        for (const [candidate, job] of jobs) {
          if (job.at <= end && job.at < at) { id = candidate; at = job.at }
        }
        if (id === null) break
        const job = jobs.get(id)
        jobs.delete(id)
        now = job.at
        await job.fn()
      }
      now = end
    },
  }
}

function fakeFetch(replies) {
  const calls = []
  const fn = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) })
    const reply = typeof replies === "function" ? await replies(calls.length, calls) : replies[Math.min(calls.length - 1, replies.length - 1)]
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      text: async () => (typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {})),
    }
  }
  fn.calls = calls
  return fn
}

function body(overrides = {}) {
  return {
    model: "anthropic/claude-sonnet-4",
    max_tokens: 4096,
    stream: true,
    system: [{ type: "text", text: "stable instructions", cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: "hello" }],
    ...overrides,
  }
}

function context(overrides = {}) {
  return {
    protocol: "anthropic",
    model: "anthropic/claude-sonnet-4",
    path: "/v1/messages",
    session: "session-1",
    agent: "claude",
    success: true,
    request: body(),
    ...overrides,
  }
}

function reply(cacheRead = 0, cacheWrite = 2000, input = 100) {
  return {
    usage: {
      input_tokens: input,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      output_tokens: 5,
    },
  }
}

function keeperOn(t, { replies, settings, observed = null }) {
  const timers = fakeTimers()
  const fetchImpl = fakeFetch(replies)
  const current = normalizeSettings({ enabled: true, ...settings })
  let status = null
  const keeper = createKeeper({
    fetchImpl,
    timers,
    gateway: "127.0.0.1:3425",
    settings: () => current,
    observed: () => observed,
    status: (value) => { status = value },
  })
  t.after(() => keeper.stopAll())
  return { keeper, timers, fetchImpl, current, status: () => status }
}

test("schedules the same request 285 s later and records the hit", async (t) => {
  const { keeper, timers, fetchImpl, status } = keeperOn(t, {
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
  })

  keeper.onResponse(reply(0, 2000), context())
  assert.equal(timers.pending(), 1)
  assert.equal(status().conversations[0].cacheRead, 0)
  await timers.advance(285_000)

  assert.equal(fetchImpl.calls.length, 1)
  const call = fetchImpl.calls[0]
  assert.equal(call.url, "http://127.0.0.1:3425/v1/messages")
  assert.equal(call.body.max_tokens, 1)
  assert.equal(call.body.stream, false)
  assert.deepEqual(call.body.system, body().system)
  assert.equal(call.options.headers["x-magpie-session"], "session-1")
  assert.equal(JSON.parse(call.options.headers["x-codex-turn-metadata"]).thread_source, "cache_keepalive")
  assert.equal(status().totals.pings, 1)
  assert.equal(status().totals.cacheRead, 2090)
  assert.equal(timers.pending(), 1)
})

test("a real request cancels the timer and its reply schedules a new one", async (t) => {
  const { keeper, timers } = keeperOn(t, {
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
  })
  keeper.onResponse(reply(0, 2000), context())
  assert.equal(timers.pending(), 1)
  keeper.onRequest(body(), context())
  assert.equal(timers.pending(), 0)
  keeper.onResponse(reply(0, 2000), context())
  assert.equal(timers.pending(), 1)
})

test("two pings that read less than half their prompt stop the conversation", async (t) => {
  const { keeper, timers, status } = keeperOn(t, {
    replies: [{ status: 200, body: reply(0, 0, 2100) }],
  })
  keeper.onResponse(reply(0, 2000), context())
  await timers.advance(285_000)
  await timers.advance(285_000)
  assert.equal(timers.pending(), 0)
  assert.equal(status().recent.at(-1).stopped, "two-misses")
})

test("a 429 stops the conversation", async (t) => {
  const { keeper, timers, status } = keeperOn(t, {
    replies: [{ status: 429, body: { error: "rate limited" } }],
  })
  keeper.onResponse(reply(0, 2000), context())
  await timers.advance(285_000)
  assert.equal(timers.pending(), 0)
  assert.equal(status().recent.at(-1).stopped, "http-429")
})

test("Kiro and a prompt under the minimum are left alone", async (t) => {
  const kiro = keeperOn(t, { replies: [{ status: 200, body: reply(2090, 0, 10) }] })
  kiro.keeper.onResponse(reply(0, 2000), context({ model: "kiro/claude-opus-5.5" }))
  assert.equal(kiro.timers.pending(), 0)

  const small = keeperOn(t, { replies: [{ status: 200, body: reply(2090, 0, 10) }] })
  small.keeper.onResponse(reply(0, 100, 100), context())
  assert.equal(small.timers.pending(), 0)
})

test("an observed miss shortens the interval below the vendor's TTL", async (t) => {
  const { keeper, timers } = keeperOn(t, {
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
    observed: { status: "range", lowerSeconds: 3600, upperSeconds: 600 },
  })
  keeper.onResponse(reply(0, 2000), context({ model: "opencode-go/deepseek-v4.1-flash" }))
  assert.equal(timers.pending(), 1)
  await timers.advance(479_000)
  assert.equal(timers.pending(), 1)
  await timers.advance(1_000)
  assert.equal(timers.pending(), 1)
})

test("a one-hour cache write is kept for an hour, not five minutes", async (t) => {
  const { keeper, timers } = keeperOn(t, {
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
  })
  const oneHour = body({ system: [{ type: "text", text: "stable", cache_control: { type: "ephemeral", ttl: "1h" } }] })
  keeper.onResponse(reply(0, 2000), context({ request: oneHour }))
  assert.equal(timers.pending(), 1)
  await timers.advance(285_000)
  assert.equal(timers.pending(), 1) // 5m was too early: the timer is still an hour away
  await timers.advance(3_300_000)
  assert.equal(timers.pending(), 1)
})

test("a long TTL the request asked for is kept, whatever the ledger's earliest miss", async (t) => {
  const { keeper, timers, fetchImpl } = keeperOn(t, {
    replies: [{ status: 200, body: { usage: { prompt_tokens: 2100, completion_tokens: 2 } } }],
    observed: { status: "range", lowerSeconds: 3600, upperSeconds: 300 },
  })
  const twelveHours = body({ model: "openai/gpt-5.5", prompt_cache_options: { ttl: "12h" } })
  keeper.onResponse(
    { usage: { prompt_tokens: 2100, completion_tokens: 2 } },
    context({ protocol: "chat", model: "openai/gpt-5.5", path: "/v1/chat/completions", request: twelveHours }),
  )
  assert.equal(timers.pending(), 1)
  assert.equal(Date.parse(keeper.snapshot().conversations[0].nextAt), 43_185_000)
  await timers.advance(3_000_000) // 50 minutes: a five-minute interval would have pinged ten times
  assert.equal(fetchImpl.calls.length, 0)
})

test("the hook's own replay is marked and does not schedule a second timer", async (t) => {
  let replayCtx = null
  const timers = fakeTimers()
  const fetchImpl = fakeFetch(((_n, calls) => {
    replayCtx = context({ request: replayBody(body(), "anthropic") })
    const keeper = state.keeper
    keeper.onRequest(replayCtx.request, replayCtx)
    return { status: 200, body: reply(2090, 0, 10) }
  }))
  const current = normalizeSettings({ enabled: true })
  let status = null
  const state = {}
  state.keeper = createKeeper({
    fetchImpl,
    timers,
    gateway: "127.0.0.1:3425",
    settings: () => current,
    observed: () => null,
    status: (value) => { status = value },
  })
  t.after(() => state.keeper.stopAll())
  state.keeper.onResponse(reply(0, 2000), context())
  await timers.advance(285_000)
  assert.equal(replayCtx.state.cacheKeepaliveReplay, true)
  assert.equal(timers.pending(), 1)
  state.keeper.onResponse(reply(2090, 0, 10), replayCtx)
  assert.equal(timers.pending(), 1)
  assert.equal(status.totals.pings, 1)
})

test("the status carries counts, not prompts or sessions", async (t) => {
  const { keeper, status } = keeperOn(t, {
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
  })
  keeper.onResponse(reply(0, 2000), context())
  const text = JSON.stringify(status())
  assert.ok(!text.includes("stable instructions"))
  assert.ok(!text.includes("session-1"))
  assert.ok(!text.includes("hello"))
})

test("nothing is scheduled while the feature is off", (t) => {
  const { keeper, timers } = keeperOn(t, {
    settings: { enabled: false },
    replies: [{ status: 200, body: reply(2090, 0, 10) }],
  })
  keeper.onResponse(reply(0, 2000), context())
  assert.equal(timers.pending(), 0)
})

test("conversation keys separate two systems and two sessions", () => {
  const a = conversationKey(body(), context())
  const b = conversationKey(body({ system: [{ type: "text", text: "other" }] }), context())
  const c = conversationKey(body(), context({ session: "session-2" }))
  assert.notEqual(a.key, b.key)
  assert.notEqual(a.key, c.key)
  assert.equal(conversationKey(body({ max_tokens: 1 }), context()).key, a.key)
  const noSessionA = conversationKey(body(), context({ session: "" }))
  const noSessionB = conversationKey(body({ messages: [{ role: "user", content: "different" }] }), context({ session: "" }))
  assert.notEqual(noSessionA.key, noSessionB.key)
})

test("usage and TTLs are read from every protocol's reply", () => {
  assert.equal(usageOf("anthropic", reply(30, 40, 10)).prompt, 80)
  assert.equal(usageOf("chat", { usage: { prompt_tokens: 100, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 70 } } }).cacheRead, 70)
  assert.equal(usageOf("responses", { usage: { input_tokens: 100, output_tokens: 2, input_tokens_details: { cached_tokens: 60 } } }).cacheRead, 60)
  assert.equal(usageOf("gemini", { usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 80 } }).cacheRead, 80)
  assert.equal(longTtl({ system: [{ cache_control: { type: "ephemeral", ttl: "1h" } }] }), 3600)
  assert.equal(longTtl({ prompt_cache_options: { ttl: "12h" } }), 43200)
  assert.equal(longTtl({ prompt_cache_retention: "24h" }), 86400)
  assert.equal(longTtl({ messages: [] }), 0)
})

test("the settings are bounded", () => {
  assert.deepEqual(normalizeSettings({}).providers, DEFAULT_SETTINGS.providers)
  const many = normalizeSettings({ maxPings: 999, intervalOverride: 1, minPromptTokens: 1, maxConversations: 999 })
  assert.equal(many.maxPings, 6)
  assert.equal(many.intervalOverride, 0)
  assert.equal(many.minPromptTokens, 1024)
  assert.equal(many.maxConversations, 32)
  assert.equal(normalizeSettings({ maxPings: 3, intervalOverride: 5, enabled: true }).enabled, true)
})
