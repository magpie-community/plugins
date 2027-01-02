import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buddyClient, cycle } from "./travel.mjs"
import { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } from "./index.mjs"

test("only domestic accounts have the opt-in travel switch", async () => {
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    const { auth } = await plugin({})
    const options = auth.options.filter(o => /^(buddy_|growth_)/.test(o.key))
    const keys = ["buddy_daily", "buddy_boxes"]
    expect(options.map(o => [o.key, o.default])).toEqual(plugin === WorkBuddyAuthPlugin ? keys.map(k => [k, false]) : [])
  }
})

const PREFIX = "/activity/growth/buddy/travel/"
const CONFIG = { locations: [{ id: 11, expire_at: "" }], server_now: 100 }

function travelStatus(state, extra = {}) {
  return {
    state,
    buddy_id: 1,
    record_id: 2,
    location: { id: 11 },
    arrive_at: 200,
    server_now: 100,
    daily_limit_reached: false,
    ...extra,
  }
}

// Mock the unwrapped `call(path, method = "GET", body)` contract. Status reads
// pop `statuses` in order and repeat the last entry once the queue runs out.
function mockCall({ statuses, claimError, config = CONFIG } = {}) {
  const calls = []
  let index = 0
  const queue = [...statuses]
  const call = async (path, method = "GET", body) => {
    calls.push([path, method, body])
    if (path === PREFIX + "status" && method === "GET") {
      const current = queue[Math.min(index, queue.length - 1)]
      if (index < queue.length - 1) index++
      return structuredClone(current)
    }
    if (path === PREFIX + "claim" && method === "POST") {
      if (claimError) throw claimError
      return {}
    }
    if (path === PREFIX + "config" && method === "GET") return structuredClone(config)
    if (path === PREFIX + "depart" && method === "POST") return {}
    throw new Error(`unexpected request: ${method} ${path}`)
  }
  return { call, calls }
}

const posts = (calls, name) => calls.filter(([p, m]) => p === PREFIX + name && m === "POST")
const gets = (calls, name) => calls.filter(([p, m]) => p === PREFIX + name && m === "GET")

test("traveling only queries and never posts", async () => {
  const { call, calls } = mockCall({ statuses: [travelStatus("traveling")] })
  await cycle(call)
  expect(gets(calls, "status").length).toBeGreaterThan(0)
  for (const [, m] of calls) expect(m).toBe("GET")
})

test("arrived claims, re-checks status for idle, then departs to the first valid location", async () => {
  const { call, calls } = mockCall({ statuses: [travelStatus("arrived"), travelStatus("idle")] })
  await cycle(call)

  expect(calls[0]).toEqual([PREFIX + "status", "GET", undefined])
  expect(posts(calls, "claim")).toEqual([[PREFIX + "claim", "POST", {}]])
  expect(posts(calls, "depart")).toEqual([[PREFIX + "depart", "POST", { location_id: 11 }]])

  const claimAt = calls.findIndex(([p, m]) => p === PREFIX + "claim" && m === "POST")
  const departAt = calls.findIndex(([p, m]) => p === PREFIX + "depart" && m === "POST")
  expect(claimAt).toBeGreaterThan(0)
  expect(departAt).toBeGreaterThan(claimAt)

  // Between claim and depart it must GET status confirming idle and GET config.
  const middle = calls.slice(claimAt + 1, departAt)
  const idleConfirmAt = middle.findIndex(([p, m]) => p === PREFIX + "status" && m === "GET")
  const configAt = middle.findIndex(([p, m]) => p === PREFIX + "config" && m === "GET")
  expect(idleConfirmAt).toBeGreaterThanOrEqual(0)
  expect(configAt).toBeGreaterThan(idleConfirmAt)
  for (const [p, m] of middle) {
    expect(m).toBe("GET")
    expect([PREFIX + "status", PREFIX + "config"]).toContain(p)
  }
})

test("today’s trip is not collected until the next dispatch day", async () => {
  for (const state of ["arrived", "idle"]) {
    const { call, calls } = mockCall({ statuses: [travelStatus(state, { daily_limit_reached: true })] })
    await cycle(call)
    expect(calls).toEqual([[PREFIX + "status", "GET", undefined]])
  }
})

test("unknown status performs no claim, config or depart", async () => {
  for (const status of ["unknown", "preparing", "", undefined]) {
    const { call, calls } = mockCall({ statuses: [travelStatus(status)] })
    await cycle(call)
    expect(posts(calls, "claim")).toEqual([])
    expect(posts(calls, "depart")).toEqual([])
    expect(gets(calls, "status").length).toBeGreaterThan(0)
  }
})

test("failed claim never departs", async () => {
  const { call, calls } = mockCall({
    statuses: [travelStatus("arrived"), travelStatus("idle")],
    claimError: new Error("claim rejected"),
  })
  await cycle(call).catch(() => {})
  expect(posts(calls, "claim").length).toBe(1)
  expect(posts(calls, "depart")).toEqual([])
})

