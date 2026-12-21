import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import {
  MEI_DIR_PREFIX,
  MEI_TEMP_ROOT_NAME,
  removeMeiDir,
  removeMeiSubdirs,
  spawnAgy,
  sweepStaleMeiDirs,
} from "../platform.mjs"

test("spawnAgy isolates child TEMP/TMP/TMPDIR without naming magpie and cleans up even after SIGKILL (plugins#2821)", async () => {
  const script = `
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = process.env.TEMP;
    const mei = path.join(dir, "_MEI999999");
    fs.mkdirSync(mei, { recursive: true });
    fs.writeFileSync(path.join(mei, "runtime.dll"), "payload");
    process.stdout.write(JSON.stringify({ TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR, mei }) + "\\n");
    setInterval(() => {}, 1000);
  `
  const child = spawnAgy(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] })
  const line = await new Promise((resolve, reject) => {
    let buf = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      buf += chunk
      const idx = buf.indexOf("\n")
      if (idx >= 0) resolve(buf.slice(0, idx))
    })
    child.once("error", reject)
  })
  const info = JSON.parse(line)
  assert.equal(info.TEMP, info.TMP)
  assert.equal(info.TEMP, info.TMPDIR)
  assert.equal(path.basename(path.dirname(info.TEMP)), MEI_TEMP_ROOT_NAME)
  assert.ok(path.basename(info.TEMP).startsWith(`${MEI_DIR_PREFIX}${process.pid}-`))
  assert.equal(/magpie/i.test(info.TEMP), false, `temp dir must not name magpie: ${info.TEMP}`)
  assert.equal(fs.existsSync(info.mei), true)

  // Hard-kill the child so it cannot clean up its own _MEI* folder (simulating
  // session cancel / pool eviction / taskkill /F on Windows).
  const closed = new Promise((resolve) => child.once("close", resolve))
  child.kill("SIGKILL")
  await closed

  // Wait briefly for the async close handler to remove the isolated temp dir.
  for (let i = 0; i < 40 && fs.existsSync(info.TEMP); i++) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(fs.existsSync(info.TEMP), false, `isolated _MEI temp dir leaked after SIGKILL: ${info.TEMP}`)
})

test("spawnAgy preserves explicit caller TEMP/TMP/TMPDIR override", async () => {
  const custom = fs.mkdtempSync(path.join(os.tmpdir(), "agy-custom-tmp-"))
  try {
    const child = spawnAgy(process.execPath, ["-e", 'process.stdout.write(JSON.stringify([process.env.TEMP, process.env.TMP, process.env.TMPDIR]))'], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { TEMP: custom, TMP: custom, TMPDIR: custom },
    })
    let out = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (c) => { out += c })
    await new Promise((resolve) => child.once("close", resolve))
    assert.deepEqual(JSON.parse(out), [custom, custom, custom])
    assert.equal(fs.existsSync(custom), true, "explicit caller temp dir must not be deleted by spawnAgy")
  } finally {
    fs.rmSync(custom, { recursive: true, force: true })
  }
})

test("removeMeiDir retries transient Windows file locks (EBUSY/EPERM/ENOTEMPTY)", async () => {
  let calls = 0
  await removeMeiDir("/fake/dir", {
    attempts: 4,
    baseDelayMs: 1,
    rm: async () => {
      calls++
      if (calls < 3) throw Object.assign(new Error("busy"), { code: calls === 1 ? "EBUSY" : "EPERM" })
    },
  })
  assert.equal(calls, 3)
})

test("sweepStaleMeiDirs removes dead-host dirs and preserves live-host and unrelated dirs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mei-sweep-"))
  try {
    const dead = path.join(root, `${MEI_DIR_PREFIX}999991-abc`)
    const live = path.join(root, `${MEI_DIR_PREFIX}999992-def`)
    const self = path.join(root, `${MEI_DIR_PREFIX}${process.pid}-ghi`)
    const other = path.join(root, "unrelated-dir")
    for (const d of [dead, live, self, other]) {
      fs.mkdirSync(path.join(d, "_MEI12345"), { recursive: true })
    }
    const removed = await sweepStaleMeiDirs(root, {
      currentPid: process.pid,
      exists: (pid) => pid === 999992,
    })
    assert.equal(removed, 1)
    assert.equal(fs.existsSync(dead), false)
    assert.equal(fs.existsSync(live), true)
    assert.equal(fs.existsSync(self), true)
    assert.equal(fs.existsSync(other), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("removeMeiSubdirs removes only _MEI* folders inside a shared media workspace", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "agy-media-ws-"))
  try {
    fs.mkdirSync(path.join(ws, "_MEI54321"), { recursive: true })
    fs.writeFileSync(path.join(ws, "_MEI54321", "lib.dll"), "x")
    fs.writeFileSync(path.join(ws, "AGENTS.md"), "keep")
    await removeMeiSubdirs(ws)
    assert.equal(fs.existsSync(path.join(ws, "_MEI54321")), false)
    assert.equal(fs.existsSync(path.join(ws, "AGENTS.md")), true)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})
