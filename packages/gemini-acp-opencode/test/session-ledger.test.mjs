import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { forgetMadeSession, ledgerPathOf, processExists, processZombie, pruneOrphanSessions, recordMadeSession, resetSessionLedgerForTests, scheduleOrphanPrune, winCmdSpawnSpec, windowsTreeKill } from "../lib/session-ledger.mjs"

test("builds batched Windows process-tree reaping and cmd shim arguments", () => {
  assert.equal(windowsTreeKill([null, 0]), null)
  assert.deepEqual(windowsTreeKill([20, 30, 20]), { file: "taskkill", args: ["/T", "/F", "/PID", "20", "/PID", "30"] })
  assert.deepEqual(winCmdSpawnSpec("/bin/opencode", ["acp"], "linux"), { file: "/bin/opencode", args: ["acp"], options: {} })
  const spawn = winCmdSpawnSpec("C:\\Program Files\\opencode.cmd", ["a & b", "100%"], "win32", { COMSPEC: "shell.exe" })
  assert.equal(spawn.file, "shell.exe")
  assert.deepEqual(spawn.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"])
  assert.match(spawn.args.at(-1), /\^&.*\^%/)
  assert.throws(() => winCmdSpawnSpec("open.cmd", ["newline\n"], "win32"))
})

test("recognizes live, dead, inaccessible, and zombie processes", () => {
  assert.equal(processExists(process.pid), true)
  assert.equal(processExists(0), false)
  assert.equal(processZombie(123, { readFile: () => "123 (child) Z 1 1" }), true)
  assert.equal(processZombie(123, { readFile: () => "123 (child) S 1 1" }), false)
  assert.equal(processExists(123, { platform: "linux", kill() {}, readFile: () => "123 (child) Z 1 1" }), false)
  for (const code of ["ESRCH", "EPERM", "EINVAL"]) {
    assert.equal(processExists(123, { platform: "win32", kill() { throw Object.assign(new Error(), { code }) } }), code !== "ESRCH")
  }
})

test("uses the host state directory first, then accounts, then XDG state", () => {
  const env = { OPENCODE_ACP_STATE_DIR: "state", OPENCODE_ACP_ACCOUNTS_DIR: "accounts", XDG_STATE_HOME: "xdg" }
  assert.equal(ledgerPathOf(env), path.resolve("state", "made-sessions.json"))
  delete env.OPENCODE_ACP_STATE_DIR
  assert.equal(ledgerPathOf(env), path.resolve("accounts", ".made-sessions.json"))
  delete env.OPENCODE_ACP_ACCOUNTS_DIR
  assert.equal(ledgerPathOf(env), path.join("xdg", "magpie-google-ai-plan", "made-sessions.json"))
})

test("records, forgets and prunes expired or dead-owner sessions under a stale lock", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "acp-ledger-"))
  const env = { OPENCODE_ACP_STATE_DIR: dir }
  const file = ledgerPathOf(env)
  const dead = 2147483647
  try {
    await fs.writeFile(file + ".lock", String(dead))
    await Promise.all([
      recordMadeSession({ sessionId: "expired", createdAt: 100 }, { env }),
      recordMadeSession({ sessionId: "orphan", pid: dead, createdAt: 990 }, { env }),
      recordMadeSession({ sessionId: "active", createdAt: 100 }, { env }),
      recordMadeSession({ sessionId: "fresh", createdAt: 990 }, { env }),
      recordMadeSession({ sessionId: "deleted", profileId: "abcd", accountDir: dir }, { env }),
    ])
    await forgetMadeSession({ sessionId: "deleted", profileId: "abcd", accountDir: dir }, { env })
    const removed = []
    const options = {
      env, ttlMs: 100, now: 1000, held: new Set(["active"]),
      deleteSession(entry) { removed.push(entry.sessionId); return true },
    }
    assert.equal(await pruneOrphanSessions({ ...options, ttlMs: 0 }), 0)
    assert.equal(await pruneOrphanSessions(options), 2)
    assert.deepEqual(removed.sort(), ["expired", "orphan"])
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).map((row) => row.sessionId).sort(), ["active", "fresh"])
    scheduleOrphanPrune(options)
    await resetSessionLedgerForTests()
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
