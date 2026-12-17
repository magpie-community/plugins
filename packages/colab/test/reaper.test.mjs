import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createProfile } from "../lib/profiles.mjs"
import { reap } from "../lib/reaper.mjs"

const dirs = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function stateRoot() {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-reaper-"))
  dirs.push(root)
  return root
}

test("a past deadline stops once and removes the state file", async () => {
  const root = await stateRoot()
  const stateFile = join(root, "state.json")
  await writeFile(stateFile, JSON.stringify({ deadline: 900, pid: 1 }))
  let stops = 0
  const result = await reap({ stateFile, stop: () => { stops++ }, now: () => 1000 })
  expect(result).toBe("stopped")
  expect(stops).toBe(1)
  expect(existsSync(stateFile)).toBe(false)
})

test("a missing state file is gone and does not stop", async () => {
  const root = await stateRoot()
  let stops = 0
  const result = await reap({ stateFile: join(root, "missing.json"), stop: () => { stops++ } })
  expect(result).toBe("gone")
  expect(stops).toBe(0)
})

test("a future deadline stops when fake time reaches it", async () => {
  const root = await stateRoot()
  const stateFile = join(root, "state.json")
  await writeFile(stateFile, JSON.stringify({ deadline: 100, pid: 1 }))
  let time = 0
  let stops = 0
  const result = await reap({
    stateFile,
    stop: () => { stops++ },
    now: () => time,
    sleep: async (ms) => { time += ms },
    pollMs: 40,
  })
  expect(result).toBe("stopped")
  expect(time).toBe(100)
  expect(stops).toBe(1)
})

test("a rewritten later deadline is not stopped early", async () => {
  const root = await stateRoot()
  const stateFile = join(root, "state.json")
  await writeFile(stateFile, JSON.stringify({ deadline: 100, pid: 1 }))
  let time = 0
  let moved = false
  const stopTimes = []
  const result = await reap({
    stateFile,
    stop: () => { stopTimes.push(time) },
    now: () => time,
    sleep: async (ms) => {
      if (!moved) {
        moved = true
        await writeFile(stateFile, JSON.stringify({ deadline: 200, pid: 1 }))
      }
      time += ms
    },
    pollMs: 40,
  })
  expect(result).toBe("stopped")
  expect(stopTimes).toEqual([200])
})

test("the reaper entrypoint runs colab stop in a real child process", async () => {
  const root = await stateRoot()
  const profile = createProfile({ name: "work", root })
  const session = "magpie-test-session"
  const stateFile = join(profile.dir, "runtimes", `${session}.json`)
  await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 })
  await writeFile(stateFile, JSON.stringify({ deadline: Date.now() - 1000, pid: process.pid }))
  const log = join(root, "colab-args.log")
  const colabBin = join(root, "colab")
  await writeFile(colabBin, `#!/bin/sh\necho "$@" >> '${log}'\n`)
  await chmod(colabBin, 0o755)
  const reaperPath = join(dirname(dirname(fileURLToPath(import.meta.url))), "lib", "reaper.mjs")
  const payload = {
    stateFile,
    session,
    profile: {
      name: profile.name,
      cloudsdkConfig: profile.cloudsdkConfig,
      adcFile: profile.adcFile,
      sessionsFile: profile.sessionsFile,
    },
    colabBin,
  }
  const child = spawn(process.execPath, [reaperPath, JSON.stringify(payload)], { stdio: ["ignore", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => { stderr += chunk })
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`reaper child timed out: ${stderr}`))
    }, 5000)
    child.on("error", reject)
    child.on("close", (status) => {
      clearTimeout(timer)
      resolve(status)
    })
  })
  expect(code).toBe(0)
  expect(stderr).toBe("")
  const args = await readFile(log, "utf8")
  expect(args).toContain(`--auth adc --config ${profile.sessionsFile} stop -s ${session}`)
  expect(existsSync(stateFile)).toBe(false)
})
