import { test, expect } from "bun:test"
import { mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { daily } from "./daily.mjs"

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "buddy-day-"))
  const file = join(dir, "state.json")
  let now = Date.parse("2026-12-31T09:00:00+08:00")
  const history = []
  let state = { state: "traveling", daily_limit_reached: true, depart_at: now / 1000 - 600 }
  const call = async (path, method) => {
    const name = path.split("/").pop()
    history.push(name)
    if (name === "status") return state
    if (name === "claim") state = { state: "idle", daily_limit_reached: false }
    if (name === "depart") state = { state: "traveling", daily_limit_reached: true, depart_at: now / 1000 }
    if (name === "config") return { locations: [{ id: 1 }] }
    if (name === "streak") return { redemption_status: {} }
    if (name === "summary") return { chances: 0, module: { enabled: true } }
    if (name === "quota") return { balance: 0, affordable: 0, cost_per_open: 10 }
    if (method !== "POST") throw Error("unexpected read")
  }
  return { history, dir, change(s) { state = s }, advance(ms) { now += ms },
    run(uid = "private-account", fn = call) { return daily(file, uid, () => true, () => fn, () => true, () => now) }, call }
}

test("one daily batch survives restart, isolates accounts and claims only before next dispatch", async () => {
  const x = setup()
  await Promise.all([x.run(), x.run()])
  expect(x.history).toEqual(["status", "streak", "summary", "quota"])
  const files = readdirSync(x.dir)
  expect(files).toHaveLength(1)
  expect(JSON.parse(readFileSync(join(x.dir, files[0]), "utf8"))).toEqual({ day: "2026-12-31" })
  x.change({ state: "arrived", daily_limit_reached: false })
  x.advance(15 * 3600000 - 1)
  await x.run()
  expect(x.history).toHaveLength(4)
  x.advance(1)
  await x.run()
  expect(x.history.slice(4)).toEqual(["status", "claim", "status", "config", "depart", "status", "streak", "summary", "quota"])
  await x.run("another")
  expect(x.history.slice(-4)).toEqual(["status", "streak", "summary", "quota"])
})

test("a late trip defers the entire batch", async () => {
  const x = setup()
  x.change({ state: "traveling", daily_limit_reached: false, server_now: 200, arrive_at: 500 })
  await x.run()
  x.advance(300000)
  await x.run()
  expect(x.history).toEqual(["status"])
  x.change({ state: "arrived", daily_limit_reached: false })
  x.advance(3000)
  await x.run()
  expect(x.history.slice(1)).toEqual(["status", "claim", "status", "config", "depart", "status", "streak", "summary", "quota"])
})

test("a failed batch leaves no date and rechecks live state after backoff", async () => {
  const x = setup()
  await expect(x.run("a", async path => { if (path.endsWith("quota")) throw Error("offline"); return x.call(path) })).rejects.toThrow("offline")
  expect(readdirSync(x.dir)).toEqual([])
  await x.run("a")
  expect(x.history).toEqual(["status", "streak", "summary"])
  x.advance(1800000)
  await x.run("a")
  expect(x.history.slice(3)).toEqual(["status", "streak", "summary", "quota"])
})
