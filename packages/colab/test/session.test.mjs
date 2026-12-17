import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdir } from "node:fs/promises"
import { createProfile } from "../lib/profiles.mjs"
import { PRESETS, resolvePreset } from "../lib/models.mjs"
import {
  ensureEndpoint, ensureTunnel, parseSessions, parseUsage, proxyCommand, shSingleQuote,
  tunnels, idleTimers, endpoints, runtimeSession, runtimeStateFile, DEFAULT_IDLE_MINUTES, engineEnv, VM_OPENAI,
} from "../lib/session.mjs"
import { fakeCli, fakeEngine } from "./fake.mjs"

const dirs = []
const engines = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const engine of engines.splice(0)) await engine.close()
  for (const key of [...tunnels.keys()]) {
    tunnels.get(key)?.child?.kill?.()
    tunnels.delete(key)
  }
  for (const timer of idleTimers.values()) clearTimeout(timer)
  idleTimers.clear()
  endpoints.clear()
})

test("parseSessions reads the names google-colab-cli prints", () => {
  expect(parseSessions("[colab] No active sessions found on server.\n")).toEqual([])
  expect(parseSessions(
    "[magpie-work-t4-small] gpu-t4-s-1a2b | Hardware: NVIDIA T4 | Shape: Standard | Variant: GPU\n" +
    "[?] gpu-l4-s-3c4d | Hardware: NVIDIA L4 | Shape: Standard | Variant: GPU\n",
  )).toEqual(["magpie-work-t4-small", "?"])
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
  const probe = cli.execStdin.find((s) => s.includes("/v1/models"))
  const boot = cli.execStdin.find((s) => s.includes("MAGPIE_COLAB_HF_FILE"))
  expect(probe).toContain("127.0.0.1:18080")
  expect(boot).toContain("MAGPIE_COLAB_PORT']='18080'")
  expect(cli.execStdin.join("\n")).not.toMatch(/(^|[^\d])8080(?!\d)/)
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
    fetchImpl: async () => ({ ok: true }),
    spawn(bin, args) {
      spawned.push({ bin, args })
      return { kill() {}, unref() {}, on() { return this }, once() { return this } }
    },
  }
  try {
    const url = await ensureTunnel(cli, profile, profile.sessionName, VM_OPENAI, { localPort: 9 })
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
    const key = `${profile.dir}:${profile.sessionName}`
    tunnels.get(key)?.child?.kill?.()
    tunnels.delete(key)
  }
})

function envAssign(code, key) {
  const line = code.split("\n").find((row) => row.includes(`os.environ['${key}']=`))
  if (!line) return undefined
  return JSON.parse(line.slice(line.indexOf("=") + 1).trim())
}

function fakeSsh() {
  const child = new EventEmitter()
  child.killed = false
  child.kill = () => {
    child.killed = true
    child.emit("close", 1)
  }
  child.unref = () => {}
  return child
}

test("resolvePreset fills gpu and Hugging Face GGUF for t4-small and l4-mid", () => {
  expect(resolvePreset("t4-small")).toMatchObject({
    gpu: "T4",
    engine: "llamacpp",
    hfRepo: PRESETS["t4-small"].hfRepo,
    hfFile: PRESETS["t4-small"].hfFile,
  })
  expect(resolvePreset("l4-mid")).toMatchObject({
    gpu: "L4",
    hfRepo: PRESETS["l4-mid"].hfRepo,
    hfFile: PRESETS["l4-mid"].hfFile,
  })
  expect(engineEnv({ model: "t4-small" }).hfFile).toBe("qwen2.5-1.5b-instruct-q4_k_m.gguf")
  expect(engineEnv({ model: "l4-mid" }).hfFile).toContain("qwen2.5-7b-instruct-q4_k_m")
})

test("ensureEndpoint for t4-small and l4-mid sends each preset's GGUF to bootstrap", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const engine = await fakeEngine()
  engines.push(engine)
  for (const id of ["t4-small", "l4-mid"]) {
    const cli = fakeCli({ engine })
    const profile = createProfile({ name: id, root })
    await ensureEndpoint(cli, profile, { model: id })
    const boot = cli.execStdin.find((s) => s.includes("MAGPIE_COLAB_HF_FILE"))
    expect(boot, `${id} bootstrap`).toBeTruthy()
    expect(envAssign(boot, "MAGPIE_COLAB_MODEL")).toBe(PRESETS[id].modelFile)
    expect(envAssign(boot, "MAGPIE_COLAB_HF_REPO")).toBe(PRESETS[id].hfRepo)
    expect(envAssign(boot, "MAGPIE_COLAB_HF_FILE")).toBe(PRESETS[id].hfFile)
    expect(cli.calls.some((c) => c.op === "new" && c.gpu === PRESETS[id].gpu)).toBe(true)
  }
})

