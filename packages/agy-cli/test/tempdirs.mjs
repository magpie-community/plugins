// A one-off agy's folder is its working directory, which Windows doesn't let
// anyone delete while it runs: deleted right after the kill, one more
// agy-models-XXXXXX stayed in the temp folder with every model check.
//
// bun test ./tempdirs.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { removeTempDir, sweepTempDirs } from "../tempdirs.mjs"
import { BASE_MODEL_ROWS, createBridgeKit, modelsOutput } from "./testkit.mjs"

const HOUR = 60 * 60 * 1000

function scratch(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zz-tempdirs-")))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  return tmp
}

function folder(tmp, name, age = 0) {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, "agy.log"), "x")
  const at = new Date(Date.now() - age)
  fs.utimesSync(dir, at, at)
  return dir
}

function running() {
  const child = new EventEmitter()
  child.pid = 4242
  child.exitCode = null
  child.signalCode = null
  child.end = () => { child.exitCode = 0; child.emit("exit", 0, null) }
  return child
}

// heldWhile has fs.promises.rm refuse as Windows does while held() is true.
function heldWhile(t, held, code = "EBUSY") {
  const real = fs.promises.rm
  const calls = { n: 0 }
  fs.promises.rm = async (...args) => {
    calls.n++
    if (held(calls.n)) throw Object.assign(new Error(`${code}: resource busy or locked`), { code })
    return real(...args)
  }
  t.after(() => { fs.promises.rm = real })
  return calls
}

test("the folder is deleted once its agy has ended, not before", async (t) => {
  const dir = folder(scratch(t), "agy-models-abc123")
  const child = running()
  const calls = heldWhile(t, () => child.exitCode === null)
  const removed = removeTempDir(dir, child, { exitMs: 60_000, tries: 1 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.n, 0, "asked while agy still ran in it")
  assert.ok(fs.existsSync(dir))
  child.end()
  await removed
  assert.equal(fs.existsSync(dir), false)
  assert.equal(calls.n, 1)
})

test("a folder still held a moment after the end is asked for again", async (t) => {
  for (const code of ["EBUSY", "EPERM", "ENOTEMPTY"]) {
    await t.test(code, async (t) => {
      const dir = folder(scratch(t), "agy-models-abc123")
      const child = running()
      child.end()
      const calls = heldWhile(t, (n) => n < 4, code)
      await removeTempDir(dir, child, { stepMs: 1 })
      assert.equal(fs.existsSync(dir), false)
      assert.equal(calls.n, 4)
    })
  }
})

test("it gives up without throwing, and an agy that never ends is not waited for", async (t) => {
  const dir = folder(scratch(t), "agy-models-abc123")
  const calls = heldWhile(t, () => true)
  await removeTempDir(dir, running(), { exitMs: 5, tries: 3, stepMs: 1 })
  assert.equal(calls.n, 3)
  assert.ok(fs.existsSync(dir))
  await removeTempDir("", running())
  await removeTempDir(null)
  assert.equal(calls.n, 3)
})

test("another error is not asked again", async (t) => {
  const dir = folder(scratch(t), "agy-models-abc123")
  const calls = heldWhile(t, () => true, "EINVAL")
  await removeTempDir(dir, undefined, { stepMs: 1 })
  assert.equal(calls.n, 1)
})

test("a sweep takes only folders with our names that nothing touched for an hour", async (t) => {
  const tmp = scratch(t)
  const old = ["agy-models-abc123", "magpie-agy-models-Zz09aB", "agy-search-000000"].map((n) => folder(tmp, n, 2 * HOUR))
  const kept = [
    folder(tmp, "agy-models-young1", HOUR / 2),
    folder(tmp, "agy-models-", 2 * HOUR),
    folder(tmp, "agy-models-abc1234", 2 * HOUR),
    folder(tmp, "agy-models-notes2.txt", 2 * HOUR),
    folder(tmp, "my-agy-models-abc123", 2 * HOUR),
    folder(tmp, "agy-bridge-abc123", 2 * HOUR),
  ]
  const file = path.join(tmp, "agy-models-file12")
  fs.writeFileSync(file, "x")
  fs.utimesSync(file, new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR))
  await sweepTempDirs(tmp, ["agy-models-", "magpie-agy-models-", "agy-search-"])
  for (const dir of old) assert.equal(fs.existsSync(dir), false, dir)
  for (const dir of [...kept, file]) assert.ok(fs.existsSync(dir), dir)
  await sweepTempDirs(path.join(tmp, "not-there"), ["agy-models-"])
})

test("a folder the sweep can't delete doesn't keep the others", async (t) => {
  const tmp = scratch(t)
  const dirs = ["agy-models-aaaaaa", "agy-models-bbbbbb", "agy-models-cccccc"].map((n) => folder(tmp, n, 2 * HOUR))
  heldWhile(t, (n) => n === 1)
  await sweepTempDirs(tmp, ["agy-models-"])
  assert.equal(dirs.filter((dir) => fs.existsSync(dir)).length, 1)
})

test("a refresh of the models leaves no folder, and takes the ones left before", async (t) => {
  const tmp = scratch(t)
  const left = ["agy-models-abc123", "magpie-agy-models-abc123", "agy-search-abc123", "magpie-agy-search-abc123", "magpie-agy-usage-abc123"]
  for (const name of left) folder(tmp, name, 20 * 365 * 24 * HOUR) // old by the kit's clock too: it stands at 2026-11-04
  const kit = await createBridgeKit({
    tmpdir: tmp,
    modelsBehavior: { stdout: modelsOutput(BASE_MODEL_ROWS) },
    offeredModels: [["gemini-4-argon-high", "Gemini 4 Argon (High)"]],
  })
  try {
    await kit.refresh()
    assert.equal(kit.acpSpawns.length, 1)
    const ours = () => fs.readdirSync(tmp).filter((name) => /^(magpie-)?agy-(models|search|usage)-/.test(name))
    for (let i = 0; i < 500 && ours().length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(ours(), [])
  } finally {
    await kit.dispose()
  }
})
