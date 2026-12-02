// A parked session names the folder it ran in, and the temp dir is shared:
// another local user can re-create that name once the folder is gone, with
// symlinks where the bridge writes. resumeWorkspace takes only a real folder
// of the bridge's own user, write-protected from everyone else.
//
// bun test ./workspace-resume.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createBridgeKit } from "./testkit.mjs"

globalThis.fetch = () => { throw new Error("offline fixture") }

async function withResume(fn) {
  const kit = await createBridgeKit({})
  try {
    // the module's os.tmpdir() is this folder, unresolved; compare as given
    const tmpdir = kit.tmp
    const resume = kit.module.__agyTestResumeWorkspace
    return await fn(resume, tmpdir)
  } finally {
    await kit.dispose()
  }
}

const unix = process.platform !== "win32"

function trySymlink(target, link) {
  try {
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : undefined)
    return true
  } catch {
    return false
  }
}

test("resumeWorkspace: a folder that is gone is resumed as its name, one that exists must be owned", async () => {
  await withResume((resume, tmpdir) => {
    const name = "magpie-agy-bridge-abc123"
    const target = path.join(tmpdir, name)
    // gone: the bridge makes it again on resume, ownership its own
    assert.equal(resume(target), target)
    // a real private folder of this user
    fs.mkdirSync(target, { mode: 0o700 })
    assert.equal(resume(target), target)
    fs.rmSync(target, { recursive: true, force: true })
  })
})

test("resumeWorkspace: a symlink at the folder's name is never resumed", { skip: !unix }, async () => {
  await withResume((resume, tmpdir) => {
    const name = "magpie-agy-bridge-lnk123"
    const target = path.join(tmpdir, name)
    const elsewhere = fs.mkdtempSync(path.join(tmpdir, "attacker-"))
    fs.chmodSync(elsewhere, 0o777)
    if (!trySymlink(elsewhere, target)) return
    assert.equal(resume(target), null, "the symlink is not the bridge's folder")
    fs.rmSync(target, { force: true })
  })
})

test("resumeWorkspace: a folder open to the group or the world is not resumed", { skip: !unix }, async () => {
  await withResume((resume, tmpdir) => {
    const name = "magpie-agy-bridge-wde456"
    const target = path.join(tmpdir, name)
    fs.mkdirSync(target, { mode: 0o777 })
    assert.equal(resume(target), null, "a group/world-writable folder is not the bridge's")
    fs.chmodSync(target, 0o700)
    fs.rmSync(target, { recursive: true, force: true })
  })
})

test("resumeWorkspace: anything outside the temp dir or with another name is not resumed", async () => {
  await withResume((resume, tmpdir) => {
    const named = path.join(tmpdir, "magpie-agy-bridge-ok1234")
    fs.mkdirSync(named, { mode: 0o700 })
    assert.equal(resume(path.join(tmpdir, "..", path.basename(tmpdir), "magpie-agy-bridge-ok1234") + "x"), null)
    assert.equal(resume(path.join(tmpdir, "magpie-agy-bridge-ok12345")), null, "names longer than six base62 chars")
    assert.equal(resume(path.join(os.homedir(), "magpie-agy-bridge-ok1234")), null, "outside the temp dir")
    assert.equal(resume(named), named)
    fs.rmSync(named, { recursive: true, force: true })
  })
})

test("resumeWorkspace: a file where the folder was is not resumed", { skip: !unix }, async () => {
  await withResume((resume, tmpdir) => {
    const name = "magpie-agy-bridge-fil789"
    const target = path.join(tmpdir, name)
    fs.writeFileSync(target, "")
    assert.equal(resume(target), null)
    fs.rmSync(target, { force: true })
  })
})
