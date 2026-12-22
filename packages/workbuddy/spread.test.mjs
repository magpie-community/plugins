// "Spread daily check-ins" (SPREAD_CHECKINS, yetone/magpie#2970, #6612): each
// account at its own instant of the Beijing day, at most two a minute, a
// security refusal waiting hours. Everything stays on a local fake.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => homedir().startsWith(t))) throw new Error("run with HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  _internal.spreadSlots.clear()
  _internal.spreadRounds.clear()
  _internal.renewing.clear()
  _internal.refusedRefresh.clear()
  _internal.renewed.clear()
})

const later = () => Date.now() + 3600_000
const ok = (data = {}) => new Response(JSON.stringify({ code: 0, msg: "ok", data }))
const spreadOn = { option: (provider, key) => key === "spread_checkins" }
const authOf = (uid) => ({ type: "oauth", access: "at", refresh: "r", expires: later(), uid, domain: "" })
const site = () => _internal.SITES["workbuddy-ai"]
const beijing = (hhmm, day = "2026-12-22") => Date.parse(`${day}T${hhmm}:00+08:00`)
const noSleep = { sleep: async () => {} }

function serve(routes) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    calls.push(u.pathname)
    const r = routes[u.pathname]
    return r ? r(init) : new Response("", { status: 404 })
  }
  return calls
}

test("both sites declare the switch, off by default, in magpie's languages within its caps", async () => {
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    const o = (await plugin({ client: {} })).auth.options.find((x) => x.key === "spread_checkins")
    expect(o).toBeTruthy()
    expect(o.default).toBeUndefined()
    for (const l of ["zh", "zh-TW", "ja", "de"]) {
      expect(o.labels[l].length).toBeLessThanOrEqual(60)
      expect(o.descriptions[l].length).toBeLessThanOrEqual(300)
    }
    expect(o.label.length).toBeLessThanOrEqual(60)
    expect(o.description.length).toBeLessThanOrEqual(300)
  }
})

test("each account's instant is its own, the same all day, inside 08:00–23:00 Beijing time", async () => {
  const now = beijing("06:00")
  const ats = []
  for (let i = 0; i < 40; i++) {
    const r = await _internal.spreadGate(site(), authOf(`u${i}`), { now, ...noSleep })
    expect(r.outcome).toBe("failed")
    const at = Date.parse(r.until)
    expect(at).toBeGreaterThanOrEqual(beijing("08:00"))
    expect(at).toBeLessThanOrEqual(beijing("23:00"))
    ats.push(at)
  }
  // the same account asked again, by this run or after a restart, keeps it
  const again = await _internal.spreadGate(site(), authOf("u0"), { now: now + 60_000, ...noSleep })
  expect(Date.parse(again.until)).toBe(ats[0])
  _internal.spreadSlots.clear()
  const restarted = await _internal.spreadGate(site(), authOf("u0"), { now, ...noSleep })
  expect(Date.parse(restarted.until)).toBe(ats[0])
  // 40 accounts land in many different hours, none in the same minute twice
  // over (a draw from the id and the day)
  expect(new Set(ats.map((t) => new Date(t).getUTCHours())).size).toBeGreaterThan(8)
  expect(new Set(ats.map((t) => Math.floor(t / 60_000))).size).toBeGreaterThan(35)
  // and a new Beijing day draws a new one
  const tomorrow = await _internal.spreadGate(site(), authOf("u0"), { now: beijing("06:00", "2026-12-23"), ...noSleep })
  expect(Date.parse(tomorrow.until)).not.toBe(ats[0] + 24 * 3600_000)
})

test("before its instant the hook sends nothing and asks magpie back at it", async () => {
  const calls = serve({})
  const now = Date.now()
  _internal.spreadSlots.set(`workbuddy-ai|later`, { day: _internal.beijingDay(now), at: now + 3600_000, tries: 0, done: false })
  const r = await (await WorkBuddyAIAuthPlugin({ client: {}, magpie: spreadOn })).auth.checkin(async () => authOf("later"))
  expect(r.outcome).toBe("failed")
  expect(r.message).toMatch(/spread check-ins: at \d\d:\d\d Beijing time; nothing sent now/)
  expect(Date.parse(r.until)).toBe(Math.round(now + 3600_000))
  expect(calls).toEqual([])
})

test("its instant come, the hook checks in, and the day is done", async () => {
  const calls = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => ok(),
  })
  const now = Date.now()
  _internal.spreadSlots.set(`workbuddy-ai|due`, { day: _internal.beijingDay(now), at: now - 1000, tries: 0, done: false })
  const hooks = await WorkBuddyAIAuthPlugin({ client: {}, magpie: spreadOn })
  expect((await hooks.auth.checkin(async () => authOf("due"))).outcome).toBe("claimed")
  expect(calls).toEqual(["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])
  // asked again the same day: done, nothing sent
  expect((await hooks.auth.checkin(async () => authOf("due"))).outcome).toBe("done")
  expect(calls).toHaveLength(2)
})

test("with the switch off the hook checks in at once, as before", async () => {
  const calls = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => ok(),
  })
  const r = await (await WorkBuddyAIAuthPlugin({ client: {}, magpie: { option: () => false } })).auth.checkin(async () => authOf("off"))
  expect(r).toEqual({ outcome: "claimed" })
  expect(calls).toHaveLength(2)
})

