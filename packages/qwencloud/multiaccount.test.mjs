import { test, expect } from "bun:test"
import { EventEmitter } from "node:events"
import { cdpSignIn, accountOf } from "./src/cdp.mjs"

test("accountOf keys the account by CURRENT_PK, names it by ACCOUNT_NAME", () => {
  expect(accountOf({ CURRENT_PK: "123", ACCOUNT_NAME: "" })).toEqual({ accountId: "123", account: "123" })
  expect(accountOf({ CURRENT_PK: "123", ACCOUNT_NAME: "Alice" })).toEqual({ accountId: "123", account: "Alice" })
})

test("each sign-in uses a fresh browser profile (multi-account)", async () => {
  const dirs = []
  const spawnImpl = (bin, args) => {
    dirs.push(args.find((a) => a.startsWith("--user-data-dir=")))
    const p = new EventEmitter()
    p.kill = () => {}
    setTimeout(() => p.emit("exit", 0), 5)
    return p
  }
  const opts = { storageDir: "/tmp/qw-multi", timeoutMs: 3000, spawnImpl, fetchImpl: async () => { throw new Error("no devtools") }, which: () => "/usr/bin/chromium" }
  await expect(cdpSignIn(opts)).rejects.toMatchObject({ cancelled: true })
  await expect(cdpSignIn(opts)).rejects.toMatchObject({ cancelled: true })
  expect(dirs.length).toBe(2)
  expect(dirs[0]).not.toBe(dirs[1])
})