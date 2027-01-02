import { test, expect } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkinDay } from "./checkin-day.mjs"

test("manual retries, concurrent callers, accounts and the Beijing reset", async () => {
  const dir = mkdtempSync(join(tmpdir(), "checkin-"))
  try {
    let now = Date.parse("2027-01-02T00:00:00+08:00") - 1
    let calls = 0
    const run = uid => checkinDay(join(dir, "state"), uid, async () => ({ outcome: ++calls === 1 ? "failed" : "claimed" }), () => now)
    expect((await run("a")).outcome).toBe("failed")
    await Promise.all([run("a"), run("a")])
    expect((await run("a")).outcome).toBe("done")
    expect(calls).toBe(2)
    await run("b")
    now++
    await run("a")
    expect(calls).toBe(4)
  } finally { rmSync(dir, { recursive: true }) }
})
