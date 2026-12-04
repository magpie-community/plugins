// A new agy, on its first session, resumes every conversation its folder's
// antigravity-cli/jetbox_summaries_proto.pb lists as running ("[Notice] All
// your background tasks have been stopped due to server restart"), with a
// model call of that conversation's whole context. The bridge's agys share a
// folder, and a conversation waiting for its client's tool result is running
// there, so every agy started meanwhile sent it again uncached, and the
// bridge read that call as the conversation's own (liuyuexue2020 on X: 14.7%
// cached). Seen with agy 1.5 against a fake Gemini endpoint: with the file
// there, B's new agy sent A's context again; with a folder in its place, it
// sent nothing and A's own calls were read back as the fake served them.
//
// bun test ./restart-resume.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { MESSAGES_URL, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const GEMINI_DIR_HELP = "Usage of acp:\n  --gemini-dir\n    \tPath where Gemini files are stored (default .gemini)\n  --include-default-customizations\n    \tInclude default customizations (default true)\n"
const SUMMARIES = path.join("antigravity-cli", "jetbox_summaries_proto.pb")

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
    try { kind = fs.lstatSync(path.join(folder(), SUMMARIES)).isDirectory() ? "folder" : "file" } catch {}
    seen.push(kind)
    await agent.text("done")
    return { stopReason: "end_turn" }
  }
  return seen
}

test("an agy in the bridge's own folder finds no summaries file to resume other conversations from", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const own = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "agy-home")
    // a folder an older bridge's agys wrote the file in
    fs.mkdirSync(path.join(own, "antigravity-cli"), { recursive: true })
    fs.writeFileSync(path.join(own, SUMMARIES), "summaries of a running conversation")
    const seen = answer(kit, () => own)
    for (const user of ["conv-a", "conv-b"]) {
      const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: "hello " + user }] })))
      assert.equal(reply.stopReason, "end_turn")
    }
    assert.equal(kit.acpSpawns.length, 2)
    for (const spawn of kit.acpSpawns) assert.equal(spawn.args[spawn.args.indexOf("--gemini-dir") + 1], own)
    assert.deepEqual(seen, ["folder", "folder"])
    // agy's conversations stay where they were
    assert.ok(fs.statSync(path.join(own, "antigravity-cli")).isDirectory())
  })
})

test("another account's agy finds no summaries file either", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const home = path.join(kit.env.XDG_STATE_HOME, "magpie-agy-bridge", "accounts", "accountb1")
    fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true })
    fs.writeFileSync(path.join(home, ".gemini", SUMMARIES), "summaries")
    const seen = answer(kit, () => path.join(home, ".gemini"))
    const b = await kit.plugin.auth.loader(async () => ({ type: "oauth", metadata: { agyHome: "accountb1" } }))
    const reply = await readSse(await b.fetch(MESSAGES_URL, { method: "POST",
      body: JSON.stringify(baseBody({ metadata: { user_id: "conv-b" }, messages: [{ role: "user", content: "hello" }] })) }))
    assert.equal(reply.stopReason, "end_turn")
    assert.match(kit.acpSpawns.at(-1).env.HOME ?? "", /accountb1$/)
    assert.deepEqual(seen, ["folder"])
  })
})

test("agy on the user's own ~/.gemini keeps its summaries file: it lists the user's conversations", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const gemini = path.join(kit.env.HOME, ".gemini")
    // agy's sign-in in a file (no keyring): agy stays on ~/.gemini (#1165)
    fs.mkdirSync(path.join(gemini, "antigravity-cli"), { recursive: true })
    fs.writeFileSync(path.join(gemini, "antigravity-cli", "antigravity-oauth-token"), "{}", { mode: 0o600 })
    fs.writeFileSync(path.join(gemini, SUMMARIES), "the user's own")
    const seen = answer(kit, () => gemini)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "own" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.ok(!kit.acpSpawns[0].args.includes("--gemini-dir"))
    assert.deepEqual(seen, ["file"])
    assert.equal(fs.readFileSync(path.join(gemini, SUMMARIES), "utf8"), "the user's own")
  })
})
