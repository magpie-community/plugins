import { test, expect } from "bun:test"
import { collect } from "./rewards.mjs"

test("claim every available tier before drawing and spending earned energy", async () => {
  const writes = []
  let chances = 0, balance = 8
  const call = async (path, method, body) => {
    if (path.endsWith("/streak")) return { redemption_status: { tier_28d_status: "claimed", tier_14d_status: "available", tier_7d_status: "available" } }
    if (path.endsWith("/summary")) return { chances, module: { enabled: true } }
    if (path.endsWith("/quota")) return { balance, cost_per_open: 10, affordable: Math.floor(balance / 10) }
    writes.push([method, path.split("/").pop(), body.tier ?? body.count])
    if (body.tier) { chances++; balance += 2 }
    else if (body.count) balance -= 10
    else chances--
  }
  await collect(() => call, () => true, () => true)
  expect(writes).toEqual([["POST", "redeem", "14d"], ["POST", "redeem", "7d"], ["POST", "draw", undefined], ["POST", "draw", undefined], ["POST", "open", 1]])
  expect(balance).toBe(2)
})

test("no repeated writes on stale counts; no spending after cost change", async () => {
  const writes = []
  const call = async (path, method) => {
    if (method === "POST") writes.push(path)
    return { chances: 1, module: { enabled: true }, balance: 25, affordable: 2, cost_per_open: 12 }
  }
  await collect(() => call, () => true, () => true)
  expect(writes).toEqual(["/activity/growth/lottery/draw"])
})

test("disabled options make no requests", async () => {
  let clients = 0
  await collect(() => { clients++ }, () => false)
  expect(clients).toBe(0)
})

test("default daily activities never query or spend energy", async () => {
  const paths = []
  await collect(() => async path => { paths.push(path); return {} }, () => true)
  expect(paths).toEqual(["/activity/growth/streak", "/activity/growth/lottery/summary"])
})
