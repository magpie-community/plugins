// agy keeps every session it opens in its folder's conversations/ and
// brain/, and nothing removed them: the sessions the bridge opened piled up
// past any use, GBs a day under constant use (plugins#2024). The bridge now
// writes down each session it opens and removes those, and only those, once
// they are past the retention, not held and not parked. agy's folder can be
// the user's own ~/.gemini, so nothing goes by its age alone.
//
// bun test ./history-gc.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HISTORY_TTL_ENV, historyTtlMs, MADE_SESSIONS_FILE, pruneHistory, readMade, recordSessions } from "../history-gc.mjs"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const HOUR = 60 * 60 * 1000
const TTL = 48 * HOUR
const NOW = Date.now()
const OLD = NOW - 30 * 24 * HOUR
const GEMINI_DIR_HELP = "Usage of acp:\n  --gemini-dir\n    \tPath where Gemini files are stored (default .gemini)\n  --include-default-customizations\n    \tInclude default customizations (default true)\n"

function scratch() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-history-gc-")))
  const agyDir = path.join(tmp, "gemini", "antigravity-cli")
  fs.mkdirSync(path.join(agyDir, "conversations"), { recursive: true })
  fs.mkdirSync(path.join(agyDir, "brain"), { recursive: true })
  return { tmp, agyDir, file: path.join(tmp, "state", MADE_SESSIONS_FILE), done: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

const old = (at, when = OLD) => fs.utimesSync(at, new Date(when), new Date(when))

// a session as agy leaves it: its store, the store's side files and its
// brain folder, every one written long ago
function session(agyDir, id, when = OLD) {
  const made = []
  for (const name of [`${id}.pb`, `${id}.pb.bak`]) {
    const at = path.join(agyDir, "conversations", name)
    fs.writeFileSync(at, `store of ${id}`)
    made.push(at)
  }
  const brain = path.join(agyDir, "brain", id)
  fs.mkdirSync(path.join(brain, ".system_generated", "steps", "3"), { recursive: true })
  fs.writeFileSync(path.join(brain, ".system_generated", "steps", "3", "output.txt"), "spilled")
  fs.writeFileSync(path.join(brain, "task.md"), "plan")
  for (const at of [...made, path.join(brain, ".system_generated", "steps", "3", "output.txt"), path.join(brain, "task.md"), brain]) old(at, when)
  return [...made, brain]
}

function writeMade(file, sessions, prunedAt = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, prunedAt, sessions }))
}

const exists = (at) => {
  try { fs.lstatSync(at); return true } catch { return false }
}
const prune = (file, held = new Set(), ttlMs = TTL, now = NOW) => pruneHistory({ file, ttlMs, held: async () => held, now })

test("an expired session the bridge opened is removed, the user's own old conversation is kept", async () => {
  const s = scratch()
  try {
    const mine = session(s.agyDir, "bridge-1")
    // the user's own agy conversation, older than any of the bridge's
    const theirs = session(s.agyDir, "user-1", OLD - 300 * 24 * HOUR)
    const loose = path.join(s.agyDir, "conversations", "notes.txt")
    fs.writeFileSync(loose, "the user's")
    old(loose, OLD - 300 * 24 * HOUR)
    writeMade(s.file, { "bridge-1": { dir: s.agyDir, at: NOW - TTL - HOUR } })
    const result = await prune(s.file)
    assert.deepEqual(result.removed, ["bridge-1"])
    for (const at of mine) assert.equal(exists(at), false, at)
    for (const at of [...theirs, loose]) assert.equal(exists(at), true, at)
    // what is gone is no longer written down; the file says when it ran
    const made = await readMade(s.file)
    assert.deepEqual(made.sessions, {})
    assert.equal(made.prunedAt, NOW)
  } finally {
    s.done()
  }
})

test("a session within the retention, written to since, or with removal off is kept", async () => {
  const s = scratch()
  try {
    const recent = session(s.agyDir, "recent")
    const touched = session(s.agyDir, "touched")
    // carried on in agy itself after the bridge last used it
    old(touched[0], NOW - HOUR)
    writeMade(s.file, {
      recent: { dir: s.agyDir, at: NOW - TTL + HOUR },
      touched: { dir: s.agyDir, at: NOW - TTL - HOUR },
    })
    assert.equal((await prune(s.file, new Set(), 0)).ran, false)
    const result = await prune(s.file)
    assert.deepEqual(result.removed, [])
    assert.deepEqual(result.kept, ["touched"])
    for (const at of [...recent, ...touched]) assert.equal(exists(at), true, at)
    assert.deepEqual(Object.keys((await readMade(s.file)).sessions).sort(), ["recent", "touched"])
    // once an hour at most
    assert.equal((await prune(s.file, new Set(), TTL, NOW + HOUR - 1)).why, "recent")
  } finally {
    s.done()
  }
})

