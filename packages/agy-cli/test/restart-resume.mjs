// A new agy, on its first session, resumes every conversation its folder's
// antigravity-cli/jetbox_summaries_proto.pb lists as running ("[Notice] All
// your background tasks have been stopped due to server restart"), with a
// model call of that conversation's whole context. The bridge's agys share a
// folder, and a conversation waiting for its client's tool result is running
// there, so every agy started meanwhile sent it again uncached, and the
// bridge read that call as the conversation's own (liuyuexue2020 on X: 14.7%
// cached).
//
// 0.1.207 put a folder where the file goes. But the file is also agy's cache
// of every conversation's summary: without it each new agy read every
// conversation's store again (tmr11235 on X: 4,162 conversations, 6.35 GB,
// ~400s at ~1550% CPU per agy, "cached 0"). Now the file stays, and the
// conversations that would be resumed are taken out of it before an agy's
// first session. Seen with agy 1.5.24: with a running entry taken out, B's
// new agy sent nothing of A's; with the file there, a second agy start read
// "cached 400, restored 0" in 2ms where the folder read all 400 again.
//
// bun test ./restart-resume.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { MESSAGES_URL, baseBody, createBridgeKit, readSse, sleep } from "./testkit.mjs"
import { quietSummariesState } from "../index.mjs"

const GEMINI_DIR_HELP = "Usage of acp:\n  --gemini-dir\n    \tPath where Gemini files are stored (default .gemini)\n  --include-default-customizations\n    \tInclude default customizations (default true)\n"
const SUMMARIES = path.join("antigravity-cli", "jetbox_summaries_proto.pb")

// protobuf wire bytes, as agy writes SummariesState
const varint = (n) => {
  const out = []
  while (n >= 0x80) { out.push((n % 128) | 0x80); n = Math.floor(n / 128) }
  out.push(n)
  return Buffer.from(out)
}
const num = (field, value) => Buffer.concat([varint(field * 8), varint(value)])
const bytes = (field, value) => {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(value)
  return Buffer.concat([varint(field * 8 + 2), varint(body.length), body])
}
// CascadeTrajectorySummary: 1 summary (title), 5 status, 21 not_fully_idle,
// 29 background_task_count, 30 has_running_subagents
const summary = (id, { status = 1, notFullyIdle = 0, background = 0, subagents = 0 } = {}) => bytes(1, Buffer.concat([
  bytes(1, id),
  bytes(2, Buffer.concat([bytes(1, `title of ${id}`), num(5, status), ...(notFullyIdle ? [num(21, 1)] : []),
    ...(background ? [num(29, background)] : []), ...(subagents ? [num(30, 1)] : [])])),
]))
const modTime = (id) => bytes(2, Buffer.concat([bytes(1, id), num(2, 1764900000)]))
const state = (...parts) => Buffer.concat(parts)

// the conversation ids a summaries file lists
function listed(buf) {
  const ids = []
  for (let at = 0; at < buf.length;) {
    const tag = buf[at++]
    let length = 0, scale = 1
    for (;;) { const b = buf[at++]; length += (b & 0x7f) * scale; if (b < 0x80) break; scale *= 128 }
    const entry = buf.subarray(at, at + length)
    at += length
    if (tag === 0x0a) ids.push(entry.subarray(2, 2 + entry[1]).toString())
  }
  return ids
}

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try { return await fn(kit) } finally { await kit.dispose() }
}

// what the summaries file was when each agy's first prompt came in, so
// after agy started and opened its session
function answer(kit, folder) {
  const seen = []
  kit.defaultPrompt = async (agent) => {
    let kind = "none"
    try {
      const at = path.join(folder(), SUMMARIES)
      kind = fs.lstatSync(at).isDirectory() ? "folder" : listed(fs.readFileSync(at))
    } catch {}
    seen.push(kind)
    await agent.text("done")
    return { stopReason: "end_turn" }
  }
  return seen
}

const write = (folder, buf) => {
  fs.mkdirSync(path.join(folder, "antigravity-cli"), { recursive: true })
  fs.writeFileSync(path.join(folder, SUMMARIES), buf)
}

test("only the conversations a new agy would resume leave the bridge's summaries file", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const own = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "agy-home")
    write(own, state(summary("idle-1"), summary("running", { status: 2, notFullyIdle: 1 }), summary("canceling", { status: 3 }),
      summary("busy", { status: 4 }), summary("waiting", { notFullyIdle: 1 }), summary("tasks", { background: 2 }),
      summary("subagents", { subagents: 1 }), summary("unset", { status: 0 }), modTime("idle-1"), modTime("running")))
    const seen = answer(kit, () => own)
    for (const user of ["conv-a", "conv-b"]) {
      const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: "hello " + user }] })))
      assert.equal(reply.stopReason, "end_turn")
    }
    assert.equal(kit.acpSpawns.length, 2)
    for (const spawn of kit.acpSpawns) assert.equal(spawn.args[spawn.args.indexOf("--gemini-dir") + 1], own)
    assert.deepEqual(seen, [["idle-1", "unset"], ["idle-1", "unset"]])
    const left = fs.readFileSync(path.join(own, SUMMARIES))
    // the rest as agy wrote it: the kept entries' bytes and their mod times
    assert.deepEqual(left, state(summary("idle-1"), summary("unset", { status: 0 }), modTime("idle-1")))
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(own, SUMMARIES)).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(path.join(own, "antigravity-cli")), ["jetbox_summaries_proto.pb"])
  })
})

