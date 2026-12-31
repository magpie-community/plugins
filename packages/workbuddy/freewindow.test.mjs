// The free model's daily token window: what WorkBuddy AI refuses a chat on
// long before a free plan's credits are spent, and which the credit meter
// does not show. Every figure here is one measured on a real account; see
// freeWindowOf for the readings and how each was checked.
import { test, expect, beforeAll } from "bun:test"
import { tmpdir } from "node:os"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { createGzip, gzipSync } from "node:zlib"
import { randomBytes } from "node:crypto"

let _internal
let routingReads
let routingParsed
beforeAll(async () => {
  // as usage.test.mjs: run with HOME=$(mktemp -d) bun test
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ _internal } = await import("./index.mjs"))
  ;({ routingReads, routingParsed } = _internal)
})

// a row of magpie's usage ledger (usage.Record), as the plugin reads it
// pad stands in for a real row's request fields (conversation, client, price,
// error text), so a row can be made as fat as a ledger's own and a handful of
// them can outgrow one 64 KiB chunk, as they do in a live ledger
const row = (t, { status = 200, in: inp = 0, cache = 0, out = 0, err = "", model = "deepseek-v4.1-flash", account = "me@example.com", provider = "workbuddy-ai", pad = "" } = {}) => ({
  provider,
  providerAccount: account,
  model,
  t,
  status,
  in: inp,
  cache_read: cache,
  out,
  err,
  ...(pad ? { pad } : {}),
})
const iso = (s) => new Date(s).toISOString()
const at = (s) => Date.parse(s)

// enough padding to make a row a live ledger's size
const FAT = "x".repeat(1400)

// the vendor's words before the reset it names
const TIMEOUT_BEFORE_RESET = "WorkBuddy AI: usage exceeds frequency limit, but don't worry, your usage will reset at "

const routingTrace = (tries, orders = [{ id: "wb-me", provider: "workbuddy-ai", who: "me@example.com" }]) =>
  JSON.stringify({ time: "2026-11-02T12:00:00+08:00", order: orders, tries })

const routingRefusal = (reset, { model = "deepseek-v4.1-flash", id = "wb-me", provider = "workbuddy-ai", rest = undefined } = {}) => ({
  id,
  model,
  status: 429,
  start: "2026-11-02T12:00:01+08:00",
  error: `${TIMEOUT_BEFORE_RESET}${reset} UTC+8, alternatively, you can switch to the other models to continue using it.`,
  ...(rest ? { rest } : {}),
})