test("sessions an agy holds or that are parked are kept", async () => {
  const s = scratch()
  try {
    const active = session(s.agyDir, "active")
    const parked = session(s.agyDir, "parked")
    const free = session(s.agyDir, "free")
    const at = NOW - TTL - HOUR
    writeMade(s.file, { active: { dir: s.agyDir, at }, parked: { dir: s.agyDir, at }, free: { dir: s.agyDir, at } })
    const result = await prune(s.file, new Set(["active", "parked"]))
    assert.deepEqual(result.removed, ["free"])
    for (const p of [...active, ...parked]) assert.equal(exists(p), true, p)
    for (const p of free) assert.equal(exists(p), false, p)
  } finally {
    s.done()
  }
})

test("a link out of agy's folder is neither followed nor removed", async () => {
  const s = scratch()
  try {
    const outside = path.join(s.tmp, "outside")
    fs.mkdirSync(path.join(outside, "dir"), { recursive: true })
    fs.writeFileSync(path.join(outside, "store.pb"), "elsewhere")
    fs.writeFileSync(path.join(outside, "dir", "keep.txt"), "elsewhere")
    // as old as the rest: nothing but where they are keeps them
    for (const at of ["store.pb", "dir/keep.txt", "dir"]) old(path.join(outside, at))
    // the session's own entries are links out
    fs.symlinkSync(path.join(outside, "store.pb"), path.join(s.agyDir, "conversations", "linked.pb"))
    fs.symlinkSync(path.join(outside, "dir"), path.join(s.agyDir, "brain", "linked"))
    // a real brain folder with a link out inside it
    const nested = session(s.agyDir, "nested")
    fs.symlinkSync(path.join(outside, "dir"), path.join(s.agyDir, "brain", "nested", "out"))
    old(path.join(s.agyDir, "brain", "nested"))
    // a second folder whose conversations/ itself points out
    const other = path.join(s.tmp, "other", "antigravity-cli")
    fs.mkdirSync(other, { recursive: true })
    fs.symlinkSync(outside, path.join(other, "conversations"))
    fs.writeFileSync(path.join(outside, "escaped.pb"), "elsewhere")
    old(path.join(outside, "escaped.pb"))
    const at = NOW - TTL - HOUR
    writeMade(s.file, { linked: { dir: s.agyDir, at }, nested: { dir: s.agyDir, at }, escaped: { dir: other, at } })
    await prune(s.file)
    assert.equal(fs.readFileSync(path.join(outside, "store.pb"), "utf8"), "elsewhere")
    assert.equal(fs.readFileSync(path.join(outside, "dir", "keep.txt"), "utf8"), "elsewhere")
    assert.equal(fs.readFileSync(path.join(outside, "escaped.pb"), "utf8"), "elsewhere")
    assert.equal(fs.lstatSync(path.join(s.agyDir, "conversations", "linked.pb")).isSymbolicLink(), true)
    assert.equal(fs.lstatSync(path.join(s.agyDir, "brain", "linked")).isSymbolicLink(), true)
    for (const p of nested) assert.equal(exists(p), false, p)
  } finally {
    s.done()
  }
})

test("a record or parked sessions that can't be read remove nothing", async () => {
  const s = scratch()
  try {
    const files = session(s.agyDir, "bridge-1")
    const entry = { "bridge-1": { dir: s.agyDir, at: NOW - TTL - HOUR } }
    fs.mkdirSync(path.dirname(s.file), { recursive: true })
    for (const bad of ["{\"version\":1,\"sessions\":{\"bridge-1\"", "", "[]", "{\"version\":2,\"sessions\":{}}"]) {
      fs.writeFileSync(s.file, bad)
      assert.equal((await prune(s.file)).ran, false, bad)
      assert.equal(fs.readFileSync(s.file, "utf8"), bad)
    }
    fs.rmSync(s.file)
    fs.mkdirSync(s.file)
    assert.equal((await prune(s.file)).ran, false)
    fs.rmSync(s.file, { recursive: true })
    // the parked sessions can't be told
    writeMade(s.file, entry)
    const unknown = await pruneHistory({ file: s.file, ttlMs: TTL, now: NOW, held: async () => { throw new Error("unreadable") } })
    assert.equal(unknown.ran, false)
    for (const p of files) assert.equal(exists(p), true, p)
    assert.deepEqual((await readMade(s.file)).sessions, entry)
  } finally {
    s.done()
  }
})

test("only sessions opened are written down; a resume moves one on", async () => {
  const s = scratch()
  try {
    await recordSessions(s.file, new Map([["made-1", { dir: s.agyDir, at: 10 }], ["../up", { dir: s.agyDir, at: 10 }], ["rel", { dir: "relative", at: 10 }]]))
    // a resume of an id never written down (not the bridge's) adds nothing
    await recordSessions(s.file, new Map([["made-1", { dir: null, at: 20 }], ["users-own", { dir: null, at: 20 }]]))
    assert.deepEqual((await readMade(s.file)).sessions, { "made-1": { dir: s.agyDir, at: 20 } })
  } finally {
    s.done()
  }
})

