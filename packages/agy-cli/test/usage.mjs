import assert from "node:assert/strict"
import childProcess, { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { agyRefusal, createUsageReader, DUE_FOR_RENEWAL, RENEWAL_STALLED, retryIn, usageRenewEnabled, fetchUsage, GATEWAY_NO_FOLDER, parseStatusLineQuota, parseUsageReport, STILL_READING, verifyAskedAtSignIn, verifyLinkIn, verifyRefused } from "../usage.mjs"
import { catalogRows, familiesInGroup, modelsInGroup, storeCatalogRows } from "../model-ids.mjs"
import { USAGE_ONLY_NAMES, usageOnlyDir } from "../gateway-free.mjs"
import { accountsDir, inAccount, tokenFile } from "../account.mjs"
import { forgetStoredSignIn, isDead, noteDead, renewalStalled, whoOf } from "../signin.mjs"
import { ownAgyPath } from "../platform.mjs"
import { AntigravityBridgePlugin } from "../index.mjs"

// A reader's call stops waiting after waitMs (CALL_WAIT_MS, 17s, unless
// given) and says STILL_READING. A test about what a read answers waits for
// the read instead, however slow the machine is: a call that waits 2**31-1ms
// waits as long as the read does, and each read ends by its own deadline.
// A test about giving up passes its own waitMs (plugins#2318).
const UNTIL_SETTLED = 2 ** 31 - 1
const usageReader = (agy, options = {}) => createUsageReader(agy, { waitMs: UNTIL_SETTLED, ...options })

// Live data captured from `agy -p /usage --output-format json` (agy 1.5.9,
// 2026-11-15), group descriptions pasted verbatim.
const LIVE_REPORT = {
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit. Quota is consumed proportionally to the cost of the tokens. Thus, limits will last longer with shorter tasks or using more cost-effective models. The 5-hour limit smooths out aggregate demand to fairly distribute global capacity across all users, while your weekly limit is tied directly to your individual tier.",
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "2026-11-22T11:19:33Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-11-15T16:19:33Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B",
          buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", description: "You have used some of your weekly limit, it will fully refresh in 4 days, 21 hours.", window: "weekly", remaining_fraction: 0.3360503911972046, reset_time: "2026-11-20T09:01:10Z" },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-11-15T16:19:33Z" },
          ],
        },
        {
          name: "Gemini 4 Argon",
          description: "For paid Pro plans, Argon quota is separate. Higher Argon quota (included as part of the larger Gemini quota bucket) is available on Ultra plans.",
          buckets: [
            { id: "gemini-argon-wtu-weekly", name: "Gemini 4 Argon Weekly Limit", window: "weekly", remaining_fraction: 1, reset_time: "2026-11-22T11:19:33Z" },
          ],
        },
      ],
    },
  },
}