const localDay = (now) => {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

// the refusal WorkBuddy AI sends when the window is spent
const refusal = (reset, account = "me@example.com") =>
  row(`2026-10-20T19:47:41+08:00`, {
    status: 429,
    account,
    err: `WorkBuddy AI: usage exceeds frequency limit, but don't worry, your usage will reset at ${reset} UTC+8, alternatively, you can switch to the other models to continue using it.`,
  })

test("a window counts in + cache_read + out", async () => {
  const rows = [row("2026-10-20T19:53:48+08:00", { in: 1_000_000, cache: 4_000_000, out: 100_000 }), row("2026-10-20T20:00:00+08:00", { in: 500_000, cache: 2_000_000 })]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T21:00:00+08:00"))
  expect(w.amount).toBe(7_600_000)
  expect(w.used).toBeCloseTo(15.2, 6)
  expect(w.resetsAt).toBe(iso("2026-10-21T19:53:48+08:00"))
  expect(w.span).toBe(86400)
  expect(w.limit).toBe(5e7)
  // no unit: the name says tokens (as the China card's), and the cap is
  // an estimate (plugins#1567)
  expect(w.unit).toBe("")
  expect(w.display).toBe("7.6M / ~50M")
  expect(w.models).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"])
})

// what four Free accounts had spent at the first refusal of 26 windows, from
// 2026-12-15 to 12-23 (feixueck, plugins#2877): the smallest, the first and
// the largest. The card said about 50% there while the cap was still 1e8.
test("WorkBuddy AI's estimate is nearly full where accounts are refused", async () => {
  for (const n of [48_704_640, 49_311_179, 50_457_810]) {
    const w = _internal.freeWindowOf([row("2026-12-22T14:20:08+08:00", { in: 1_000_000, cache: n - 1_000_000 })], "me@example.com", at("2026-12-22T16:53:54+08:00"))
    expect(w.amount).toBe(n)
    expect(w.used).toBeGreaterThan(97)
    expect(w.used).toBeLessThanOrEqual(100)
  }
})

// reading in + out alone is 20x too small and never reaches a cap, so a
// window read that way looks empty while it is full
test("cache_read alone can fill a window", async () => {
  const w = _internal.freeWindowOf([row("2026-10-20T19:53:48+08:00", { in: 200, cache: 99_000_000, out: 300 })], "me@example.com", at("2026-10-20T21:00:00+08:00"))
  expect(w.used).toBeGreaterThan(98)
  expect(w.used).toBeLessThanOrEqual(100)
})

// the reset a refusal names is the old window's end; the new one starts at
// the next request, which a real account made 68 minutes later
test("a new window opens at the next request, not at the reset instant", async () => {
  const rows = [
    row("2026-10-16T15:40:03+08:00", { in: 60_000_000 }),
    row("2026-10-17T08:00:00+08:00", { in: 40_000_000 }),
    refusal("2026-10-17 08:00:13"),
    row("2026-10-17T09:08:00+08:00", { in: 1_000 }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-17T10:00:00+08:00"))
  expect(w.resetsAt).toBe(iso("2026-10-18T09:08:00+08:00"))
  expect(w.amount).toBe(1_000)
})

// a window never refused still ends 24h after its first request
test("an unrefused window lapses 24h after its first request", async () => {
  const rows = [row("2026-10-19T19:52:24+08:00", { in: 90_000_000 }), row("2026-10-19T23:00:00+08:00", { in: 2_000_000 })]
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T19:00:00+08:00")).amount).toBe(92_000_000)
  // lapsed: nothing is exhausted, so no window is reported
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T20:00:00+08:00"))).toBeNull()
})

// the paid id draws on the same window, so its rows are in this one
test("-sg counts in the same window as the free id", async () => {
  const rows = [row("2026-10-20T19:53:48+08:00", { in: 50_000_000 }), row("2026-10-20T20:00:00+08:00", { in: 10_000, model: "deepseek-v4.1-flash-sg" })]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T21:00:00+08:00"))
  expect(w.amount).toBe(50_010_000)
  expect(w.models).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"])
})

test("a routing trace refusal of an alias counts in the same window", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const rows = [...await _internal.routingRefusalRows(
    "",
    false,
    now,
    "me@example.com",
    undefined,
    routingTrace([routingRefusal("2026-11-02 19:17:02", { model: "deepseek-v4.1-flash-sg" })]),
  ), row("2026-11-02T02:00:00+08:00", { in: 1 })]
  const w = _internal.freeWindowOf(rows, "me@example.com", now)
  expect(w.refused).toBe(true)
  expect(w.resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
})

test("a gateway rest key names an account with @ or slash in it", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const account = "team/example@workbuddy.com"
  const trace = routingTrace(
    [{
      ...routingRefusal("2026-11-02 19:17:02", { id: "provider-member" }),
      error: "429",
      rest: { by: "resets", key: `workbuddy-ai@${account.toLowerCase()}/deepseek-v4.1-flash`, until: "2026-11-02T19:17:02+08:00" },
    }],
    [],
  )
  const rows = await _internal.routingRefusalRows("", false, now, account, undefined, trace)
  expect(rows).toHaveLength(1)
  expect(rows[0].providerAccount).toBe(account)
  expect(rows[0].restUntil).toBe(Date.parse("2026-11-02T19:17:02+08:00"))
  expect(await _internal.routingRefusalRows("", false, now, "other@example.com", undefined, trace)).toEqual([])
})

test("a routing entry with neither a rest key nor a named account is left out", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const trace = routingTrace([routingRefusal("2026-11-02 19:17:02")], [{ id: "wb-me", provider: "workbuddy-ai" }])
  expect(await _internal.routingRefusalRows("", false, now, "me@example.com", undefined, trace)).toEqual([])
})

test("other accounts, other models and the other build are left out", async () => {
  const rows = [
    row("2026-10-20T19:53:48+08:00", { in: 1_000 }),
    row("2026-10-20T19:54:00+08:00", { in: 9_000_000, account: "other@example.com" }),
    row("2026-10-20T19:55:00+08:00", { in: 9_000_000, model: "glm-5.3-flash" }),
    row("2026-10-20T19:56:00+08:00", { in: 9_000_000, model: "kimi-k2.6" }),
    row("2026-10-20T19:57:00+08:00", { in: 9_000_000, provider: "workbuddy" }),
  ]
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T21:00:00+08:00")).amount).toBe(1_000)
})

// The China build (copilot.tencent.com) has the same window under its own
// words: measured 2026-11-02, two Free-plan accounts refused at 200,389,043
// and 200,485,923 tokens counted the same way. Its card reads against 2e8
// (a soft 1.9e8 in 0.2.12 and 0.2.13, plugins#641). A refusal in force
// still reads full.
const cnRow = (t, opts = {}) => row(t, { ...opts, provider: "workbuddy" })
// the refusal the China build sends, in its own words
const cnRefusal = (reset, account = "me@example.com") =>
  row(`2026-11-02T11:30:00+08:00`, {
    provider: "workbuddy",
    status: 429,
    account,
    err: `WorkBuddy: 您的使用量已超出频率限制，将在 ${reset} UTC+8 重置，您也可以切换其他模型继续使用。`,
  })

// The China build's sum against its measured cap is not a card: only the
// vendor's refusal is (CN_WINDOWS). Dazzle_sys on X (2026-11-30): two
// accounts with every credit spent (0 / 1,000 and 0 / 7,147 left) read
// "deepseek-v4.1-flash token（估算） 160,056,671 / 400,000,000 · 剩余 40.0%"
// together, 239,943,329 of 4e8 used, for a model the China build charges
// credits for (x0.11) and so no longer served them.
test("the China build's sum makes no card, only its refusal does (Dazzle_sys on X)", async () => {
  const now = at("2026-11-30T12:00:00+08:00")
  const rows = [
    cnRow("2026-11-30T02:32:00+08:00", { in: 1_200_000, cache: 117_000_000, out: 771_664, account: "a@example.com" }),
    cnRow("2026-11-30T03:10:00+08:00", { in: 1_300_000, cache: 118_000_000, out: 1_671_665, account: "b@example.com" }),
  ]
  const a = _internal.freeWindowOf(rows, "a@example.com", now, _internal.CN_WINDOWS[0])
  const b = _internal.freeWindowOf(rows, "b@example.com", now, _internal.CN_WINDOWS[0])
  expect(a).toBeNull()
  expect(b).toBeNull()
  // the same rows on WorkBuddy AI, where deepseek is free and the token
  // window is its only limit, still make its estimate
  const ai = rows.map((r) => ({ ...r, provider: "workbuddy-ai" }))
  expect(_internal.freeWindowOf(ai, "a@example.com", now).amount).toBe(118_971_664)
  expect(_internal.freeWindowOf(ai, "b@example.com", now).amount).toBe(120_971_665)
  // a refusal in force is still the card, for either account
  const denied = _internal.freeWindowOf([...rows, { ...cnRefusal("2026-11-30 19:17:02", "a@example.com"), t: "2026-11-30T11:30:00+08:00" }], "a@example.com", now, _internal.CN_WINDOWS[0])
  expect(denied).toMatchObject({ name: "deepseek-v4.1-flash tokens", used: 100, refused: true, resetsAt: iso("2026-11-30T19:17:02+08:00") })
  expect(denied.amount).toBeUndefined()
  expect(denied.aside).toBeUndefined()
  expect(denied.models).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"])
})

// the China window counted as a sum, to test the chain its refusal is read
// against: where the window began decides which refusal is still in force
const cnCounted = () => ({ ..._internal.CN_WINDOWS[0], refusedOnly: false, name: "counted", short: "~200M", unit: "" })

// one phone number can be signed in to both builds, and both write to one
// ledger: each build's read must see its own rows alone, or one build's
// spending fills the other's window
test("the two builds' rows stay apart over one account", async () => {
  const rows = [
    cnRow("2026-11-02T02:00:00+08:00", { in: 90_000_000 }),
    row("2026-11-02T02:10:00+08:00", { in: 40_000_000 }),
    cnRow("2026-11-02T02:20:00+08:00", { in: 8_000_000, model: "deepseek-v4.1-flash-sg" }),
  ]
  const ai = _internal.freeWindowOf(rows, "me@example.com", at("2026-11-02T12:00:00+08:00"))
  expect(ai.amount).toBe(40_000_000)
  expect(ai.limit).toBe(5e7)
  const cn = _internal.freeWindowOf(rows, "me@example.com", at("2026-11-02T12:00:00+08:00"), cnCounted())
  expect(cn.amount).toBe(98_000_000)
  expect(cn.limit).toBe(2e8)
  // and WorkBuddy AI's refusal does not pin the China window
  const aiDenied = { ...refusal("2026-11-02 19:00:00"), t: "2026-11-02T11:00:00+08:00" }
  expect(_internal.freeWindowOf([...rows, aiDenied], "me@example.com", at("2026-11-02T12:00:00+08:00"), _internal.CN_WINDOWS[0])).toBeNull()
})

// the China build names its reset in Chinese, the time in the same shape and
// the offset spelled out the same way (UTC+8)
test("windowReset reads the China refusal", async () => {
  expect(_internal.windowReset("将在 2026-11-02 19:17:02 UTC+8 重置")).toBe(Date.parse("2026-11-02T19:17:02+08:00"))
  expect(_internal.windowReset("您的使用量已超出频率限制，将在 2026-11-03 01:14:57 UTC+8 重置，您也可以切换其他模型继续使用。")).toBe(Date.parse("2026-11-03T01:14:57+08:00"))
  // and a time it cannot place is still no edge
  expect(Number.isNaN(_internal.windowReset("将在明天重置"))).toBe(true)
})

// same as the AI probe the review asked for: a refusal at 100M of a 200M
// window (the account spent elsewhere) reads full, refused, on the Chinese
// words alone
test("a China account refused under the cap reads full", async () => {
  const rows = [
    cnRow("2026-11-02T02:32:00+08:00", { in: 80_000_000 }),
    cnRefusal("2026-11-02 19:17:02"),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-11-02T12:00:00+08:00"), _internal.CN_WINDOWS[0])
  expect(w.used).toBe(100)
  expect(w.refused).toBe(true)
  expect(w.aside).toBeUndefined() // the vendor's word stops the model
  expect(w.resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
  // the refusal says no count, and nothing in it is an estimate: no
  // "200,000,000 / 200,000,000" under "(est.)" (wsyfree on X), the rows'
  // 80M not passed off as the window's either
  expect(w.name).toBe("deepseek-v4.1-flash tokens")
  expect(w.amount).toBeUndefined()
  expect(w.limit).toBeUndefined()
  expect(w.display).toBe("")
})

// readLedgerTail stops the chain on both languages' edges: a Chinese refusal
// whose reset can be read pins where the read is taken from, and the read
// keeps its own build's rows alone
test("the China read stops on a Chinese refusal's edge", async () => {
  const now = at("2026-11-02T12:00:00+08:00")
  const spent = cnRow("2026-10-29T10:00:00+08:00", { in: 50_000_000 })
  // the refusal's row time sits where it was written: after the spent
  // window's rows, before the reset it names
  const denied = { ...cnRefusal("2026-10-31 08:00:13"), t: "2026-10-30T11:30:00+08:00" }
  const fresh = cnRow("2026-11-02T02:32:00+08:00", { in: 300_000 })
  const root = writeLedger([JSON.stringify(spent), JSON.stringify(denied), JSON.stringify(fresh)])
  try {
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"), _internal.CN_WINDOWS[0])
    // the row that reveals the edge is kept — the read goes back to it and
    // stops — while the window the refusal closed reads nothing: the chain
    // opens at the next answered row, 300k of 200M, resetting 24h later
    const w = _internal.freeWindowOf(rows, "me@example.com", now, cnCounted())
    expect(w.amount).toBe(300_000)
    expect(w.resetsAt).toBe(iso("2026-11-03T02:32:00+08:00"))
    // the refusal's reset has passed: the China card is gone
    expect(_internal.freeWindowOf(rows, "me@example.com", now, _internal.CN_WINDOWS[0])).toBeNull()
    expect(rows.every((r) => r.provider === "workbuddy")).toBe(true)
    // the AI read over the same ledger has nothing answered inside 24h and
    // stops at the day's bound: no window for the other build
    expect(await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// two reads of one ledger, one per build, must not answer for each other
// through the parse cache: the key carries the build
test("the parse cache keys the build", async () => {
  const now = at("2026-11-02T12:00:00+08:00")
  const lines = [cnRow("2026-11-02T02:00:00+08:00", { in: 90_000_000 }), row("2026-11-02T02:10:00+08:00", { in: 40_000_000 })].map((r) => JSON.stringify(r))
  const root = writeLedger(lines)
  try {
    const cn = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"), _internal.CN_WINDOWS[0])
    expect(cn.map((r) => r.provider)).toEqual(["workbuddy"])
    const ai = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(ai.map((r) => r.provider)).toEqual(["workbuddy-ai"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a routing trace's failed WorkBuddy attempt pins the vendor reset", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const root = writeLedger([JSON.stringify(row("2026-11-02T02:00:00+08:00", { in: 3_000_000 }))])
  try {
    mkdirSync(join(root, "routing"))
    writeFileSync(join(root, "routing", `${day}.jsonl`), routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    const w = _internal.freeWindowOf(rows, "me@example.com", now)
    expect(w.used).toBe(100)
    expect(w.amount).toBeUndefined()
    expect(w.refused).toBe(true)
    expect(w.aside).toBeUndefined()
    expect(w.resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
    const refusal = rows.find((r) => Number(r.status) === 429)
    expect(refusal.in).toBeUndefined()
    expect(refusal.out).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a routing trace resets, then the next answered row opens a new window", async () => {
  const now = at("2026-11-02T20:00:00+08:00")
  const day = localDay(now)
  const root = writeLedger([
    JSON.stringify(row("2026-11-01T10:00:00+08:00", { in: 3_000_000 })),
    JSON.stringify(row("2026-11-02T19:30:00+08:00", { in: 250_000 })),
  ])
  try {
    mkdirSync(join(root, "routing"))
    writeFileSync(join(root, "routing", `${day}.jsonl`), routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")
    const w = _internal.freeWindowOf(await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome")), "me@example.com", now)
    expect(w.amount).toBe(250_000)
    expect(w.refused).toBeUndefined()
    expect(w.aside).toBe(true)
    expect(w.resetsAt).toBe(iso("2026-11-03T19:30:00+08:00"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a routing trace keeps accounts, models and builds apart", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const root = writeLedger([
    JSON.stringify(row("2026-11-02T02:00:00+08:00", { in: 3_000_000 })),
    JSON.stringify(cnRow("2026-11-02T02:10:00+08:00", { in: 4_000_000 })),
  ])
  try {
    mkdirSync(join(root, "routing"))
    writeFileSync(
      join(root, "routing", `${day}.jsonl`),
      [
        routingTrace([routingRefusal("2026-11-02 19:17:02", { id: "wb-other", who: "other@example.com" })], [
          { id: "wb-other", provider: "workbuddy-ai", who: "other@example.com" },
        ]),
        routingTrace([routingRefusal("2026-11-02 19:17:02", { model: "glm-5.3" })]),
        routingTrace([routingRefusal("2026-11-02 19:17:02", { id: "workbuddy" })], [
          { id: "workbuddy", who: "me@example.com" },
        ]),
      ].join("\n") + "\n",
    )
    const ai = _internal.freeWindowOf(await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome")), "me@example.com", now)
    expect(ai.amount).toBe(3_000_000)
    expect(ai.refused).toBeUndefined()
    const cn = _internal.freeWindowOf(
      await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"), _internal.CN_WINDOWS[0]),
      "me@example.com",
      now,
      _internal.CN_WINDOWS[0],
    )
    expect(cn.used).toBe(100)
    expect(cn.name).toBe("deepseek-v4.1-flash tokens")
    expect(cn.refused).toBe(true)
    expect(cn.resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a routing entry whose id names two accounts is left out", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const rows = await _internal.routingRefusalRows(
    "",
    false,
    now,
    "me@example.com",
    undefined,
    routingTrace(
      [routingRefusal("2026-11-02 19:17:02")],
      [
        { id: "wb-me", provider: "workbuddy-ai", who: "me@example.com" },
        { id: "wb-me", provider: "workbuddy-ai", who: "other@example.com" },
        { id: "wb-me", provider: "workbuddy-ai", who: "me@example.com" },
      ],
    ),
  )
  expect(rows).toEqual([])
})

test("routing traces are read compressed and missing or damaged files fall back", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const root = writeLedger([JSON.stringify(row("2026-11-02T02:00:00+08:00", { in: 3_000_000 }))])
  try {
    mkdirSync(join(root, "routing"))
    writeFileSync(join(root, "routing", `${day}.jsonl.gz`), gzipSync(Buffer.from(routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")))
    writeFileSync(join(root, "routing", `${localDay(now - 24 * 3600_000)}.jsonl.gz`), Buffer.from("not gzip"))
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(_internal.freeWindowOf(rows, "me@example.com", now).resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
    const trace = join(root, "routing", `${day}.jsonl.gz`)
    writeFileSync(trace, gzipSync(Buffer.from("{ torn")))
    utimesSync(trace, new Date(), new Date(Date.now() + 5))
    expect(await _internal.readRoutingRefusals(trace, true, _internal.FREE_WINDOW_AI)).toEqual([])
    expect(await _internal.routingRefusalRows(trace, true, now + 2000, "me@example.com")).toEqual([])
    const fallbackRows = [row("2026-11-02T02:00:00+08:00", { in: 3_000_000 })]
    expect(_internal.freeWindowOf(fallbackRows, "me@example.com", now + 2000).resetsAt).toBe(
      iso("2026-11-03T02:00:00+08:00"),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a usage append does not read the routing trace again", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const first = JSON.stringify(row("2026-11-02T02:00:00+08:00", { in: 1 }))
  const root = writeLedger([first])
  const routingPath = join(root, "routing", `${day}.jsonl.gz`)
  try {
    mkdirSync(join(root, "routing"))
    writeFileSync(routingPath, gzipSync(Buffer.from(routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")))
    const before = routingReads.count
    const firstRows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(routingReads.count).toBe(before + 1)
    expect(_internal.freeWindowOf(firstRows, "me@example.com", now).resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))

    writeFileSync(join(root, "usage.jsonl"), `${first}\n${JSON.stringify(row("2026-11-02T03:00:00+08:00", { in: 2 }))}\n`)
    const secondRows = await _internal.freeWindowRows("me@example.com", now + 1000, root, {}, join(root, "nohome"))
    expect(routingReads.count).toBe(before + 1)
    expect(secondRows.filter((r) => Number(r.status) !== 429).reduce((sum, r) => sum + (r.in ?? 0), 0)).toBe(3)
    expect(_internal.freeWindowOf(secondRows, "me@example.com", now + 1000).resetsAt).toBe(iso("2026-11-02T19:17:02+08:00"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a routing trace rest names the reset when its error does not", async () => {
  const root = writeLedger([])
  try {
    const path = join(root, "routing.jsonl")
    const rows = await _internal.routingRefusalRows(
      path,
      false,
      at("2026-11-02T12:30:00+08:00"),
      "me@example.com",
      _internal.FREE_WINDOW_AI,
      routingTrace([{ ...routingRefusal("2026-11-02 19:17:02"), error: "429", rest: { by: "resets", key: "workbuddy-ai@me@example.com/deepseek-v4.1-flash", until: "2026-11-02T19:17:02+08:00" } }]),
    )
    expect(rows).toHaveLength(1)
    expect(_internal.freeWindowOf([...rows, row("2026-11-02T02:00:00+08:00", { in: 1 })], "me@example.com", at("2026-11-02T12:30:00+08:00")).resetsAt).toBe(
      iso("2026-11-02T19:17:02+08:00"),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a gateway rest reset names a window and other rest reasons do not", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  for (const by of ["cooldown", "backoff", "quota", "window", "retry-after", "unknown"]) {
    const trace = routingTrace(
      [{
        ...routingRefusal("2026-11-02 19:17:02"),
        error: "429",
        rest: { by, key: "workbuddy-ai@me@example.com/deepseek-v4.1-flash", until: "2026-11-02T19:17:02+08:00" },
      }],
    )
    expect(await _internal.routingRefusalRows("", false, now, "me@example.com", undefined, trace)).toEqual([])
  }
  const resets = routingTrace(
    [{
      ...routingRefusal("2026-11-02 19:17:02"),
      error: "429",
      rest: { by: "resets", key: "workbuddy-ai@me@example.com/deepseek-v4.1-flash", until: "2026-11-02T19:17:02+08:00" },
    }],
  )
  const rows = await _internal.routingRefusalRows("", false, now, "me@example.com", undefined, resets)
  expect(rows).toHaveLength(1)
  expect(rows[0].restUntil).toBe(at("2026-11-02T19:17:02+08:00"))
})

test("a gateway rest key must name the provider and model", async () => {
  expect(_internal.restIdentity({ key: "other@me@example.com/deepseek-v4.1-flash" }, _internal.FREE_WINDOW_AI)).toBeNull()
  expect(_internal.restIdentity({ key: "workbuddy-ai@me@example.com/glm-5.3" }, _internal.FREE_WINDOW_AI)).toBeNull()
  expect(_internal.restIdentity({ key: "workbuddy-ai@me@example.com/deepseek-v4.1-flash" }, _internal.FREE_WINDOW_AI)).toEqual({
    account: "me@example.com",
    model: "deepseek-v4.1-flash",
  })
})

test("rest account comparison is case-insensitive and keeps the caller's spelling", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const keyedAccount = "mixed-case@example.com"
  const rest = { by: "resets", key: `workbuddy-ai@${keyedAccount}/deepseek-v4.1-flash`, until: "2026-11-02T19:17:02+08:00" }
  const refusal = (id, restKey = rest.key) => ({ id, model: "deepseek-v4.1-flash", status: 429, start: "2026-11-02T12:00:01+08:00", error: "reset at 2026-11-02 19:17:02 UTC+8", rest: { ...rest, key: restKey } })
  const trace = routingTrace([
    refusal("workbuddy-ai"),
    refusal("unknown"),
    refusal("workbuddy-ai", "workbuddy-ai@other@example.com/deepseek-v4.1-flash"),
  ], [
    { id: "workbuddy-ai", provider: "workbuddy-ai", who: "Mixed-Case@Example.com" },
    { id: "workbuddy-ai", provider: "workbuddy-ai", who: "MIXED-CASE@example.com" },
  ])
  const rows = await _internal.routingRefusalRows("", false, now, "MIXED-CASE@example.com", undefined, trace)
  expect(rows.map((r) => r.providerAccount)).toEqual(["Mixed-Case@Example.com", "MIXED-CASE@example.com"])
})

test("a real-shaped WorkBuddy trace is attributed through order and keyed rest", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const keyedAccount = "mixed-case@example.com"
  const trace = JSON.stringify({
    time: "2026-11-02T12:00:00+08:00",
    order: [{ id: "workbuddy-ai", who: "Mixed-Case@Example.com" }],
    tries: [{
      id: "workbuddy-ai",
      model: "deepseek-v4.1-flash",
      status: 429,
      start: "2026-11-02T12:00:01+08:00",
      error: "429",
      rest: { by: "resets", key: `workbuddy-ai@${keyedAccount}/deepseek-v4.1-flash`, until: "2026-11-02T19:17:02+08:00" },
    }],
  })
  const rows = await _internal.routingRefusalRows("", false, now, "mixed-CASE@example.COM", undefined, trace)
  expect(rows).toHaveLength(1)
  expect(rows[0].providerAccount).toBe("Mixed-Case@Example.com")
})

test("routing refusals outside twice-the-window are ignored", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const refusal = (start) => ({
    id: "workbuddy-ai",
    model: "deepseek-v4.1-flash",
    status: 429,
    start,
    error: "429",
    rest: { by: "resets", key: "{{SECRET_tkvhbn6p}}", until: "2026-11-02T19:17:02+08:00" },
  })
  const trace = JSON.stringify({ order: [{ id: "workbuddy-ai", who: "me@example.com" }], tries: [refusal("2026-10-31T12:29:59+08:00"), refusal("2026-11-02T12:30:01+08:00")] })
  expect(await _internal.routingRefusalRows("", false, now, "me@example.com", undefined, trace)).toEqual([])
})

test("only the routing files a window can reach are read", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const days = [0, 1, 2].map((offset) => localDay(now - offset * 24 * 3600_000))
  const root = mkdtempSync(join(tmpdir(), "wb-routing-days-"))
  try {
    mkdirSync(join(root, "routing"))
    const other = localDay(now + 24 * 3600_000)
    for (const day of [...days, other, localDay(now - 3 * 24 * 3600_000)]) writeFileSync(join(root, "routing", `${day}.jsonl`), "{}\n")
    expect(_internal.freeWindowRouting(root, now).map((path) => basename(path))).toEqual(days.map((day) => `${day}.jsonl`))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("routing filenames follow the local day and read both forms for one day", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const older = new Date(now - 3 * 24 * 3600_000)
  const oldDay = localDay(older)
  const root = writeLedger([JSON.stringify(row(new Date(now - 3600_000).toISOString(), { in: 1 }))])
  try {
    mkdirSync(join(root, "routing"))
    for (const name of [`${day}.jsonl`, `${day}.jsonl.gz`, `${oldDay}.jsonl`]) {
      const text = routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n"
      writeFileSync(join(root, "routing", name), name.endsWith(".gz") ? gzipSync(Buffer.from(text)) : text)
    }
    const paths = _internal.freeWindowRouting(root, now)
    expect(paths.map((path) => basename(path))).toEqual([`${day}.jsonl`, `${day}.jsonl.gz`])
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(rows.filter((r) => Number(r.status) === 429)).toHaveLength(2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("routing append updates one cache entry and stale days are dropped", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const root = writeLedger([JSON.stringify(row(new Date(now - 3600_000).toISOString(), { in: 1 }))])
  const routing = join(root, "routing")
  const route = join(routing, `${day}.jsonl`)
  try {
    mkdirSync(routing)
    for (let i = 0; i < 50; i++) {
      appendFileSync(route, routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")
      const rows = await _internal.freeWindowRows("me@example.com", now + i, root, {}, join(root, "nohome"))
      expect(rows.filter((r) => Number(r.status) === 429)).toHaveLength(i + 1)
      expect(routingParsed.size).toBe(1)
    }
    const future = now + 3 * 24 * 3600_000
    writeFileSync(join(routing, `${localDay(future)}.jsonl`), "{}\n")
    await _internal.freeWindowRows("me@example.com", future, root, {}, join(root, "nohome"))
    expect([...routingParsed.values()].every((held) => basename(held.path) === `${localDay(future)}.jsonl`)).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


// a refusal carries no tokens: it neither counts nor opens a window
test("a 429 neither counts nor opens a window", async () => {
  const rows = [row("2026-10-20T19:53:48+08:00", { in: 100 }), row("2026-10-20T22:00:00+08:00", { status: 429, in: 5_000, err: "429 usage exceeds frequency limit" })]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-20T23:00:00+08:00"))
  expect(w.amount).toBe(100)
  expect(w.resetsAt).toBe(iso("2026-10-21T19:53:48+08:00"))
})

// a refusal with no readable reset time is no edge; the 24h span still ends
// the window
test("a refusal that names no reset falls back to the 24h span", async () => {
  const rows = [
    row("2026-10-20T10:00:00+08:00", { in: 99_000_000 }),
    row("2026-10-20T12:00:00+08:00", { status: 429, err: "WorkBuddy AI: usage exceeds frequency limit" }),
    row("2026-10-21T11:00:00+08:00", { in: 1_000 }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-21T12:00:00+08:00"))
  expect(w.resetsAt).toBe(iso("2026-10-22T11:00:00+08:00"))
  expect(w.amount).toBe(1_000)
})

test("nothing to read yields no window, not a made-up one", async () => {
  expect(_internal.freeWindowOf([], "me@example.com")).toBeNull()
  expect(_internal.freeWindowOf(null, "me@example.com")).toBeNull()
  expect(_internal.freeWindowOf([row("2026-10-20T19:53:48+08:00")], "nobody@example.com")).toBeNull()
  expect(_internal.freeWindowOf([row("2026-10-20T19:53:48+08:00", { status: 429, err: "429 usage exceeds frequency limit" })], "me@example.com")).toBeNull()
})

test("the card reads a token count, not a credits count", async () => {
  expect(_internal.tokensShort(99_971_831)).toBe("100.0M")
  expect(_internal.tokensShort(11_950_000)).toBe("11.9M")
  expect(_internal.tokensShort(812_400)).toBe("812k")
  expect(_internal.tokensShort(6)).toBe("6")
})

test("no ledger means no window rather than a guess", async () => {
  // HOME is a temp dir in tests and no folder it reads holds a ledger
  expect(await _internal.freeWindowRows("me@example.com", Date.now(), join(homedir(), "magpie-test-nowhere"), {}, homedir())).toBeNull()
})

// --- the review's points, each red on 33ca87f8 -------------------------

// point 1: an account refused under the cap read as 93% because the rest of
// its spending was on another machine. The refusal is the one exact signal
// there is: a 429 whose named reset is still ahead makes the window full.
test("an account refused under the cap reads full, not 93%", async () => {
  const rows = [
    row("2026-10-18T19:47:00+08:00", { in: 62_000_000, cache: 30_000_000, out: 700_000 }),
    row("2026-10-18T19:52:00+08:00", { in: 92_962, model: "deepseek-v4.1-flash-sg" }),
    row("2026-10-18T19:52:04+08:00", { status: 429, err: `${TIMEOUT_BEFORE_RESET}2026-10-19 19:52:24 UTC+8, alternatively, you can switch to the other models to continue using it.` }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-18T23:00:00+08:00"))
  expect(w.used).toBe(100) // the rows sum to 92,792,962
  expect(w.amount).toBeUndefined()
  expect(w.display).toBe("")
  // the card WorkBuddy's refusal makes: nothing in it is estimated
  expect(w.name).toBe("deepseek-v4.1-flash tokens")
  expect(w.resetsAt).toBe(iso("2026-10-19T19:52:24+08:00"))
  expect(w.refused).toBe(true)
})

// the refusal belongs to its window: once its reset passes, the sum reads
test("a refusal whose reset has passed does not hold the next window full", async () => {
  const rows = [
    row("2026-10-18T19:47:00+08:00", { in: 92_000_000 }),
    row("2026-10-18T19:52:04+08:00", { status: 429, err: `${TIMEOUT_BEFORE_RESET}2026-10-19 19:52:24 UTC+8, alternatively, you can switch to the other models to continue using it.` }),
    row("2026-10-19T20:00:00+08:00", { in: 1_000 }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-10-19T21:00:00+08:00"))
  expect(w.amount).toBe(1_000)
  expect(w.refused).toBeUndefined()
})

// point 6: the offset is read from the refusal, and one that cannot be read
// is no edge at all rather than +08:00
test("the reset's offset is read from the text", async () => {
  expect(_internal.windowOffset("reset at 2026-10-20 19:47:41 UTC+8")).toBe(480)
  expect(_internal.windowOffset("reset at 2026-10-20 19:47:41 UTC+08:00")).toBe(480)
  expect(_internal.windowOffset("reset at 2026-10-20 19:47:41 GMT-5")).toBe(-300)
  expect(_internal.windowOffset("reset at 2026-10-20 19:47:41 UTC+05:30")).toBe(330)
  expect(_internal.windowOffset("reset at 2026-10-20 19:47:41")).toBeNull()
  expect(_internal.windowReset("reset at 2026-10-20 19:47:41 UTC+8")).toBe(Date.parse("2026-10-20T19:47:41+08:00"))
  expect(Number.isNaN(_internal.windowReset("reset at 2026-10-20 19:47:41"))).toBe(true)
})

// point 3: magpie keeps usage.jsonl in appdir.Config(), which is the folder
// the plugin host runs in — portable, or $XDG_CONFIG_HOME/magpie — and only
// ~/.config/magpie otherwise
test("the ledger is found through $XDG_CONFIG_HOME", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-xdg-"))
  try {
    const home = join(root, "home")
    const xdg = join(root, "xdg")
    mkdirSync(join(home, ".config", "magpie"), { recursive: true })
    mkdirSync(join(xdg, "magpie"), { recursive: true })
    writeFileSync(join(home, ".config", "magpie", "usage.jsonl"), JSON.stringify(row("2026-10-01T10:00:00+08:00", { in: 1 })) + "\n")
    writeFileSync(join(xdg, "magpie", "usage.jsonl"), JSON.stringify(row("2026-10-20T10:00:00+08:00", { in: 5_000_000 })) + "\n")
    const rows = await _internal.freeWindowRows("me@example.com", at("2026-10-20T12:00:00+08:00"), join(root, "elsewhere"), { XDG_CONFIG_HOME: xdg }, home)
    expect(rows.map((r) => r.in)).toEqual([5_000_000])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the ledger is found through the folder the host runs in", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-cwd-"))
  try {
    writeFileSync(join(root, "usage.jsonl"), JSON.stringify(row("2026-10-20T10:00:00+08:00", { in: 7_000_000 })) + "\n")
    const rows = await _internal.freeWindowRows("me@example.com", at("2026-10-20T12:00:00+08:00"), root, {}, join(root, "nohome"))
    expect(rows.map((r) => r.in)).toEqual([7_000_000])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// point 4: a heavy ledger runs to hundreds of MB, so the read starts at its
// end. Where it stops is the chain's business (see the probes below); with no
// edge in reach it goes back to an edge it can stand on, or to the file's end.
test("the read starts at the file's end", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-tail-"))
  try {
    const now = at("2026-10-20T20:00:00+08:00")
    const lines = []
    for (let i = 0; i < 3000; i++) lines.push(JSON.stringify(row(new Date(now - (2999 - i) * 3600_000).toISOString(), { in: i === 2999 ? 9_000_000 : 1 })))
    lines.push(JSON.stringify({ ...row(new Date(now).toISOString(), { in: 4 }), provider: "zcode" }))
    writeFileSync(join(root, "usage.jsonl"), lines.join("\n") + "\n" + '{"provider":"workbuddy-ai","t":"2026-10-20T')
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(rows.every((r) => r.provider === "workbuddy-ai")).toBe(true)
    expect(rows.at(-1).in).toBe(9_000_000) // the newest row, and never the torn one
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- the next round: the read must stop on a pinned edge, not on an age --

// writeLedger puts rows into a fresh folder's usage.jsonl, one JSON line
// each, the last one whole — unless torn asks for a call still being written
function writeLedger(lines, torn = false) {
  const root = mkdtempSync(join(tmpdir(), "wb-window-"))
  writeFileSync(join(root, "usage.jsonl"), lines.join("\n") + "\n" + (torn ? '{"provider":"workbuddy-ai","t":"2026-10-' : ""))
  return root
}

// The window is a chain: it starts at the first request answered after the
// previous one ended, so where the window now began depends on every window
// before it. A read that stops after 48 hours hands freeWindowOf a first row
// that is usually in the middle of a window, and every window after it is
// shifted — the review's probe read 4% two hours before the account is
// refused. Two things stand at an edge exactly, and the read stops for both:
// a refusal whose reset can be read, and a gap of a day between two of this
// account's answered rows.
const AN_HOUR = 3600_000
const A_DAY = 86_400_000
// spread is rows served every hour from start to now, 4M each
function spread(start, now) {
  const rows = []
  for (let t = start; t <= now; t += AN_HOUR) rows.push(row(new Date(t).toISOString(), { cache: 4_000_000 }))
  return rows
}
// a ledger holding those rows, padded to a live ledger's row size, then
// another provider's 2000 rows after them, so this account's rows sit
// further back than one 64 KiB chunk and the 48h cutoff falls between them
function spreadLedger(rows, now) {
  const lines = rows.map((r) => JSON.stringify({ ...r, pad: FAT }))
  for (let i = 0; i < 2000; i++) lines.push(JSON.stringify(row(new Date(now - 3599_000 + i).toISOString(), { in: 1, provider: "zcode" })))
  return writeLedger(lines)
}

// a day of rows, and the account served every hour after them: the window is
// whatever the ledger's own chain makes of it, and the tail alone makes
// something else
test("a day of rows pins the chain where the whole ledger does", async () => {
  const now = at("2026-10-20T20:00:00+08:00")
  // served hourly for a week before, then a gap of 5h, then hourly
  const rows = spread(now - 7 * A_DAY, now - 5 * AN_HOUR).concat(spread(now - 1 * AN_HOUR, now))
  const root = spreadLedger(rows, now)
  try {
    const whole = _internal.freeWindowOf(rows, "me@example.com", now)
    const read = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    // the read goes past the 48h tail to the day before where the gap lets
    // the chain be read: the tail alone holds 41 of these rows
    expect(read.length).toBeGreaterThan(41)
    const w = _internal.freeWindowOf(read, "me@example.com", now)
    expect(w.amount).toBe(whole.amount)
    expect(w.resetsAt).toBe(whole.resetsAt)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// with a refusal to stand at, the chain is anchored exactly: the window
// opens at the first request answered after the reset it names
test("a refusal the read reaches pins the window exactly", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  const rows = spread(now - 70 * AN_HOUR, now)
  // the window the 70h row opened was refused once its day ran out
  const reset = now - 70 * AN_HOUR + A_DAY
  const atReset = `${new Date(reset).toISOString().slice(0, 19).replace("T", " ")} UTC+0`
  const refused = [
    ...rows,
    row(new Date(now - 46 * AN_HOUR + 60_000).toISOString(), { status: 429, err: `${TIMEOUT_BEFORE_RESET}${atReset}, alternatively, you can switch to the other models to continue using it.` }),
  ].sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
  const root = spreadLedger(refused, now)
  try {
    const w = _internal.freeWindowOf(await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome")), "me@example.com", now)
    // the refusal names the window's end; the window holding now opened on
    // the span after it, and the rows read say the same as all of them
    const whole = _internal.freeWindowOf(refused, "me@example.com", now)
    expect(whole.amount).toBe(23 * 4_000_000)
    expect(w.amount).toBe(whole.amount)
    expect(w.resetsAt).toBe(whole.resetsAt)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// a gap of a day or more ends every window before it, so the row after the
// gap opens one: the second thing that pins the chain without a refusal
test("a gap of a day or more pins the chain too", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  // served hourly until 50h ago, then nothing for 30h, then hourly since
  const rows = spread(now - 100 * AN_HOUR, now - 50 * AN_HOUR).concat(spread(now - 20 * AN_HOUR, now))
  const root = spreadLedger(rows, now)
  try {
    const whole = _internal.freeWindowOf(rows, "me@example.com", now)
    // the idle ended every window before it, so the window now is the one the
    // first row after it opened, 20h ago
    expect(whole.amount).toBe(21 * 4_000_000)
    expect(whole.resetsAt).toBe(iso(new Date(now - 20 * AN_HOUR + A_DAY)))

    const read = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    const w = _internal.freeWindowOf(read, "me@example.com", now)
    // the read stops a day before the row after the idle: the 21 rows since
    // it, and the 25 of the day before the gap — not the 100 before them
    expect(read.length).toBe(46)
    expect(w.amount).toBe(whole.amount)
    expect(w.resetsAt).toBe(whole.resetsAt)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The review's probe, unchanged: hourly rows for 70h, 4M of cache_read each,
// six days after the last of them is 2000 rows of another provider, and no
// refusal anywhere. With no edge to stand at there is no window chain to be
// read, so the whole ledger and the read agree — and a run of use with no gap
// and no refusal is exactly that: there is no window edge in it to find.
test("the review's probe: a run with no edge reads as the whole ledger", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  // rows from two hours before the file's other rows, so the tail read alone
  // would still open the window mid-run
  const rows = spread(now - 70 * AN_HOUR, now - 1 * AN_HOUR)
  const root = spreadLedger(rows, now)
  try {
    const whole = _internal.freeWindowOf(rows, "me@example.com", now)
    const read = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    const w = _internal.freeWindowOf(read, "me@example.com", now)
    expect(read.length).toBe(rows.length) // every row: no edge, so the file's start
    expect(w.amount).toBe(whole.amount)
    expect(w.resetsAt).toBe(whole.resetsAt)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// magpie appends the calls a client reports through POST
// /v1/magpie/usage/requests to the same ledger (#1874), dated where the
// client's call happened — a backfill reaching back on purpose
// (docs/integrating.md). Such a line is written at the file's end, so its
// time says nothing about where the read has got to: magpie's own index
// leaves it out of firstOwn for the same reason. It never carries
// providerAccount, so it is never a row of this account's either.
test("a backfilled row of a client's does not end the read", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  const rows = spread(now - 70 * AN_HOUR, now - AN_HOUR)
  const reported = (t) => ({ t: new Date(t).toISOString(), agent: "myapp", provider: "openai", model: "gpt-5", in: 10, out: 5, status: 200, rid: "r1", source: "reported" })
  // one, dated a day and an hour ago, and a batch of 50 behind the same run
  for (const backfilled of [[reported(now - 25 * AN_HOUR)], Array.from({ length: 50 }, (_, i) => reported(now - (60 + i) * AN_HOUR))]) {
    const root = writeLedger([...rows, ...backfilled].map((r) => JSON.stringify(r)))
    try {
      const whole = _internal.freeWindowOf(rows, "me@example.com", now)
      const read = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
      const w = read && _internal.freeWindowOf(read, "me@example.com", now)
      // the card is there, and reads as the whole ledger does
      expect(w).not.toBeNull()
      expect(w.amount).toBe(whole.amount)
      expect(w.resetsAt).toBe(whole.resetsAt)
      // and none of them is this account's row
      expect(read.every((r) => r.providerAccount === "me@example.com")).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

// The chain is this account's own: a refusal of another account's, or of a
// paid model, says nothing about where this account's window opened
test("another account's refusal does not pin this account", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  const rows = spread(now - 70 * AN_HOUR, now - 1 * AN_HOUR)
  const root = spreadLedger(
    [...rows, row(new Date(now - 30 * AN_HOUR).toISOString(), { status: 429, account: "b@example.com", err: `${TIMEOUT_BEFORE_RESET}2026-10-22 09:00:00 UTC+8, alternatively, you can switch to the other models to continue using it.` })].sort((a, b) => Date.parse(a.t) - Date.parse(b.t)),
    now,
  )
  try {
    const whole = _internal.freeWindowOf(rows, "me@example.com", now)
    const read = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    // the other account's row is not this account's, and is not kept either
    expect(read.every((r) => r.providerAccount === "me@example.com")).toBe(true)
    const w = _internal.freeWindowOf(read, "me@example.com", now)
    expect(w.amount).toBe(whole.amount)
    expect(w.resetsAt).toBe(whole.resetsAt)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A ledger under one chunk used to line the chain up by luck: the file's
// first line was parsed and kept even after the loop had stopped on an older
// row, so a stray row far back opened the window and the answer was right by
// accident. It is kept only when the read runs to the file's start.
test("the file's first line is kept only when the read runs to the start", async () => {
  const now = at("2026-10-20T20:00:00+08:00")
  const lines = [
    JSON.stringify(row(new Date(now - 20 * 3600_000).toISOString(), { in: 1 })), // the file's first line
    JSON.stringify(row(new Date(now - 10 * 3600_000).toISOString(), { in: 2 })),
    JSON.stringify(row(new Date(now - 60 * 60_000).toISOString(), { in: 3 })),
  ]
  const root = writeLedger(lines)
  try {
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    // with no edge in reach the read goes back to the start, and then the
    // first line is a row of the ledger like any other
    expect(rows.map((r) => r.in)).toEqual([1, 2, 3])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  // a day's gap stops the read with rows under it: the first line is under
  // that stop and is not kept
  const gap = at("2026-10-20T20:00:00+08:00")
  const stopped = writeLedger([
    JSON.stringify(row(new Date(gap - 90 * 3600_000).toISOString(), { in: 1 })), // under the stop
    JSON.stringify(row(new Date(gap - 80 * 3600_000).toISOString(), { in: 2 })), // the gap's earlier side
    JSON.stringify(row(new Date(gap - 50 * 3600_000).toISOString(), { in: 3 })), // 30h later: a window opens
    JSON.stringify(row(new Date(gap - 3600_000).toISOString(), { in: 4 })),
  ])
  try {
    const rows = await _internal.freeWindowRows("me@example.com", gap, stopped, {}, join(stopped, "nohome"))
    // 3 and 4: the day before the gap's later row stopped the read, and the
    // first line, 10h under it, is not kept
    expect(rows.map((r) => r.in)).toEqual([3, 4])
  } finally {
    rmSync(stopped, { recursive: true, force: true })
  }
})

// The read must be bounded by what it can report, not by how busy the account
// is. A ledger of another provider's rows, with this account's only row 60
// days back, is read from its end and stops a day in: a lapsed window is
// nothing to report, and no row above the day can open one.
test("a ledger of another provider's rows is not read whole", async () => {
  const now = at("2026-10-20T20:00:00+08:00")
  const lines = [JSON.stringify(row(new Date(now - 60 * 24 * 3600_000).toISOString(), { in: 5 }))]
  // a fortnight of another provider's rows, a minute apart: nine days of them
  // are past the day the read stops at
  for (let i = 0; i < 20000; i++) lines.push(JSON.stringify(row(new Date(now - (20000 - i) * 60_000).toISOString(), { in: 1, provider: "zcode" })))
  const root = writeLedger(lines)
  try {
    let chunks = 0
    const path = join(root, "usage.jsonl")
    const got = _internal.readLedgerTail(path, statSync(path), now, () => chunks++, "me@example.com")
    const all = Math.ceil(statSync(path).size / 65536)
    // the read stops a day into the file, so a tenth of it or so, never all
    expect(chunks).toBeLessThan(all / 4)
    expect(chunks).toBeGreaterThan(0)
    expect(got.rows.filter((r) => r.provider === "workbuddy-ai").length).toBeLessThan(3)
    expect(_internal.freeWindowOf(got.rows, "me@example.com", now)).toBeNull()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// an account used would otherwise be read whole when that account has no
// refusal and only its own rows to go on: those rows stop the read, at the
// tail or where the chain is pinned
test("the read of an account's own rows still stops", async () => {
  const now = at("2026-10-20T20:00:00+08:00")
  const lines = []
  for (let i = 6000; i >= 1; i--) lines.push(JSON.stringify(row(new Date(now - i * 60_000).toISOString(), { in: 1 })))
  const root = writeLedger(lines)
  try {
    let chunks = 0
    const path = join(root, "usage.jsonl")
    _internal.readLedgerTail(path, statSync(path), now, () => chunks++)
    // 6000 rows is ~2300 hours of 1-minute rows; only the last 48h + a day
    // of one-hour steps bear on the chain
    expect(chunks).toBeLessThan(800)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Two refusals in one chain: the oldest names a window that ended long ago and
// whose reset is behind us, the newest names one still running. pinned walks
// the rows oldest to newest and overwrites, so the newest refusal wins — it is
// nearer to now and its reset is the tighter bound on where the chain can be
// read from. The old `reset < newest` guard is gone; this pins what replaced it.
test("of two refusals in the chain, the newest one pins the read", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  const at8 = (h) => `${new Date(now - h * AN_HOUR).toISOString().slice(0, 19).replace("T", " ")} UTC+8`
  const refusalAt = (h, reset) => row(new Date(now - h * AN_HOUR).toISOString(), { status: 429, err: `${TIMEOUT_BEFORE_RESET}${reset}, alternatively, you can switch to the other models to continue using it.` })
  // an old refusal whose reset lapsed 2 days ago, then a live one 6h back
  const old = refusalAt(54, at8(30))
  const live = refusalAt(6, at8(-18))
  const rows = [old, ...spread(now - 54 * AN_HOUR + AN_HOUR, now - 7 * AN_HOUR), live].sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
  expect(rows.at(-1)).toBe(live)
  // pinned's contract: latest first
  const got = _internal.pinned([...rows].reverse(), "me@example.com")
  const liveReset = at(at8(-18).replace(" UTC+8", "+08:00"))
  const oldReset = at(at8(30).replace(" UTC+8", "+08:00"))
  expect(got).toBe(liveReset - 86400_000)
  expect(got).not.toBe(oldReset - 86400_000)
})

// One unreadable row in the middle of the chain: pinned passes over it rather
// than ending the chain at it, so the bound is the same as the whole chain's.
// Swap `if (!Number.isFinite(t)) continue` back to `return Infinity` and this
// fails: the corrupt row becomes the bound, and the read would go back to the
// file's start instead of stopping where the clean chain stops.
test("a row whose time cannot be read is passed over", async () => {
  const now = at("2026-10-22T12:00:00+08:00")
  // hourly for 100h, then nothing until 20h ago, then hourly: two runs a day
  // or more apart, so the row after the second gap pins the chain
  const clean = spread(now - 100 * AN_HOUR, now - 50 * AN_HOUR).concat(spread(now - 20 * AN_HOUR, now))
  const latestFirst = [...clean].sort((a, b) => Date.parse(b.t) - Date.parse(a.t))
  const bound = _internal.pinned(latestFirst, "me@example.com")
  // a real bound, not the "no edge, read from the start" 0: walked oldest to
  // newest, the first day-wide gap is the one before the 50h row, and that is
  // where the chain can first be read from
  expect(bound).not.toBe(0)
  expect(bound).toBe(now - 50 * AN_HOUR - A_DAY)
  // the same chain with one row in its middle carrying no readable t
  const holey = latestFirst.map((r) => (Date.parse(r.t) === now - 60 * AN_HOUR ? { ...r, t: "not-a-time" } : r))
  expect(holey.some((r) => r.t === "not-a-time")).toBe(true)
  // the same bound, not Infinity and not the 0 of a chain with no edge
  expect(_internal.pinned(holey, "me@example.com")).toBe(bound)
})

// pinning answers each row as pinned would answer the rows handed so far, for
// as long as readLedgerTail asks (pinned said 0, and the row is not a
// refusal). Random chains of answered rows, failures, refusals with and
// without a readable reset, unreadable times and day-wide gaps.
test("pinning answers as pinned does, row by row", async () => {
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const now = at("2026-10-22T12:00:00+08:00")
  const at8 = (ms) => `${new Date(ms + 8 * AN_HOUR).toISOString().slice(0, 19).replace("T", " ")} UTC+8`
  let edged = 0
  for (let k = 0; k < 400; k++) {
    let t = now
    const chain = []
    const edge = _internal.pinning()
    let reach = 0
    for (let i = 0; i < 60 && !reach; i++) {
      t -= rand() < 0.08 ? A_DAY + rand() * A_DAY : rand() * 3 * AN_HOUR
      const p = rand()
      const r =
        p < 0.05
          ? row(new Date(t).toISOString(), { status: 429, err: `${TIMEOUT_BEFORE_RESET}${at8(t + rand() * A_DAY)}, alternatively, you can switch.` })
          : p < 0.08
            ? row(new Date(t).toISOString(), { status: 429, err: "too many requests" })
            : p < 0.12
              ? row(new Date(t).toISOString(), { status: 500 })
              : p < 0.14
                ? row("not-a-time")
                : row(new Date(t).toISOString())
      chain.push(r)
      const got = edge(r)
      if (Number(r.status) === 429) {
        expect(got).toBe(0)
        continue
      }
      expect(got).toBe(_internal.pinned(chain, "me@example.com"))
      reach = got
    }
    if (reach) edged++
  }
  // most chains met an edge, so both of pinned's answers were compared
  expect(edged).toBeGreaterThan(200)
})

// xmoon76 (Discord, 2026-11-02): with WorkBuddy on, the plugin host sat at
// 99% CPU and every session through it stalled. readLedgerTail asked pinned
// about its whole chain after every row, and a chain with no edge — an account
// a server spends on the free model all day, no refusal and no day's gap —
// cost the square of its rows: 10.5 s for 16,000 on mote, on the host's one
// thread, at every usage read. The work is counted here, not timed: every
// time is read with Date.parse, which a quadratic read calls millions of
// times for these 6,000 rows and a linear one a few times per line.
test("a busy account's ledger is read in time linear in its rows", async () => {
  const now = at("2026-11-02T12:00:00+08:00")
  const lines = []
  for (let i = 6000; i >= 1; i--) {
    const t = new Date(now - i * 60_000).toISOString()
    lines.push(JSON.stringify(row(t, { in: 1000, out: 100, provider: "workbuddy" })))
    lines.push(JSON.stringify(row(t, { in: 1, provider: "zcode", account: "other" })))
  }
  const root = writeLedger(lines)
  const parse = Date.parse
  let calls = 0
  Date.parse = (s) => (calls++, parse(s))
  try {
    const path = join(root, "usage.jsonl")
    const got = _internal.readLedgerTail(path, statSync(path), now, undefined, "me@example.com", _internal.CN_WINDOWS[0])
    expect(got.rows.length).toBe(6000)
    expect(calls).toBeLessThan(lines.length * 4)
  } finally {
    Date.parse = parse
    rmSync(root, { recursive: true, force: true })
  }
})

// plugins#641 (XiaoFeiyu9): a paid China account, 937 answered calls and no
// 429 on deepseek-v4.1-flash, read as 99% of the 190M soft cap while its
// credits had 2,457 left. The ledger's sum is an estimate: it is shown, set
// aside, and never stops the model; only the vendor's refusal does, and
// magpie's gateway rests the model on it until the reset it names. Both
// builds, as both read the sum the same way.
test("a window the vendor hasn't refused is set aside on WorkBuddy AI, and no card on the China build (plugins#641)", async () => {
  const now = at("2026-11-02T14:00:00+08:00")
  // the reporter's sum, 187,701,367, in a window opened at 11:08:53
  // the reporter's China sum, 187,701,367, makes no card at all now (the
  // China build shows its refusal only, Dazzle_sys on X)
  const cn = _internal.freeWindowOf(
    [cnRow("2026-11-02T11:08:53+08:00", { in: 7_701_367, cache: 179_000_000, out: 1_000_000 }), cnRow("2026-11-02T12:00:00+08:00", { in: 0, cache: 0, out: 0, status: 499 })],
    "me@example.com",
    now,
    _internal.CN_WINDOWS[0],
  )
  expect(cn).toBeNull()
  const ai = _internal.freeWindowOf([row("2026-11-02T11:08:53+08:00", { in: 47_701_367 })], "me@example.com", now)
  expect(ai.amount).toBe(47_701_367)
  expect(ai.display).toBe("47.7M / ~50M")
  expect(ai.aside).toBe(true)
  expect(ai.refused).toBeUndefined()
  // a sum over the cap is still only the sum
  const over = _internal.freeWindowOf([row("2026-11-02T11:00:00+08:00", { in: 120_000_000 })], "me@example.com", now)
  expect(over.used).toBe(100)
  expect(over.aside).toBe(true)
  // the same rows with the vendor's refusal stop the model, on both builds
  const cnDenied = _internal.freeWindowOf(
    [cnRow("2026-11-02T11:08:53+08:00", { in: 200_000_000 }), cnRefusal("2026-11-03 11:08:53")],
    "me@example.com",
    now,
    _internal.CN_WINDOWS[0],
  )
  expect(cnDenied.refused).toBe(true)
  expect(cnDenied.aside).toBeUndefined()
  const aiDenied = _internal.freeWindowOf([row("2026-11-02T11:00:00+08:00", { in: 100_000_000 }), refusal("2026-11-03 11:00:00")], "me@example.com", now)
  expect(aiDenied.refused).toBe(true)
  expect(aiDenied.aside).toBeUndefined()
})

// --- #1077: a big routing day is read a line at a time ---------------------

// A busy day's trace unzipped to 520 MB, and reading it whole took Bun past
// 1 GB on a 2 GB host, where the kernel killed the plugin host (easonlao,
// #1077). The read runs in a child of its own so that its peak is its own: a
// .gz holding 256 MB of other providers' lines and a refusal at the end,
// whose reset must still be read.
test("a routing day far bigger than memory allows is streamed, not held", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-route-big-"))
  try {
    const filler = JSON.stringify({ time: "2026-11-02T12:00:00+08:00", order: [{ id: "x", provider: "other", who: "a@b" }], pad: "y".repeat(2000) }) + "\n"
    const block = Buffer.from(filler.repeat(1024)) // ~2 MB
    const z = createGzip({ level: 1 })
    const parts = []
    z.on("data", (c) => parts.push(c))
    const ended = new Promise((r) => z.on("end", r))
    for (let i = 0; i < 128; i++) z.write(block)
    z.end(routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n")
    await ended
    const trace = join(root, "big.jsonl.gz")
    writeFileSync(trace, Buffer.concat(parts))
    const script = join(root, "read.mjs")
    writeFileSync(
      script,
      `const { _internal } = await import(${JSON.stringify(join(import.meta.dir, "index.mjs"))})
const base = process.memoryUsage().rss
let peak = base
const tick = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 5)
const rows = await _internal.readRoutingRefusals(${JSON.stringify(trace)}, true, _internal.FREE_WINDOW_AI)
clearInterval(tick)
peak = Math.max(peak, process.memoryUsage().rss)
console.log(JSON.stringify({ rows: rows.length, grew: peak - base }))`,
    )
    const child = Bun.spawnSync([process.execPath, script], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" })
    expect(child.stderr.toString()).toBe("")
    const out = JSON.parse(child.stdout.toString().trim().split("\n").pop())
    expect(out.rows).toBe(1)
    // whole, the read held the unzipped text and its split: well over 500 MB
    expect(out.grew).toBeLessThan(160 * 1024 * 1024)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 120_000)

test("a day rolled into numbered files is read in every one of them", async () => {
  const now = at("2026-11-02T12:30:00+08:00")
  const day = localDay(now)
  const root = writeLedger([JSON.stringify(row(new Date(now - 3600_000).toISOString(), { in: 1 }))])
  try {
    mkdirSync(join(root, "routing"))
    const text = routingTrace([routingRefusal("2026-11-02 19:17:02")]) + "\n"
    for (const name of [`${day}.jsonl.gz`, `${day}.1.jsonl.gz`, `${day}.2.jsonl`, `${day}.10.jsonl`, `${day}.x.jsonl`, `${day}.jsonl.gz.tmp`]) {
      writeFileSync(join(root, "routing", name), name.endsWith(".gz") ? gzipSync(Buffer.from(text)) : text)
    }
    expect(_internal.freeWindowRouting(root, now).map((path) => basename(path))).toEqual([
      `${day}.jsonl.gz`,
      `${day}.1.jsonl.gz`,
      `${day}.2.jsonl`,
      `${day}.10.jsonl`,
    ])
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
    expect(rows.filter((r) => Number(r.status) === 429)).toHaveLength(4)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a plain day is read on from where the last read stopped, a half-written line once whole", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-route-tail-"))
  try {
    const trace = join(root, "day.jsonl")
    const line = routingTrace([routingRefusal("2026-11-02 19:17:02")])
    writeFileSync(trace, line + "\n")
    const win = _internal.FREE_WINDOW_AI
    expect(await _internal.readRoutingRefusals(trace, false, win)).toHaveLength(1)
    // a line still being written is left for the next read
    appendFileSync(trace, line.slice(0, 40))
    expect(await _internal.readRoutingRefusals(trace, false, win)).toHaveLength(1)
    const held = [...routingParsed.values()].find((h) => h.path === trace)
    expect(held.offset).toBe(Buffer.byteLength(line) + 1)
    appendFileSync(trace, line.slice(40) + "\n")
    expect(await _internal.readRoutingRefusals(trace, false, win)).toHaveLength(2)
    // written anew, smaller: read whole again, not on from the old offset
    writeFileSync(trace, line + "\n")
    expect(await _internal.readRoutingRefusals(trace, false, win)).toHaveLength(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a .gz of several members, a line too long to hold and a cut-short .gz", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-route-gz-"))
  try {
    const line = routingTrace([routingRefusal("2026-11-02 19:17:02")])
    const win = _internal.FREE_WINDOW_AI
    const members = join(root, "members.jsonl.gz")
    writeFileSync(members, Buffer.concat([gzipSync(Buffer.from(line + "\n")), gzipSync(Buffer.from(line + "\n"))]))
    expect(await _internal.readRoutingRefusals(members, true, win)).toHaveLength(2)

    const long = join(root, "long.jsonl")
    writeFileSync(long, `${line}\n{"status":429,"pad":"${"z".repeat(_internal.ROUTING_LINE_MAX)}"}\n${line}\n`)
    expect(await _internal.readRoutingRefusals(long, false, win)).toHaveLength(2)

    const cut = join(root, "cut.jsonl.gz")
    const whole = gzipSync(Buffer.from(`${line}\n`.repeat(3) + randomBytes(50_000).toString("hex")))
    writeFileSync(cut, whole.subarray(0, whole.length - 200))
    expect(await _internal.readRoutingRefusals(cut, true, win)).toHaveLength(3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// plugins#1806 (zane668): the China build's switch CN_ESTIMATE. Off, the
// windows are 0.2.49's, the very table; on, the window is counted from the
// ledger again (in + cache_read + out) and routed on, so the account's
// "cap at N%" stops the model before WorkBuddy refuses it.
test("the China switch off leaves 0.2.49's windows", () => {
  expect(_internal.cnWindows(false)).toBe(_internal.CN_WINDOWS)
  expect(_internal.CN_WINDOWS[0].refusedOnly).toBe(true)
  expect(_internal.CN_WINDOWS[0].cap).toBe(_internal.CN_FLASH_CAP)
  expect(_internal.CN_FLASH_CAP).toBe(2e8)
})

test("the China switch on counts the ledger against 2e8 and routes on it (plugins#1806)", () => {
  const [win] = _internal.cnWindows(true)
  expect(win).toMatchObject({ provider: "workbuddy", cap: 2e8, routed: true, refusedOnly: false, name: "deepseek-v4.1-flash tokens (est.)", short: "~200M" })
  const now = at("2026-11-02T12:00:00+08:00")
  const rows = [
    // the window before: ended 2026-11-02T01:00, so it is not counted
    cnRow("2026-11-01T01:00:00+08:00", { in: 150_000_000 }),
    // the first request after it opens this one, and its end is that + 24h
    cnRow("2026-11-02T02:32:00+08:00", { in: 1_000_000, cache: 120_000_000, out: 1_000_000 }),
    cnRow("2026-11-02T09:10:00+08:00", { in: 2_000_000, cache: 55_000_000, out: 1_000_000, model: "deepseek-v4.1-flash-sg" }),
    // another account's, and the AI build's, are not this window's
    cnRow("2026-11-02T03:00:00+08:00", { in: 50_000_000, account: "other@example.com" }),
    row("2026-11-02T03:00:00+08:00", { in: 50_000_000 }),
  ]
  const w = _internal.routedWindowOf(rows, "me@example.com", now, win)
  expect(w).toEqual({
    name: "deepseek-v4.1-flash tokens (est.)",
    used: 90,
    amount: 180_000_000,
    limit: 2e8,
    unit: "",
    display: "180.0M / ~200M",
    resetsAt: iso("2026-11-03T02:32:00+08:00"),
    span: 86400,
    models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"],
  })
  // routed: not set aside, so magpie counts it as the account's allowance
  // for those models and the account's cap applies
  expect(w.aside).toBeUndefined()
  // the same rows with the switch off make no card, as in 0.2.49
  expect(_internal.freeWindowOf(rows, "me@example.com", now, _internal.cnWindows(false)[0])).toBeNull()
})

test("with the China switch on a refusal's reset still wins over the count", () => {
  const [win] = _internal.cnWindows(true)
  const now = at("2026-11-02T12:00:00+08:00")
  const spent = cnRow("2026-11-02T02:32:00+08:00", { in: 80_000_000 })
  // refused at 80M (spent elsewhere too): full until the reset it names,
  // not the start + 24h
  const w = _internal.routedWindowOf([spent, cnRefusal("2026-11-02 19:17:02")], "me@example.com", now, win)
  expect(w).toMatchObject({ name: "deepseek-v4.1-flash tokens", used: 100, refused: true, resetsAt: iso("2026-11-02T19:17:02+08:00") })
  expect(w.amount).toBeUndefined()
  // a refusal in force with no answered row in the window is still the card
  const alone = _internal.routedWindowOf([{ ...cnRefusal("2026-11-02 19:17:02"), t: "2026-11-02T11:00:00+08:00" }], "me@example.com", now, win)
  expect(alone).toMatchObject({ used: 100, refused: true, resetsAt: iso("2026-11-02T19:17:02+08:00") })
})

test("with the China switch on a ledger read with nothing in the window is 0, and one not read is unknown", async () => {
  const [win] = _internal.cnWindows(true)
  const now = at("2026-11-02T12:00:00+08:00")
  // read, and the last window lapsed: nothing spent, no end until the next
  // request opens one
  const idle = _internal.routedWindowOf([cnRow("2026-10-30T02:32:00+08:00", { in: 90_000_000 })], "me@example.com", now, win)
  expect(idle).toEqual({ name: "deepseek-v4.1-flash tokens (est.)", used: 0, amount: 0, limit: 2e8, unit: "", display: "0 / ~200M", span: 86400, models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"] })
  // a ledger that can't be read (here usage.jsonl is a folder): no share at
  // all, set aside, never "0 used" for routing to spend on
  const root = mkdtempSync(join(tmpdir(), "wb-window-"))
  try {
    mkdirSync(join(root, "usage.jsonl", "x"), { recursive: true })
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"), win)
    expect(rows).toBeNull()
    const w = _internal.routedWindowOf(rows, "me@example.com", now, win)
    expect(w).toEqual({ name: "deepseek-v4.1-flash tokens (est.)", display: "?", models: ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"], aside: true })
    expect(w.used).toBeUndefined()
    expect(w.amount).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// plugins#2114 (DokiDoki1103): a server with many WorkBuddy accounts and a
// 990 MB ledger. Each account's usage read went back through the ledger on
// its own, and any call appended to the ledger dropped what was read, so
// every poll read the file again once per account and held every decoded
// line: magpie-bun passed 2.5 GB and the machine froze. The ledger is now
// read once for every account and window, and read on from where it stopped.

// a random ledger: four accounts on the two builds, the window's model and
// its alias and another model, refusals with a readable reset and without,
// failures, other providers' lines, a client's reported rows and quiet
// spells of a day or two. A refusal names the reset the vendor would: the
// end of the window it refused in, a day after that window's first answer.
function randomLedger(seed, count, from) {
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const at8 = (ms) => `${new Date(ms + 8 * AN_HOUR).toISOString().slice(0, 19).replace("T", " ")}`
  const accounts = [
    ["workbuddy-ai", "a@example.com"],
    ["workbuddy-ai", "13800000001"],
    ["workbuddy", "13800000001"],
    ["workbuddy", "李雷"],
  ]
  const lines = []
  const opened = new Map() // the vendor's window open for each account
  let t = from
  for (let i = 0; i < count; i++) {
    const p = rand()
    t += p < 0.01 ? A_DAY + rand() * A_DAY : rand() < 0.5 ? rand() * 20 * 60_000 : rand() * 3 * AN_HOUR
    const ts = new Date(t).toISOString()
    const q = rand()
    if (q < 0.05) {
      lines.push(JSON.stringify(row(ts, { provider: "zcode", account: pick(accounts)[1], in: 5 })))
      continue
    }
    if (q < 0.07) {
      lines.push(JSON.stringify({ ...row(new Date(t - rand() * 5 * A_DAY).toISOString(), { in: 7 }), providerAccount: undefined, source: "reported" }))
      continue
    }
    const [provider, account] = pick(accounts)
    const model = pick(["deepseek-v4.1-flash", "deepseek-v4.1-flash", "deepseek-v4.1-flash-sg", "glm-5"])
    const counts = model !== "glm-5"
    const key = provider + account
    if (counts && !(opened.get(key) + A_DAY > t)) opened.delete(key)
    const s = rand()
    const r =
      s < 0.04 && counts && opened.has(key)
        ? row(ts, { provider, account, model, status: 429, err: `${TIMEOUT_BEFORE_RESET}${at8(opened.get(key) + A_DAY)} UTC+8, alternatively, you can switch.` })
        : s < 0.05
          ? row(ts, { provider, account, model, status: 429, err: "too many requests" })
          : s < 0.08
            ? row(ts, { provider, account, model, status: 500 })
            : row(ts, { provider, account, model, in: Math.floor(rand() * 2e6), cache: Math.floor(rand() * 1e6), out: Math.floor(rand() * 1e5), pad: rand() < 0.1 ? FAT : "" })
    if (counts && r.status === 200 && !opened.has(key)) opened.set(key, t)
    lines.push(JSON.stringify(r))
  }
  return { lines, accounts, end: t }
}

const windowsOf = (provider) => (provider === "workbuddy-ai" ? [_internal.FREE_WINDOW_AI] : [_internal.CN_WINDOWS[0], cnCounted()])

// The shared read, made in steps as a server's ledger grows, answers every
// account's window as the whole ledger does, at every step.
test("the ledger read for every account at once, and read on, answers as the whole ledger", async () => {
  let compared = 0
  let open = 0
  // rows under an edge are let go of every few dozen rows, not thousands
  const least = _internal.LEDGER_PRUNE.least
  let held = 0
  let relevant = 0
  for (const seed of [3, 8, 29, 46, 101, 976]) {
    const { lines, accounts } = randomLedger(seed, 3000, at("2026-10-01T00:00:00+08:00"))
    const parsed = lines.map((l) => JSON.parse(l))
    const root = mkdtempSync(join(tmpdir(), "wb-window-"))
    const path = join(root, "usage.jsonl")
    _internal.LEDGER_PRUNE.least = 40
    try {
      let written = 0
      const reads = _internal.ledgerReads.count
      for (const upto of [400, 410, 1100, 1700, 1701, 2600, 3000]) {
        // a step's last line is caught half-written now and then
        const torn = upto < lines.length && seed % 2 === 1
        const body = lines.slice(written, upto).join("\n") + "\n"
        appendFileSync(path, body + (torn ? lines[upto].slice(0, 40) : ""))
        written = upto
        const whole = parsed.slice(0, upto)
        const last = Date.parse(whole.filter((r) => !r.source).at(-1).t)
        for (const now of [last + 60_000, last + 20 * AN_HOUR]) {
          for (const [provider, account] of accounts) {
            for (const win of windowsOf(provider)) {
              const rows = await _internal.freeWindowRows(account, now, root, {}, join(root, "nohome"), win)
              const want = _internal.freeWindowOf(whole, account, now, win)
              expect(_internal.freeWindowOf(rows, account, now, win)).toEqual(want)
              expect(_internal.routedWindowOf(rows, account, now, win)).toEqual(_internal.routedWindowOf(whole, account, now, win))
              compared++
              if (want) open++
            }
          }
        }
        if (torn) {
          // the rest of the half-written line, and the step goes on whole
          const { size } = statSync(path)
          writeFileSync(path, lines[upto].slice(40) + "\n", { flag: "a" })
          expect(statSync(path).size).toBe(size + Buffer.byteLength(lines[upto].slice(40)) + 1)
          written = upto + 1
        }
      }
      // one read from the end; every step after it read on
      expect(_internal.ledgerReads.count).toBe(reads + 1)
      for (const own of _internal.ledgerHeld.get(path).rows.values()) held += own.length
      relevant += lines.filter((l) => /"provider":"workbuddy(-ai)?"/.test(l) && /"providerAccount"/.test(l) && !l.includes("glm-5")).length
    } finally {
      _internal.LEDGER_PRUNE.least = least
      rmSync(root, { recursive: true, force: true })
    }
  }
  expect(compared).toBeGreaterThan(400)
  // rows were let go of on the way, and the answers stayed the whole ledger's
  expect(held).toBeLessThan(relevant * 0.8)
  // most of what was compared was a window, not two nulls
  expect(open).toBeGreaterThan(compared / 4)
}, 30_000)

test("the usage polls of many accounts read the ledger once", async () => {
  const now = at("2026-11-02T12:00:00+08:00")
  const lines = []
  for (let i = 3000; i >= 1; i--) {
    const t = new Date(now - i * 60_000).toISOString()
    lines.push(JSON.stringify(row(t, { in: 1000, account: `u${i % 12}@example.com`, pad: FAT })))
  }
  const root = writeLedger(lines)
  const path = join(root, "usage.jsonl")
  try {
    const before = { ..._internal.ledgerReads }
    const polls = []
    for (let k = 0; k < 12; k++) polls.push(_internal.freeWindowRows(`u${k}@example.com`, now, root, {}, join(root, "nohome")))
    const got = await Promise.all(polls)
    expect(_internal.ledgerReads.count).toBe(before.count + 1)
    for (const rows of got) expect(rows.length).toBe(250)
    // what is held is the few fields counted, not the call's whole record
    const held = _internal.ledgerHeld.get(path)
    for (const own of held.rows.values()) for (const r of own) expect(Object.keys(r).sort()).toEqual(["in", "model", "provider", "providerAccount", "status", "t"])
    // a call appended is read on from where the read stopped: its bytes, no more
    const added = JSON.stringify(row(new Date(now + 1000).toISOString(), { in: 5, account: "u3@example.com" }))
    appendFileSync(path, added + "\n")
    let chunks = 0
    const rows = await _internal.freeWindowRows("u3@example.com", now + 2000, root, {}, join(root, "nohome"))
    expect(rows.length).toBe(251)
    expect(rows.at(-1).in).toBe(5)
    expect(_internal.ledgerReads.count).toBe(before.count + 1)
    expect(_internal.ledgerReads.appended).toBe(before.appended + 1)
    expect(held.offset).toBe(statSync(path).size)
    // nothing new: nothing read
    await _internal.freeWindowRows("u4@example.com", now + 3000, root, {}, join(root, "nohome"))
    expect(_internal.ledgerReads.appended).toBe(before.appended + 1)
    expect(chunks).toBe(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a ledger replaced, cut or written over is read again from its end", async () => {
  const now = at("2026-11-02T12:00:00+08:00")
  const a = JSON.stringify(row("2026-11-02T02:00:00+08:00", { in: 1 }))
  const b = JSON.stringify(row("2026-11-02T03:00:00+08:00", { in: 2 }))
  const c = JSON.stringify(row("2026-11-02T04:00:00+08:00", { in: 40 }))
  const root = writeLedger([a, b])
  const path = join(root, "usage.jsonl")
  const sum = (rows) => rows.reduce((s, r) => s + r.in, 0)
  const read = () => _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"))
  try {
    const first = _internal.ledgerReads.count
    expect(sum(await read())).toBe(3)
    // cut to one line (a rotation that kept the last call)
    writeFileSync(path, c + "\n")
    expect(sum(await read())).toBe(40)
    expect(_internal.ledgerReads.count).toBe(first + 2)
    // replaced by another file, larger, through a rename
    writeFileSync(join(root, "next.jsonl"), [a, c, b].join("\n") + "\n")
    const { renameSync } = await import("node:fs")
    renameSync(join(root, "next.jsonl"), path)
    expect(sum(await read())).toBe(43)
    expect(_internal.ledgerReads.count).toBe(first + 3)
    // written over in place, larger, with other bytes where the read stopped
    writeFileSync(path, [c, c, c, a].join("\n") + "\n")
    expect(sum(await read())).toBe(121)
    expect(_internal.ledgerReads.count).toBe(first + 4)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A server's ledger read on for weeks: the rows under an account's last
// edge are let go of, so what is held stays days of rows, not the file.
test("rows under an account's edge are let go of as the ledger grows", async () => {
  const start = at("2026-10-01T00:00:00+08:00")
  const at8 = (ms) => `${new Date(ms + 8 * AN_HOUR).toISOString().slice(0, 19).replace("T", " ")}`
  const day = (d) => {
    // a day of a call a minute, refused at 20:00 until the next morning
    const out = []
    for (let m = 0; m < 20 * 60; m++) out.push(JSON.stringify(row(new Date(start + d * A_DAY + m * 60_000).toISOString(), { in: 10 })))
    const t = start + d * A_DAY + 20 * AN_HOUR
    out.push(JSON.stringify(row(new Date(t).toISOString(), { status: 429, err: `${TIMEOUT_BEFORE_RESET}${at8(start + (d + 1) * A_DAY)} UTC+8, alternatively, you can switch.` })))
    return out
  }
  const root = mkdtempSync(join(tmpdir(), "wb-window-"))
  const path = join(root, "usage.jsonl")
  try {
    writeFileSync(path, day(0).join("\n") + "\n")
    let rows
    for (let d = 1; d < 30; d++) {
      appendFileSync(path, day(d).join("\n") + "\n")
      rows = await _internal.freeWindowRows("me@example.com", start + d * A_DAY + 21 * AN_HOUR, root, {}, join(root, "nohome"))
    }
    const held = _internal.ledgerHeld.get(path).rows.get("workbuddy-ai|deepseek-v4.1-flash\nme@example.com")
    // 30 days are 36,000 rows; what is held is a few days of them at most
    expect(held.length).toBeLessThan(6 * 1201)
    const w = _internal.freeWindowOf(rows, "me@example.com", start + 29 * A_DAY + 21 * AN_HOUR)
    expect(w.refused).toBe(true)
    expect(w.resetsAt).toBe(new Date(start + 30 * A_DAY).toISOString())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

// WorkBuddy AI's second measured free window: kimi-k3.2-flash's. On
// 2026-12-24 eleven Free-plan accounts were refused at 24,915,440 to
// 25,622,150 tokens, counted the same way as deepseek's; every refusal
// named a reset exactly 5h after the account's first request in the window.
const kimiRow = (t, opts = {}) => row(t, { ...opts, model: "kimi-k3.2-flash" })

test("kimi-k3.2-flash's window is 5 hours and counts in + cache_read + out", () => {
  const rows = [
    kimiRow("2026-12-24T11:30:58+08:00"),
    kimiRow("2026-12-24T11:37:08+08:00", { in: 1_000_000, cache: 23_000_000, out: 100_000 }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-12-24T14:00:00+08:00"), _internal.KIMI_WINDOW_AI)
  expect(w.amount).toBe(24_100_000)
  expect(w.used).toBeCloseTo(96.4, 6)
  expect(w.span).toBe(18000)
  expect(w.limit).toBe(25e6)
  expect(w.name).toBe("kimi-k3.2-flash tokens (est.)")
  expect(w.display).toBe("24.1M / ~25M")
  expect(w.models).toEqual(["kimi-k3.2-flash"])
  // the 11:30:58 probe opened the window: the reset is 5h from it
  expect(w.resetsAt).toBe(iso("2026-12-24T16:30:58+08:00"))
  // deepseek's window is not kimi's
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-12-24T14:00:00+08:00"))).toBeNull()
})

test("a kimi window lapses 5h after its first request and the next opens at the next request", () => {
  const rows = [
    kimiRow("2026-12-24T11:30:58+08:00"),
    kimiRow("2026-12-24T11:37:08+08:00", { in: 1_000_000, cache: 23_000_000 }),
  ]
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-12-24T16:29:59+08:00"), _internal.KIMI_WINDOW_AI)).not.toBeNull()
  // at the reset the window is over; nothing is reported until a request opens the next
  expect(_internal.freeWindowOf(rows, "me@example.com", at("2026-12-24T16:31:00+08:00"), _internal.KIMI_WINDOW_AI)).toBeNull()
  const next = [...rows, kimiRow("2026-12-24T16:47:23+08:00", { in: 3632, cache: 3072, out: 928 })]
  const w = _internal.freeWindowOf(next, "me@example.com", at("2026-12-24T17:00:00+08:00"), _internal.KIMI_WINDOW_AI)
  expect(w.amount).toBe(7632)
  expect(w.resetsAt).toBe(iso("2026-12-24T21:47:23+08:00"))
})

test("a kimi refusal fills its window to the reset it names", () => {
  const rows = [
    kimiRow("2026-12-24T11:30:58+08:00"),
    kimiRow("2026-12-24T11:37:08+08:00", { in: 1_000_000, cache: 23_000_000 }),
    kimiRow("2026-12-24T14:03:33+08:00", {
      status: 429,
      err: `${TIMEOUT_BEFORE_RESET}2026-12-24 16:30:58 UTC+8, alternatively, you can switch to the other models to continue using it.`,
    }),
  ]
  const w = _internal.freeWindowOf(rows, "me@example.com", at("2026-12-24T15:00:00+08:00"), _internal.KIMI_WINDOW_AI)
  expect(w.refused).toBe(true)
  expect(w.used).toBe(100)
  expect(w.display).toBe("")
  expect(w.resetsAt).toBe(iso("2026-12-24T16:30:58+08:00"))
  expect(w.span).toBe(18000)
})

test("the shared ledger read keeps kimi-k3.2-flash rows for its window", async () => {
  const now = at("2026-12-24T17:00:00+08:00")
  const root = writeLedger([JSON.stringify(kimiRow("2026-12-24T16:47:23+08:00", { in: 3632, cache: 3072, out: 928 }))])
  try {
    const rows = await _internal.freeWindowRows("me@example.com", now, root, {}, join(root, "nohome"), _internal.KIMI_WINDOW_AI)
    expect(rows.length).toBe(1)
    expect(_internal.freeWindowOf(rows, "me@example.com", now, _internal.KIMI_WINDOW_AI).amount).toBe(7632)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// plugins#3096: the WorkBuddy AI switch AI_ESTIMATE. Off, the two free-model
// windows are set aside (aside: true), shown only — the China build's
// behaviour before #1806. On, each is routed on the same sum, so routing sees
// the model's own window and when it resets.
test("the WorkBuddy AI switch off leaves both windows set aside", () => {
  expect(_internal.aiWindows(false)).toBe(_internal.AI_WINDOWS)
  for (const w of _internal.AI_WINDOWS) {
    expect(w.routed).toBeUndefined()
    expect(w.name.endsWith("tokens (est.)")).toBe(true)
  }
})

test("the WorkBuddy AI switch on routes both windows on the measured caps (plugins#3096)", () => {
  const [deepseek, kimi] = _internal.aiWindows(true)
  expect(deepseek).toMatchObject({ provider: "workbuddy-ai", model: "deepseek-v4.1-flash", cap: 5e7, routed: true })
  expect(kimi).toMatchObject({ model: "kimi-k3.2-flash", cap: 25e6, routed: true, span: 5 * 3600 * 1000 })

  const now = at("2026-11-02T12:00:00+08:00")
  // one window opened at 09:00 with 12M of deepseek tokens, and a kimi row
  // that is not this window's model
  const rows = [
    row("2026-11-02T09:00:00+08:00", { in: 2_000_000, cache: 9_000_000, out: 1_000_000 }),
    row("2026-11-02T10:00:00+08:00", { in: 40_000_000, model: "kimi-k3.2-flash" }),
  ]
  const w = _internal.routedWindowOf(rows, "me@example.com", now, deepseek)
  // routed: not set aside, so magpie counts it as the account's allowance
  expect(w.aside).toBeUndefined()
  expect(w.amount).toBe(12_000_000)
  expect(w.display).toBe("12.0M / ~50M")
  expect(w.models).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"])

  // still off with the switch: the very rows give an aside card
  const aside = _internal.freeWindowOf(rows, "me@example.com", now, _internal.aiWindows(false)[0])
  expect(aside.aside).toBe(true)
})
