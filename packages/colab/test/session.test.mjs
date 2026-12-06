import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdir } from "node:fs/promises"
import { createProfile } from "../lib/profiles.mjs"
import { ensureEndpoint, ensureTunnel, parseSessions, parseUsage, proxyCommand, shSingleQuote, tunnels, DEFAULT_IDLE_MINUTES } from "../lib/session.mjs"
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

test("shSingleQuote keeps a path with spaces and apostrophes one shell word", () => {
  expect(shSingleQuote("/Users/John Smith/Library/Application Support/colab")).toBe("'/Users/John Smith/Library/Application Support/colab'")
  expect(shSingleQuote("/tmp/O'Brien/colab")).toBe("'/tmp/O'\\''Brien/colab'")
  const cmd = proxyCommand({
    colabBin: "/Users/John Smith/bin/colab",
    sessionsFile: "/Users/John Smith/Library/Application Support/magpie-colab/sessions.json",
    session: "magpie-work",
  })
  expect(cmd).toBe("'/Users/John Smith/bin/colab' --auth adc --config '/Users/John Smith/Library/Application Support/magpie-colab/sessions.json' ssh --proxy-mode -s 'magpie-work'")
})

test("ensureTunnel quotes a spaced colab binary and profile root for ProxyCommand", async () => {
  const parent = await mkdtemp(join(tmpdir(), "John Smith-"))
  dirs.push(parent)
  const root = join(parent, "Library", "Application Support", "magpie-colab")
  await mkdir(root, { recursive: true })
  const profile = createProfile({ name: "work", root })
  const spawned = []
  const cli = {
    colabBin: join(parent, "Google Colab", "colab"),
    envBase: process.env,
    spawn(bin, args) {
      spawned.push({ bin, args })
      return { kill() {}, unref() {}, on() { return this } }
    },
  }
  try {
    const url = await ensureTunnel(cli, profile, profile.sessionName, 8080, { localPort: 9 })
    expect(url).toBe("http://127.0.0.1:9/v1")
    expect(spawned).toHaveLength(1)
    expect(spawned[0].bin).toBe("ssh")
    const option = spawned[0].args.find((value) => String(value).startsWith("ProxyCommand="))
    expect(option).toBe(`ProxyCommand=${proxyCommand({ colabBin: cli.colabBin, sessionsFile: profile.sessionsFile, session: profile.sessionName })}`)
    expect(option).toContain(shSingleQuote(cli.colabBin))
    expect(option).toContain(shSingleQuote(profile.sessionsFile))
    expect(option).toContain("Application Support")
    expect(option).toContain("Google Colab")
    expect(option.includes(`--config ${profile.sessionsFile}`)).toBe(false)
  } finally {
    const key = `${profile.slug}:${profile.sessionName}`
    tunnels.get(key)?.child?.kill?.()
    tunnels.delete(key)
  }
})