// The rows `agy models` listed for the same account, verbatim.
const LIVE_MODEL_ROWS = [
  { id: "gemini-4-argon-medium", name: "Gemini 4 Argon (Medium)", effort: "medium" },
  { id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)", effort: "high" },
  { id: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)", effort: "low" },
  { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)", effort: "high" },
  { id: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)", effort: "xhigh" },
  { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)", effort: "medium" },
  { id: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)", effort: "low" },
  { id: "gemini-pro-orchestrator-g1-pro", name: "Orchestrator (Argon)" },
  { id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)", effort: "high" },
  { id: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)", effort: "medium" },
  { id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)", effort: "low" },
  { id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)", effort: "low" },
  { id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)", effort: "medium" },
  { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)", effort: "high" },
  { id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)", effort: "low" },
  { id: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)", effort: "medium" },
  { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", effort: "high" },
  { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)", effort: "medium" },
]

test("a live report names on each window the ids the listed catalog serves", () => {
  storeCatalogRows(LIVE_MODEL_ROWS)
  const result = parseUsageReport(structuredClone(LIVE_REPORT))
  const pools = result.windows.filter(w => !w.model)
  assert.deepEqual(pools.map(w => [w.pool, w.name]), [
    ["Gemini", "7 days"], ["Gemini", "5 hours"], ["Claude & GPT", "7 days"], ["Claude & GPT", "5 hours"], ["Gemini 4 Argon", "7 days"],
  ])
  assert.deepEqual(pools.map(w => w.models), [
    ["gemini-3.8-flash", "gemini-3.8-flash-high", "gemini-3.8-flash-low", "gemini-3.8-flash-medium", "gemini-4-hydrogen", "gemini-4-hydrogen-high", "gemini-4-hydrogen-low", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-xhigh"],
    ["gemini-3.8-flash", "gemini-3.8-flash-high", "gemini-3.8-flash-low", "gemini-3.8-flash-medium", "gemini-4-hydrogen", "gemini-4-hydrogen-high", "gemini-4-hydrogen-low", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-xhigh"],
    ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium", "claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low", "claude-sonnet-5-5-medium", "gpt-oss-120b", "gpt-oss-120b-medium"],
    ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium", "claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low", "claude-sonnet-5-5-medium", "gpt-oss-120b", "gpt-oss-120b-medium"],
    // Argon's description names no model; its group name is a catalog name.
    ["gemini-4-argon", "gemini-4-argon-high", "gemini-4-argon-low", "gemini-4-argon-medium"],
  ])
  assert.deepEqual(pools.map(w => w.used), [0, 0, 66.394961, 0, 0])
  // agy names a family in the description even though it lists no bare id.
  assert.ok(pools[2].models.includes("gpt-oss-120b"))
  // the pools' windows are set aside: they hold their models at a cap
  assert.ok(pools.every(w => w.aside === true))
  storeCatalogRows(null)
})

// will930128 on X: an Opus 5.5 routing group showed the agy-cli account's
// share as not known, last behind every account known, while its card
// showed Claude & GPT's 5 hours and 7 days. Every window was aside, so
// magpie's routing had none to weigh it by.
test("a model's own window is not set aside, so routing weighs the account by it", () => {
  storeCatalogRows(LIVE_MODEL_ROWS)
  const result = parseUsageReport(structuredClone(LIVE_REPORT))
  const own = result.windows.filter(w => w.model)
  assert.equal(own.length, 6)
  assert.ok(own.every(w => !w.aside && w.used !== undefined && w.models.length > 0))
  const opus = own.find(w => w.model === "claude-opus-5-5")
  assert.deepEqual([opus.pool, opus.used, opus.aside], ["Claude & GPT", 66.394961, undefined])
  assert.ok(opus.models.includes("claude-opus-5-5-high"))
  storeCatalogRows(null)
})

test("each model family a group names has its own window in the pool, at the pool's most used bucket", () => {
  storeCatalogRows(LIVE_MODEL_ROWS)
  const result = parseUsageReport(structuredClone(LIVE_REPORT))
  const own = result.windows.filter(w => w.model)
  assert.deepEqual(own.map(w => [w.name, w.model, w.family, w.pool, w.used, w.span, w.resetsAt]), [
    ["Claude Opus 5.5", "claude-opus-5-5", "Claude", "Claude & GPT", 66.394961, 604800, "2026-11-20T09:01:10.000Z"],
    ["Claude Sonnet 5.5", "claude-sonnet-5-5", "Claude", "Claude & GPT", 66.394961, 604800, "2026-11-20T09:01:10.000Z"],
    ["Gemini 3.8 Flash", "gemini-3.8-flash", "Gemini", "Gemini", 0, 604800, "2026-11-22T11:19:33.000Z"],
    ["Gemini 4 Argon", "gemini-4-argon", "Gemini", "Gemini 4 Argon", 0, 604800, "2026-11-22T11:19:33.000Z"],
    ["Gemini 4 Hydrogen", "gemini-4-hydrogen", "Gemini", "Gemini", 0, 604800, "2026-11-22T11:19:33.000Z"],
    ["GPT-OSS 120B", "gpt-oss-120b", "GPT-OSS", "Claude & GPT", 66.394961, 604800, "2026-11-20T09:01:10.000Z"],
  ])
  // a model's window names every id of its family, effort levels too
  assert.deepEqual(own[0].models, ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium"])
  // the models' windows come first, then the pools', as the antigravity plugin sent them
  assert.ok(result.windows.slice(0, own.length).every(w => w.model))

  // the 5 hours used more than the week: a model reads the 5 hours
  const busy = structuredClone(LIVE_REPORT)
  busy.command.data.groups[0].buckets[1].remaining_fraction = 0.25
  const flash = parseUsageReport(busy).windows.find(w => w.model === "gemini-3.8-flash")
  assert.deepEqual([flash.used, flash.span, flash.resetsAt], [75, 18000, "2026-11-15T16:19:33.000Z"])

  // a model two groups name reads the one that stops it first
  const twice = structuredClone(LIVE_REPORT)
  twice.command.data.groups[2].description = "Models within this group: Gemini 4 Argon, Gemini 3.8 Flash"
  twice.command.data.groups[2].buckets[0].remaining_fraction = 0.4
  const again = parseUsageReport(twice).windows.find(w => w.model === "gemini-3.8-flash")
  assert.deepEqual([again.pool, again.used], ["Gemini 4 Argon", 60])

  // a pool whose buckets say no share: its models get no window, not a guess
  const blind = structuredClone(LIVE_REPORT)
  for (const b of blind.command.data.groups[1].buckets) delete b.remaining_fraction
  assert.ok(!parseUsageReport(blind).windows.some(w => w.model && w.pool === "Claude & GPT"))
  storeCatalogRows(null)

  // no catalog: the pools' windows alone
  assert.ok(!parseUsageReport(structuredClone(LIVE_REPORT)).windows.some(w => w.model))
})

// CNYellowMaster on X: agy's "Gemini Models" names Gemini 4 Hydrogen and
// Gemini 3.8 Flash, not Gemini 4 Neon, which the catalog serves. Neon got
// no window, so routing read both accounts' share of it as not known and
// asked the first in the order, its Gemini week spent, before the one
// with Gemini left.
test("a family the catalog serves and no group names is in its vendor's pool, when one listed group has that vendor's models", () => {
  const NEON = [
    { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", effort: "high" },
    { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)", effort: "low" },
  ]
  storeCatalogRows([...LIVE_MODEL_ROWS, ...NEON])
  const spent = structuredClone(LIVE_REPORT)
  spent.command.data.groups[0].buckets[0].remaining_fraction = 0
  const result = parseUsageReport(spent)
  const neon = result.windows.find(w => w.model === "gemini-4-neon")
  assert.ok(neon, "Gemini 4 Neon has a window of its own")
  assert.deepEqual([neon.name, neon.family, neon.pool, neon.used, neon.span, neon.aside], ["Gemini 4 Neon", "Gemini", "Gemini", 100, 604800, undefined])
  assert.deepEqual(neon.models, ["gemini-4-neon", "gemini-4-neon-high", "gemini-4-neon-low"])
  // the pool's windows name it too, so a cap on the pool holds it
  assert.ok(result.windows.filter(w => !w.model && w.pool === "Gemini").every(w => w.models.includes("gemini-4-neon-high")))
  // not Argon's pool, whose description lists no models, nor Claude & GPT's
  assert.ok(!result.windows.some(w => w.pool !== "Gemini" && w.models?.includes("gemini-4-neon")))
  // the Orchestrator still gets none (#1891's rule, kept)
  assert.ok(!result.windows.some(w => w.models?.includes("gemini-pro-orchestrator-g1-pro")))
  // every other window is as before
  storeCatalogRows(LIVE_MODEL_ROWS)
  const before = parseUsageReport(structuredClone(spent)).windows
  storeCatalogRows([...LIVE_MODEL_ROWS, ...NEON])
  const strip = ws => ws.filter(w => w.model !== "gemini-4-neon").map(w => ({ ...w, models: w.models?.filter(id => !id.startsWith("gemini-4-neon")) }))
  assert.deepEqual(strip(parseUsageReport(structuredClone(spent)).windows), before)

  // two listed groups with Gemini models: which pool is Neon's is not
  // known, so it gets no window, not a guess
  const twice = structuredClone(spent)
  twice.command.data.groups[2].description = "Models within this group: Gemini 4 Argon"
  assert.ok(!parseUsageReport(twice).windows.some(w => w.models?.includes("gemini-4-neon")))
  // a family of a vendor no listed group has: none either
  storeCatalogRows([...LIVE_MODEL_ROWS, { id: "veo-4", name: "Veo 4" }])
  assert.ok(!parseUsageReport(structuredClone(spent)).windows.some(w => w.models?.includes("veo-4")))
  storeCatalogRows(null)
})

test("ids on windows follow the catalog, and names agy adds match nothing until it lists them", () => {
  storeCatalogRows(LIVE_MODEL_ROWS)
  // A renamed model: the description keeps the old name, the catalog the new.
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Claude Opus 5.5", name: "x" }),
    ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium"])
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Claude Opus 6", name: "x" }), [])
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Claude Opus 5.5 and Claude Opus 6", name: "x" }),
    ["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium"])
  // A group whose name matches no catalog name gets no ids, not guesses.
  assert.deepEqual(modelsInGroup({ name: "Veo models" }), [])
  // No catalog yet: no ids at all, windows stay account-level.
  storeCatalogRows(null)
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Claude Opus 5.5" }), [])
  // The separator list "A, B and C" also splits with no comma before "and".
  storeCatalogRows([{ id: "m1", name: "Model One" }, { id: "m2", name: "Model Two" }])
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Model One and Model Two" }), ["m1", "m2"])
  // One display name used by two families matches neither.
  storeCatalogRows([{ id: "a-high", name: "Twin (High)", effort: "high" }, { id: "b", name: "Twin" }, { id: "c", name: "Solo" }])
  assert.deepEqual(modelsInGroup({ description: "Models within this group: Twin, Solo" }), ["c"])
  storeCatalogRows(null)
})

test("catalogRows and nameIndex stay isolated per account", () => {
  const ultra = [
    { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", effort: "high" },
    { id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)", effort: "low" },
    { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", effort: "high" },
  ]
  const pro = [
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)", effort: "high" },
  ]
  const claudeGroup = { description: "Models within this group: Claude Sonnet 5.5, Claude Sonnet 4.6" }
  const homeA = "/tmp/agy-test-home-a"
  const homeB = "/tmp/agy-test-home-b"
  try {
    storeCatalogRows(ultra)
    inAccount(homeA, () => storeCatalogRows(pro))
    inAccount(homeB, () => storeCatalogRows([{ id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)", effort: "high" }]))

    assert.deepEqual(catalogRows().map(r => r.id), ultra.map(r => r.id))
    assert.deepEqual(modelsInGroup(claudeGroup), ["claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low"])
    assert.deepEqual(inAccount(homeA, () => catalogRows().map(r => r.id)), pro.map(r => r.id))
    assert.deepEqual(inAccount(homeA, () => modelsInGroup(claudeGroup)), ["claude-sonnet-4-6"])
    assert.deepEqual(inAccount(homeA, () => familiesInGroup(claudeGroup).map(f => f.id)), ["claude-sonnet-4-6"])
    assert.deepEqual(inAccount(homeB, () => modelsInGroup(claudeGroup)), [])

    // Clearing one account does not clear the others.
    inAccount(homeA, () => storeCatalogRows(null))
    assert.equal(inAccount(homeA, () => catalogRows()), null)
    assert.deepEqual(inAccount(homeA, () => modelsInGroup(claudeGroup)), [])
    assert.deepEqual(modelsInGroup(claudeGroup), ["claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low"])
    assert.deepEqual(inAccount(homeB, () => catalogRows().map(r => r.id)), ["gemini-3.8-flash-high"])
  } finally {
    storeCatalogRows(null)
    inAccount(homeA, () => storeCatalogRows(null))
    inAccount(homeB, () => storeCatalogRows(null))
  }
})

const report = groups => ({ status: "SUCCESS", command: { name: "usage", data: { groups } } })
const group = (buckets, name = "Gemini Models", description = "For paid Pro plans, Argon quota is separate.") => ({ name, description, buckets })
const bucket = (overrides = {}) => ({ id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.75, ...overrides })

test("maps all groups/cadences to display-only Magpie windows, without invented identity", () => {
  const result = parseUsageReport(report([
    group([bucket(), bucket({ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.5 })]),
    group([bucket({ id: "3p-5h", remaining_fraction: 0 }), bucket({ id: "3p-weekly", window: "weekly", remaining_fraction: 1 })], "Claude and GPT models"),
    group([bucket({ id: "gemini-argon-weekly", window: "weekly", remaining_fraction: 0.53 })], "Gemini 4 Argon"),
  ]))
  assert.equal(result.windows.length, 5)
  assert.deepEqual(result.windows.map(w => w.pool + " · " + w.name), ["Gemini · 5 hours", "Gemini · 7 days", "Claude & GPT · 5 hours", "Claude & GPT · 7 days", "Gemini 4 Argon · 7 days"])
  assert.deepEqual(result.windows.map(w => w.used), [25, 50, 100, 0, 47])
  assert.deepEqual(result.windows.map(w => w.span), [18000, 604800, 18000, 604800, 604800])
  assert.ok(result.windows.every(w => w.aside === true))
  assert.equal(result.plan, undefined)
  assert.equal(result.user, undefined)
})

test("accepts camel case and nested/oneof fractions plus ISO and epoch-second resets", () => {
  const result = parseUsageReport(JSON.stringify(report([{
    displayName: "Gemini Models",
    buckets: [
      { bucketId: "gemini-5h", displayName: "Session", window: "5h", remaining: { remainingFraction: 0.4 }, resetTime: "2026-10-27T02:00:00+02:00" },
      { bucketId: "gemini-weekly", remaining: { case: "remainingFraction", value: 0.8 }, resetTime: "1793059200" },
    ],
  }])))
  assert.equal(result.windows[0].used, 60)
  assert.equal(result.windows[0].resetsAt, "2026-10-27T00:00:00.000Z")
  assert.equal(result.windows[1].used, 20)
  assert.equal(result.windows[1].resetsAt, "2026-10-27T00:00:00.000Z")
  assert.equal(result.windows[1].span, 604800)
})

test("unknown, invalid and disabled quotas are never reported as zero/full usage", () => {
  const result = parseUsageReport(report([group([
    bucket(),
    ...[null, undefined, "0.5", true, -0.1, 1.1, NaN, Infinity].map((remaining_fraction, i) => bucket({ id: `unknown-${i}`, remaining_fraction, reset_time: "2026-10-27T00:00:00Z" })),
    bucket({ id: "disabled", disabled: true }),
    bucket({ id: "other-oneof", remaining_fraction: undefined, remaining: { case: "unlimited", value: 1 } }),
  ])]))
  assert.equal(result.windows.length, 10)
  assert.ok(result.windows.slice(1).every(w => w.used === undefined && w.display === "Limits not available" && w.aside))
  assert.equal(result.windows[1].resetsAt, "2026-10-27T00:00:00.000Z")
})

test("weekly-only reports stay weekly; explicit unknown cadence never becomes five hours", () => {
  const result = parseUsageReport(report([group([
    bucket({ id: "gemini-weekly", window: undefined, name: "Weekly Limit Remaining" }),
    bucket({ id: "gemini-5h", window: "custom", name: "Special limit", reset_time: "bad" }),
    bucket({ id: "other", window: undefined, name: "Other", reset_time: "2026-10-27T00:00:00Z" }),
  ])]))
  assert.equal(result.windows[0].span, 604800)
  assert.equal(result.windows[1].span, undefined)
  assert.equal(result.windows[1].resetsAt, undefined)
  assert.equal(result.windows[2].span, undefined)
})

test("requires a successful usage command with at least one enabled measured bucket", () => {
  for (const value of [
    "invalid-json", {}, { status: "ERROR", error: "secret@example.com" },
    { ...report([group([bucket()])]), command: { name: "models", data: {} } },
    report([]), report([group([bucket({ disabled: true })])]),
    report([group([bucket({ remaining_fraction: undefined })])]),
    report([group([{ remaining_fraction: 0.5 }])]),
  ]) {
    assert.throws(() => parseUsageReport(value), error => !error.message.includes("secret@example.com"))
  }
})

// Polls until the pid is gone. The bound is generous: a SIGKILLed child is
// reaped only when the kernel and this event loop get to it, which takes
// longer on a loaded machine.
async function waitForPidExit(pid, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch (err) {
      if (err?.code === "ESRCH") return
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
}

// Polls until a descendant that was killed no longer runs code. A dead orphan
// can stay a zombie on Linux until its new parent reaps it.
async function waitForNotRunning(pid, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let state
  while (Date.now() < deadline) {
    state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim()
    if (!state || state.startsWith("Z")) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail(`descendant ${pid} still runs (${state})`)
}

// Runs fetchUsage against a hanging fixture and returns the children it
// spawned. The timeout covers both children, and a loaded machine can spend
// all of it starting the version child, so the budget doubles until the
// timeout lands while the child under test runs (the report child, or with
// version: true the version child). With onTaskkill, taskkill calls are
// recorded and handed to it instead of being run.
async function timedOut(f, { version = false, onTaskkill } = {}) {
  const originalSpawn = childProcess.spawn
  for (let timeoutMs = 600; ; timeoutMs *= 2) {
    const children = []
    const kills = []
    try {
      childProcess.spawn = (file, args, options) => {
        if (file === "taskkill" && onTaskkill) {
          kills.push({ args, options })
          onTaskkill(args)
          return { unref() {} }
        }
        const child = originalSpawn(file, args, options)
        children.push({ pid: child.pid })
        return child
      }
      syncBuiltinESMExports()
      await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs }), /didn't (?:say its version|finish) in \d/)
    } finally {
      childProcess.spawn = originalSpawn
      syncBuiltinESMExports()
    }
    // The version child is spawned first, the report child second.
    const target = children[version ? 0 : 1]
    if (target || timeoutMs >= 20_000) {
      assert.ok(target, `the ${version ? "version" : "report"} child never started within ${timeoutMs}ms`)
      return { children, kills, target }
    }
    for (const pid of await f.pids(children)) await waitForPidExit(pid)
  }
}

async function fixture(t, extraEnv = {}) {
  const isWin = process.platform === "win32"
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-test-"))
  t.after(async () => {
    for (let i = 0; i < 6; i++) {
      try { await fs.rm(directory, { recursive: true, force: true }); break }
      catch { await new Promise(r => setTimeout(r, 50)) }
    }
  })
  const script = path.join(directory, "fake.mjs")
  const executable = path.join(directory, isWin ? "agy.cmd" : "agy")
  const logPath = path.join(directory, "calls.jsonl")
  await fs.writeFile(script, String.raw`
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
const startedAt = Date.now()
const args = process.argv.slice(2)
// A slow start on a loaded machine; set TEST_START_DELAY_MS to reproduce one.
const startDelay = Number(process.env.TEST_START_DELAY_MS) || 0
if (startDelay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, startDelay)
const version = args[0] === "--version"
const guardRun = process.platform === "win32"
  ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "\"" + process.env.BROWSER + "\""], { windowsHide: true })
  : spawnSync(process.env.BROWSER)
const record = {
  args, cwd: process.cwd(), pid: process.pid, startedAt,
  update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
  path: process.env.PATH, browser: process.env.BROWSER,
  browserContent: (() => { try { return fs.readFileSync(process.env.BROWSER, "utf8") } catch { return null } })(),
  agent: fs.readFileSync(path.join(process.cwd(), "AGENTS.md"), "utf8"),
  hooks: JSON.parse(fs.readFileSync(path.join(process.cwd(), ".agents/hooks.json"), "utf8")),
  agentDefinition: fs.existsSync(path.join(process.cwd(), ".agents/agents")),
  mode: fs.statSync(process.cwd()).mode & 0o777,
  guard: guardRun.status,
  // TEST_BUSY: a file another fake agy holds while it reads
  ...(process.env.TEST_BUSY && !version ? { busy: fs.existsSync(process.env.TEST_BUSY) } : {}),
}
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(record) + "\n")
if (process.env.TEST_BUSY && !version) fs.writeFileSync(process.env.TEST_BUSY, String(process.pid))
const mode = process.env.TEST_MODE
// plugins#1602: print mode refuses at the eligibility check (agy 1.5.18's
// bytes); agy acp's session/new names TEST_TIER; the TUI, in a terminal,
// asks for the cursor first and then hands its statusLine command agy's
// payloads, TEST_QUOTA in the second.
if (mode === "eligibility" && !version) {
  const note = extra => fs.appendFileSync(process.env.TEST_LOG, JSON.stringify({ pid: process.pid, ...extra }) + "\n")
  if (args[0] === "acp") {
    let buf = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", chunk => {
      buf += chunk
      let n
      while ((n = buf.indexOf("\n")) >= 0) {
        const message = JSON.parse(buf.slice(0, n))
        buf = buf.slice(n + 1)
        note({ acp: message.method })
        const result = message.method === "initialize"
          ? { protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { tier: true, systemPrompt: { append: true } } } }, agentInfo: { name: "Antigravity ACP Server", version: "1.5.18" } }
          : { sessionId: "d622672b-c237-40d5-9037-7861087f972f", ...(process.env.TEST_TIER ? { _meta: { antigravity: { tier: JSON.parse(process.env.TEST_TIER) } } } : {}) }
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n")
      }
    })
  } else if (args.includes("usage")) {
    // agy usage (1.5.22 on) refuses at the same check, its report on
    // stdout (test/catalog.mjs's recorded refusal). Without this branch the
    // fake fell through to the TUI's and threw on its missing --settings,
    // and only Bun's crash print, which quotes the source lines above,
    // carried "not eligible" to the test (plugins#2308).
    console.log(JSON.stringify({ status: "ERROR", response: "", error: "Account ineligible: Your current account is not eligible for Antigravity, because it is not currently available in your location." }))
    process.exitCode = 1
    process.exit()
  } else if (args.includes("-p")) {
    console.log(JSON.stringify({ conversation_id: "", status: "ERROR", response: "", error: "Eligibility check failed: Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.", duration_seconds: 0, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 }, finished_reason: "error" }))
    console.error("error: Eligibility check failed: Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.")
    process.exitCode = 1
    process.exit()
  } else {
    const settings = JSON.parse(args[args.indexOf("--settings") + 1])
    note({ tty: Boolean(process.stdin.isTTY && process.stdout.isTTY), settings })
    process.stdin.setRawMode?.(true)
    process.stdout.write("\x1b[6n")
    let heard = ""
    process.stdin.on("data", chunk => {
      heard += chunk
      if (!heard.includes("\x1b[1;1R") || heard.includes("done")) return
      heard += "done"
      note({ answered: true })
      const payload = state => JSON.stringify({ cwd: process.cwd(), version: "1.5.18", product: "antigravity", agent_state: state, terminal_width: 120 })
      spawnSync("/bin/sh", ["-c", settings.statusLine.command], { input: payload("authenticating") })
      if (process.env.TEST_QUOTA) {
        const quota = JSON.parse(payload("initializing"))
        quota.quota = JSON.parse(process.env.TEST_QUOTA)
        spawnSync("/bin/sh", ["-c", settings.statusLine.command], { input: JSON.stringify(quota) })
      }
    })
  }
  setInterval(() => {}, 1000)
} else if (mode === "version-hang" && version || mode === "hang" && !version) {
  if (process.env.TEST_ERROR) console.error(process.env.TEST_ERROR)
  setInterval(() => {}, 1000)
}
else if (version) {
  console.log(process.env.TEST_VERSION || "1.5.19")
} else if (mode === "fail-in-dir" && args[0] === "--gemini_dir") {
  // a read on a usage folder agy finds no sign-in in
  console.error("Error: Please sign in to view account usage.")
  process.exitCode = 1
} else if (mode === "fail") {
  console.error(process.env.TEST_ERROR || "oops secret@example.com https://secret.invalid/token")
  if (process.env.TEST_FAILURE_REPORT) console.log(process.env.TEST_FAILURE_REPORT)
  process.exitCode = 1
} else if (mode === "oversize") {
  process.stdout.write("x".repeat(1024 * 1024 + 1))
} else if (mode === "combined-output") {
  process.stdout.write("x".repeat(600))
  process.stderr.write("y".repeat(600))
} else if (mode === "malformed") {
  console.log("invalid secret@example.com")
} else if (mode === "stderr-only") {
  // agy 1.5.22's "agy usage" prints request failures to stderr with an empty
  // stdout, and can still exit 0. It must be reported, not parsed as a report.
  console.error(process.env.TEST_ERROR || "Error: connection reset")
} else if (mode === "descendant") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", windowsHide: true })
  fs.writeFileSync(process.env.TEST_DESCENDANT, String(child.pid))
  child.unref()
  console.log(process.env.TEST_REPORT)
} else {
  if (mode === "delay") await new Promise(resolve => setTimeout(resolve, Number(process.env.TEST_REPORT_DELAY_MS) || 150))
  if (process.env.TEST_BUSY && !version) fs.rmSync(process.env.TEST_BUSY, { force: true })
  console.log(process.env.TEST_REPORT)
}
`)
  if (isWin) {
    await fs.writeFile(executable, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
  } else {
    await fs.writeFile(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 })
  }
  const env = { ...process.env, TEST_LOG: logPath, TEST_REPORT: JSON.stringify(report([group([bucket()])])), TEST_DESCENDANT: path.join(directory, "descendant"), ...extraEnv }
  return {
    executable, env,
    // agy's stored sign-in can't be read here (signin.mjs is tested on its
    // own)
    options: { env, tempRoot: directory, signIn: async () => ({ state: "unknown" }) },
    async logs() { return (await fs.readFile(logPath, "utf8")).trim().split("\n").map(line => JSON.parse(line)) },
    // Every pid to see gone after a kill: the spawned children, and the agy
    // each one ran that got as far as logging (on Windows a grandchild under
    // cmd.exe).
    async pids(children) {
      let logs = []
      try { logs = await this.logs() } catch (error) { if (error?.code !== "ENOENT") throw error }
      return [...new Set([...children.map(child => child.pid), ...logs.map(log => log.pid)])]
    },
    async assertClean() { assert.deepEqual((await fs.readdir(directory)).filter(name => name.startsWith("agy-usage-")), []) },
  }
}

test("queries only the structured command in a private, restricted workspace and cleans up", async t => {
  const f = await fixture(t, { AGY_CLI_DISABLE_AUTO_UPDATE: "false" })
  const originalSpawn = childProcess.spawn
  const spawns = []
  let result
  try {
    childProcess.spawn = (file, args, options) => {
      spawns.push({ file, args, options })
      return originalSpawn(file, args, options)
    }
    syncBuiltinESMExports()
    result = await fetchUsage(f.executable, f.options)
  } finally {
    childProcess.spawn = originalSpawn
    syncBuiltinESMExports()
  }
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.equal(logs.length, 2)
  assert.equal(spawns.length, 2)
  for (const [index, actual] of spawns.entries()) {
    if (actual.file === "taskkill") continue
    if (process.platform !== "win32") {
      assert.equal(actual.file, f.executable)
      assert.deepEqual(actual.args, logs[index].args)
      assert.equal(actual.options.detached, true)
    } else {
      assert.equal(actual.options.detached, false)
    }
    assert.equal(actual.options.windowsHide, true, "usage must hide both version and report child windows")
    assert.deepEqual(actual.options.stdio, ["ignore", "pipe", "pipe"])
    assert.equal(path.basename(actual.options.cwd), path.basename(logs[index].cwd))
    assert.equal(actual.options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "false", "a value the user set is passed on as written")
    assert.equal(actual.options.env.TEST_LOG, f.env.TEST_LOG)
    assert.notEqual(actual.options.env, f.env)
  }
  assert.deepEqual(logs[0].args, ["--version"])
  // agy's default agent: no --agent (a custom agent costs four times the quota from agy 1.5.17)
  assert.deepEqual(logs[1].args.slice(0, 4), ["-p", "/usage", "--output-format", "json"])
  assert.ok(!logs[1].args.includes("--agent"))
  assert.equal(logs[1].args[4], "--print-timeout")
  assert.match(logs[1].args[5], /^\d+s$/)
  for (const log of logs) {
    if (process.platform !== "win32") assert.equal(log.mode, 0o700)
    assert.equal(log.update, "false")
    assert.equal(log.agent, "Do not run model prompts or tools.\n")
    assert.equal(log.agentDefinition, false)
    // the tool gate names no tool: whatever a model tried would fail
    const gate = log.hooks["tool-gate"].PreToolUse[0]
    assert.equal(gate.matcher, "*")
    assert.match(gate.hooks[0].command, /tool-gate\.mjs'?$/)
    assert.equal(log.guard, 1)
    // macOS process.cwd() canonicalizes /var to /private/var.
    assert.equal(path.basename(log.path.split(path.delimiter)[0]), path.basename(log.cwd))
    assert.equal(path.dirname(log.browser), log.path.split(path.delimiter)[0])
    assert.equal(path.basename(log.browser), process.platform === "win32" ? "open.cmd" : "open")
    await assert.rejects(fs.stat(log.cwd), { code: "ENOENT" })
  }
  assert.equal(f.env.AGY_CLI_DISABLE_AUTO_UPDATE, "false")
  await f.assertClean()
})

test("agy 1.5.22+ reads usage through `agy usage`, not print mode", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.22" })
  const result = await fetchUsage(f.executable, f.options)
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.deepEqual(logs[0].args, ["--version"])
  assert.deepEqual(logs[1].args, ["usage", "--output-format", "json"])
  await f.assertClean()
})

test("agy before 1.5.22 keeps `agy -p /usage`", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.21" })
  const result = await fetchUsage(f.executable, f.options)
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.deepEqual(logs[1].args.slice(0, 4), ["-p", "/usage", "--output-format", "json"])
  assert.equal(logs[1].args[4], "--print-timeout")
  await f.assertClean()
})

test("with the app's gateway on, agy 1.5.22+ still uses `-p /usage` for --gemini_dir", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.22" })
  const folder = path.join(path.dirname(f.env.TEST_LOG), "agy-own")
  const result = await fetchUsage(f.executable, { ...f.options, geminiDir: async () => ({ gateway: true, dir: folder }) })
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.deepEqual(logs[1].args.slice(0, 7), ["--gemini_dir", folder, "-p", "/usage", "--output-format", "json", "--print-timeout"])
  await f.assertClean()
})

test("agy usage failures printed only to stderr are reported, not parsed as a report", async t => {
  const f = await fixture(t, { TEST_MODE: "stderr-only", TEST_VERSION: "1.5.22", TEST_ERROR: "Error: connection reset" })
  await assert.rejects(fetchUsage(f.executable, f.options), /network request/)
  await f.assertClean()
})

test("with nothing set, usage children run with auto-update off", async t => {
  const f = await fixture(t)
  const env = { ...f.env }
  for (const key of Object.keys(env)) if (/^agy_cli_disable_auto_update$/i.test(key)) delete env[key]
  const result = await fetchUsage(f.executable, { ...f.options, env })
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.equal(logs.length, 2)
  for (const log of logs) assert.equal(log.update, "true")
  assert.equal("AGY_CLI_DISABLE_AUTO_UPDATE" in env, false)
})

// plugins#1591 (I-am-c, agy 1.5.18): with magpie's Antigravity takeover on,
// ~/.gemini/config/config.json holds the app's gateway, agy reads it, and on
// a gateway its /usage answers SUCCESS with no groups: "agy returned no
// enabled, measured quota buckets". The read goes to a folder without it.
test("with the app's gateway on, /usage reads a folder without it (--gemini_dir), and the reader passes it on", async t => {
  const f = await fixture(t)
  const folder = path.join(path.dirname(f.env.TEST_LOG), "agy-own")
  const asked = []
  const geminiDir = async (agy) => { asked.push(agy); return { gateway: true, dir: folder } }
  const result = await fetchUsage(f.executable, { ...f.options, geminiDir })
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.deepEqual(logs[0].args, ["--version"])
  assert.deepEqual(logs[1].args.slice(0, 7), ["--gemini_dir", folder, "-p", "/usage", "--output-format", "json", "--print-timeout"])
  assert.deepEqual(asked, [f.executable])
  // createUsageReader hands the folder to the read it runs
  const read = usageReader(async () => f.executable, { ...f.options, geminiDir })
  await read()
  const again = await f.logs()
  assert.deepEqual(again.at(-1).args.slice(0, 3), ["--gemini_dir", folder, "-p"])
})

// tmr11235 (on X): every usage read started agy on the folder of the
// user's 4,162 conversations, and agy's backend goes through all of them
// on each start. The quota is read on a folder with the sign-in alone.
test("agy usage reads the quota on the usage folder (--gemini_dir before `usage`), not the user's", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.24" })
  const own = path.join(path.dirname(f.env.TEST_LOG), "usage-only")
  const sources = []
  const usageDir = async (source) => { sources.push(source); return own }
  const result = await fetchUsage(f.executable, { ...f.options, usageDir, geminiDir: async () => ({ gateway: false, dir: null, quiet: "/accounts/b/.gemini" }) })
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.equal(logs.length, 2)
  assert.deepEqual(logs[1].args, ["--gemini_dir", own, "usage", "--output-format", "json"])
  assert.deepEqual(sources, [path.join(os.homedir(), ".gemini")])
  // with the app's gateway on, the usage folder stands for the gateway-free one
  await fetchUsage(f.executable, { ...f.options, usageDir, geminiDir: async () => ({ gateway: true, dir: "/agy-own" }) })
  assert.deepEqual((await f.logs()).at(-1).args, ["--gemini_dir", own, "usage", "--output-format", "json"])
  assert.equal(sources.at(-1), "/agy-own")
})

test("a read on the usage folder that fails is read again where agy would read it", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.24", TEST_MODE: "fail-in-dir" })
  const own = path.join(path.dirname(f.env.TEST_LOG), "usage-only")
  const result = await fetchUsage(f.executable, { ...f.options, usageDir: async () => own })
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.deepEqual(logs.slice(1).map(log => log.args), [
    ["--gemini_dir", own, "usage", "--output-format", "json"],
    ["usage", "--output-format", "json"],
  ])
})

test("with no usage folder, a read that may renew the sign-in, or agy before `agy usage`, reads as before", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.24" })
  const own = path.join(path.dirname(f.env.TEST_LOG), "usage-only")
  await fetchUsage(f.executable, { ...f.options, usageDir: async () => null })
  assert.deepEqual((await f.logs()).at(-1).args, ["usage", "--output-format", "json"])
  await fetchUsage(f.executable, { ...f.options, usageDir: async () => { throw new Error("EPERM") } })
  assert.deepEqual((await f.logs()).at(-1).args, ["usage", "--output-format", "json"])
  await fetchUsage(f.executable, { ...f.options, usageDir: async () => own, renewDue: true })
  assert.deepEqual((await f.logs()).at(-1).args, ["usage", "--output-format", "json"])
  const old = await fixture(t, { TEST_VERSION: "1.5.21" })
  await fetchUsage(old.executable, { ...old.options, usageDir: async () => own })
  assert.deepEqual((await old.logs()).at(-1).args.slice(0, 2), ["-p", "/usage"])
})

test("the reader uses the usage folder only while agy's access token has well over USAGE_DIR_RENEW_MS left", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.24" })
  const own = path.join(path.dirname(f.env.TEST_LOG), "usage-only")
  const clock = 1_000_000_000
  const at = (expiresAt, state = "present") => async () => (state === "present" ? { state, fp: "a", canRenew: true, expiresAt, expired: false } : { state })
  const argsOf = async (signIn) => {
    const read = usageReader(() => f.executable, { ...f.options, signIn, now: () => clock, usageDir: async () => own })
    const reply = await read({ asked: true })
    assert.equal(reply.error, undefined, reply.error)
    return (await f.logs()).at(-1).args
  }
  assert.deepEqual(await argsOf(at(clock + 60 * 60 * 1000)), ["--gemini_dir", own, "usage", "--output-format", "json"])
  assert.deepEqual(await argsOf(at(clock + 10 * 60 * 1000)), ["usage", "--output-format", "json"])
  assert.deepEqual(await argsOf(at(0)), ["usage", "--output-format", "json"])
  assert.deepEqual(await argsOf(at(0, "unknown")), ["usage", "--output-format", "json"])
})

test("usageOnlyDir links the sign-in and settings, no conversation, and follows the source", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-dir-"))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = path.join(root, "home", ".gemini")
  const cli = path.join(source, "antigravity-cli")
  await fs.mkdir(path.join(cli, "conversations"), { recursive: true })
  await fs.mkdir(path.join(source, "config"), { recursive: true })
  await fs.writeFile(path.join(source, "config", "config.json"), "{}")
  for (const name of USAGE_ONLY_NAMES) await fs.writeFile(path.join(cli, name), name)
  await fs.writeFile(path.join(cli, "conversations", "a.db"), "x")
  await fs.writeFile(path.join(cli, "conversation_summaries.db"), "x")
  const env = { XDG_STATE_HOME: path.join(root, "state") }
  const dir = usageOnlyDir(source, env)
  assert.ok(dir.startsWith(path.join(root, "state", "agy-bridge", "usage") + path.sep))
  assert.equal(usageOnlyDir(source, env), dir)
  assert.notEqual(usageOnlyDir(path.join(root, "other", ".gemini"), env), dir)
  assert.deepEqual((await fs.readdir(path.join(dir, "antigravity-cli"))).sort(), [...USAGE_ONLY_NAMES].sort())
  assert.equal(await fs.readlink(path.join(dir, "antigravity-cli", "antigravity-oauth-token")), path.join(cli, "antigravity-oauth-token"))
  assert.equal(await fs.readFile(path.join(dir, "config", "config.json"), "utf8"), "{}")
  // agy wrote its renewed token over the link: the next read links the source again
  await fs.rm(path.join(dir, "antigravity-cli", "antigravity-oauth-token"))
  await fs.writeFile(path.join(dir, "antigravity-cli", "antigravity-oauth-token"), "agy's own")
  usageOnlyDir(source, env)
  assert.equal(await fs.readFile(path.join(dir, "antigravity-cli", "antigravity-oauth-token"), "utf8"), "antigravity-oauth-token")
  // signed out in the source: no sign-in is kept here either
  await fs.rm(path.join(cli, "antigravity-oauth-token"))
  usageOnlyDir(source, env)
  await assert.rejects(fs.lstat(path.join(dir, "antigravity-cli", "antigravity-oauth-token")))
  // a folder that can't be made: none, the read goes where agy would
  await fs.writeFile(path.join(root, "file"), "")
  assert.equal(usageOnlyDir(source, { XDG_STATE_HOME: path.join(root, "file") }), null)
  assert.equal(usageOnlyDir("", env), null)
})

// /usage opens a session, and a new agy's first session resumes what the
// folder's summaries file lists as running (index.mjs quietSummaries)
test("the folder's summaries are quieted before /usage starts its agy", async t => {
  const f = await fixture(t)
  const quieted = []
  const quietSummaries = async (dir) => {
    const ran = await f.logs().catch(() => [])
    quieted.push([dir, ran.filter(log => log.args.includes("/usage")).length])
  }
  await fetchUsage(f.executable, { ...f.options, quietSummaries, geminiDir: async () => ({ gateway: false, dir: null, quiet: "/accounts/b/.gemini" }) })
  await fetchUsage(f.executable, { ...f.options, quietSummaries, geminiDir: async () => ({ gateway: true, dir: "/own", quiet: "/own" }) })
  // each before its own /usage run
  assert.deepEqual(quieted, [["/accounts/b/.gemini", 0], ["/own", 1]])
})

test("with the app's gateway off, /usage runs on agy's own folder as before", async t => {
  const f = await fixture(t)
  await fetchUsage(f.executable, { ...f.options, geminiDir: async () => ({ gateway: false, dir: null }) })
  const logs = await f.logs()
  assert.deepEqual(logs[1].args.slice(0, 2), ["-p", "/usage"])
  assert.ok(!logs[1].args.some(arg => /gemini[-_]dir/.test(arg)))
})

test("a gateway agy can't be pointed past says why and runs no agy", async t => {
  const f = await fixture(t)
  await assert.rejects(fetchUsage(f.executable, { ...f.options, geminiDir: async () => ({ gateway: true, dir: null }) }), error => error.message === GATEWAY_NO_FOLDER)
  await assert.rejects(f.logs(), { code: "ENOENT" })
  await f.assertClean()
})

test("an agy that doesn't know --gemini_dir is asked to update, not read as signed out", async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "flags provided but not defined: -gemini_dir\nUsage of agy:" })
  await assert.rejects(fetchUsage(f.executable, { ...f.options, geminiDir: async () => ({ gateway: true, dir: path.join(path.dirname(f.env.TEST_LOG), "agy-own") }) }), error => error.message === GATEWAY_NO_FOLDER)
  await f.assertClean()
})