test("an account first asked after its instant passed is drawn again within the next hours", async () => {
  const now = beijing("22:30")
  const r = await _internal.spreadGate(site(), authOf("late-one"), { now, ...noSleep })
  // its own draw may still be ahead: then it is that; else a late draw
  const at = Date.parse(r?.until ?? new Date(now).toISOString())
  expect(at).toBeGreaterThanOrEqual(now)
  expect(at).toBeLessThan(beijing("00:00", "2026-12-23"))
})

test("at most two a minute go through, the second some seconds after the first", async () => {
  const now = beijing("12:00")
  for (const u of ["a", "b", "c"]) _internal.spreadSlots.set(`workbuddy-ai|${u}`, { day: "2026-12-22", at: now - 1000, tries: 0, done: false })
  const slept = []
  const sleep = async (ms) => slept.push(ms)
  expect(await _internal.spreadGate(site(), authOf("a"), { now, sleep })).toBeNull()
  expect(await _internal.spreadGate(site(), authOf("b"), { now, sleep })).toBeNull()
  const third = await _internal.spreadGate(site(), authOf("c"), { now, sleep })
  expect(third.outcome).toBe("failed")
  expect(Date.parse(third.until) - now).toBeGreaterThanOrEqual(60_000)
  expect(Date.parse(third.until) - now).toBeLessThanOrEqual(180_000)
  expect(slept).toHaveLength(1)
  expect(slept[0]).toBeGreaterThanOrEqual(6000)
  expect(slept[0]).toBeLessThanOrEqual(12000)
})

test("a security refusal waits two to four hours, and the third waits for tomorrow", () => {
  const now = beijing("09:00")
  _internal.spreadSlots.set(`workbuddy-ai|r`, { day: "2026-12-22", at: now - 1000, tries: 0, done: false })
  const refused = { outcome: "failed", message: "This check-in was blocked for security reasons. Please try again later." }
  const first = _internal.spreadAfter(site(), authOf("r"), refused, { now })
  const wait = Date.parse(first.until) - now
  expect(wait).toBeGreaterThanOrEqual(2 * 3600_000)
  expect(wait).toBeLessThanOrEqual(4 * 3600_000)
  expect(first.message).toMatch(/again at \d\d:\d\d Beijing time/)
  _internal.spreadAfter(site(), authOf("r"), refused, { now: now + 4 * 3600_000 })
  const third = _internal.spreadAfter(site(), authOf("r"), refused, { now: now + 8 * 3600_000 })
  expect(third.message).toMatch(/tomorrow/)
  expect(Date.parse(third.until)).toBe(beijing("00:30", "2026-12-23"))
  // and the gate keeps it so for the rest of the day
  return _internal.spreadGate(site(), authOf("r"), { now: now + 9 * 3600_000, ...noSleep }).then((g) => {
    expect(g.outcome).toBe("failed")
    expect(g.message).toMatch(/tomorrow/)
  })
})

test("a claim begun before Beijing midnight is kept on that day, and the next day draws its own", async () => {
  const asked = beijing("23:59") + 55_000
  _internal.spreadSlots.set(`workbuddy-ai|m`, { day: "2026-12-22", at: asked - 1000, tries: 0, done: false })
  _internal.spreadAfter(site(), authOf("m"), { outcome: "claimed" }, { now: asked + 10_000, asked })
  expect(_internal.spreadSlots.get("workbuddy-ai|m")).toMatchObject({ day: "2026-12-22", done: true })
  const next = await _internal.spreadGate(site(), authOf("m"), { now: beijing("06:00", "2026-12-23"), ...noSleep })
  expect(next.outcome).toBe("failed")
  expect(next.message).toMatch(/at \d\d:\d\d Beijing time/)
})

test("an instant long gone unasked is drawn again, so a backlog doesn't all go at once", async () => {
  const now = beijing("15:00")
  const ats = []
  for (const u of ["s1", "s2", "s3", "s4", "s5"]) {
    _internal.spreadSlots.set(`workbuddy-ai|${u}`, { day: "2026-12-22", at: beijing("11:00"), tries: 0, done: false })
    const r = await _internal.spreadGate(site(), authOf(u), { now, ...noSleep })
    expect(r.outcome).toBe("failed")
    ats.push(Date.parse(r.until))
  }
  for (const at of ats) {
    expect(at).toBeGreaterThan(now)
    expect(at).toBeLessThanOrEqual(now + 2 * 60_000 + 4 * 3600_000)
  }
  expect(new Set(ats.map((t) => Math.floor(t / 60_000))).size).toBe(5)
})

test("other failures keep magpie's own retry and count no try", async () => {
  const now = beijing("10:00")
  _internal.spreadSlots.set(`workbuddy-ai|o`, { day: "2026-12-22", at: now - 1000, tries: 0, done: false })
  for (let i = 0; i < 5; i++) {
    const r = _internal.spreadAfter(site(), authOf("o"), { outcome: "failed", message: "billing: 502" }, { now: now + i * 60_000 })
    expect(r).toEqual({ outcome: "failed", message: "billing: 502" })
  }
  expect(_internal.spreadSlots.get("workbuddy-ai|o").tries).toBe(0)
  expect(await _internal.spreadGate(site(), authOf("o"), { now: now + 6 * 60_000, ...noSleep })).toBeNull()
})
