import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCli } from "../lib/cli.mjs"
import { createProfile } from "../lib/profiles.mjs"

const dirs = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test("colab exec is given magpie's deadline as its idle limit, not its 30-second default", async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const profile = createProfile({ name: "work", root })
  const spawned = []
  const cli = createCli({
    colabBin: "/fake/colab",
    spawn(bin, args) {
      spawned.push({ bin, args })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stderr.setEncoding = () => {}
      child.stdin = { write() {}, end() { queueMicrotask(() => child.emit("close", 0)) } }
      child.kill = () => {}
      return child
    },
  })
  await cli.exec(profile, "magpie-work-t4-small", "print(1)", { timeoutMs: 20 * 60_000 })
  expect(spawned).toEqual([{
    bin: "/fake/colab",
    args: ["--auth", "adc", "--config", profile.sessionsFile, "exec", "-s", "magpie-work-t4-small", "--timeout", "1200"],
  }])
})