// plugins#2059: a quota read agy -p refuses starts agy acp for the tier
// (usage.mjs's servedQuota), and its session/new leaves a session too.
// test/usage.mjs checks that its id and folder are handed to onSession;
// this checks that the bridge's usage reader hands them to noteSession.
test("the usage reader hands the session it opens for the tier to the record", () => {
  const source = fs.readFileSync(new URL("../index.mjs", import.meta.url), "utf8")
  const call = source.match(/createUsageReader\(findAgy, \{[^\n]*\}\)/)
  assert.ok(call, "index.mjs's createUsageReader call not found")
  assert.match(call[0], /\bonSession: noteSession\b/)
})

test("the retention: max(48h, twice the resume time), its env and option, 0 off", () => {
  assert.equal(historyTtlMs({}, {}, 6 * HOUR), 48 * HOUR)
  assert.equal(historyTtlMs({}, {}, 30 * HOUR), 60 * HOUR)
  assert.equal(historyTtlMs({ [HISTORY_TTL_ENV]: "0" }, {}, 6 * HOUR), 0)
  assert.equal(historyTtlMs({ [HISTORY_TTL_ENV]: String(100 * HOUR) }, { history_ttl_ms: 0 }, 6 * HOUR), 100 * HOUR)
  assert.equal(historyTtlMs({}, { history_ttl_ms: 0 }, 6 * HOUR), 0)
  assert.equal(historyTtlMs({}, { historyTtlMs: 72 * HOUR }, 6 * HOUR), 72 * HOUR)
  // never under the time a parked session can be resumed
  assert.equal(historyTtlMs({ [HISTORY_TTL_ENV]: String(HOUR) }, {}, 6 * HOUR), 6 * HOUR)
  assert.equal(historyTtlMs({ [HISTORY_TTL_ENV]: "soon" }, {}, 6 * HOUR), 48 * HOUR)
})

test("the bridge writes down the session a turn opens and removes it once it is past use", async () => {
  const kit = await createBridgeKit({ acpHelp: GEMINI_DIR_HELP })
  kit.defaultPrompt = async (agent) => {
    await agent.text("done")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "a" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    await kit.module.madeSessionsSettled()
    const stateDir = path.join(kit.tmp, "state", "magpie-agy-bridge")
    const agyDir = path.join(stateDir, "agy-home", "antigravity-cli")
    const file = path.join(stateDir, MADE_SESSIONS_FILE)
    const made = await readMade(file)
    assert.deepEqual(Object.keys(made.sessions), ["fake-session-1"])
    assert.equal(made.sessions["fake-session-1"].dir, agyDir)
    fs.mkdirSync(path.join(agyDir, "conversations"), { recursive: true })
    fs.mkdirSync(path.join(agyDir, "brain"), { recursive: true })
    const start = kit.clock.now()
    const files = session(agyDir, "fake-session-1", start - HOUR)
    const theirs = session(agyDir, "not-the-bridges", start - 300 * 24 * HOUR)
    // its agy holds it
    kit.clock.advance(TTL + HOUR)
    assert.equal((await kit.module.pruneMadeSessions()).ran, true)
    for (const p of files) assert.equal(exists(p), true, p)
    // its agy gone, it is parked and can be resumed
    for (const proc of [...kit.module.__agyTestAllProcs]) await proc.stop().catch(() => {})
    fs.writeFileSync(path.join(stateDir, "sessions.json"), JSON.stringify({ version: 1, entries: [{ key: "elsewhere", sessionId: "fake-session-1", at: kit.clock.now() }] }))
    kit.clock.advance(HOUR)
    assert.equal((await kit.module.pruneMadeSessions()).ran, true)
    for (const p of files) assert.equal(exists(p), true, p)
    // past the time it could be resumed, but the parked sessions can't be read
    kit.clock.advance(6 * HOUR)
    for (const bad of ["{\"version\":1,\"entr", JSON.stringify({ version: 2, entries: [] }), JSON.stringify({ version: 1, entries: {} })]) {
      fs.writeFileSync(path.join(stateDir, "sessions.json"), bad)
      assert.equal((await kit.module.pruneMadeSessions()).ran, false, bad)
      for (const p of files) assert.equal(exists(p), true, p)
    }
    // now it goes
    fs.writeFileSync(path.join(stateDir, "sessions.json"), JSON.stringify({ version: 1, entries: [] }))
    const result = await kit.module.pruneMadeSessions()
    assert.deepEqual(result.removed, ["fake-session-1"])
    for (const p of files) assert.equal(exists(p), false, p)
    for (const p of theirs) assert.equal(exists(p), true, p)
  } finally {
    await kit.dispose()
  }
})
