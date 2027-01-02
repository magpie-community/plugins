import { afterAll, expect, test } from "bun:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fork } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import http from "node:http"
import { join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { stopRootDaemons } from "./layerfs.mjs"

// Use short /tmp prefix so Unix domain sockets for layerfs-daemon remain well under macOS SUN_LEN (104 bytes)
const ownTestRoot = await mkdtemp(join("/tmp", "lfs-lc-"))
const target = process.env.LAYERFS_TEST_INDEX || join(import.meta.dir, "index.mjs")

afterAll(async () => {
  const absolute = resolve(ownTestRoot)
  assert.ok(absolute.startsWith(resolve("/tmp") + sep), "cleanup stays inside /tmp")
  if (existsSync(absolute)) {
    for (const entry of readdirSync(absolute)) {
      const storeRoot = join(absolute, entry, "root")
      try { stopRootDaemons(storeRoot) } catch { /* ignore */ }
    }
    if (process.platform === "darwin") {
      const m = spawnSync("/sbin/mount", [], { encoding: "utf8" })
      for (const line of (m.stdout || "").split("\n")) {
        const match = / on (\/[^\s]+) \(/.exec(line)
        if (match && (match[1].startsWith(absolute + sep) || match[1].startsWith("/private" + absolute + sep))) {
          spawnSync("/sbin/umount", ["-f", match[1]], { stdio: "ignore" })
        }
      }
    }
  }
  await rm(absolute, { recursive: true, force: true })
}, 120_000)

async function until(action, message, timeout = 9000) {
  const end = Date.now() + timeout
  let last
  do {
    try {
      last = await action()
      if (last) return last
    } catch {}
    await delay(50)
  } while (Date.now() < end)
  assert.fail(`${message}; last=${JSON.stringify(last)}`)
}

async function request(port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (val) => {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      resolve(val)
    }
    const hardTimer = setTimeout(() => {
      finish(false)
      try { req.destroy() } catch { /* ignore */ }
    }, timeoutMs)
    const req = http.get({ hostname: "127.0.0.1", port, path: "/", agent: false }, (response) => {
      let body = ""
      response.setEncoding("utf8").on("data", (chunk) => { body += chunk })
      response.on("end", () => finish(response.statusCode === 200 && body.includes("fixture")))
      response.on("error", () => finish(false))
    })
    req.on("error", () => finish(false))
  })
}

async function fixture({ block = false, holdTrajectory = false } = {}) {
  const folder = await mkdtemp(join(ownTestRoot, "c-"))
  const cfg = join(folder, "cfg")
  const source = join(folder, "src")
  const store = join(folder, "root")
  await mkdir(cfg)
  await mkdir(source)
  await writeFile(join(source, "hello.txt"), "fixture content\n")
  const blocker = http.createServer((_, response) => response.writeHead(503).end())
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve))
  const port = blocker.address().port
  if (!block) await new Promise((resolve) => blocker.close(resolve))

  const child = fork(fileURLToPath(new URL("./fixtures/page-lifecycle.mjs", import.meta.url)), [], {
    env: {
      ...process.env,
      LAYERFS_ROOT: store,
      LAYERFS_TEST_CFG: cfg,
      LAYERFS_TEST_INDEX: target,
      LAYERFS_TEST_PORT: String(port),
      LAYERFS_TEST_SOURCE: source,
      LAYERFS_TEST_HOLD_TRAJECTORY: holdTrajectory ? "1" : "",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  })
  let errorOutput = ""
  child.stderr.on("data", (chunk) => { errorOutput += chunk })
  const pending = new Map()
  let readyResolve
  const ready = new Promise((resolve) => { readyResolve = resolve })
  child.on("message", (message) => {
    if (message.ready) readyResolve(message)
    else pending.get(message.id)?.(message)
  })
  let nextId = 0
  const rpc = async (method, timeoutMs = 45_000) => {
    const id = ++nextId
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`test RPC timed out: ${method}; ${errorOutput}`)), timeoutMs)
      pending.set(id, (message) => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(message)
      })
      child.send({ id, method })
    })
    if (response.error) throw new Error(response.error)
    return response
  }
  const cleanup = async () => {
    if (blocker.listening) await new Promise((resolve) => blocker.close(resolve))
    if (child.exitCode === null) {
      try { await rpc("cleanup", 8000) } catch { /* ignore */ }
      const exited = new Promise((resolve) => child.once("exit", resolve))
      child.kill()
      await exited
    }
    try { stopRootDaemons(store) } catch { /* ignore */ }
    const absolute = resolve(folder)
    assert.ok(absolute.startsWith(resolve(ownTestRoot) + sep), "cleanup stays inside the fixture")
    await rm(absolute, { recursive: true, force: true })
  }
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`child failed to initialize: ${errorOutput}`)), 8000)
      ready.then((message) => { clearTimeout(timer); resolve(message) })
    })
  } catch (error) {
    await cleanup()
    throw error
  }
  return {
    cfg, store, port, rpc, cleanup,
    release: () => new Promise((resolve) => blocker.close(resolve)),
  }
}

test("retries automatically after a retired host releases the page port", async () => {
  const f = await fixture({ block: true })
  try {
    await f.rpc("provision")
    expect(await request(f.port, 400)).toBe(false)
    await delay(1200)
    await f.release()
    await until(() => request(f.port, 3000), "page must recover without another tool call", 7000)
  } finally {
    await f.cleanup()
  }
}, 30_000)

test("concurrent reused provisions wait for the trajectory check", async () => {
  const f = await fixture({ holdTrajectory: true })
  try {
    await f.rpc("provision")
    const result = await f.rpc("concurrent")
    expect(result.result.every((entry) => entry.reused)).toBe(true)
    expect(await request(f.port, 400)).toBe(false)
    await f.rpc("releaseTrajectory")
    await until(() => request(f.port, 3000), "one shared start must listen")
  } finally {
    await f.cleanup()
  }
}, 60_000)

test("an absent project store writes nothing", async () => {
  const f = await fixture()
  try {
    await delay(1400)
    await expect(access(f.store)).rejects.toThrow()
    await expect(access(join(f.store, "home"))).rejects.toThrow()
  } finally {
    await f.cleanup()
  }
}, 15_000)

test("a rejected backend initialization is not cached forever", async () => {
  const f = await fixture()
  try {
    expect((await f.rpc("backendFailure")).result.rejected).toBe(true)
    const result = await f.rpc("status")
    expect(result.result.backend).toBe("native")
    expect(result.result.projects).toEqual([])
  } finally {
    await f.cleanup()
  }
}, 20_000)
