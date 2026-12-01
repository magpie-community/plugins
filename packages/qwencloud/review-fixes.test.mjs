import { test, expect } from "bun:test"
import { EventEmitter } from "node:events"
import { CDP, cdpSignIn } from "./src/cdp.mjs"
import { fetchUsage, usageWindows } from "./src/usage.mjs"

// C2: a closed CDP socket must reject in-flight requests, not hang
test("CDP rejects pending requests when the socket closes", async () => {
  const handlers = {}
  const ws = { addEventListener: (ev, fn) => { (handlers[ev] ??= []).push(fn) }, send: () => {} }
  const cdp = new CDP(ws)
  const p = cdp.send("Runtime.evaluate")
  for (const fn of handlers["close"] ?? []) fn({})
  await expect(p).rejects.toMatchObject({ cancelled: true })
})

// I1: a browser that exits must cancel cdpSignIn promptly, not wait out the timeout
test("cdpSignIn cancels promptly when the browser exits", async () => {
  const proc = new EventEmitter()
  let killed = false
  proc.kill = () => { killed = true }
  setTimeout(() => proc.emit("exit", 0), 10)
  const t0 = Date.now()
  await expect(cdpSignIn({
    storageDir: "/tmp/qw-fix-test", timeoutMs: 4000,
    spawnImpl: () => proc, fetchImpl: async () => { throw new Error("no devtools") }, which: () => "/usr/bin/chromium",
  })).rejects.toMatchObject({ cancelled: true })
  expect(Date.now() - t0).toBeLessThan(1500)
  expect(killed).toBe(true)
})

// I2: an HTTP 401 is a lapsed session, not a kept sign-in
test("fetchUsage treats HTTP 401 as gone", async () => {
  const f = async () => ({ ok: false, status: 401, json: async () => ({}) })
  await expect(fetchUsage({ cookie: "c", secToken: "s" }, f)).rejects.toMatchObject({ gone: true })
})

// I2: a refresh that no longer yields a secToken means the session is expired
test("usageWindows marks expired when info.json stops yielding a secToken", async () => {
  const f = async (url) => {
    if (String(url).includes("info.json")) return { ok: true, status: 200, json: async () => ({ data: {} }) }
    return { ok: true, status: 200, json: async () => ({ code: "200", data: { success: false, errorCode: "SomeOtherError" } }) }
  }
  const w = await usageWindows({ cookie: "c", secToken: "s", region: "ap-southeast-1" }, f)
  expect(w.signIn).toBe("expired")
})