test("simulated Windows fetches usage with hidden, attached children and a cmd browser guard", { skip: process.platform === "win32" }, async t => {
  const f = await fixture(t, { PATH: "/usr/bin:/bin", Path: "C:\\Windows\\System32" })
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")
  const originalSpawn = childProcess.spawn
  const spawns = []
  let taskkills = 0
  let result
  try {
    Object.defineProperty(process, "platform", { ...descriptor, value: "win32" })
    childProcess.spawn = (file, args, options) => {
      if (file === "taskkill") {
        taskkills++
        return { unref() {} }
      }
      spawns.push({ file, args, options })
      return originalSpawn(file, args, options)
    }
    syncBuiltinESMExports()
    result = await fetchUsage(f.executable, f.options)
  } finally {
    Object.defineProperty(process, "platform", descriptor)
    childProcess.spawn = originalSpawn
    syncBuiltinESMExports()
  }
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  assert.equal(logs.length, 2)
  assert.equal(spawns.length, 2)
  assert.equal(taskkills, 0, "a clean Windows run must never launch taskkill")
  for (const [index, actual] of spawns.entries()) {
    assert.equal(actual.file, f.executable)
    assert.deepEqual(actual.args, logs[index].args)
    assert.equal(path.basename(actual.options.cwd), path.basename(logs[index].cwd))
    assert.equal(actual.options.detached, false, "Windows children stay attached to the runner")
    assert.equal(actual.options.windowsHide, true)
    assert.equal(actual.options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true")
    assert.ok(!("Path" in actual.options.env), "mixed-case Path must be folded into PATH")
    assert.equal(actual.options.env.PATH, actual.options.cwd + path.delimiter + "/usr/bin:/bin")
  }
  for (const log of logs) {
    assert.equal(log.update, "true")
    assert.equal(path.basename(path.dirname(log.browser)), path.basename(log.cwd))
    assert.equal(path.basename(log.browser), "open.cmd")
    assert.equal(log.browserContent, "@exit /b 1\r\n")
    await assert.rejects(fs.stat(log.cwd), { code: "ENOENT" })
  }
  await f.assertClean()
})

test("simulated Windows timeouts kill the whole tree via taskkill /T /F /PID", { skip: process.platform === "win32" }, async t => {
  const f = await fixture(t, { TEST_MODE: "hang" })
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")
  let run
  try {
    Object.defineProperty(process, "platform", { ...descriptor, value: "win32" })
    run = await timedOut(f, {
      // Emulate taskkill termination so the killed child releases its pipes on this POSIX host.
      onTaskkill(args) { try { process.kill(Number(args[3]), "SIGKILL") } catch {} },
    })
  } finally {
    Object.defineProperty(process, "platform", descriptor)
  }
  const treeKills = run.kills.filter(kill => kill.args[3] === String(run.target.pid))
  assert.equal(treeKills.length, 1)
  assert.deepEqual(treeKills[0].args, ["/T", "/F", "/PID", String(run.target.pid)])
  assert.equal(treeKills[0].options.windowsHide, true)
  // The runner must actually stop both children, not just stop waiting for them.
  for (const pid of await f.pids(run.children)) await waitForPidExit(pid)
  await f.assertClean()
})

test("simulated Windows tree-kills pipe-holding descendants after the CLI parent exits", { skip: process.platform === "win32" }, async t => {
  const f = await fixture(t, { TEST_MODE: "descendant" })
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")
  const originalSpawn = childProcess.spawn
  const kills = []
  let result
  try {
    Object.defineProperty(process, "platform", { ...descriptor, value: "win32" })
    childProcess.spawn = (file, args, options) => {
      if (file === "taskkill") {
        kills.push({ args, options })
        // Emulate /T tree termination so the inherited pipe closes on this POSIX host.
        try { process.kill(Number(readFileSync(f.env.TEST_DESCENDANT, "utf8")), "SIGKILL") } catch {}
        try { process.kill(Number(args[3]), "SIGKILL") } catch {}
        return { unref() {} }
      }
      return originalSpawn(file, args, options)
    }
    syncBuiltinESMExports()
    result = await fetchUsage(f.executable, f.options)
  } finally {
    Object.defineProperty(process, "platform", descriptor)
    childProcess.spawn = originalSpawn
    syncBuiltinESMExports()
  }
  assert.equal(result.windows[0].used, 25)
  const logs = await f.logs()
  const treeKills = kills.filter(kill => kill.args[3] === String(logs[1].pid))
  assert.equal(treeKills.length, 1)
  assert.deepEqual(treeKills[0].args, ["/T", "/F", "/PID", String(logs[1].pid)])
  await waitForNotRunning(Number(await fs.readFile(f.env.TEST_DESCENDANT, "utf8")))
  await f.assertClean()
})

test("retries locked-directory removal (EBUSY) until it succeeds", async t => {
  const f = await fixture(t)
  const originalRm = fs.rm
  const attempts = []
  let result
  try {
    fs.rm = async (target, options) => {
      attempts.push(target)
      if (attempts.length <= 2) {
        const error = new Error("EBUSY: directory is locked")
        error.code = "EBUSY"
        throw error
      }
      return originalRm(target, options)
    }
    syncBuiltinESMExports()
    result = await fetchUsage(f.executable, f.options)
  } finally {
    fs.rm = originalRm
    syncBuiltinESMExports()
  }
  assert.equal(result.windows[0].used, 25)
  assert.equal(attempts.length, 3)
  for (const target of attempts) assert.ok(path.basename(target).startsWith("agy-usage-"))
  await f.assertClean()
})

test("stops retrying locked-directory removal after four attempts without failing the query", async t => {
  const f = await fixture(t)
  const originalRm = fs.rm
  let attempts = 0
  try {
    fs.rm = async () => {
      attempts++
      const error = new Error("EBUSY: directory is locked")
      error.code = "EBUSY"
      throw error
    }
    syncBuiltinESMExports()
    assert.equal((await fetchUsage(f.executable, f.options)).windows[0].used, 25)
  } finally {
    fs.rm = originalRm
    syncBuiltinESMExports()
  }
  assert.equal(attempts, 4)
  const root = path.dirname(f.env.TEST_LOG)
  for (const name of (await fs.readdir(root)).filter(name => name.startsWith("agy-usage-"))) {
    await fs.rm(path.join(root, name), { recursive: true, force: true })
  }
  await f.assertClean()
})

test("rejects old/unverified versions before any possible model prompt", async t => {
  for (const version of ["1.5.18", "1.1.11", "garbage", "1.3", "1.3.5-beta"]) {
    const f = await fixture(t, { TEST_VERSION: version })
    await assert.rejects(fetchUsage(f.executable, f.options), /1\.5\.19/)
    assert.equal((await f.logs()).length, 1)
    await f.assertClean()
  }
  for (const version of ["1.5.19", "1.5.20", "2.0.0"]) {
    const f = await fixture(t, { TEST_VERSION: version })
    assert.equal((await fetchUsage(f.executable, f.options)).windows.length, 1)
    await f.assertClean()
  }
})

test("only concurrent refreshes share work, and callers cannot mutate each other's data", async t => {
  const f = await fixture(t, { TEST_MODE: "delay" })
  const read = usageReader(() => f.executable, f.options)
  const results = await Promise.all([read(), read(), read()])
  assert.equal((await f.logs()).length, 2)
  assert.equal(results[0].signIn, "renewed")
  results[0].windows[0].used = 99
  assert.equal(results[1].windows[0].used, 25)
  await read()
  // the next refresh reads quota again; agy's --version answer is kept for
  // its binary (plugins#1544)
  assert.deepEqual((await f.logs()).map((call) => call.args[0]), ["--version", "-p", "-p"])
  await f.assertClean()
})

// tmr11235 on X (agy-cli 0.1.211): seven `agy usage` at once, one per
// account, on a four-core server. Each account's reader is its own, so the
// one-at-a-time rule is the module's.
test("one usage read runs at a time, across every account's reader", async t => {
  const busy = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-busy-")), "busy")
  t.after(() => fs.rm(path.dirname(busy), { recursive: true, force: true }))
  const accounts = await Promise.all([0, 1, 2].map(() => fixture(t, { TEST_MODE: "delay", TEST_REPORT_DELAY_MS: "400", TEST_BUSY: busy })))
  const readers = accounts.map(f => usageReader(() => f.executable, f.options))
  // a refresh asks each account, and one twice: that one is shared
  const results = await Promise.all([...readers.map(read => read()), readers[0]()])
  for (const result of results) assert.equal(result.windows[0].used, 25)
  const reads = []
  for (const f of accounts) reads.push(...(await f.logs()).filter(log => log.args[0] !== "--version"))
  assert.equal(reads.length, 3)
  // none started while another account's agy was reading
  assert.deepEqual(reads.map(log => log.busy), [false, false, false])
  for (const f of accounts) await f.assertClean()
})

test("reports sanitized failures and preserves the bridge sign-in; failures back off, then are retried", async t => {
  for (const [message, expected, signIn] of [
    ["Not logged in secret@example.com https://secret.invalid/token", /sign in again/, "expired"],
    ["Eligibility check failed: EOF secret@example.com", /eligibility check failed on a network/, "kept"],
    ["not eligible secret@example.com", /not eligible/, "kept"],
    // Google's 403 #3501 (agy 1.5.9's words, three people on X on 11-16):
    // the account, with what to do about it, not "not eligible"
    ["Eligibility check failed: PERMISSION_DENIED (code 403): You do not have a valid license of this product. Please contact your administrator to request a license. If you are not an enterprise user and believe you are receiving this message as an error, please try using the latest version and logging in again. (#3501). Please log out (/logout) and log back in (/login). secret@example.com", /#3501[\s\S]*\/logout[\s\S]*AGY_ADC_AUTH/, "kept"],
    ["connection refused: secret@example.com https://secret.invalid", /network or proxy/, "kept"],
    ["unrecognized secret@example.com", /could not read usage/, "kept"],
  ]) {
    const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: message })
    let clock = 1_000_000
    const read = usageReader(() => f.executable, { ...f.options, now: () => clock })
    const result = await read()
    assert.deepEqual(result.windows, [])
    assert.equal(result.signIn, signIn)
    assert.match(result.error, expected)
    assert.doesNotMatch(result.error, /secret|https:/)
    const runs = (await f.logs()).length
    f.env.TEST_MODE = ""
    // held: agy isn't run again until the backoff ends
    const again = await read()
    assert.deepEqual(again.windows, [])
    assert.equal(again.error, result.error)
    assert.equal((await f.logs()).length, runs)
    clock += 10 * 60 * 1000
    const ok = await read()
    assert.equal(ok.windows.length, 1)
    assert.equal(ok.signIn, "renewed")
    await f.assertClean()
  }
})