test("the folder 0.1.207 to 0.1.213 put where the summaries file goes is taken away", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const own = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "agy-home")
    fs.mkdirSync(path.join(own, SUMMARIES), { recursive: true })
    fs.mkdirSync(path.join(own, "antigravity-cli", "conversations"), { recursive: true })
    fs.writeFileSync(path.join(own, "antigravity-cli", "conversations", "c.db"), "a conversation")
    const seen = answer(kit, () => own)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "conv-a" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    // agy writes the file again; the conversations stay where they were
    assert.deepEqual(seen, ["none"])
    assert.equal(fs.readFileSync(path.join(own, "antigravity-cli", "conversations", "c.db"), "utf8"), "a conversation")
  })
})

test("a file that isn't one agy wrote, or lists nothing to resume, is left as it is", () => {
  assert.equal(quietSummariesState(Buffer.from("not a summaries file at all")), null)
  assert.equal(quietSummariesState(state(summary("a"), summary("b"), modTime("a"))), null)
  assert.equal(quietSummariesState(Buffer.alloc(0)), null)
  // cut off mid-entry: unknown, kept
  const whole = state(summary("a"), summary("b", { status: 2 }))
  assert.equal(quietSummariesState(whole.subarray(0, whole.length - 3)), null)
  // a field agy adds later is kept
  const later = state(summary("a"), summary("b", { status: 2 }), num(7, 3))
  assert.deepEqual(quietSummariesState(later).state, state(summary("a"), num(7, 3)))
})

test("another account's agy finds no running conversation in its summaries file either", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const home = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "accounts", "accountb1")
    write(path.join(home, ".gemini"), state(summary("idle"), summary("running", { status: 2 })))
    const seen = answer(kit, () => path.join(home, ".gemini"))
    const b = await kit.plugin.auth.loader(async () => ({ type: "oauth", metadata: { agyHome: "accountb1" } }))
    const reply = await readSse(await b.fetch(MESSAGES_URL, { method: "POST",
      body: JSON.stringify(baseBody({ metadata: { user_id: "conv-b" }, messages: [{ role: "user", content: "hello" }] })) }))
    assert.equal(reply.stopReason, "end_turn")
    assert.match(kit.acpSpawns.at(-1).env.HOME ?? "", /accountb1$/)
    assert.deepEqual(seen, [["idle"]])
  })
})

test("a spare's summaries file is read again when a conversation takes it", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP, env: { AGY_BRIDGE_SPARE: "1" } }, async (kit) => {
    const own = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "agy-home")
    const seen = answer(kit, () => own)
    await readSse(await kit.request(baseBody({ system: "conversation 1", messages: [{ role: "user", content: "open 1" }] })))
    // wait for the state, never a duration; the cap only bounds a hang
    const started = Date.now()
    while (kit.initialized !== 2) {
      if (Date.now() - started > 20_000) throw new Error("no spare")
      await sleep(5)
    }
    // conversation 1's agy writes its conversation as running after the
    // spare started
    write(own, state(summary("one", { status: 2, notFullyIdle: 1 }), summary("old")))
    await readSse(await kit.request(baseBody({ system: "conversation 2", messages: [{ role: "user", content: "open 2" }] })))
    assert.deepEqual(kit.acpLog.filter((entry) => entry.method === "session/new").map((entry) => entry.spawn).slice(0, 2), [0, 1])
    assert.deepEqual(seen.at(-1), ["old"])
  })
})

test("agy on the user's own ~/.gemini keeps its summaries file: it lists the user's conversations", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const gemini = path.join(kit.env.HOME, ".gemini")
    // agy's sign-in in a file (no keyring): agy stays on ~/.gemini (#1165)
    fs.mkdirSync(path.join(gemini, "antigravity-cli"), { recursive: true })
    fs.writeFileSync(path.join(gemini, "antigravity-cli", "antigravity-oauth-token"), "{}", { mode: 0o600 })
    const own = state(summary("mine"), summary("mine-running", { status: 2 }))
    write(gemini, own)
    const seen = answer(kit, () => gemini)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "own" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.ok(!kit.acpSpawns[0].args.includes("--gemini-dir"))
    assert.deepEqual(seen, [["mine", "mine-running"]])
    assert.deepEqual(fs.readFileSync(path.join(gemini, SUMMARIES)), own)
  })
})
