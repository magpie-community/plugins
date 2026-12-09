import { readFileSync } from "node:fs"
import { expect, test } from "bun:test"
import * as mod from "./latency-aware.gateway.js"
import { checkStrategies, order } from "../../scripts/middleware.mjs"

// strategies.json first: it runs with nothing fed to onUsage, so every case
// there is about the pool's order, its pace and its seeds.
checkStrategies(import.meta.dir, mod)

// exportMs: 0 keeps these tests from printing the seeds line.
const route = (pool, seats, options = {}) =>
  mod.strategies["pace"](pool, seats, { exportMs: 0, ...options })

const seats = (list) => list.map(([key, pace, resting]) => ({ key, pace, resting: !!resting }))

// feed a usage row as magpie hands it over: provider, plus the account or key
// id that makes it a seat of its own
function feed(provider, times, extra = {}, at = Date.now()) {
  for (const ms of times) mod.onUsage({ provider, ttftMs: ms, status: 200, time: at, ...extra })
}

test("serves the one routing and the usage hook, and no hook it doesn't use", () => {
  expect(Object.keys(mod).sort()).toEqual(["onUsage", "strategies"])
  expect(Object.keys(mod.strategies)).toEqual(["pace"])
  expect(mod.strategies["pace"]("p", [], {})).toEqual([])
})

test("every answer is an order of the seats, whatever they hold", () => {
  for (let n = 2; n < 10; n++) {
    const list = Array.from({ length: n }, (_, i) => ({
      key: `k${i}`,
      pace: ((i * 37) % 11) / 3,
      resting: i === 3,
      weight: (i % 3) + 1,
      tokens: i * 1000,
    }))
    expect(order(mod, "pace", "group/mixed", list, { exportMs: 0 }).failed).toBeUndefined()
  }
})

// --- ordering by measured TTFT ---

test("a measured pool goes by pace among those fast enough", () => {
  feed("t1-a", [2000, 2100, 1900])
  feed("t1-b", [2100, 2000, 2050])
  feed("t1-c", [2050, 2100, 2000])
  expect(route("p", seats([["t1-a", 100], ["t1-b", 300], ["t1-c", 50]]))).toEqual([1, 0, 2])
})

test("one far slower than the fastest goes last, the others keep pace order", () => {
  feed("t2-a", [2000, 2100, 1900])
  feed("t2-b", [60000, 62000, 58000])
  feed("t2-c", [3000, 3100, 2900])
  expect(route("p", seats([["t2-b", 900], ["t2-a", 100], ["t2-c", 200]]))).toEqual([2, 1, 0])
})

test("slow only relative to a fast baseline, under minMs: nothing is demoted", () => {
  feed("t3-a", [1000, 1000, 1000])
  feed("t3-b", [2000, 2000, 2000])
  expect(route("p", seats([["t3-b", 500], ["t3-a", 100]]), { factor: 2, minMs: 5000 })).toEqual([0, 1])
})

test("with speed preference off, the allowance alone decides", () => {
  feed("t13-fast", [1000, 1000, 1000])
  feed("t13-slow", [9000, 9000, 9000])
  expect(route("p", seats([["t13-fast", 100], ["t13-slow", 900]]), { prefer: "pace" })).toEqual([1, 0])
  expect(route("p", seats([["t13-fast", 100], ["t13-slow", 900]]))).toEqual([0, 1])
})

test("an unmeasured seat is asked after a measured fast one, though its pace is the highest", () => {
  feed("t4-a", [2900, 2900, 2900])
  expect(route("p", seats([["t4-a", 0.5], ["t4-untried", 13.6]]))).toEqual([0, 1])
})

test("unmeasured seats keep the pool's order among themselves, whatever the pace", () => {
  expect(route("p", seats([["t5-a", 0.2], ["t5-b", 9], ["t5-c", 0.5]]))).toEqual([0, 1, 2])
})

test("a resting seat goes last, even when it is the fastest", () => {
  feed("t6-a", [2000, 2000, 2000])
  feed("t6-b", [2000, 2000, 2000])
  expect(route("p", seats([["t6-a", 500, true], ["t6-b", 100]]))).toEqual([1, 0])
})

test("samples older than the ttl say nothing", () => {
  const now = Date.now()
  feed("t7-old", [90000, 90000, 90000], {}, now - 3 * 3600 * 1000)
  feed("t7-new", [2000, 2000, 2000])
  expect(route("p", seats([["t7-old", 50], ["t7-new", 400]]), { ttlMs: 3600000 })).toEqual([1, 0])
})