// tmr11235 on X (magpie v0.1.4520): the account's usage said "agy CLI not
// found" while its chats ran through agy. A read made before agy was there
// was held for the backoff, which grows to hours; agy found since is read
// at once, and a failure held for one agy isn't another's.
test("no agy found is not held: an agy found since is read at once", async t => {
  const f = await fixture(t)
  let agy = null
  const clock = 1_000_000
  const read = usageReader(() => agy, { ...f.options, now: () => clock })
  for (let i = 0; i < 3; i++) {
    const missing = await read()
    assert.deepEqual(missing.windows, [])
    assert.equal(missing.signIn, "kept")
    assert.match(missing.error, /agy CLI not found[\s\S]*Sign in to this account again/)
  }
  agy = f.executable
  const found = await read()
  assert.equal(found.error, undefined)
  assert.equal(found.windows.length, 1)
  await f.assertClean()
})

test("a failure held for one agy is not another agy's", async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "connection refused" })
  let agy = f.executable
  const clock = 1_000_000
  const read = usageReader(() => agy, { ...f.options, now: () => clock })
  assert.match((await read()).error, /network or proxy/)
  f.env.TEST_MODE = ""
  assert.match((await read()).error, /network or proxy/, "the same agy is held")
  const other = path.join(path.dirname(f.executable), "agy2" + path.extname(f.executable))
  await fs.copyFile(f.executable, other)
  await fs.chmod(other, 0o755)
  agy = other
  assert.equal((await read()).windows.length, 1)
  await f.assertClean()
})

// agy updating itself writes a new binary at the same path. The update the
// reporter of plugins#1761 saw (1.5.17 to 1.5.20, the plugin and its host
// restarted minutes later) is this fake failing, slowly or not, and then
// replaced by one that answers.
async function updateInPlace(f) {
  const next = f.executable + ".new"
  const body = await fs.readFile(f.executable, "utf8")
  await fs.writeFile(next, body + (process.platform === "win32" ? "rem 1.5.20\r\n" : "# 1.5.20\n"), { mode: 0o700 })
  await fs.rename(next, f.executable)
}

test("an agy updated in place is read at once, not held for the old binary's failures (plugins#1761)", async t => {
  for (const [mode, expected] of [["fail", /network or proxy/], ["version-hang", /didn't say its version/]]) {
    const f = await fixture(t, { TEST_MODE: mode, TEST_ERROR: "connection refused" })
    let clock = 0
    const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock })
    const runs = async () => (await f.logs()).length
    // the old binary fails twice in a row, so its hold has grown
    assert.match((await read()).error, expected)
    clock += 60 * 60 * 1000
    assert.match((await read()).error, expected)
    const before = await runs()
    f.env.TEST_MODE = ""
    clock += 60 * 1000
    assert.match((await read()).error, expected, `${mode}: the same binary is held`)
    assert.equal(await runs(), before)
    await updateInPlace(f)
    const result = await read()
    assert.equal(result.error, undefined, `${mode}: ${result.error}`)
    assert.equal(result.windows.length, 1)
    assert.ok(await runs() > before)
    await f.assertClean()
  }
})

test("a new binary starts its own count: one failure after an update is held ten minutes, not the old binary's hours", async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "unrecognized" })
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, now: () => clock })
  const minute = 60 * 1000
  const runs = async () => (await f.logs()).filter(l => l.args[0] !== "--version").length
  await read()
  for (const wait of [10, 20, 40]) {
    clock += wait * minute
    await read()
  }
  assert.match((await read()).error, /again in 1\.3 hours\.$/)
  await updateInPlace(f)
  assert.match((await read()).error, /again in 10 minutes\.$/, "the updated binary fails once")
  const before = await runs()
  clock += 10 * minute
  await read()
  assert.equal(await runs(), before + 1, "read again ten minutes after its first failure")
  await f.assertClean()
})

test("a first start that keeps running out of time is never held past ten minutes", async t => {
  const f = await fixture(t, { TEST_MODE: "version-hang" })
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock })
  const minute = 60 * 1000
  const runs = async () => (await f.logs()).length
  assert.match((await read()).error, /didn't say its version[\s\S]*magpie asks agy again in a minute\.$/)
  for (const wait of [1, 2, 4, 8, 10, 10]) {
    const before = await runs()
    clock += wait * minute - 1000
    const held = await read()
    assert.equal(await runs(), before, `run again before ${wait} minutes`)
    assert.match(held.error, /magpie asks agy again in (?:a minute|\d+ minutes)\.$/)
    clock += 1000
    const again = await read()
    assert.equal(await runs(), before + 1, `not run again after ${wait} minutes`)
    assert.match(again.error, /didn't say its version/)
  }
  await f.assertClean()
})

test("a held failure says when agy is asked again", async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "connection refused" })
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, now: () => clock })
  assert.match((await read()).error, /network or proxy[\s\S]* magpie asks agy again in 10 minutes\.$/)
  clock += 4 * 60 * 1000 + 1
  assert.match((await read()).error, / magpie asks agy again in 6 minutes\.$/)
  for (const [ms, said] of [[1, "a minute"], [60_000, "a minute"], [61_000, "2 minutes"], [59 * 60_000, "59 minutes"], [60 * 60_000, "an hour"], [90 * 60_000, "1.5 hours"], [6 * 60 * 60_000, "6 hours"]]) {
    assert.equal(retryIn(ms), said, String(ms))
  }
  await f.assertClean()
})

const startupAuthLogs = [
  "W1115 15:13:30.249469      10 cache.go:157] error getting token source: You are not logged into Antigravity.",
  "I1115 15:13:30.317328       1 server_oauth.go:226] OAuth: authenticated successfully",
  "I1115 15:13:32.684688       1 printmode.go:411] Print mode: silent auth succeeded",
].join("\n")

test("startup auth diagnostics cannot invalidate a usable sign-in on command failure", async t => {
  for (const [stderr, finalError] of [
    [startupAuthLogs + "\nconnection reset by peer", undefined],
    [startupAuthLogs, "quota request timed out"],
    [startupAuthLogs, undefined],
  ]) {
    forgetStoredSignIn({ dead: true })
    t.after(() => forgetStoredSignIn({ dead: true }))
    const f = await fixture(t, {
      TEST_MODE: "fail", TEST_ERROR: stderr,
      ...(finalError ? { TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", error: finalError }) } : {}),
    })
    const stored = { state: "present", fp: "healthy", canRenew: true, expired: false }
    let clock = 0
    const read = usageReader(() => f.executable, { ...f.options, signIn: async () => stored, now: () => clock })
    const result = await read()
    assert.equal(result.signIn, "kept")
    f.env.TEST_MODE = ""
    clock += 10 * 60 * 1000
    assert.equal((await read()).windows.length, 1, "same credential must recover without logging in")
  }
})

test("a final structured error takes precedence over contradictory diagnostics", async t => {
  for (const [stderr, error, signIn] of [
    ["Authentication required", "connection reset", "kept"],
    [startupAuthLogs + "\nconnection reset", "Authentication required", "expired"],
    [startupAuthLogs, "invalid_grant: Token has been expired or revoked", "expired"],
  ]) {
    const f = await fixture(t, {
      TEST_MODE: "fail", TEST_ERROR: stderr,
      TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", error }),
    })
    assert.equal((await usageReader(() => f.executable, f.options)()).signIn, signIn)
  }
  assert.throws(() => parseUsageReport({ status: "ERROR", error: "connection reset", response: "Authentication required" }), e => e.kind !== "auth")
})

test("a timeout with only OAuth diagnostics backs off and recovers with the same sign-in", async t => {
  forgetStoredSignIn({ dead: true })
  t.after(() => forgetStoredSignIn({ dead: true }))
  const f = await fixture(t, { TEST_MODE: "hang", TEST_ERROR: startupAuthLogs })
  const stored = { state: "present", fp: "refreshing", canRenew: true, expired: true }
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock, signIn: async () => stored })
  assert.equal((await read()).signIn, "kept")
  const runs = (await f.logs()).length
  assert.equal(runs, 2, "the report child must have started")
  assert.equal((await read()).signIn, "kept")
  assert.equal((await f.logs()).length, runs)
  f.env.TEST_MODE = ""
  clock += 10 * 60 * 1000
  assert.equal((await read()).windows.length, 1)
  await f.assertClean()
})

test("backoff doubles per failure up to six hours", async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "unrecognized" })
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, now: () => clock })
  const minute = 60 * 1000
  const runs = async () => (await f.logs()).filter(l => l.args[0] !== "--version").length
  await read()
  for (const wait of [10, 20, 40, 80, 160, 320, 360, 360]) {
    const before = await runs()
    clock += (wait - 1) * minute
    await read()
    assert.equal(await runs(), before, `run again before ${wait} minutes`)
    clock += minute
    await read()
    assert.equal(await runs(), before + 1, `not run again after ${wait} minutes`)
  }
  await f.assertClean()
})

test("never runs agy while it has no stored sign-in, or one that ended with nothing to renew it", async t => {
  const f = await fixture(t)
  const ended = { state: "present", fp: "a", canRenew: false, expiresAt: 1, expired: true }
  for (const stored of [{ state: "missing" }, ended]) {
    let reads = 0
    const read = usageReader(() => f.executable, { ...f.options, signIn: async () => { reads++; return stored } })
    for (let i = 0; i < 3; i++) {
      const result = await read()
      assert.deepEqual(result.windows, [])
      assert.equal(result.signIn, "expired")
      assert.match(result.error, /sign in again|Sign in again/i)
    }
    assert.equal(reads, 3)
  }
  await assert.rejects(f.logs(), { code: "ENOENT" })
  // signing in again: agy runs, and the sign-in reads as renewed
  let stored = { state: "missing" }
  const read = usageReader(() => f.executable, { ...f.options, signIn: async () => stored })
  assert.equal((await read()).signIn, "expired")
  stored = { state: "present", fp: "b", canRenew: true, expiresAt: 0, expired: false }
  const back = await read()
  assert.equal(back.windows.length, 1)
  assert.equal(back.signIn, "renewed")
  assert.equal((await read()).signIn, "renewed")
  await f.assertClean()
})

test("a sign-in agy failed on isn't run again in the background until another is stored", async t => {
  forgetStoredSignIn({ dead: true })
  t.after(() => forgetStoredSignIn({ dead: true }))
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "You are not logged in. Please sign in." })
  let clock = 0
  let stored = { state: "present", fp: "old", canRenew: true, expiresAt: 0, expired: false }
  const read = usageReader(() => f.executable, { ...f.options, now: () => clock, signIn: async () => stored })
  assert.equal((await read()).signIn, "expired")
  const runs = (await f.logs()).length
  f.env.TEST_MODE = ""
  clock += 7 * 60 * 60 * 1000
  const held = await read()
  assert.equal(held.signIn, "expired")
  assert.equal((await f.logs()).length, runs)
  stored = { ...stored, fp: "new", expired: false }
  const back = await read()
  assert.equal(back.windows.length, 1)
  assert.equal(back.signIn, "renewed")
  await f.assertClean()
})

test("a hung sign-in with an ended token is never restarted until the credential changes", async t => {
  for (const output of ["", "Open https://accounts.google.com/ to sign in", startupAuthLogs + "\nWaiting for browser authentication"]) {
    forgetStoredSignIn({ dead: true })
    t.after(() => forgetStoredSignIn({ dead: true }))
    const f = await fixture(t, { TEST_MODE: "hang", TEST_ERROR: output })
    let stored = { state: "present", fp: "hung", canRenew: true, expired: true }
    let clock = 0
    const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock, signIn: async () => stored })
    assert.equal((await read()).signIn, "expired")
    const runs = (await f.logs()).length
    assert.equal(runs, 2, "the report child must have started")
    f.env.TEST_MODE = ""
    for (const hours of [0, 7, 24]) {
      clock = hours * 60 * 60 * 1000
      assert.equal((await read()).signIn, "expired")
      assert.equal((await f.logs()).length, runs, "background polling must not reopen the browser")
    }
    stored = { ...stored, fp: "signed-in-again", expired: false }
    const result = await read()
    assert.equal(result.signIn, "renewed")
    assert.equal(result.windows.length, 1)
    await f.assertClean()
  }
})

// TODD257, plugins#2304: agy's renewal of an ended access token didn't reach
// Google, and agy then said it needs a sign-in, or waited on one. The
// lines are the reporter's, as agy logs them and with glog's prefix.
const glog = (lines, tid = "502") => lines.map((line, i) => `W1209 10:4${i}:01.123456     ${tid} auth.go:9${i}] ${line}`).join("\n")
const badGatewayLines = [
  "keyringAuth: loaded token, expiry=... expired=true",
  'token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  'keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  "Silent sign-in failed; session requests fail with auth_required until the client signs in.",
]
const keyringStallLines = [
  "keyringAuth: loaded token, expiry=... expired=true",
  "keyringAuth: timed out after 10s, skipping keyring auth",
]

test("a renewal that didn't reach Google keeps a sign-in it can renew (plugins#2304)", async t => {
  // agy's own "Error: authentication failed: %v" around its own
  // "You are not logged into Antigravity." (both in agy 1.5.27's binary)
  const refused = JSON.stringify({ status: "ERROR", error: "Error: authentication failed: You are not logged into Antigravity." })
  for (const [mode, stderr] of [
    ["fail", badGatewayLines.join("\n")],
    ["fail", glog(badGatewayLines)],
    ["hang", keyringStallLines.join("\n") + "\nWaiting for browser authentication"],
    ["hang", glog(keyringStallLines) + "\nOpen https://accounts.google.com/ to sign in"],
  ]) {
    forgetStoredSignIn({ dead: true })
    t.after(() => forgetStoredSignIn({ dead: true }))
    const f = await fixture(t, { TEST_MODE: mode, TEST_ERROR: stderr, ...(mode === "fail" ? { TEST_FAILURE_REPORT: refused } : {}) })
    const stored = { state: "present", fp: "renewable", canRenew: true, expired: true }
    let clock = 0
    const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock, signIn: async () => stored })
    const result = await read()
    assert.equal(result.signIn, "kept", stderr)
    assert.equal(result.error, `${RENEWAL_STALLED} magpie asks agy again in 10 minutes.`)
    assert.doesNotMatch(result.error, /oauth2|Bad Gateway|expiry/, "agy's own lines stay out of the message")
    assert.equal(isDead(stored), false, "a renewal that didn't reach Google isn't a dead sign-in")
    const runs = (await f.logs()).length
    assert.equal((await read()).signIn, "kept")
    assert.equal((await f.logs()).length, runs, "held, not asked again at once")
    f.env.TEST_MODE = ""
    clock += 10 * 60 * 1000
    const back = await read()
    assert.equal(back.windows.length, 1, "the same credential reads once the network is back")
    assert.equal(back.signIn, "renewed", "a lapse marked for it before 0.1.245 is cleared (plugins#2309)")
    await f.assertClean()
  }
})

// plugins#2309: a clean read said "renewed" only after this reader had said
// "expired", so a lapse magpie marked before a restart (the reader is new),
// before 0.1.245 (a renewal that never reached Google), or from a request
// stayed marked through every clean read after it, and the account stayed
// "sign in again" while agy used it. A clean read says "renewed" each time;
// magpie keeps a request's 401 told after the read began over it.
test("a clean read says the sign-in works, whatever this reader said before (plugins#2309)", async t => {
  forgetStoredSignIn({ dead: true })
  t.after(() => forgetStoredSignIn({ dead: true }))
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "You are not logged in. Please sign in." })
  const stored = { state: "present", fp: "kept-over-restart", canRenew: true, expiresAt: 0, expired: false }
  const before = usageReader(() => f.executable, { ...f.options, signIn: async () => stored })
  assert.equal((await before()).signIn, "expired")
  // magpie restarts: a new process, a new reader, and agy's sign-in works
  // again (signed in in agy, or the network is back)
  forgetStoredSignIn({ dead: true })
  f.env.TEST_MODE = ""
  const after = usageReader(() => f.executable, { ...f.options, signIn: async () => stored })
  const first = await after()
  assert.equal(first.windows.length, 1)
  assert.equal(first.signIn, "renewed")
  // and a reader that never said "expired" (the lapse came from a request)
  const fresh = usageReader(() => f.executable, { ...f.options, signIn: async () => ({ ...stored, fp: "never-said" }) })
  assert.equal((await fresh()).signIn, "renewed")
  await f.assertClean()
})

