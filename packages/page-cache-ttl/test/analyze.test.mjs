import test from "node:test"
import assert from "node:assert/strict"

import { analyzeUsage, filterGroups } from "../lib/analyze.mjs"

const at = (seconds) => new Date(Date.UTC(2026, 10, 1, 0, 0, seconds)).toISOString()
// The fixtures sit on 2026-11-01; every analysis pins its clock so the
// 30-day window does not move with the day the test runs.
const NOW = new Date(at(1_000_000))
const analyze = (rows, options = {}) => analyzeUsage(rows, { now: NOW, ...options })

function row(seconds, overrides = {}) {
  return {
    t: at(seconds),
    agent: "claude",
    provider: "anthropic",
    providerAccount: "account-a",
    model: "claude-sonnet-4",
    session: "session-a",
    in: 100,
    out: 20,
    cache_read: 0,
    cache_write: 0,
    cache_write_1h: 0,
    status: 200,
    ...overrides,
  }
}

test("estimates a retention range from hit and miss gaps in one stream", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { in: 100, cache_read: 1900 }),
    row(600, { in: 0, cache_write: 2000 }),
    row(660, { in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.groups.length, 1)
  assert.deepEqual(result.groups[0].observed, {
    status: "range",
    lowerSeconds: 60,
    upperSeconds: 540,
    hitSamples: 2,
    missSamples: 1,
    sessions: 1,
    confidence: "low",
    score: 29,
    minHitSeconds: 60,
    maxHitSeconds: 60,
    minMissSeconds: 540,
    maxMissSeconds: 540,
  })
})

test("reports a lower bound when history has hits but no misses", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(120, { in: 100, cache_read: 1900 }),
    row(420, { in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.groups[0].observed.status, "lower-bound")
  assert.equal(result.groups[0].observed.lowerSeconds, 300)
  assert.equal(result.groups[0].observed.upperSeconds, null)
})

test("does not turn cache-unknown zeroes into miss evidence", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(600, { in: 2000, cache_read: 0, cache_write: 0, cache_unknown: true }),
  ])

  assert.equal(result.groups[0].observed.status, "insufficient")
  assert.equal(result.groups[0].observed.missSamples, 0)
  assert.equal(result.totals.unknownCacheRows, 1)
})

test("skips a shrinking prompt that looks like compaction", () => {
  const result = analyze([
    row(0, { in: 9000, cache_write: 1000 }),
    row(600, { in: 900, cache_read: 0, cache_write: 100 }),
  ])

  assert.equal(result.groups[0].observed.status, "insufficient")
  assert.equal(result.groups[0].observed.missSamples, 0)
})

test("reports Anthropic one-hour writes as declared TTL evidence", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000, cache_write_1h: 400 }),
  ])

  assert.deepEqual(result.groups[0].declaredTtls, [
    { ttl: "1h", seconds: 3600, tokens: 400, source: "reported" },
    { ttl: "5m", seconds: 300, tokens: 600, source: "inferred-anthropic-default" },
  ])
})

test("does not infer Anthropic TTLs for a Claude model behind another provider", () => {
  const result = analyze([
    row(0, { provider: "openrouter", model: "claude-sonnet-4", in: 1000, cache_write: 1000 }),
  ])

  assert.equal(result.groups[0].profile.id, "anthropic")
  assert.deepEqual(result.groups[0].declaredTtls, [])
  assert.equal(result.groups[0].unreportedWriteTokens, 1000)
})

test("reports a 1h and 5m split for any vendor that reports one", () => {
  const result = analyze([
    row(0, { provider: "moonshot", model: "kimi-k3", in: 1000, cache_write: 1000, cache_write_1h: 400 }),
  ])

  assert.equal(result.groups[0].profile.id, "kimi")
  assert.deepEqual(result.groups[0].declaredTtls, [
    { ttl: "1h", seconds: 3600, tokens: 400, source: "reported" },
    { ttl: "5m", seconds: 300, tokens: 600, source: "inferred-default-5m" },
  ])
})

test("does not call an unreported OpenAI write a default TTL", () => {
  const result = analyze([
    row(0, { provider: "openai", model: "gpt-6.1-sol", in: 1000, cache_write: 1000 }),
  ])

  assert.equal(result.groups[0].profile.id, "openai")
  assert.deepEqual(result.groups[0].declaredTtls, [])
  assert.equal(result.groups[0].unreportedWriteTokens, 1000)
})

test("marks a vendor that counts no cache tokens instead of reading zeroes as misses", () => {
  const result = analyze([
    row(0, { provider: "kiro", model: "claude-opus-5.5", in: 1000 }),
    row(600, { provider: "kiro", model: "claude-opus-5.5", in: 2000 }),
  ])

  assert.equal(result.groups[0].observed.status, "not-counted")
  assert.equal(result.groups[0].observed.missSamples, 0)
  assert.equal(result.totals.unknownCacheRows, 2)
})