test("ensureEndpoint stops a runtime it created when the engine never comes up", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const cli = fakeCli({ bootstrapReady: false })
  const profile = createProfile({ name: "work", root })
  let error
  try {
    await ensureEndpoint(cli, profile, { model: "t4-small" })
  } catch (caught) {
    error = caught
  }
  expect(error?.code).toBe("engine_missing")
  expect(error?.status).toBe(503)
  expect(cli.calls.some((c) => c.op === "new")).toBe(true)
  expect(cli.calls.some((c) => c.op === "stop" && c.session === runtimeSession(profile, "t4-small"))).toBe(true)
  expect(idleTimers.size).toBe(0)
})

test("ensureTunnel waits until the local /v1 answers and does not kill a live ssh on retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const profile = createProfile({ name: "work", root })
  const spawned = []
  let allow = false
  let fetches = 0
  const cli = {
    colabBin: "/fake/colab",
    envBase: process.env,
    fetchImpl: async () => {
      fetches++
      if (!allow) throw new Error("ECONNREFUSED")
      return { ok: true }
    },
    spawn(bin, args) {
      const child = fakeSsh()
      spawned.push({ bin, args, child })
      return child
    },
  }
  const first = ensureTunnel(cli, profile, profile.sessionName, VM_OPENAI, { localPort: 54321, tunnelWaitMs: 3000 })
  let done = false
  first.then(() => { done = true })
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(done).toBe(false)
  expect(fetches).toBeGreaterThan(0)
  const second = ensureTunnel(cli, profile, profile.sessionName, VM_OPENAI, { localPort: 9, tunnelWaitMs: 3000 })
  allow = true
  const [a, b] = await Promise.all([first, second])
  expect(a).toBe("http://127.0.0.1:54321/v1")
  expect(b).toBe(a)
  expect(spawned).toHaveLength(1)
  expect(spawned[0].child.killed).toBe(false)
})

test("ensureTunnel fails if ssh exits before the local /v1 answers", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const profile = createProfile({ name: "work", root })
  const cli = {
    colabBin: "/fake/colab",
    envBase: process.env,
    fetchImpl: async () => { throw new Error("ECONNREFUSED") },
    spawn() {
      const child = fakeSsh()
      queueMicrotask(() => child.emit("close", 255))
      return child
    },
  }
  let error
  try {
    await ensureTunnel(cli, profile, profile.sessionName, VM_OPENAI, { localPort: 54322, tunnelWaitMs: 2000 })
  } catch (caught) {
    error = caught
  }
  expect(error?.code).toBe("runtime_gone")
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function workProfile() {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  return createProfile({ name: "work", root })
}

test("a runtime that colab sessions lists is reused, not created again", async () => {
  const profile = await workProfile()
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine, engineUp: true })
  await cli.createSession(profile, { name: runtimeSession(profile, "t4-small") })
  cli.calls.length = 0
  expect(await ensureEndpoint(cli, profile, { model: "t4-small" })).toBe(engine.baseURL)
  expect(cli.calls.map((c) => c.op)).toEqual(["sessions", "reaper", "exec"])
  expect(cli.execStdin.some((code) => code.includes("MAGPIE_COLAB_HF_FILE"))).toBe(false)
})

test("the idle stop waits out a long bootstrap, then stops the runtime", async () => {
  const profile = await workProfile()
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine, bootstrapMs: 600 })
  const auth = { model: "t4-small", idleStopMinutes: 0.005 } // 300 ms
  expect(await ensureEndpoint(cli, profile, auth)).toBe(engine.baseURL)
  expect(cli.calls.filter((c) => c.op === "stop")).toHaveLength(0)
  await wait(700)
  expect(cli.calls.filter((c) => c.op === "stop").map((c) => c.session)).toEqual([runtimeSession(profile, "t4-small")])
  await ensureEndpoint(cli, profile, auth)
  expect(cli.calls.filter((c) => c.op === "new")).toHaveLength(2)
})