test("Google's own refusal beside a stalled line, or a sign-in with nothing to renew it, still ends it", async t => {
  for (const [stderr, error] of [
    [glog(badGatewayLines), "invalid_grant: Token has been expired or revoked"],
    [glog([...keyringStallLines, 'token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."']), "Authentication required"],
  ]) {
    forgetStoredSignIn({ dead: true })
    t.after(() => forgetStoredSignIn({ dead: true }))
    const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: stderr, TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", error }) })
    const stored = { state: "present", fp: "revoked", canRenew: true, expired: true }
    const read = usageReader(() => f.executable, { ...f.options, signIn: async () => stored })
    assert.equal((await read()).signIn, "expired", error)
    assert.equal(isDead(stored), true)
    await f.assertClean()
  }
  // no refresh token: the access token alone is the sign-in
  forgetStoredSignIn({ dead: true })
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: glog(badGatewayLines), TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", error: "Authentication required" }) })
  const stored = { state: "present", fp: "no-refresh", canRenew: false, expired: false }
  assert.equal((await usageReader(() => f.executable, { ...f.options, signIn: async () => stored })()).signIn, "expired")
  await f.assertClean()
})

test("renewalStalled: a renewal's transport failure, never Google's refusal or a thread id", () => {
  for (const said of [
    badGatewayLines.join("\n"), glog(badGatewayLines), keyringStallLines.join("\n"), glog(keyringStallLines),
    'token refresh failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host',
    'token refresh failed: Post "https://oauth2.googleapis.com/token": proxyconnect tcp: dial tcp 127.0.0.1:7890: connect: connection refused',
    'keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": context deadline exceeded',
    "token refresh failed: oauth2: cannot fetch token: 503 Service Unavailable",
  ]) assert.equal(renewalStalled(said), true, said)
  for (const said of [
    "", "Authentication required", "connection refused", startupAuthLogs,
    // glog's thread id 502 on an auth line is no 502 reply
    "W1209 10:41:01.123456     502 auth.go:91] keyringAuth: saved token invalid: oauth2: token expired and refresh token is not set",
    'token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."',
    glog(badGatewayLines) + '\ntoken refresh failed: oauth2: "invalid_grant" "Bad Request"',
    "Error: authentication failed: You are not logged into Antigravity.",
  ]) assert.equal(renewalStalled(said), false, said)
})

test("a deadline spent before agy started is no hung sign-in", async t => {
  forgetStoredSignIn({ dead: true })
  t.after(() => forgetStoredSignIn({ dead: true }))
  const f = await fixture(t)
  const stored = { state: "present", fp: "unstarted", canRenew: true, expired: true }
  const originalSpawn = childProcess.spawn
  const originalNow = Date.now
  let result
  try {
    childProcess.spawn = (file, args, options) => {
      const child = originalSpawn(file, args, options)
      if ([file, ...args].some(arg => String(arg).includes("--version"))) {
        child.once("exit", () => { Date.now = () => originalNow() + 60 * 60_000 })
      }
      return child
    }
    syncBuiltinESMExports()
    result = await usageReader(() => f.executable, { ...f.options, timeoutMs: 15_000, signIn: async () => stored })()
  } finally {
    Date.now = originalNow
    childProcess.spawn = originalSpawn
    syncBuiltinESMExports()
  }
  assert.deepEqual((await f.logs()).map(call => call.args[0]), ["--version"], "the report run never started")
  assert.equal(result.signIn, "kept")
  assert.match(result.error, /^agy's own usage read didn't finish in 15s\./)
  assert.equal(isDead(stored), false)
  await f.assertClean()
})

test("a timeout with a live access token preserves the sign-in", async t => {
  const f = await fixture(t, { TEST_MODE: "hang", TEST_ERROR: "Waiting for browser authentication" })
  const live = { state: "present", fp: "live", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }
  const result = await usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, signIn: async () => live })()
  assert.equal(result.signIn, "kept")
  await f.assertClean()
})

test("invalid and oversized stdout/stderr reports fail within the output budget", async t => {
  for (const [mode, expected, maxOutputBytes] of [
    ["malformed", /invalid usage report/, undefined],
    ["oversize", /size limit/, undefined],
    ["combined-output", /size limit/, 1000],
  ]) {
    const f = await fixture(t, { TEST_MODE: mode })
    await assert.rejects(fetchUsage(f.executable, { ...f.options, ...(maxOutputBytes ? { maxOutputBytes } : {}) }), expected)
    await f.assertClean()
  }
})

// plugins#1544: agy --version took 5 to 17 seconds on a one-CPU Linux host,
// and the quota read was given up at 3 seconds, before it could start.
test("a slow agy --version can finish within the usage deadline, and is asked once", async t => {
  const f = await fixture(t, { TEST_START_DELAY_MS: "4000" })
  const result = await fetchUsage(f.executable, { ...f.options, timeoutMs: 15_000 })
  assert.equal(result.windows.length, 1)
  assert.deepEqual((await f.logs()).map(call => call.args[0]), ["--version", "-p"])
  const again = await fetchUsage(f.executable, { ...f.options, timeoutMs: 15_000 })
  assert.equal(again.windows.length, 1)
  assert.deepEqual((await f.logs()).map(call => call.args[0]), ["--version", "-p", "-p"], "the same binary isn't asked its version again")
  await f.assertClean()
})

test("version/report hangs time out, terminate the process, and leave no workspace", async t => {
  for (const mode of ["version-hang", "hang"]) {
    const f = await fixture(t, { TEST_MODE: mode })
    const run = await timedOut(f, { version: mode === "version-hang" })
    // The runner must actually stop the child, not just stop waiting for it.
    for (const pid of await f.pids(run.children)) await waitForPidExit(pid)
    await f.assertClean()
  }
})

// plugins#856: a --version that takes the whole deadline (a loaded machine,
// or a slow agy start as in plugins#1544) leaves the report run no time to
// start. That is the same timeout as one that runs out while it reads: the
// read says it didn't finish, and is held back as a slow one.
test("a deadline spent by --version is the report's timeout, not a bare error", async t => {
  const f = await fixture(t)
  const originalSpawn = childProcess.spawn
  const originalNow = Date.now
  try {
    childProcess.spawn = (file, args, options) => {
      const child = originalSpawn(file, args, options)
      // the clock passes the deadline once --version has answered
      if ([file, ...args].some(arg => String(arg).includes("--version"))) {
        child.once("exit", () => { Date.now = () => originalNow() + 60 * 60_000 })
      }
      return child
    }
    syncBuiltinESMExports()
    await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs: 15_000 }), error => {
      assert.match(error.message, /^agy's own usage read didn't finish in 15s\./)
      assert.equal(error.kind, "timeout")
      return true
    })
  } finally {
    Date.now = originalNow
    childProcess.spawn = originalSpawn
    syncBuiltinESMExports()
  }
  assert.deepEqual((await f.logs()).map(call => call.args[0]), ["--version"], "the report run never started")
  await f.assertClean()
})

test("cancellation stops a running report and cleans its private workspace", async t => {
  const f = await fixture(t, { TEST_MODE: "hang" })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 600)
  try {
    await assert.rejects(fetchUsage(f.executable, { ...f.options, signal: controller.signal }), /cancelled/)
  } finally { clearTimeout(timer) }
  await f.assertClean()
  const alreadyAborted = new AbortController()
  alreadyAborted.abort()
  await assert.rejects(fetchUsage(f.executable, { ...f.options, signal: alreadyAborted.signal }), /cancelled/)
  await f.assertClean()
})

test("terminates owned pipe-inheriting descendants even when the CLI parent already exited", async t => {
  const f = await fixture(t, { TEST_MODE: "descendant" })
  await fetchUsage(f.executable, f.options)
  const pid = Number(await fs.readFile(f.env.TEST_DESCENDANT, "utf8"))
  if (process.platform === "win32") {
    await waitForPidExit(pid)
  } else {
    await waitForNotRunning(pid)
  }
  await f.assertClean()
})

test("missing executables and filesystem failures do not leak local paths", async t => {
  const f = await fixture(t)
  for (const executable of [null, path.join(f.env.TEST_LOG, "missing")]) {
    const result = await usageReader(() => executable, f.options)()
    assert.equal(result.windows.length, 0)
    assert.ok(result.error)
    assert.doesNotMatch(result.error, /agy-usage-test-/)
    await f.assertClean()
  }
  const result = await usageReader(() => f.executable, { ...f.options, tempRoot: f.executable })()
  assert.ok(result.error)
  assert.doesNotMatch(result.error, /agy-usage-test-/)
})

// ---- the quota is read through agy alone ---------------------------------
//
// Google made T3 Code take out code that read agy's stored sign-in and
// asked Google's quota endpoint itself (T3 Code PR #43026). The plugin did
// the same (readQuotaDirect: loadCodeAssist and retrieveUserQuotaSummary
// with agy's token, renewed with agy's OAuth client); now every request for
// the quota is agy's own /usage.

// agy 1.5.9's own answer when loadCodeAssist names an ineligible tier
// (UNSUPPORTED_LOCATION) and no current one, captured 2026-11-16 through
// CLOUD_CODE_URL.
const REFUSED = JSON.stringify({
  conversation_id: "", status: "ERROR", response: "",
  error: "Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.",
  duration_seconds: 0, num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, thinking_tokens: 0 },
  finished_reason: "error",
})

// every fetch the plugin makes while t runs, answered with an error
function noFetch(t) {
  const asked = []
  const original = globalThis.fetch
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error("no network in tests") }
  t.after(() => { globalThis.fetch = original })
  return asked
}

test("usage.mjs asks Google nothing itself: no endpoint, no OAuth client, no stored token", () => {
  const source = readFileSync(new URL("../usage.mjs", import.meta.url), "utf8")
  for (const banned of [/googleapis\.com/, /oauth2/i, /v1internal/, /retrieveUserQuotaSummary/, /loadCodeAssist\b[^\n]*fetch|fetch[^\n]*loadCodeAssist/, /storedToken/, /client_secret|GOCSPX/i, /\bfetch\(/]) {
    assert.doesNotMatch(source, banned)
  }
})

test("a quota read and a refusal alike go through agy -p, never a request of the plugin's own", async t => {
  const asked = noFetch(t)
  const live = { state: "present", fp: "live", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }
  const f = await fixture(t, { TEST_VERSION: "1.5.19" })
  const ok = await usageReader(() => f.executable, { ...f.options, signIn: async () => live })()
  assert.equal(ok.error, undefined)
  assert.equal(ok.windows.length, 1)
  // a region refusal stands as agy says it: unknown, never zero or full
  const refused = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "", TEST_FAILURE_REPORT: REFUSED, TEST_VERSION: "1.5.19" })
  const no = await usageReader(() => refused.executable, { ...refused.options, signIn: async () => live })()
  assert.deepEqual(no.windows, [])
  assert.match(no.error, /not eligible/)
  assert.equal(no.signIn, "kept")
  // agy acp is asked for the account's tier (plugins#1602), and names none
  assert.deepEqual((await refused.logs()).map(l => l.args[0]), process.platform !== "win32" && typeof globalThis.Bun?.Terminal === "function" ? ["--version", "-p", "acp"] : ["--version", "-p"])
  assert.deepEqual(asked, [])
  await f.assertClean()
  await refused.assertClean()
})

// plugins#1602 (cyclonevox: agy 1.5.18, Google AI Pro, region SG):
// loadCodeAssist names standard-tier current and allowed, g1-pro-tier
// paid, and free-tier ineligible (UNSUPPORTED_LOCATION). agy -p refuses at
// "Eligibility check failed" while agy acp and its TUI serve the account,
// so the card said "not eligible". The quota comes from agy's TUI, handed
// to a statusLine command of this run's, once agy acp names a tier.
const PRO_TIER = JSON.stringify({ name: "Gemini Code Assist in Google One AI Pro", id: "g1-pro-tier", upgradeUri: "" })
// the statusLine's quota as agy 1.5.18 hands it: bucket ids alone, a
// fraction of 0 kept, an unknown one as remaining_amount 0, an unknown
// reset as the epoch
const STATUS_QUOTA = {
  "gemini-weekly": { remaining_fraction: 0.75, reset_time: "2026-11-30T11:19:33Z", reset_in_seconds: 300000 },
  "gemini-5h": { remaining_fraction: 0.5, reset_time: "2026-11-27T16:19:33Z", reset_in_seconds: 10000 },
  "3p-weekly": { remaining_fraction: 0, reset_time: "2026-11-29T09:01:10Z", reset_in_seconds: 200000 },
  "3p-5h": { remaining_amount: 0, reset_time: "1970-01-01T00:00:00Z", reset_in_seconds: 0 },
  "gemini-argon-wtu-weekly": { remaining_fraction: 0.53, reset_time: "2026-11-30T11:19:33Z", reset_in_seconds: 300000, disabled: true },
}
const PTY = process.platform !== "win32" && typeof globalThis.Bun?.Terminal === "function"

test("the statusLine's buckets read as /usage's groups, by the same names and the catalog's models", () => {
  storeCatalogRows(LIVE_MODEL_ROWS)
  const result = parseStatusLineQuota(structuredClone(STATUS_QUOTA))
  const pools = result.windows.filter(w => !w.model)
  // in /usage's order, the 1970 reset read as none
  assert.deepEqual(pools.map(w => [w.pool, w.name, w.used, w.resetsAt]), [
    ["Gemini", "7 days", 25, "2026-11-30T11:19:33.000Z"],
    ["Gemini", "5 hours", 50, "2026-11-27T16:19:33.000Z"],
    ["Claude & GPT", "7 days", 100, "2026-11-29T09:01:10.000Z"],
    ["Claude & GPT", "5 hours", undefined, undefined],
  ])
  // the disabled Argon bucket is left out, as /usage's is
  assert.ok(!result.windows.some(w => w.pool === "Gemini 4 Argon"))
  assert.ok(pools[2].models.includes("claude-opus-5-5") && pools[2].models.includes("gpt-oss-120b"))
  assert.ok(!pools[2].models.some(m => m.startsWith("gemini")))
  // with an Argon bucket of its own, Argon is not in the Gemini pool
  assert.ok(pools[0].models.includes("gemini-4-hydrogen") && pools[0].models.includes("gemini-3.8-flash") && !pools[0].models.some(m => m.includes("argon")))
  const opus = result.windows.find(w => w.model === "claude-opus-5-5")
  assert.deepEqual([opus.pool, opus.used], ["Claude & GPT", 100])

  const argon = structuredClone(STATUS_QUOTA)
  delete argon["gemini-argon-wtu-weekly"].disabled
  const own = parseStatusLineQuota(argon).windows.filter(w => !w.model && w.pool === "Gemini 4 Argon")
  assert.deepEqual(own.map(w => [w.name, w.used]), [["7 days", 47]])
  assert.ok(own[0].models.includes("gemini-4-argon-high"))
  // no Argon bucket: its models share the Gemini pool
  const shared = structuredClone(STATUS_QUOTA)
  delete shared["gemini-argon-wtu-weekly"]
  assert.ok(parseStatusLineQuota(shared).windows.find(w => !w.model && w.pool === "Gemini").models.includes("gemini-4-argon"))
  storeCatalogRows(null)
  // no catalog: the pools still read
  assert.deepEqual(parseStatusLineQuota(structuredClone(STATUS_QUOTA)).windows.filter(w => !w.model).map(w => w.pool), ["Gemini", "Gemini", "Claude & GPT", "Claude & GPT"])
  // a bucket agy adds later gets a pool of its own name
  assert.deepEqual(parseStatusLineQuota({ "nano-5h": { remaining_fraction: 0.9 } }).windows.map(w => [w.pool, w.name, w.used]), [["nano", "5 hours", 10]])
  assert.throws(() => parseStatusLineQuota({}))
})