test("repeated arrived after claim does not claim a second time", async () => {
  const { call, calls } = mockCall({
    statuses: [travelStatus("arrived"), travelStatus("arrived"), travelStatus("idle")],
  })
  await cycle(call)
  expect(posts(calls, "claim")).toEqual([[PREFIX + "claim", "POST", {}]])
  const claimAt = calls.findIndex(([p, m]) => p === PREFIX + "claim" && m === "POST")
  const departAt = calls.findIndex(([p, m]) => p === PREFIX + "depart" && m === "POST")
  if (departAt !== -1) {
    expect(departAt).toBeGreaterThan(claimAt)
    const statusChecks = calls.slice(claimAt + 1, departAt).filter(([p, m]) => p === PREFIX + "status" && m === "GET")
    expect(statusChecks.length).toBeGreaterThan(0)
  }
})

test("idle with daily_limit_reached false gets config and departs with location_id 11", async () => {
  const { call, calls } = mockCall({ statuses: [travelStatus("idle")] })
  await cycle(call)
  expect(posts(calls, "claim")).toEqual([])
  expect(gets(calls, "config").length).toBe(1)
  expect(posts(calls, "depart")).toEqual([[PREFIX + "depart", "POST", { location_id: 11 }]])
  const configAt = calls.findIndex(([p, m]) => p === PREFIX + "config" && m === "GET")
  const departAt = calls.findIndex(([p, m]) => p === PREFIX + "depart" && m === "POST")
  expect(configAt).toBeGreaterThanOrEqual(0)
  expect(departAt).toBeGreaterThan(configAt)
  // Any calls after depart are allowed (implementation may re-check status);
  // they must never depart a second time.
  expect(calls.slice(departAt + 1).filter(([, m]) => m === "POST")).toEqual([])
})

test("prefer the previous destination unless expired; disabling during a check blocks POST", async () => {
  for (const expired of [true, false]) {
    const config = { ...CONFIG, locations: [{ id: 7 }, { id: 11, expire_at: expired ? "1970-01-01T00:00:01Z" : "" }] }
    const { call, calls } = mockCall({ statuses: [travelStatus("idle")], config })
    await cycle(call)
    expect(posts(calls, "depart")[0][2]).toEqual({ location_id: expired ? 7 : 11 })
  }
  const { call, calls } = mockCall({ statuses: [travelStatus("arrived")] })
  await cycle(call, () => false)
  expect(posts(calls, "claim")).toHaveLength(0)
})

test("each request gets a fresh timeout even on one client", async () => {
  const signals = []
  const call = buddyClient({}, "test", "test", async (_, init) => {
    signals.push(init.signal)
    return Response.json({ code: 0 })
  })
  await call("/first")
  await call("/second")
  expect(signals[0]).toBeInstanceOf(AbortSignal)
  expect(signals[1]).not.toBe(signals[0])
})

test("check-in starts Buddy even on a local hit, without waiting or duplicating work on usage refresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-checkin-"))
  const saved = process.env.OPENCODE_WORKBUDDY_STATE, original = globalThis.fetch
  const gate = Promise.withResolvers()
  let enabled = false, checks = 0, trips = 0
  try {
    process.env.OPENCODE_WORKBUDDY_STATE = join(dir, "state.json")
    const { WorkBuddyAuthPlugin } = await import("./index.mjs?buddy-checkin")
    const { auth } = await WorkBuddyAuthPlugin({ magpie: { option: (_, key) => key === "buddy_daily" && enabled } })
    const account = async () => ({ type: "oauth", access: "mock", refresh: "r", expires: Date.now() + 3600000, uid: "buddy-test", domain: "" })
    const ok = data => Response.json({ code: 0, data })
    globalThis.fetch = async url => {
      const path = new URL(url).pathname
      if (path.endsWith("/checkin-activity-status")) {
        checks++
        return ok({ active: true, today_checked_in: true })
      }
      if (path === PREFIX + "status") {
        trips++
        await gate.promise
        return ok(travelStatus("traveling", { daily_limit_reached: true }))
      }
      if (path.endsWith("/streak")) return ok({ redemption_status: {} })
      if (path.endsWith("/lottery/summary")) return ok({ chances: 0, module: { enabled: true } })
      if (path.endsWith("/get-user-resource-summary")) return ok({})
      return new Response(null, { status: 404 })
    }
    expect((await auth.checkin(account)).outcome).toBe("done")
    expect(trips).toBe(0)
    enabled = true
    expect((await auth.checkin(account)).outcome).toBe("done")
    expect(trips).toBe(1)
    await auth.usage(account)
    gate.resolve()
    await new Promise(resolve => setImmediate(resolve))
    expect(readdirSync(dir).some(f => f.includes(".buddy-") && f.endsWith(".json"))).toBe(true)
    await auth.checkin(account)
    expect([checks, trips]).toEqual([1, 1])
  } finally {
    gate.resolve()
    await new Promise(resolve => setImmediate(resolve))
    globalThis.fetch = original
    if (saved === undefined) delete process.env.OPENCODE_WORKBUDDY_STATE
    else process.env.OPENCODE_WORKBUDDY_STATE = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