test("a failed bring-up on a runtime that was already up leaves it to the idle stop", async () => {
  const profile = await workProfile()
  const cli = fakeCli({ bootstrapReady: false })
  await cli.createSession(profile, { name: runtimeSession(profile, "t4-small") })
  cli.calls.length = 0
  const error = await ensureEndpoint(cli, profile, { model: "t4-small" }).catch((caught) => caught)
  expect(error.code).toBe("engine_missing")
  expect(cli.calls.some((c) => c.op === "new" || c.op === "stop")).toBe(false)
  expect(idleTimers.size).toBe(1)
})

test("a failed bring-up is held briefly instead of creating runtimes on retry", async () => {
  const profile = await workProfile()
  const cli = fakeCli({ bootstrapReady: false })
  const auth = { model: "t4-small", failHoldMs: 50 }
  const first = await ensureEndpoint(cli, profile, auth).catch((caught) => caught)
  expect(first.code).toBe("engine_missing")
  expect(cli.calls.filter((c) => c.op === "new")).toHaveLength(1)
  const second = await ensureEndpoint(cli, profile, auth).catch((caught) => caught)
  expect(second).toBe(first)
  expect(cli.calls.filter((c) => c.op === "new")).toHaveLength(1)
  await wait(90)
  const third = await ensureEndpoint(cli, profile, auth).catch((caught) => caught)
  expect(third.code).toBe("engine_missing")
  expect(cli.calls.filter((c) => c.op === "new")).toHaveLength(2)
})

test("an idle runtime writes its deadline and spawns one reaper", async () => {
  const profile = await workProfile()
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine })
  const auth = { model: "t4-small", idleStopMinutes: 1 }
  expect(await ensureEndpoint(cli, profile, auth)).toBe(engine.baseURL)
  const stateFile = runtimeStateFile(profile, runtimeSession(profile, "t4-small"))
  expect(existsSync(stateFile)).toBe(true)
  const state = JSON.parse(await readFile(stateFile, "utf8"))
  expect(state.pid).toBe(process.pid)
  expect(state.deadline - Date.now()).toBeGreaterThan(50_000)
  expect(state.deadline - Date.now()).toBeLessThanOrEqual(60_000)
  expect(cli.calls.filter((c) => c.op === "reaper")).toHaveLength(1)
  expect(await ensureEndpoint(cli, profile, auth)).toBe(engine.baseURL)
  await wait(30)
  expect(cli.calls.filter((c) => c.op === "reaper")).toHaveLength(1)
})

test("idleStopMinutes zero and attached endpoints write no reaper state", async () => {
  const profile = await workProfile()
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine })
  await ensureEndpoint(cli, profile, { model: "t4-small", idleStopMinutes: 0 })
  const stateFile = runtimeStateFile(profile, runtimeSession(profile, "t4-small"))
  expect(existsSync(stateFile)).toBe(false)
  expect(cli.calls.filter((c) => c.op === "reaper")).toHaveLength(0)
  const attached = await ensureEndpoint(cli, profile, { engine: "attached", baseURL: engine.baseURL, idleStopMinutes: 1 })
  expect(attached).toBe(engine.baseURL)
  expect(existsSync(stateFile)).toBe(false)
  expect(cli.calls.filter((c) => c.op === "reaper")).toHaveLength(0)
})

test("a failed bring-up removes the reaper state for a runtime it created", async () => {
  const profile = await workProfile()
  const cli = fakeCli({ bootstrapReady: false })
  const error = await ensureEndpoint(cli, profile, { model: "t4-small", idleStopMinutes: 1, heartbeatMs: 20 }).catch((caught) => caught)
  expect(error.code).toBe("engine_missing")
  expect(cli.calls.filter((c) => c.op === "reaper")).toHaveLength(1)
  expect(existsSync(runtimeStateFile(profile, runtimeSession(profile, "t4-small")))).toBe(false)
})

test("the bring-up heartbeat keeps pushing the idle deadline", async () => {
  const profile = await workProfile()
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine, bootstrapMs: 160 })
  const pending = ensureEndpoint(cli, profile, { model: "t4-small", idleStopMinutes: 1, heartbeatMs: 25 })
  const stateFile = runtimeStateFile(profile, runtimeSession(profile, "t4-small"))
  let first
  for (let i = 0; i < 30 && !first; i++) {
    await wait(10)
    if (existsSync(stateFile)) first = JSON.parse(await readFile(stateFile, "utf8"))
  }
  expect(first).toBeTruthy()
  await wait(70)
  const second = JSON.parse(await readFile(stateFile, "utf8"))
  expect(second.deadline).toBeGreaterThan(first.deadline)
  expect(await pending).toBe(engine.baseURL)
})