// Orchestrator (Neon, Carbon, Argon) is served by the bridge and listed beside
// the Gemini models, so storeCatalogRows keeps it and usage windows / pools
// include it alongside the other served Gemini models.
test("Orchestrator is kept in catalog rows and included in Gemini usage windows and pools", () => {
  const orchestrator = id => /orchestrator/i.test(id)
  const ultra = [
    ...LIVE_MODEL_ROWS.filter(r => !orchestrator(r.id)),
    { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
    { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
    { id: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
  ]
  try {
    storeCatalogRows(ultra)
    assert.deepEqual(
      catalogRows().filter(r => orchestrator(r.id)).map(r => r.id).sort(),
      ["gemini-pro-orchestrator", "gemini-pro-orchestrator-argon", "gemini-pro-orchestrator-neon"],
    )
    const status = parseStatusLineQuota(structuredClone(STATUS_QUOTA))
    // as the /usage group names the models of an account whose card has them
    const named = parseUsageReport(report([group([bucket(), bucket({ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.794 })], "Gemini Models",
      "Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)")]))
    for (const result of [status, named]) {
      assert.ok(result.windows.some(w => /orchestrator/i.test(w.name) || orchestrator(w.model ?? "")), JSON.stringify(result.windows.map(w => w.name)))
      assert.ok(result.windows.some(w => (w.models ?? []).some(orchestrator)))
    }
    // Gemini 4 Argon, which this report gives no group of its own, draws
    // on the Gemini pool, as the statusLine reads an account with no Argon
    // bucket (above)
    assert.deepEqual(
      named.windows.filter(w => w.model).map(w => w.name),
      ["Gemini 3.8 Flash", "Gemini 4 Argon", "Gemini 4 Hydrogen", "Orchestrator (Argon)", "Orchestrator (Carbon)", "Orchestrator (Neon)"],
    )
  } finally {
    storeCatalogRows(null)
  }
})

test("an account agy -p calls ineligible while agy acp names its tier reads its quota from agy's TUI", { skip: !PTY }, async t => {
  const asked = noFetch(t)
  storeCatalogRows(LIVE_MODEL_ROWS)
  t.after(() => storeCatalogRows(null))
  const f = await fixture(t, { TEST_MODE: "eligibility", TEST_TIER: PRO_TIER, TEST_QUOTA: JSON.stringify(STATUS_QUOTA), TEST_VERSION: "1.5.19" })
  // plugins#2059: the session agy acp opened to name the tier is handed on
  // with the folder agy keeps it in, so the plugin removes it in time
  const opened = []
  const home = path.join(path.dirname(f.env.TEST_LOG), "account-home")
  const result = await inAccount(home, () => fetchUsage(f.executable, { ...f.options, timeoutMs: 20_000, onSession: (...seen) => opened.push(seen) }))
  assert.deepEqual(opened, [["d622672b-c237-40d5-9037-7861087f972f", path.join(home, ".gemini", "antigravity-cli")]])
  assert.equal(result.error, undefined)
  assert.deepEqual(result.windows.filter(w => !w.model).map(w => [w.pool, w.name, w.used]), [
    ["Gemini", "7 days", 25], ["Gemini", "5 hours", 50], ["Claude & GPT", "7 days", 100], ["Claude & GPT", "5 hours", undefined],
  ])
  const logs = await f.logs()
  const runs = logs.filter(l => l.args)
  assert.deepEqual(runs.map(l => l.args[0]), ["--version", "-p", "acp", "--settings"])
  // ACP: initialize, then session/new, nothing else (no prompt)
  assert.deepEqual(logs.filter(l => l.acp).map(l => l.acp), ["initialize", "session/new"])
  // the TUI ran in a terminal, its statusLine this run's only
  const tui = logs.find(l => l.settings)
  assert.equal(tui.tty, true)
  assert.deepEqual(Object.keys(tui.settings), ["statusLine"])
  assert.equal(tui.settings.statusLine.type, "command")
  assert.ok(logs.some(l => l.answered))
  // nothing agy ran outlives the read
  for (const pid of await f.pids([])) await waitForPidExit(pid)
  await f.assertClean()
  assert.deepEqual(asked, [])
})

test("an account agy acp names no tier for keeps the refusal, and agy's TUI is never started", { skip: !PTY }, async t => {
  const f = await fixture(t, { TEST_MODE: "eligibility", TEST_QUOTA: JSON.stringify(STATUS_QUOTA) })
  // the session it opened is handed on all the same (plugins#2059), in the
  // gateway's folder when agy reads that one
  const opened = []
  const dir = path.join(path.dirname(f.env.TEST_LOG), "agy-own")
  await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs: 20_000, geminiDir: async () => ({ gateway: true, dir }), onSession: (...seen) => opened.push(seen) }), /not eligible for Antigravity/)
  assert.deepEqual(opened, [["d622672b-c237-40d5-9037-7861087f972f", path.join(dir, "antigravity-cli")]])
  const logs = await f.logs()
  assert.deepEqual(logs.filter(l => l.args).map(l => l.args[0]), ["--version", "--gemini_dir", "acp"])
  assert.ok(!logs.some(l => l.settings))
  for (const pid of await f.pids([])) await waitForPidExit(pid)
  await f.assertClean()
})

// plugins#1824: the reading magpie makes when the user asks is agy -p /usage
// alone. The eligibility refusal stands, with no agy acp and no TUI run.
test("printOnly keeps agy -p's eligibility refusal and starts neither agy acp nor agy's TUI", { skip: !PTY }, async t => {
  const f = await fixture(t, { TEST_MODE: "eligibility", TEST_TIER: PRO_TIER, TEST_QUOTA: JSON.stringify(STATUS_QUOTA), TEST_VERSION: "1.5.19" })
  await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs: 20_000, printOnly: true }), /not eligible for Antigravity/)
  const logs = await f.logs()
  assert.deepEqual(logs.filter(l => l.args).map(l => l.args[0]), ["--version", "-p"])
  assert.ok(!logs.some(l => l.acp || l.settings))
  await f.assertClean()
})

// a printOnly call never takes what a read that could fall back read with
// nobody waiting, nor joins such a read under way: it runs agy -p itself
test("a printOnly call of the reader neither joins nor takes a read that could fall back", async t => {
  // the agy -p runs so far, n at least once they have started
  const runs = async () => (await f.logs().catch(() => [])).filter(l => l.args?.[0] === "-p").length
  const prints = async (n) => {
    for (let i = 0; i < 100 && await runs() < n; i++) await new Promise(r => setTimeout(r, 30))
    return runs()
  }
  const f = await fixture(t, { TEST_MODE: "delay", TEST_REPORT_DELAY_MS: "300" })
  const read = usageReader(() => f.executable, { ...f.options, waitMs: 50 })
  // under way: a printOnly call runs agy -p of its own
  assert.equal((await read()).error, STILL_READING)
  assert.equal((await read({ printOnly: true })).error, STILL_READING)
  assert.equal(await prints(2), 2, "the printOnly call joined a read that could fall back")
  await new Promise(r => setTimeout(r, 600))
  // read with nobody waiting: a printOnly call doesn't take it
  const again = usageReader(() => f.executable, { ...f.options, waitMs: 50 })
  assert.equal((await again()).error, STILL_READING)
  assert.equal(await prints(3), 3)
  await new Promise(r => setTimeout(r, 600))
  assert.equal((await again({ printOnly: true })).error, STILL_READING, "the printOnly call took a read that could fall back")
  assert.equal(await prints(4), 4)
  await new Promise(r => setTimeout(r, 600))
  await f.assertClean()
})

test("a tier with no quota in the statusLine keeps the refusal, and agy is stopped at the deadline", { skip: !PTY }, async t => {
  const f = await fixture(t, { TEST_MODE: "eligibility", TEST_TIER: PRO_TIER })
  await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs: 3_000 }), /not eligible for Antigravity/)
  const logs = await f.logs()
  assert.deepEqual(logs.filter(l => l.args).map(l => l.args[0]), ["--version", "-p", "acp", "--settings"])
  for (const pid of await f.pids([])) await waitForPidExit(pid)
  await f.assertClean()
})