test("groups an aggregator's calls by the upstream that answered", () => {
  const result = analyze([
    row(0, { provider: "openrouter", upstream: "DeepSeek", model: "shared-model", in: 1000, cache_write: 1000 }),
    row(60, { provider: "openrouter", upstream: "DeepSeek", model: "shared-model", in: 100, cache_read: 1900 }),
    row(120, { provider: "openrouter", upstream: "Anthropic", model: "shared-model", in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.groups.length, 2)
  assert.deepEqual(result.groups.map((group) => group.upstream).sort(), ["Anthropic", "DeepSeek"])
  assert.deepEqual(result.groups.map((group) => group.profile.id).sort(), ["anthropic", "deepseek"])
  assert.equal(result.totals.hitPairs, 1)
})

test("never pairs calls across providers, accounts, models or sessions", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { provider: "openai", in: 100, cache_read: 1900 }),
    row(120, { providerAccount: "account-b", in: 100, cache_read: 1900 }),
    row(180, { model: "claude-opus-4", in: 100, cache_read: 1900 }),
    row(240, { session: "session-b", in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.groups.length, 4)
  assert.equal(result.totals.hitPairs, 0)
  assert.equal(result.totals.missPairs, 0)
})

test("does not pair calls from different subagents sharing a session", () => {
  const result = analyze([
    row(0, { subagent: "agent-a", in: 1000, cache_write: 1000 }),
    row(60, { subagent: "agent-b", in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.groups.length, 1)
  assert.equal(result.totals.hitPairs, 0)
  assert.equal(result.groups[0].observed.status, "insufficient")
})

test("a compaction breaks stream continuity", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { compaction: true, in: 100, cache_read: 0, cache_write: 0 }),
    row(120, { in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.totals.hitPairs, 0)
  assert.equal(result.groups[0].observed.status, "insufficient")
})

test("keeps raw extrema visible instead of hiding contradictions with percentiles", () => {
  const rows = [row(0, { in: 1000, cache_write: 1000 })]
  let time = 0
  for (let i = 0; i < 100; i++) {
    time += 10
    rows.push(row(time, { in: 100, cache_read: 1900 }))
  }
  time += 3600
  rows.push(row(time, { in: 100, cache_read: 1900 }))
  for (let i = 0; i < 100; i++) {
    time += 3600
    rows.push(row(time, { in: 0, cache_write: 2000 }))
  }
  time += 1
  rows.push(row(time, { in: 0, cache_write: 2000 }))

  const result = analyze(rows)
  assert.equal(result.groups[0].observed.status, "conflict")
  assert.equal(result.groups[0].observed.lowerSeconds, 3600)
  assert.equal(result.groups[0].observed.upperSeconds, 3600)
  assert.equal(result.groups[0].observed.minMissSeconds, 1)
  assert.equal(result.groups[0].observed.maxMissSeconds, 3600)
})

test("treats equal hit and miss gaps as conflicting evidence", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(600, { in: 100, cache_read: 1900 }),
    row(1200, { in: 0, cache_write: 2000 }),
  ])

  assert.equal(result.groups[0].observed.status, "conflict")
  assert.equal(result.groups[0].observed.lowerSeconds, 600)
  assert.equal(result.groups[0].observed.upperSeconds, 600)
})

test("skips compactions, auxiliary kinds and probe sources", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { kind: "compact", in: 100, cache_read: 1900 }),
    row(120, { compaction: true, in: 100, cache_read: 1900 }),
    row(180, { kind: "classifier", in: 100, cache_read: 1900 }),
    row(240, { source: "mcp", in: 100, cache_read: 1900 }),
    row(300, { source: "search", in: 100, cache_read: 1900 }),
  ])

  assert.equal(result.totals.usableRows, 1)
  assert.equal(result.totals.hitPairs, 0)
})

test("keeps only the most recent 200 evidence rows", () => {
  const rows = [row(0, { in: 1000, cache_write: 1000 })]
  for (let i = 1; i <= 250; i++) rows.push(row(i * 60, { in: 100, cache_read: 1900 }))
  const result = analyze(rows)

  assert.equal(result.groups[0].observed.hitSamples, 250)
  assert.equal(result.groups[0].evidence.length, 200)
})

test("marks contradictory hit and miss gaps as low-confidence conflict", () => {
  const rows = [row(0, { in: 1000, cache_write: 1000 })]
  let time = 0
  for (let i = 0; i < 10; i++) {
    rows.push(row(time + 3600, { in: 100, cache_read: 1900 }))
    rows.push(row(time + 4200, { in: 0, cache_write: 2000 }))
    time += 4200
  }
  const result = analyze(rows)

  assert.equal(result.groups[0].observed.status, "conflict")
  assert.equal(result.groups[0].observed.confidence, "low")
  assert.ok(result.groups[0].observed.score <= 39)
})

test("leaves cache-unknown prompts out of the hit-rate denominator", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { in: 100, cache_read: 1900 }),
    row(120, { in: 9000, cache_read: 0, cache_write: 0, cache_unknown: true }),
  ])

  assert.equal(result.groups[0].hitRate, 1900 / 4000)
})

test("filters the period and excludes probes, failures and empty prompts", () => {
  const result = analyze([
    row(0, { in: 1000, cache_write: 1000 }),
    row(60, { in: 100, cache_read: 1900 }),
    row(120, { kind: "model_list", in: 100, cache_read: 1900 }),
    row(180, { status: 500, in: 100, cache_read: 1900 }),
    row(240, { in: 0, cache_read: 0, cache_write: 0 }),
    row(86_401, { in: 100, cache_read: 1900 }),
  ], { days: 1, now: new Date(at(86_400)) })

  assert.equal(result.totals.rows, 6)
  assert.equal(result.totals.usableRows, 2)
  assert.equal(result.totals.hitPairs, 1)
  assert.equal(result.groups[0].observed.lowerSeconds, 60)
})

test("filters groups by provider, upstream, account and model", () => {
  const result = analyze([
    row(0, { provider: "openrouter", upstream: "DeepSeek", model: "deepseek-v4", providerAccount: "a" }),
    row(0, { provider: "openai", model: "gpt-6", providerAccount: "b" }),
  ])

  assert.equal(filterGroups(result.groups, { provider: "deepseek" }).length, 1)
  assert.equal(filterGroups(result.groups, { provider: "openrouter" }).length, 1)
  assert.equal(filterGroups(result.groups, { account: "b" }).length, 1)
  assert.equal(filterGroups(result.groups, { model: "gpt" }).length, 1)
  assert.equal(filterGroups(result.groups, { provider: "missing" }).length, 0)
})