test("a failed request is not a sample: both stay unmeasured and the pool's order stands", () => {
  mod.onUsage({ provider: "t8", ttftMs: 90000, status: 500, time: Date.now() })
  expect(route("p", seats([["t8", 10], ["t8b", 400]]))).toEqual([0, 1])
})

test("a seat past slowMs on its own is slow, however fast the pool is", () => {
  feed("t9", [60000, 61000, 59000])
  expect(route("p", seats([["t9", 900], ["t9-new", 100]]), { slowMs: 30000 })).toEqual([1, 0])
})

// --- seat keys: provider@account and provider#key (the real shapes) ---

test("an account seat is named provider@account, and meets the row's providerAccount", () => {
  feed("acc-p", [9000, 9000, 9000], { providerAccount: "Slow User" })
  feed("acc-p", [1000, 1000, 1000], { providerAccount: "fast-user" })
  expect(route("p", seats([["acc-p@Slow User", 100], ["acc-p@fast-user", 500]]))).toEqual([1, 0])
})

test("one of several keys is provider#KeyID, matched by the row's providerKeyId", () => {
  feed("keys-p", [9000, 9000, 9000], { providerKeyId: "aaaa" })
  feed("keys-p", [1000, 1000, 1000], { providerKeyId: "bbbb" })
  expect(route("p", seats([["keys-p#aaaa", 100], ["keys-p#bbbb", 500]]))).toEqual([1, 0])
})

// fed slow on purpose: an unmeasured seat keeps the pool's order, so the
// answer shows whether those rows reached the bare seat at all
test("a bare provider seat takes every account's and key's answers of that provider", () => {
  feed("bare-p", [90000, 91000, 89000], { providerAccount: "u1" })
  feed("bare-p", [90000, 90000, 90000], { providerKeyId: "k1" })
  expect(route("p", seats([["bare-p", 100], ["bare-other", 500]]))).toEqual([1, 0])
})

test("a bare seat still picks up rows that carry a key fingerprint", () => {
  feed("solo-p", [90000, 91000, 89000], { providerKeyId: "deadbeef" })
  expect(route("p", seats([["solo-p", 100], ["solo-other", 500]]))).toEqual([1, 0])
})

// --- seeds: the baseline that survives a restart ---

test("on a cold start the seeds give the pool a starting order", () => {
  expect(
    route("p", seats([["s1-slow", 900], ["s1-mid", 500], ["s1-fast", 100]]), {
      seeds: { "s1-fast": 1000, "s1-mid": 2000, "s1-slow": 9000 },
    }),
  ).toEqual([1, 2, 0])
})

test("a live sample wins over a seed", () => {
  feed("s2-slow", [8000, 8000, 8000])
  feed("s2-fast", [1000, 1000, 1000])
  expect(
    route("p", seats([["s2-slow", 100], ["s2-fast", 500]]), { seeds: { "s2-slow": 100, "s2-fast": 2000 } }),
  ).toEqual([1, 0])
})

test("a seed is keyed by provider id, so an account seat still finds it", () => {
  expect(
    route("p", seats([["s3-acc@someone", 900], ["s3-other", 100]]), {
      seeds: { "s3-acc": 9000, "s3-other": 1000 },
    }),
  ).toEqual([1, 0])
})

test("once live samples age out, the seed answers again", () => {
  feed("s4-aged", [1000, 1000, 1000], {}, Date.now() - 2 * 3600 * 1000)
  expect(
    route("p", seats([["s4-aged", 900], ["s4-other", 100]]), {
      ttlMs: 3600000,
      seeds: { "s4-aged": 9000, "s4-other": 1000 },
    }),
  ).toEqual([1, 0])
})

// --- debug ---

test("debug logs the answer and leaves it as it was", () => {
  feed("t10-a", [2000, 2000, 2000])
  feed("t10-b", [9000, 9000, 9000])
  const log = console.log
  const lines = []
  console.log = (line) => lines.push(line)
  let got
  try {
    got = route("test-pool", seats([["t10-b", 900], ["t10-a", 100]]), { debug: 1 })
  } finally {
    console.log = log
  }
  expect(got).toEqual([1, 0])
  expect(lines.length).toBeLessThanOrEqual(1)
  if (lines.length) expect(lines[0]).toContain("test-pool")
})