test("another refusal than the eligibility check asks agy nothing more", { skip: !PTY }, async t => {
  const f = await fixture(t, { TEST_MODE: "fail", TEST_ERROR: "", TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", error: "Your Google account was disabled." }) })
  await assert.rejects(fetchUsage(f.executable, { ...f.options, timeoutMs: 5_000 }))
  assert.deepEqual((await f.logs()).map(l => l.args[0]), ["--version", "-p"])
})

test("on the app's gateway, agy acp and its TUI read the folder without it too", { skip: !PTY }, async t => {
  const f = await fixture(t, { TEST_MODE: "eligibility", TEST_TIER: PRO_TIER, TEST_QUOTA: JSON.stringify(STATUS_QUOTA) })
  const folder = path.join(path.dirname(f.env.TEST_LOG), "agy-own")
  const result = await fetchUsage(f.executable, { ...f.options, timeoutMs: 20_000, geminiDir: async () => ({ gateway: true, dir: folder }) })
  assert.ok(result.windows.length > 0)
  const runs = (await f.logs()).filter(l => l.args).map(l => l.args)
  assert.deepEqual(runs[2], ["acp", "--gemini-dir", folder])
  assert.deepEqual(runs[3].slice(0, 3), ["--gemini_dir", folder, "--settings"])
  for (const pid of await f.pids([])) await waitForPidExit(pid)
})

// plugins#1234 (qiankun229): agy run for usage with an ended access token
// renews it first, and when that failed for a moment (a DNS miss at
// Windows startup, a 10s keyring timeout) it opened Google's sign-in in the
// browser. With such a token agy isn't run for usage, and the plugin
// doesn't renew it either: agy's next chat does, and the quota is read
// after that.
test("an ended or ending access token with a refresh token runs no agy and asks Google nothing", async t => {
  const asked = noFetch(t)
  for (const ends of [1, 1_000_000 + 60_000]) {
    const f = await fixture(t, { TEST_VERSION: "1.5.19" })
    let stored = { state: "present", fp: "ended", canRenew: true, expiresAt: ends, expired: ends === 1 }
    const read = usageReader(() => f.executable, { ...f.options, now: () => 1_000_000, signIn: async () => stored })
    for (let i = 0; i < 2; i++) {
      const result = await read()
      assert.deepEqual(result.windows, [])
      assert.equal(result.error, DUE_FOR_RENEWAL)
      assert.equal(result.signIn, "kept")
    }
    await assert.rejects(f.logs(), { code: "ENOENT" })
    // agy renewed it (a chat): read at once, nothing held
    stored = { ...stored, expiresAt: 1_000_000 + 3600_000, expired: false }
    const back = await read()
    assert.equal(back.windows.length, 1)
    assert.equal(back.signIn, "renewed")
    await f.assertClean()
  }
  assert.deepEqual(asked, [])
})

// plugins#1923 (wangzhefawang): accounts added only to watch their quota,
// with agy run in a terminal, have nothing renew the access token in
// their own homes, so the guard above held their quota forever. A read
// the user started (asked: a refresh they pressed or ran) runs agy's own
// /usage, and agy renews the token on its own path first; reads magpie
// makes by itself (Switch automatically's printOnly read) and reads from
// a magpie that doesn't say still run no agy. Nothing sends a model
// request to have it renewed.
test("a read the user asked for has agy renew an ended access token and read the quota; magpie's own reads still run no agy", async t => {
  const fetched = noFetch(t)
  for (const printOnly of [false, true]) {
    const f = await fixture(t, { TEST_VERSION: "1.5.19" })
    const stored = { state: "present", fp: "ended", canRenew: true, expiresAt: 1, expired: true }
    const read = usageReader(() => f.executable, { ...f.options, now: () => 1_000_000, signIn: async () => stored })
    for (const options of [undefined, {}, { printOnly }, { printOnly, asked: false }, { printOnly, asked: "yes" }]) {
      const result = await read(options)
      assert.deepEqual(result.windows, [], JSON.stringify(options))
      assert.equal(result.error, DUE_FOR_RENEWAL, JSON.stringify(options))
      assert.equal(result.signIn, "kept")
    }
    await assert.rejects(f.logs(), { code: "ENOENT" })
    const mine = await read({ printOnly, asked: true })
    assert.equal(mine.error, undefined, JSON.stringify(mine))
    assert.equal(mine.windows.length, 1)
    assert.notEqual(mine.signIn, "expired")
    // agy's own /usage, and nothing else asked of it
    const runs = (await f.logs()).filter(l => l.args[0] !== "--version").map(l => l.args)
    assert.ok(runs.length > 0)
    assert.ok(runs.every(a => a[0] === "-p" && a[1] === "/usage"), JSON.stringify(runs))
    for (const pid of await f.pids([])) await waitForPidExit(pid)
    await f.assertClean()
  }
  assert.deepEqual(fetched, [])
})

// plugins#1923 (shrekcg): an account only watched for its quota has
// nothing that runs agy, so the guard above held magpie's own reads of it
// for good. With the user's switch on (renew), magpie's own reads run
// agy's own /usage as a read the user asked for does; anything but true
// leaves the guard as it was.
test("with the background-renewal switch on, magpie's own read has agy renew an ended access token and read the quota", async t => {
  const fetched = noFetch(t)
  for (const printOnly of [false, true]) {
    const f = await fixture(t, { TEST_VERSION: "1.5.19" })
    const stored = { state: "present", fp: "ended", canRenew: true, expiresAt: 1, expired: true }
    const read = usageReader(() => f.executable, { ...f.options, now: () => 1_000_000, signIn: async () => stored })
    for (const renew of [undefined, false, "true", 1]) {
      const result = await read({ printOnly, renew })
      assert.equal(result.error, DUE_FOR_RENEWAL, String(renew))
    }
    await assert.rejects(f.logs(), { code: "ENOENT" })
    const own = await read({ printOnly, renew: true })
    assert.equal(own.error, undefined, JSON.stringify(own))
    assert.equal(own.windows.length, 1)
    assert.notEqual(own.signIn, "expired")
    const runs = (await f.logs()).filter(l => l.args[0] !== "--version").map(l => l.args)
    assert.ok(runs.length > 0)
    assert.ok(runs.every(a => a[0] === "-p" && a[1] === "/usage"), JSON.stringify(runs))
    for (const pid of await f.pids([])) await waitForPidExit(pid)
    await f.assertClean()
  }
  assert.deepEqual(fetched, [])
})

test("the background-renewal switch: AGY_BRIDGE_USAGE_RENEW over magpie's switch over the plugin's own options, else off", () => {
  assert.equal(usageRenewEnabled({}), false)
  assert.equal(usageRenewEnabled({}, { magpieOption: true }), true)
  assert.equal(usageRenewEnabled({}, { magpieOption: false, pluginOptions: { renew_in_background: true } }), false)
  assert.equal(usageRenewEnabled({}, { pluginOptions: { renew_in_background: true } }), true)
  assert.equal(usageRenewEnabled({}, { pluginOptions: { renewInBackground: true } }), true)
  assert.equal(usageRenewEnabled({}, { pluginOptions: { renew_in_background: "yes" } }), false)
  for (const v of ["1", "true", " ON ", "yes"]) assert.equal(usageRenewEnabled({ AGY_BRIDGE_USAGE_RENEW: v }, { magpieOption: false }), true, v)
  for (const v of ["0", "false", "off", "no"]) assert.equal(usageRenewEnabled({ AGY_BRIDGE_USAGE_RENEW: v }, { magpieOption: true }), false, v)
  assert.equal(usageRenewEnabled({ AGY_BRIDGE_USAGE_RENEW: "maybe" }, { magpieOption: true }), true)
})

// agy -p /usage makes about twelve Code Assist calls in six rounds before
// the quota: 5 to 10 seconds on a quick network, 20 or more behind a slow
// proxy. It had 15 seconds less what the direct read took, and said only
// "agy usage query timed out." (9uK7K2AqpF10987 on X, Windows).
// -p gets what is left of the 45s when it starts: --version and the rest
// before it may take seconds on a loaded machine (plugins#2317), so what
// they took is counted from when the read began to when the fake -p started
// (no later than agy was spawned).
test("agy's own read gets 45 seconds unless told otherwise", async t => {
  const f = await fixture(t)
  const began = Date.now()
  await fetchUsage(f.executable, { ...f.options, env: { ...f.env, AGY_BRIDGE_USAGE_TIMEOUT_MS: "" } })
  const run = (await f.logs()).find(l => l.args[0] === "-p")
  const p = run.args
  const s = Number(/^(\d+)s$/.exec(p[p.indexOf("--print-timeout") + 1])[1])
  const before = (run.startedAt - began) / 1000
  assert.ok(s <= 45 && s >= Math.floor(45 - before), `--print-timeout ${s}s, ${before}s after the read began`)
  await f.assertClean()
})

test("a read longer than magpie waits says agy is still reading, and the next call takes its answer without running agy again", async t => {
  const f = await fixture(t, { TEST_MODE: "delay", TEST_REPORT_DELAY_MS: "1500" })
  let settled
  const done = new Promise(r => { settled = r })
  const read = usageReader(() => f.executable, { ...f.options, waitMs: 300, timeoutMs: 20_000, onSettled: () => settled() })
  const first = await read()
  assert.deepEqual(first.windows, [])
  assert.equal(first.error, STILL_READING)
  assert.equal(first.signIn, "kept")
  // the run goes on with nobody waiting, and its answer is kept
  await done
  const runs = async () => (await f.logs()).filter(l => l.args[0] === "-p").length
  const next = await read()
  assert.equal(next.error, undefined)
  assert.equal(next.signIn, "kept")
  assert.equal(next.windows.length, 1)
  assert.equal(await runs(), 1, "the late answer is taken, agy isn't run again")
  // taken once: the call after it reads again. That run has the same
  // waitMs (300ms) as the rest, which a loaded machine can spend before it
  // ends (#1622): then the call after it takes the answer.
  f.env.TEST_MODE = ""
  const ran = new Promise(r => { settled = r })
  let again = await read()
  if (again.error === STILL_READING) {
    await ran
    again = await read()
  }
  assert.equal(again.windows.length, 1)
  assert.equal(await runs(), 2)
  await f.assertClean()
})

// #1877: nothing reads usage in the background, so a reading agy finished
// after the refresh gave up ("It shows on the next refresh") waits for the
// next refresh however late it comes, not three minutes. That refresh reads
// again, and while agy is slow again it answers with the kept reading.
test("a reading agy finished after the call gave up waits for the next refresh past three minutes", async t => {
  const f = await fixture(t, { TEST_MODE: "delay", TEST_REPORT_DELAY_MS: "1500" })
  let settled
  let clock = 1_000_000
  const read = usageReader(() => f.executable, { ...f.options, waitMs: 300, timeoutMs: 20_000, now: () => clock, onSettled: () => settled() })
  const runs = async () => (await f.logs()).filter(l => l.args[0] === "-p").length
  let done = new Promise(r => { settled = r })
  assert.equal((await read()).error, STILL_READING)
  await done
  // two hours on, agy has 50% used now and is slow again
  clock += 2 * 3600_000
  f.env.TEST_REPORT = JSON.stringify(report([group([bucket({ remaining_fraction: 0.5 })])]))
  done = new Promise(r => { settled = r })
  const next = await read()
  assert.equal(next.error, undefined, "the reading finished after the first refresh was let go")
  assert.equal(next.signIn, "kept")
  assert.equal(next.windows.length, 1)
  assert.equal(next.windows[0].used, 25, "not the reading kept from before")
  // the refresh's read is started, not waited for: its agy writes its log
  // line once spawned, which a loaded machine takes a while to do
  for (let i = 0; i < 200 && await runs() < 2; i++) await new Promise(r => setTimeout(r, 25))
  assert.equal(await runs(), 2, "the refresh didn't read again")
  // what that read finished with is the next refresh's, without agy
  await done
  clock += 60_000
  const after = await read()
  assert.equal(after.error, undefined)
  assert.equal(after.windows[0].used, 50)
  assert.equal(await runs(), 2)
  await f.assertClean()
})

test("a kept reading is let go at a window's reset, after five hours, on another sign-in, and after a failed read", async t => {
  const start = Date.parse("2030-01-01T00:00:00Z")
  const steps = async (t, { reset = "", stored: given } = {}) => {
    const f = await fixture(t, { TEST_MODE: "delay", TEST_REPORT_DELAY_MS: "1500", TEST_REPORT: JSON.stringify(report([group([bucket(reset ? { reset_time: reset } : {})])])) })
    let settled
    const s = { f, clock: start, stored: given ?? { state: "present", fp: "a", canRenew: true, expiresAt: start + 100 * 3600_000, expired: false } }
    s.read = usageReader(() => f.executable, { ...f.options, waitMs: 300, timeoutMs: 20_000, now: () => s.clock, signIn: async () => s.stored, onSettled: () => settled() })
    // a call whose read goes on past it, and that read's end (a call that
    // ran no read fails here rather than waiting for its test's timeout)
    s.late = async () => {
      const done = new Promise(r => { settled = r })
      const reply = await s.read()
      let guard
      const none = new Promise((_, reject) => { guard = setTimeout(() => reject(new Error(`no read ran for ${JSON.stringify(reply)}`)), 30_000) })
      await Promise.race([done, none]).finally(() => clearTimeout(guard))
      return reply
    }
    assert.equal((await s.late()).error, STILL_READING)
    return s
  }
  // a window's reset
  {
    const s = await steps(t, { reset: new Date(start + 3600_000).toISOString() })
    s.clock += 3600_000 - 1000
    assert.equal((await s.late()).windows[0]?.used, 25, "let go before the reset")
    s.clock += 1000
    assert.equal((await s.late()).error, STILL_READING, "kept past its window's reset")
    await s.f.assertClean()
  }
  // five hours, with no reset time
  {
    const s = await steps(t)
    s.clock += 5 * 3600_000 - 1000
    assert.equal((await s.late()).windows[0]?.used, 25, "let go before five hours")
    s.clock += 5 * 3600_000
    assert.equal((await s.late()).error, STILL_READING, "kept past five hours")
    await s.f.assertClean()
  }
  // another account's sign-in, then the first one's again
  {
    const s = await steps(t)
    const a = s.stored
    s.stored = { ...a, fp: "b" }
    s.clock += 60_000
    assert.equal((await s.late()).error, STILL_READING, "another sign-in took the reading")
    s.stored = a
    s.clock += 60_000
    assert.equal((await s.late()).error, STILL_READING, "the reading outlived another sign-in")
    await s.f.assertClean()
  }
  // signed out, then in again
  {
    const s = await steps(t)
    const a = s.stored
    s.stored = { state: "missing" }
    assert.equal((await s.read()).signIn, "expired")
    s.stored = a
    s.clock += 60_000
    assert.equal((await s.late()).error, STILL_READING, "the reading outlived signing out")
    await s.f.assertClean()
  }
  // a read after it failed: the failure is what shows
  {
    const s = await steps(t)
    s.clock += 10 * 60_000
    s.f.env.TEST_MODE = "fail"
    await s.late()
    s.f.env.TEST_MODE = "delay"
    const held = await s.read()
    assert.deepEqual(held.windows, [])
    assert.match(held.error, /magpie asks agy again in/)
    // asked again once the hold is over, and slow again
    s.clock += 10 * 60_000
    assert.equal((await s.late()).error, STILL_READING, "the reading outlived a failed read")
    await s.f.assertClean()
  }
})

test("a read that runs out of time says so plainly, and is asked again a minute later", async t => {
  const f = await fixture(t, { TEST_MODE: "hang" })
  const live = { state: "present", fp: "live", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }
  let clock = 0
  const read = usageReader(() => f.executable, { ...f.options, timeoutMs: 3000, now: () => clock, signIn: async () => live })
  const result = await read()
  assert.deepEqual(result.windows, [])
  assert.equal(result.signIn, "kept")
  assert.match(result.error, /agy's own usage read didn't finish in 3s[\s\S]*network or proxy[\s\S]*magpie asks agy again in a minute\.$/)
  const runs = async () => (await f.logs()).filter(l => l.args[0] === "-p").length
  assert.equal(await runs(), 1)
  clock += 59_000
  assert.equal((await read()).error, result.error)
  assert.equal(await runs(), 1, "held for a minute")
  f.env.TEST_MODE = ""
  clock += 1_000
  assert.equal((await read()).windows.length, 1)
  assert.equal(await runs(), 2)
  await f.assertClean()
})

test("agyRefusal: Google turning the account away, never a network failure or agy's own log lines", () => {
  const license = "Error: Eligibility check failed: PERMISSION_DENIED (code 403): You do not have a valid license of this product. ... (#3501). Please log out (/logout) and log back in (/login)."
  const disabled = "PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."
  assert.match(agyRefusal(license), /#3501/)
  assert.match(agyRefusal("error: something (#3501)"), /#3501/)
  assert.match(agyRefusal(disabled), /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
  assert.match(agyRefusal(disabled.replace(" This service", "\nThis service")), /disabled this account's access/)
  assert.match(agyRefusal("Error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."), /not currently available in your location[\s\S]*VPN/)
  // #2171: Google goes by where the request arrives from, so outside a served
  // region the way through is a proxy in one, not only turning a VPN off
  assert.match(agyRefusal("Error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."), /where the request reaches it from: send agy through a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't/)
  for (const other of [
    "",
    "Error: Eligibility check failed: EOF",
    "Error: Eligibility check failed: dial tcp: lookup cloudcode-pa.googleapis.com: no such host",
    "Error: You are not logged into Antigravity.",
    // a background poll agy logged failing, while the command itself failed otherwise
    "E1116 10:34:12.084405     248 errorreport.go:307] Failed to poll ListExperiments: PERMISSION_DENIED (code 403): You do not have a valid license of this product. (#3501)\nError: something else",
    "PERMISSION_DENIED (code 403): Request had invalid credentials.",
    "This service has been disabled in this account for violation of Terms of Service.",
  ]) assert.equal(agyRefusal(other), "", other)
})

// Google's VALIDATION_REQUIRED at agy's eligibility check, in agy 1.5.9's
// words (AuthStatus.EligibilityError, IneligibilityFromResult): the link
// agy prints goes to the user whole, in the words magpie's gateway reads as
// a verification (provider.verifyAdvice, verifyLink), never the VPN advice.
test("agyRefusal: an account Google wants verified gets the link agy printed, or where to verify", () => {
  const link = "https://accounts.google.com/signin/continue?sarp=1&scc=1&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&plt=AKgnsbv"
  const linked = `Error: Eligibility check failed: Verify your account to continue.\n\nPlease verify your account in your browser to continue:\n${link}\n`
  const said = agyRefusal(linked)
  assert.ok(said.includes(`this Google account needs to be verified: open ${link} in a browser`), said)
  assert.doesNotMatch(said, /VPN/)
  assert.equal(verifyLinkIn(linked.replace(/\n/g, "\r\n")), link)
  for (const bare of [
    "Error: Eligibility check failed: Verification required. Please complete verification in your browser to continue.",
    "Error: Eligibility check failed: Verify your account to continue.",
  ]) {
    const why = agyRefusal(bare)
    assert.match(why, /this Google account needs to be verified: open the Antigravity app, or run `agy` in a terminal/, bare)
    assert.doesNotMatch(why, /https:/)
  }
})

test("verifyLinkIn: Google's validation link from a logged error, validation_link first, https only", () => {
  const body = '{"error":{"code":403,"message":"Verify your account to continue.","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/signin/continue?sarp=1\\u0026x=2","validation_link":"https://accounts.google.com/v?a=1\\u0026b=2"}}]}}'
  assert.equal(verifyLinkIn(body), "https://accounts.google.com/v?a=1&b=2")
  assert.equal(verifyLinkIn(body.replace(/,"validation_link":"[^"]+"/, "")), "https://accounts.google.com/signin/continue?sarp=1&x=2")
  assert.equal(verifyLinkIn('validation_url: "http://example.com/x"'), "")
  assert.equal(verifyLinkIn("Verification Required"), "")
})

test("verifyLinkIn: the Help detail's link past Learn more, only in a VALIDATION_REQUIRED body", () => {
  const help = (links) => `{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"VALIDATION_REQUIRED","domain":"cloudcode-pa.googleapis.com"},{"@type":"type.googleapis.com/google.rpc.Help","links":${JSON.stringify(links)}}]}}`
  const verify = { description: "Verify your account", url: "https://accounts.google.com/signin/continue?sarp=1&x=2" }
  const more = { description: "Learn more", url: "https://example.com/learn" }
  const support = { description: "Help", url: "https://support.google.com/accounts" }
  assert.equal(verifyLinkIn(help([verify, more])), verify.url)
  assert.equal(verifyLinkIn(help([more, support, verify])), verify.url)
  assert.equal(verifyLinkIn(help([more, support])), "")
  assert.equal(verifyLinkIn(help([{ description: "Open", url: "https://example.com/validate?a=1" }])), "https://example.com/validate?a=1")
  // another error's Help link (an API to enable) is not a way to verify
  assert.equal(verifyLinkIn(help([{ description: "Enable the API", url: "https://console.developers.google.com/apis/x" }]).replace("VALIDATION_REQUIRED", "SERVICE_DISABLED")), "")
})

test("verifyRefused: a model call's refusal with no link never sends the user to run agy in a terminal", () => {
  const request = verifyRefused("", { request: true, google: "PERMISSION_DENIED (code 403):  Verify\n your account." })
  assert.match(request, /this Google account needs to be verified, and agy passed on no link/)
  assert.match(request, /Google: "PERMISSION_DENIED \(code 403\): Verify your account\."/)
  assert.doesNotMatch(request, /run `agy` in a terminal/)
  assert.match(verifyRefused(""), /open the Antigravity app, or run `agy` in a terminal/)
  const link = "https://accounts.google.com/v?a=1"
  assert.ok(verifyRefused(link, { request: true }).includes(`this Google account needs to be verified: open ${link} in a browser`))
  assert.ok(verifyAskedAtSignIn("Error: Eligibility check failed: Verify your account to continue."))
  assert.ok(!verifyAskedAtSignIn("\n⚠ Verification Required\n"))
})

test("usageCmdOnly with agy 1.5.20 returns notRead and never spawns -p /usage", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.20" })
  const read = usageReader(() => f.executable, f.options)
  const reply = await read({ printOnly: true, usageCmdOnly: true })
  assert.deepEqual(reply, { windows: [], notRead: true, signIn: "kept" })
  const logs = await f.logs()
  assert.deepEqual(logs.map(l => l.args), [["--version"]])
  const direct = await fetchUsage(f.executable, { ...f.options, printOnly: true, usageCmdOnly: true })
  assert.deepEqual(direct, { notRead: true })
  // NotRead leaves versionCache untouched, so the direct call probes --version again and still never runs -p /usage.
  assert.deepEqual((await f.logs()).map(l => l.args), [["--version"], ["--version"]])
  await f.assertClean()
})

test("usageCmdOnly with agy < 1.5.19, non-semver, non-zero --version, or no agy returns notRead without throwing", async t => {
  for (const version of ["1.5.18", "agy-dev"]) {
    const f = await fixture(t, { TEST_VERSION: version })
    const read = usageReader(() => f.executable, f.options)
    assert.deepEqual(await read({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" }, version)
    assert.deepEqual((await f.logs()).map(l => l.args), [["--version"]], version)
    await f.assertClean()
  }
  // non-zero exit on --version (an agy older than --version)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-oldflag-"))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const bad = path.join(dir, process.platform === "win32" ? "agy.cmd" : "agy")
  if (process.platform === "win32") {
    await fs.writeFile(bad, "@echo unknown flag --version 1>&2\r\n@exit /b 1\r\n")
  } else {
    await fs.writeFile(bad, "#!/bin/sh\necho 'unknown flag --version' >&2\nexit 1\n", { mode: 0o700 })
  }
  const readBad = usageReader(() => bad, { tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  assert.deepEqual(await readBad({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" })

  // no agy found
  const readNone = usageReader(() => null, { tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  assert.deepEqual(await readNone({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" })
})

test("usageCmdOnly when --version times out or fails to spawn returns notRead and never holds back manual refresh", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-usage-verhang-"))
  t.after(async () => {
    for (let i = 0; i < 6; i++) {
      try { await fs.rm(dir, { recursive: true, force: true }); break }
      catch { await new Promise(r => setTimeout(r, 50)) }
    }
  })
  const hangGate = path.join(dir, "hang")
  await fs.writeFile(hangGate, "1")
  const script = path.join(dir, "gated.mjs")
  const exe = path.join(dir, process.platform === "win32" ? "agy.cmd" : "agy")
  const reportJson = JSON.stringify(report([group([bucket()])]))
  await fs.writeFile(script, `
import fs from "node:fs"
const args = process.argv.slice(2)
if (args[0] === "--version") {
  if (fs.existsSync(${JSON.stringify(hangGate)})) { setInterval(() => {}, 1000) }
  else { console.log("1.5.27") }
} else {
  // slower than the hang probe's 250ms, as a loaded machine is (plugins#2314)
  setTimeout(() => console.log(${JSON.stringify(reportJson)}), 400)
}
`)
  if (process.platform === "win32") {
    await fs.writeFile(exe, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
  } else {
    await fs.writeFile(exe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 })
  }
  const read = usageReader(() => exe, { env: { ...process.env, AGY_BRIDGE_USAGE_TIMEOUT_MS: "250" }, tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  assert.deepEqual(await read({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" })

  // Same binary path/size/mtime (same binaryKey): manual refresh right after succeeds without heldError.
  await fs.rm(hangGate, { force: true })
  const manual = usageReader(() => exe, { env: process.env, tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  // Also check on the SAME reader instance that held wasn't written!
  // The 250ms is for the hanging --version alone; the read that has to
  // succeed gets the default, which the reader reads from env at call time,
  // so a loaded machine's slow spawns aren't a held-back refresh (plugins#2314).
  const sameEnv = { ...process.env, AGY_BRIDGE_USAGE_TIMEOUT_MS: "250" }
  const readSame = usageReader(() => exe, { env: sameEnv, tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  await fs.writeFile(hangGate, "1")
  assert.deepEqual(await readSame({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" })
  await fs.rm(hangGate, { force: true })
  delete sameEnv.AGY_BRIDGE_USAGE_TIMEOUT_MS
  const after = await readSame({ printOnly: true, asked: true })
  assert.equal(after.error, undefined, after.error)
  assert.equal(after.windows[0].used, 25)
  assert.equal((await manual({ printOnly: true, asked: true })).windows[0].used, 25)

  // Unspawnable binary path returns notRead without throwing or holding.
  const missing = path.join(dir, "missing-agy")
  const readMissing = usageReader(() => missing, { tempRoot: dir, signIn: async () => ({ state: "unknown" }) })
  assert.deepEqual(await readMissing({ printOnly: true, usageCmdOnly: true }), { windows: [], notRead: true, signIn: "kept" })
})

test("usageCmdOnly checks agy capability before sign-in, so < 1.5.22 with dead, missing, or unreachable sign-in returns notRead, never expired", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.20" })
  const dead = { state: "present", fp: "dead-fp-usagecmdonly-test", canRenew: false, expiresAt: 1, expired: true }
  noteDead(dead)
  for (const [label, signIn] of [
    ["unreachable", async () => ({ state: "unreachable", why: "keyring locked" })],
    ["missing", async () => ({ state: "missing" })],
    ["dead", async () => dead],
  ]) {
    const read = usageReader(() => f.executable, { ...f.options, signIn })
    const reply = await read({ printOnly: true, usageCmdOnly: true })
    assert.deepEqual(reply, { windows: [], notRead: true, signIn: "kept" }, label)
  }
  await f.assertClean()
})

test("usageCmdOnly with Antigravity app gateway on returns notRead without spawning agy", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.27" })
  const read = usageReader(() => f.executable, {
    ...f.options,
    geminiDir: async () => ({ gateway: true, dir: path.join(path.dirname(f.env.TEST_LOG), "gw-free") }),
  })
  const reply = await read({ printOnly: true, usageCmdOnly: true })
  assert.deepEqual(reply, { windows: [], notRead: true, signIn: "kept" })
  await assert.rejects(fs.stat(f.env.TEST_LOG), { code: "ENOENT" })
  await f.assertClean()
})

test("usageCmdOnly with agy 1.5.27 runs only agy usage on both the usage-only folder and the fallback path", async t => {
  const f1 = await fixture(t, { TEST_VERSION: "1.5.27" })
  const own1 = path.join(path.dirname(f1.env.TEST_LOG), "usage-only")
  await fs.mkdir(own1, { recursive: true })
  const read1 = usageReader(() => f1.executable, {
    ...f1.options,
    signIn: async () => ({ state: "present", fp: "fp-1527-ok", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }),
    usageDir: async () => own1,
  })
  const ok1 = await read1({ printOnly: true, usageCmdOnly: true })
  assert.equal(ok1.error, undefined, ok1.error)
  assert.equal(ok1.notRead, undefined)
  assert.equal(ok1.windows[0].used, 25)
  assert.deepEqual((await f1.logs()).map(l => l.args), [
    ["--version"],
    ["--gemini_dir", own1, "usage", "--output-format", "json"],
  ])
  await f1.assertClean()

  // Fallback when usageOnlyDir fails (TEST_MODE: "fail-in-dir"): still runs `agy usage`, never `-p /usage`.
  const f2 = await fixture(t, { TEST_VERSION: "1.5.27", TEST_MODE: "fail-in-dir" })
  const own2 = path.join(path.dirname(f2.env.TEST_LOG), "usage-only-2")
  await fs.mkdir(own2, { recursive: true })
  const read2 = usageReader(() => f2.executable, {
    ...f2.options,
    signIn: async () => ({ state: "present", fp: "fp-1527-fb", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }),
    usageDir: async () => own2,
  })
  const ok2 = await read2({ printOnly: true, usageCmdOnly: true })
  assert.equal(ok2.error, undefined, ok2.error)
  assert.equal(ok2.notRead, undefined)
  assert.equal(ok2.windows[0].used, 25)
  const args2 = (await f2.logs()).map(l => l.args)
  assert.deepEqual(args2, [
    ["--gemini_dir", own2, "usage", "--output-format", "json"],
    ["usage", "--output-format", "json"],
  ].length === args2.length ? args2 : [
    ["--version"],
    ["--gemini_dir", own2, "usage", "--output-format", "json"],
    ["usage", "--output-format", "json"],
  ])
  assert.ok(args2.every(a => !a.includes("-p")), JSON.stringify(args2))
  await f2.assertClean()

  // Even without printOnly, usageCmdOnly alone never falls back to agy acp / TUI servedQuota on eligibility refusal.
  const f3 = await fixture(t, { TEST_VERSION: "1.5.27", TEST_MODE: "eligibility", TEST_TIER: "g1-pro-tier", TEST_QUOTA: JSON.stringify({ "gemini-5h": { remainingFraction: 0.5 } }) })
  await assert.rejects(fetchUsage(f3.executable, { ...f3.options, usageCmdOnly: true }), /valid license|#3501|not eligible/i)
  const args3 = (await f3.logs()).map(l => l.args)
  assert.ok(args3.every(a => a[0] !== "acp" && !a.includes("-p")), JSON.stringify(args3))
  await f3.assertClean()
})

test("AntigravityBridgePlugin usageCmdOnly with 1.5.18 on PATH and 1.5.27 in ownAgyPath: first call notRead, second call swaps via pickAgy and runs agy usage", async t => {
  const isWin = process.platform === "win32"
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agy-plugin-pick-"))
  const savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    PATH: process.env.PATH,
    AGY_PATH: process.env.AGY_PATH,
    AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
  }
  t.after(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    forgetStoredSignIn()
    await fs.rm(root, { recursive: true, force: true }).catch(() => {})
  })

  const home = path.join(root, "home")
  const dataDir = path.join(root, "data")
  const stateDir = path.join(root, "state")
  const pathBin = path.join(root, "bin")
  await fs.mkdir(home, { recursive: true })
  await fs.mkdir(dataDir, { recursive: true })
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(pathBin, { recursive: true })

  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.XDG_DATA_HOME = dataDir
  process.env.XDG_STATE_HOME = stateDir
  process.env.LOCALAPPDATA = dataDir
  process.env.PATH = pathBin
  delete process.env.AGY_PATH
  process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"

  const oldLog = path.join(root, "old-calls.jsonl")
  const ownLog = path.join(root, "own-calls.jsonl")
  const reportJson = JSON.stringify(report([group([bucket()])]))
  const makeFake = async (target, ver, logFile) => {
    await fs.mkdir(path.dirname(target), { recursive: true })
    const js = target + ".mjs"
    await fs.writeFile(js, `
import fs from "node:fs"
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + "\\n")
if (args[0] === "--version") console.log(${JSON.stringify(ver)})
else console.log(${JSON.stringify(reportJson)})
`)
    if (isWin) {
      await fs.writeFile(target, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`)
    } else {
      await fs.writeFile(target, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(js)} "$@"\n`, { mode: 0o755 })
    }
  }

  const oldBin = path.join(pathBin, isWin ? "agy.cmd" : "agy")
  const ownBin = ownAgyPath(process.env, home)
  await makeFake(oldBin, "1.5.18", oldLog)
  await makeFake(ownBin, "1.5.27", ownLog)
  await fs.writeFile(ownBin + ".version", "1.5.27\n")

  // Account in its own bridge home so no OS keyring is touched.
  const homeId = "1111111111111111"
  const acctHome = path.join(accountsDir(process.env), homeId)
  const tok = tokenFile(acctHome)
  await fs.mkdir(path.dirname(tok), { recursive: true })
  const expiry = new Date(Date.now() + 3600_000).toISOString()
  await fs.writeFile(tok, JSON.stringify({
    token: { access_token: "a", refresh_token: "r", expiry, token_type: "Bearer" },
    auth_method: "consumer",
    id_token_email: "pick@example.com",
  }), { mode: 0o600 })

  const plugin = await AntigravityBridgePlugin({}, {})
  const getAuth = async () => ({ type: "oauth", refresh: "r", access: "a", expires: Date.now() + 3600_000, metadata: { agyHome: homeId } })

  // 1st call: pickAgy doesn't know 1.5.18's version yet, hands back oldBin (1.5.18) while probing it in background -> notRead!
  const first = await plugin.auth.usage(getAuth, undefined, { printOnly: true, usageCmdOnly: true })
  assert.deepEqual(first, { windows: [], notRead: true, signIn: "kept" })

  // Wait briefly for pickAgy's background agyVersionOf(oldBin) to populate versionsSaid, then 2nd call swaps in ownBin (1.5.27)!
  let second
  // until the probe has said, however long --version takes here, and past a
  // call that stopped waiting for the read (plugins#2318); the test's own
  // timeout bounds a hang
  for (;;) {
    second = await plugin.auth.usage(getAuth, undefined, { printOnly: true, usageCmdOnly: true })
    if (!second.notRead && second.error !== STILL_READING) break
    await new Promise(r => setTimeout(r, 50))
  }
  assert.equal(second.error, undefined, second.error)
  assert.equal(second.notRead, undefined)
  assert.equal(second.windows[0].used, 25)

  const oldCalls = (await fs.readFile(oldLog, "utf8")).trim().split("\n").map(l => JSON.parse(l))
  assert.ok(oldCalls.every(a => a[0] === "--version"), `old 1.5.18 ran non-version args: ${JSON.stringify(oldCalls)}`)
  const ownCalls = (await fs.readFile(ownLog, "utf8")).trim().split("\n").map(l => JSON.parse(l))
  assert.ok(ownCalls.some(a => a.includes("usage") && !a.includes("-p")), `own 1.5.27 calls: ${JSON.stringify(ownCalls)}`)
  assert.ok(ownCalls.every(a => !a.includes("-p")), `own 1.5.27 ran print mode: ${JSON.stringify(ownCalls)}`)

  // Also verify appGatewayOn in acctHome returns notRead without spawning agy acp --help or usage!
  const countBeforeGw = ownCalls.length
  const gwCfg = path.join(acctHome, ".gemini", "config", "config.json")
  await fs.mkdir(path.dirname(gwCfg), { recursive: true })
  await fs.writeFile(gwCfg, JSON.stringify({ gateway: { enabled: true, url: "http://127.0.0.1:3425" } }))
  const withGw = await plugin.auth.usage(getAuth, undefined, { printOnly: true, usageCmdOnly: true })
  assert.deepEqual(withGw, { windows: [], notRead: true, signIn: "kept" })
  const ownCallsAfterGw = (await fs.readFile(ownLog, "utf8")).trim().split("\n").map(l => JSON.parse(l))
  assert.equal(ownCallsAfterGw.length, countBeforeGw, `gateway on spawned agy: ${JSON.stringify(ownCallsAfterGw)}`)
})

test("a manual refresh right after a usageCmdOnly pre-check notRead runs normally with no heldError", async t => {
  const f = await fixture(t, { TEST_VERSION: "1.5.20", TEST_START_DELAY_MS: "40" })
  const read = usageReader(() => f.executable, f.options)

  // Pre-check returns notRead without touching held, so an immediate manual refresh runs -p /usage normally.
  const auto1 = await read({ printOnly: true, usageCmdOnly: true })
  assert.deepEqual(auto1, { windows: [], notRead: true, signIn: "kept" })
  const manual1 = await read({ printOnly: true, asked: true })
  assert.equal(manual1.error, undefined, manual1.error)
  assert.equal(manual1.notRead, undefined)
  assert.equal(manual1.windows[0].used, 25)
  await f.assertClean()
})

test("when agy changes to < 1.5.22 after the pre-check, pending \\0usage and late !reply.notRead keep manual refreshes isolated (usageCmdOnly)", { timeout: 30_000 }, async t => {
  const fNew = await fixture(t, { TEST_VERSION: "1.5.27" })
  // Warm versionCache for fNew with 1.5.27 so canAutoRead() passes on fNew regardless of fOld.env.TEST_VERSION.
  await fetchUsage(fNew.executable, { ...fNew.options, printOnly: true, usageCmdOnly: true })

  // 1. pending key isolation: pre-check sees fNew (1.5.27), then resolveAgy swaps to fOld (1.5.20) before pending/fetchUsage.
  // A concurrent manual refresh on fOld must use its own \0print pending entry and get 25%, never auto's notRead.
  const fOld = await fixture(t, { TEST_VERSION: "1.5.20", TEST_START_DELAY_MS: "150" })
  let calls1 = 0
  const read1 = usageReader(() => (calls1++ === 0 ? fNew.executable : fOld.executable), fOld.options)
  const [autoReply, manualReply] = await Promise.all([
    read1({ printOnly: true, usageCmdOnly: true }),
    new Promise(resolve => setTimeout(resolve, 25)).then(() => read1({ printOnly: true, asked: true })),
  ])
  assert.deepEqual(autoReply, { windows: [], notRead: true, signIn: "kept" })
  assert.equal(manualReply.error, undefined, manualReply.error)
  assert.equal(manualReply.notRead, undefined)
  assert.equal(manualReply.windows[0].used, 25)

  // 2. late cache guard: when a slow usageCmdOnly call outlasts waitMs (2000ms < 5000ms) and later settles as notRead
  // with waiting === 0, late must NOT store notRead so the next manual refresh runs normally instead of getting notRead.
  const fLate = await fixture(t, { TEST_VERSION: "1.5.20", TEST_START_DELAY_MS: "5000" })
  let settledResolve
  let settled = new Promise(resolve => { settledResolve = resolve })
  let calls2 = 0
  const readLate = usageReader(
    () => (calls2++ === 0 ? fNew.executable : fLate.executable),
    { ...fLate.options, waitMs: 2000, timeoutMs: 20_000, onSettled: (r) => settledResolve?.(r) },
  )
  const timedOutAuto = await readLate({ printOnly: true, usageCmdOnly: true })
  assert.equal(timedOutAuto.error, STILL_READING)
  assert.deepEqual(await settled, { windows: [], notRead: true, signIn: "kept" })

  fLate.env.TEST_START_DELAY_MS = "0"
  settled = new Promise(resolve => { settledResolve = resolve })
  let manualAfterLate = await readLate({ printOnly: true, asked: true })
  if (manualAfterLate.error === STILL_READING) {
    await settled
    manualAfterLate = await readLate({ printOnly: true, asked: true })
  }
  assert.equal(manualAfterLate.error, undefined, manualAfterLate.error)
  assert.equal(manualAfterLate.notRead, undefined)
  assert.equal(manualAfterLate.windows[0].used, 25)

  await fNew.assertClean()
  await fOld.assertClean()
  await fLate.assertClean()
})

test("AntigravityBridgePlugin index.mjs usageCmdOnly pre-check prevents sign-in expired/keepOwn on email accounts and skips acp --help when app gateway is on", async t => {
  const isWin = process.platform === "win32"
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agy-index-precheck-"))
  const savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    PATH: process.env.PATH,
    AGY_PATH: process.env.AGY_PATH,
    AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
    AGY_BRIDGE_STORED_SIGNIN: process.env.AGY_BRIDGE_STORED_SIGNIN,
  }
  t.after(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    forgetStoredSignIn()
    await fs.rm(root, { recursive: true, force: true }).catch(() => {})
  })

  const home = path.join(root, "home")
  const dataDir = path.join(root, "data")
  const stateDir = path.join(root, "state")
  const pathBin = path.join(root, "bin")
  await fs.mkdir(home, { recursive: true })
  await fs.mkdir(dataDir, { recursive: true })
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(pathBin, { recursive: true })

  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.XDG_DATA_HOME = dataDir
  process.env.XDG_STATE_HOME = stateDir
  process.env.LOCALAPPDATA = dataDir
  process.env.PATH = pathBin
  delete process.env.AGY_PATH
  process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  // Force storedSignIn() on the host home to return { state: "unknown" } (ownerUnknown === true).
  process.env.AGY_BRIDGE_STORED_SIGNIN = "skip"

  const callLog = path.join(root, "agy-calls.jsonl")
  const verFile = path.join(root, "ver.txt")
  await fs.writeFile(verFile, "1.5.20")
  const js = path.join(root, "fake.mjs")
  const bin = path.join(pathBin, isWin ? "agy.cmd" : "agy")
  await fs.writeFile(js, `
import fs from "node:fs"
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(callLog)}, JSON.stringify(args) + "\\n")
if (args[0] === "--version") console.log(fs.readFileSync(${JSON.stringify(verFile)}, "utf8").trim())
else if (args[0] === "acp" && args.includes("--help")) console.log("  --gemini-dir string")
else console.log("{}")
`)
  if (isWin) await fs.writeFile(bin, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`)
  else await fs.writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(js)} "$@"\n`, { mode: 0o755 })

  // Seed a kept sign-in for another own account ("bob@example.com") so anotherOwn("alice@example.com") is true!
  // Without readUsageOf's pre-check, ownerUnknown(stored) && anotherOwn("alice@example.com") returns signIn: "expired".
  const bobKept = tokenFile(path.join(accountsDir(process.env), "own" + whoOf("bob@example.com").slice(0, 24)))
  await fs.mkdir(path.dirname(bobKept), { recursive: true })
  await fs.writeFile(bobKept, JSON.stringify({
    token: { access_token: "a", refresh_token: "r", expiry: new Date(Date.now() + 3600_000).toISOString(), token_type: "Bearer" },
    auth_method: "consumer",
    id_token_email: "bob@example.com",
  }), { mode: 0o600 })

  const plugin = await AntigravityBridgePlugin({}, {})
  assert.strictEqual(plugin.auth.usageCmdOnly, true)
  const getAuthAlice = async () => ({ type: "oauth", refresh: "r", access: "a", expires: Date.now() + 3600_000, metadata: { email: "alice@example.com" } })
  const aliceReply = await plugin.auth.usage(getAuthAlice, undefined, { printOnly: true, usageCmdOnly: true })
  assert.deepEqual(aliceReply, { windows: [], notRead: true, signIn: "kept" })

  // keepOwn must not have written alice's own folder either.
  const aliceKept = tokenFile(path.join(accountsDir(process.env), "own" + whoOf("alice@example.com").slice(0, 24)))
  await assert.rejects(fs.stat(aliceKept), { code: "ENOENT" })

  // Unnamed own account beside bob's kept own account (unnamedClash in auth.usage) also returns notRead, never expired.
  const getAuthUnnamed = async () => ({ type: "oauth", refresh: "r", access: "a", expires: Date.now() + 3600_000 })
  const unnamedReply = await plugin.auth.usage(getAuthUnnamed, undefined, { printOnly: true, usageCmdOnly: true })
  assert.deepEqual(unnamedReply, { windows: [], notRead: true, signIn: "kept" })

  // Optional #2: On os.homedir() (currentHome() === null, keyring/own account; Bun caches os.homedir() at process
  // start) with app gateway on and agy 1.5.27, usageGeminiDir must short-circuit without spawning `agy acp --help` or `agy --version`!
  await fs.writeFile(verFile, "1.5.27")
  const now = new Date(Date.now() + 2000)
  await fs.utimes(bin, now, now)
  await fs.rm(callLog, { force: true })
  const gwCfg = path.join(os.homedir(), ".gemini", "config", "config.json")
  t.after(() => fs.rm(gwCfg, { force: true }).catch(() => {}))
  await fs.mkdir(path.dirname(gwCfg), { recursive: true })
  await fs.writeFile(gwCfg, JSON.stringify({ gateway: { enabled: true, url: "http://127.0.0.1:3425" } }))
  const gwReply = await plugin.auth.usage(getAuthAlice, undefined, { printOnly: true, usageCmdOnly: true })
  assert.deepEqual(gwReply, { windows: [], notRead: true, signIn: "kept" })
  await assert.rejects(fs.stat(callLog), { code: "ENOENT" }, "usageGeminiDir spawned agy (acp --help or --version) when app gateway was on")
})

test("AntigravityBridgePlugin declares plugin.auth.usageCmdOnly === true", async (t) => {
  const savedAutoUpdate = process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  t.after(() => {
    if (savedAutoUpdate === undefined) delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
    else process.env.AGY_CLI_DISABLE_AUTO_UPDATE = savedAutoUpdate
  })
  const plugin = await AntigravityBridgePlugin({}, {})
  assert.strictEqual(plugin.auth.usageCmdOnly, true)
})

test("Google wanting the account verified is said on the usage card with the whole link, not as an account that isn't eligible (#2369)", async t => {
  const real = readFileSync(path.join(import.meta.dirname, "..", "..", "agy-tui", "test", "agy-1.5.29-eligibility-usage.txt"), "utf8")
  const link = /https:\/\/accounts\.google\.com\/\S+/.exec(real)[0]

  const f = await fixture(t, { TEST_VERSION: "1.5.29", TEST_MODE: "fail", TEST_ERROR: real })
  const read = usageReader(() => f.executable, {
    ...f.options,
    signIn: async () => ({ state: "present", fp: "fp-verify-2369", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }),
  })
  const u = await read({ printOnly: true, asked: true })
  assert.deepEqual(u.windows, [])
  assert.equal(u.signIn, "kept")
  assert.ok(u.error.includes(`this Google account needs to be verified: open ${link} in a browser`), u.error)
  assert.ok(!u.error.includes("not eligible"), u.error)
  await f.assertClean()

  // -p /usage JSON error report whose link is on stderr, and a non-printOnly read must not treat it as ineligible fallback to acp
  const fReport = await fixture(t, {
    TEST_VERSION: "1.5.29",
    TEST_MODE: "fail",
    TEST_FAILURE_REPORT: JSON.stringify({ status: "ERROR", response: "", error: "Eligibility check failed: Verify your account to continue." }),
    TEST_ERROR: real,
  })
  const readReport = usageReader(() => fReport.executable, {
    ...fReport.options,
    signIn: async () => ({ state: "present", fp: "fp-verify-2369-json", canRenew: true, expiresAt: Date.now() + 3600_000, expired: false }),
  })
  const uReport = await readReport({ asked: true })
  assert.equal(uReport.signIn, "kept")
  assert.ok(uReport.error.includes(`this Google account needs to be verified: open ${link} in a browser`), uReport.error)
  assert.ok(!uReport.error.includes("not eligible"), uReport.error)
  const calls = (await fReport.logs()).map(l => l.args)
  assert.ok(calls.every(a => a[0] !== "acp"), JSON.stringify(calls))
  await fReport.assertClean()
})
