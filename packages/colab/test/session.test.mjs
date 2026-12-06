import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createProfile } from "../lib/profiles.mjs"
import { ensureEndpoint, parseSessions, parseUsage, DEFAULT_IDLE_MINUTES } from "../lib/session.mjs"
import { fakeCli, fakeEngine } from "./fake.mjs"

const dirs = []
const engines = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const engine of engines.splice(0)) await engine.close()
})

test("parseSessions skips banners", () => {
  expect(parseSessions("No active sessions.\n")).toEqual([])
  expect(parseSessions("magpie-work  RUNNING  T4\nmagpie-home  RUNNING  L4\n")).toEqual(["magpie-work", "magpie-home"])
})

test("parseUsage reads CU remaining and rate", () => {
  const u = parseUsage("Compute Unit balance: 10 CU\nCurrent rate: 1.54 CU/h")
  expect(u.balance).toBe("10 CU")
  expect(u.windows[0].remaining).toBe(10)
  expect(u.note).toContain("1.54")
})

test("ensureEndpoint on the fake path creates a session then tunnels to the engine", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine })
  const profile = createProfile({ name: "work", root })
  const url = await ensureEndpoint(cli, profile, { gpu: "T4", engine: "llamacpp" })
  expect(url).toBe(engine.baseURL)
  expect(cli.calls.some((c) => c.op === "new")).toBe(true)
  expect(cli.execStdin.some((s) => s.includes("127.0.0.1"))).toBe(true)
  expect(DEFAULT_IDLE_MINUTES).toBe(15)
})