test("the order can be read in the log once a period, without debug", async () => {
  feed("t12-a", [3000, 3000, 3000])
  feed("t12-b", [9000, 9000, 9000])
  const log = console.log
  const lines = []
  let order = []
  let silent = -1
  console.log = (line) => lines.push(line)
  try {
    await new Promise((resolve) => setTimeout(resolve, 2))
    route("p", seats([["t12-b", 900], ["t12-a", 100]]), { exportMs: 1 })
    order = lines.filter((line) => line.startsWith("latency-aware order:"))
    lines.length = 0
    route("p", seats([["t12-b", 900], ["t12-a", 100]]), { exportMs: 0 })
    silent = lines.length
  } finally {
    console.log = log
  }
  expect(order).toEqual(["latency-aware order: t12-a 3.0s > t12-b 9.0s slow"])
  expect(silent).toBe(0)
})

// --- boundaries: what magpie may hand a strategy and what it does with the answer ---

test("an empty pool is an empty order", () => {
  expect(route("group/none", [])).toEqual([])
})

test("a pool of one is that one, measured slow or not", () => {
  feed("t11", [90000, 90000, 90000])
  expect(route("p", seats([["t11", 10]]))).toEqual([0])
})

test("with every seat resting the pool's pace still decides", () => {
  expect(route("p", seats([["t12-a", 100, true], ["t12-b", 900, true]]))).toEqual([1, 0])
})

test("a seat with nothing but a key doesn't throw, and keeps its place", () => {
  expect(mod.strategies["pace"]("p", [{ key: "bare" }], { exportMs: 0 })).toEqual([0])
})

// options are whatever plugins.json holds, and magpie hands them over as they
// are: a strategy has to take a typo, a bare string or an array the same way
// it takes an empty object: a throw costs that request the pool's routing
// (magpie falls back to the seats' listed order)
test("options that aren't options are the defaults, never a throw", () => {
  const log = console.log
  console.log = () => {}
  try {
    for (const bad of [null, undefined, "text", 42, [], { factor: -1, minMs: "x", slowMs: {}, ttlMs: null }]) {
      const pool = [{ key: "t13-a", pace: 0.2 }, { key: "t13-b", pace: 9 }]
      expect(mod.strategies["pace"]("p", pool, bad)).toEqual([0, 1])
    }
  } finally {
    console.log = log
  }
})

test("512 seats are still one order of them, with no blow-up", () => {
  const big = Array.from({ length: 512 }, (_, i) => ({
    key: `k${i}`,
    pace: (i % 17) / 3,
    resting: i % 31 === 0,
  }))
  expect(order(mod, "pace", "group/big", big, { exportMs: 0 }).failed).toBeUndefined()
})

test("an odd pool is still a permutation: repeated keys, negative and missing paces", () => {
  const odd = [
    { key: "same", pace: -1 },
    { key: "same", pace: 1e9 },
    { key: "no-pace" },
    { key: "rest", pace: 0, resting: true },
  ]
  expect(mod.strategies["pace"]("p", odd, { exportMs: 0 })).toHaveLength(odd.length)
  expect(order(mod, "pace", "group/odd", odd, { exportMs: 0 }).failed).toBeUndefined()
})

// magpie runs this module on moejs, whose subset is one file with no imports,
// no timers, no fetch and no Node API (docs/subsystems/gateway-middleware.md).
// Comments are stripped first: this file says "no imports" in prose.
test("the module stays inside moejs's subset", () => {
  const source = readFileSync(new URL("./latency-aware.gateway.js", import.meta.url), "utf8")
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
  const forbidden = [
    [/^\s*import\s/m, "an import"],
    [/\brequire\s*\(/, "require()"],
    [/\bsetTimeout\s*\(|\bsetInterval\s*\(|\bsetImmediate\s*\(|\bqueueMicrotask\s*\(/, "a timer"],
    [/\bfetch\s*\(/, "fetch()"],
    [/\bprocess\./, "process"],
    [/\bfrom\s+["']node:/, "a Node built-in"],
    [/\bglobalThis\b|\bwindow\b|\bdocument\b/, "a host global"],
  ]
  const found = forbidden.filter(([re]) => re.test(code)).map(([, what]) => what)
  expect(found).toEqual([])
})