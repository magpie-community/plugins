// plugins#2276 (saiswj): Gemini CLI core 0.72.1 collapses its older tool
// results in place once its history holds 256 KiB (tryMaskToolOutputs ->
// collapseOlderFunctionResponses). Every user turn before its three newest
// tool-result turns has a tool output over 2048 bytes cut to its first 2048
// bytes (whole graphemes) and a notice of how many bytes went, a result's
// images taken out, and an image beside them turned into a fixed notice. The
// collapsed output is over 2048 bytes itself, so the next request collapses
// it again. The rows stay as many as they were. agy holds the results whole,
// so the live session goes on; anything that isn't exactly that collapse is
// still a changed history.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { pathToFileURL } from "node:url"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agy-collapsed-output-test-"))
const entry = new URL("../index.mjs", import.meta.url)
let source = fs.readFileSync(entry, "utf8")
source = source.replace(/from "(\.\/[^"\n]+)"/g, (_, target) =>
  `from ${JSON.stringify(new URL(target, entry).href)}`)
fs.writeFileSync(path.join(workspace, "bridge.mjs"), source +
  "\nexport { collapsedOlderToolOutputs };\n")
const { collapsedOlderToolOutputs } = await import(pathToFileURL(path.join(workspace, "bridge.mjs")).href)
after(() => fs.rmSync(workspace, { recursive: true, force: true }))

function captureStderr() {
  const lines = []
  const original = process.stderr.write
  process.stderr.write = function write(chunk, ...rest) {
    const text = String(chunk)
    if (text.startsWith("[agy-bridge] ")) {
      lines.push(JSON.parse(text.slice("[agy-bridge] ".length)))
      return true
    }
    return original.call(this, chunk, ...rest)
  }
  return { lines, restore: () => { process.stderr.write = original } }
}

// Gemini CLI's notice, as chatCompressionService.js writes it
const notice = (bytes) => `\n... [Tool output collapsed from previous turn: ${bytes} bytes omitted to conserve memory] ...`
const BINARY = "[Binary content omitted from previous turn to conserve memory]"

const image = (data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=") => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data },
})
const user = (content) => ({ role: "user", content })
const assistant = (content) => ({ role: "assistant", content })
const call = (id) => assistant([{ type: "tool_use", id, name: "run_shell_command", input: { command: id } }])
const result = (id, content) => ({ type: "tool_result", tool_use_id: id, content })

// the reporter's example: 11,656 copies of "a" -> 2,048 of them and 9,608 omitted
const BIG = "a".repeat(11656)
const BIG_COLLAPSED = "a".repeat(2048) + notice(9608)

// an opening, then four tool rounds; round 1's output is `first`
function history(first, { firstExtra = [], last = "ok 4" } = {}) {
  return [
    user("start"),
    call("c1"), user([result("c1", first), ...firstExtra]),
    call("c2"), user([result("c2", "ok 2")]),
    call("c3"), user([result("c3", "ok 3")]),
    call("c4"), user([result("c4", last)]),
    assistant([{ type: "text", text: "done" }]),
  ]
}

test("only Gemini CLI's exact collapse of an older tool result is the same history", () => {
  const held = history(BIG)
  // the reporter's transition, and the collapse collapsed again (the count
  // is the first notice's own length), and both steps at once
  assert.equal(collapsedOlderToolOutputs(held, history(BIG_COLLAPSED)), true)
  const again = "a".repeat(2048) + notice(Buffer.byteLength(notice(9608)))
  assert.equal(collapsedOlderToolOutputs(history(BIG_COLLAPSED), history(again)), true)
  assert.equal(collapsedOlderToolOutputs(held, history(again)), true)
  // as a text block, and an error result
  assert.equal(collapsedOlderToolOutputs(
    history([{ type: "text", text: BIG }]), history([{ type: "text", text: BIG_COLLAPSED }])), true)
  const failed = (content) => history(BIG).map((m, i) => i === 2 ? user([{ ...result("c1", content), is_error: true }]) : m)
  assert.equal(collapsedOlderToolOutputs(failed(BIG), failed(BIG_COLLAPSED)), true)

  // the prefix stops on a grapheme boundary: 2047 bytes of "a" then a
  // two-byte "é" leaves the "é" out (2047 kept, 1 + 2 + the rest omitted)
  const wide = "a".repeat(2047) + "é" + "b".repeat(5000)
  const wideBytes = Buffer.byteLength(wide)
  assert.equal(collapsedOlderToolOutputs(history(wide), history("a".repeat(2047) + notice(wideBytes - 2047))), true)
  // a family emoji (several code points, one grapheme) across 2048 bytes
  const family = "\u{1F468}‍\u{1F469}‍\u{1F467}"
  const graphemed = "a".repeat(2040) + family + "z".repeat(3000)
  assert.equal(collapsedOlderToolOutputs(history(graphemed),
    history("a".repeat(2040) + notice(Buffer.byteLength(graphemed) - 2040))), true)
  // cut inside the grapheme (whole code points, not a whole grapheme) is not Gemini CLI's
  const cutInside = "a".repeat(2040) + "\u{1F468}‍"
  assert.equal(collapsedOlderToolOutputs(history(graphemed),
    history(cutInside + notice(Buffer.byteLength(graphemed) - Buffer.byteLength(cutInside)))), false)

  // a tool result's images taken out, its text collapsed or short and kept;
  // an image beside the results turned into the binary notice
  assert.equal(collapsedOlderToolOutputs(
    history([{ type: "text", text: BIG }, image()]), history(BIG_COLLAPSED)), true)
  assert.equal(collapsedOlderToolOutputs(
    history([{ type: "text", text: "Read image file: shot.png" }, image()]), history("Read image file: shot.png")), true)
  assert.equal(collapsedOlderToolOutputs(
    history(BIG, { firstExtra: [image()] }), history(BIG_COLLAPSED, { firstExtra: [{ type: "text", text: BINARY }] })), true)
  assert.equal(collapsedOlderToolOutputs(
    history("ok 1", { firstExtra: [image()] }), history("ok 1", { firstExtra: [{ type: "text", text: BINARY }] })), true)

  // negative controls
  // nothing changed is the exact path's, not this one's
  assert.equal(collapsedOlderToolOutputs(held, history(BIG)), false)
  // another conversation: another output under the same call
  assert.equal(collapsedOlderToolOutputs(held, history("b".repeat(2048) + notice(9608))), false)
  // an edited older result: its start changed
  assert.equal(collapsedOlderToolOutputs(held, history("x" + "a".repeat(2047) + notice(9608))), false)
  // two outputs sharing the 2048-byte prefix but of other lengths
  assert.equal(collapsedOlderToolOutputs(held, history("a".repeat(2048) + notice(9000))), false)
  assert.equal(collapsedOlderToolOutputs(history("a".repeat(11000)), history(BIG_COLLAPSED)), false)
  // a shorter prefix whose count adds up, the notice on an output that was
  // under 2048 bytes, the notice reworded, and text left after the notice
  assert.equal(collapsedOlderToolOutputs(held, history("a".repeat(1000) + notice(10656))), false)
  assert.equal(collapsedOlderToolOutputs(history("a".repeat(100)), history("a".repeat(100) + notice(0))), false)
  assert.equal(collapsedOlderToolOutputs(held, history("a".repeat(2048) + "\n... [Output truncated: 9608 bytes omitted] ...")), false)
  assert.equal(collapsedOlderToolOutputs(held, history(BIG_COLLAPSED + " ")), false)
  // a result changed back to its whole output is not a collapse
  assert.equal(collapsedOlderToolOutputs(history(BIG_COLLAPSED), history(BIG)), false)
  // a change in the three newest tool turns, which Gemini CLI keeps whole
  assert.equal(collapsedOlderToolOutputs(history("ok 1", { last: BIG }), history("ok 1", { last: BIG_COLLAPSED })), false)
  const recent = [user("start"), call("c1"), user([result("c1", BIG)]), call("c2"), user([result("c2", "ok 2")]),
    call("c3"), user([result("c3", "ok 3")])]
  assert.equal(collapsedOlderToolOutputs(recent,
    recent.map((m, i) => i === 2 ? user([result("c1", BIG_COLLAPSED)]) : m)), false)
  // another message changed beside the collapse, the opening included
  assert.equal(collapsedOlderToolOutputs(held, history(BIG_COLLAPSED).map((m, i) => i === 0 ? user("start over") : m)), false)
  assert.equal(collapsedOlderToolOutputs(held, history(BIG_COLLAPSED).map((m, i) => i === 3 ? call("c9") : m)), false)
  // the result's call, or whether it failed
  assert.equal(collapsedOlderToolOutputs(held,
    history(BIG_COLLAPSED).map((m, i) => i === 2 ? user([{ ...result("c1", BIG_COLLAPSED), is_error: true }]) : m)), false)
  // images: one of two taken out, one swapped, one added, an image turned
  // into other text, or the binary notice where there was no image
  assert.equal(collapsedOlderToolOutputs(
    history([{ type: "text", text: "two" }, image(), image("R0lGODlhAQABAAAAACw=")]),
    history([{ type: "text", text: "two" }, image()])), false)
  assert.equal(collapsedOlderToolOutputs(
    history([{ type: "text", text: BIG }, image()]),
    history([{ type: "text", text: BIG_COLLAPSED }, image("R0lGODlhAQABAAAAACw=")])), false)
  assert.equal(collapsedOlderToolOutputs(history(BIG), history([{ type: "text", text: BIG_COLLAPSED }, image()])), false)
  assert.equal(collapsedOlderToolOutputs(
    history("ok 1", { firstExtra: [image()] }), history("ok 1", { firstExtra: [{ type: "text", text: "[image]" }] })), false)
  assert.equal(collapsedOlderToolOutputs(
    history("ok 1", { firstExtra: [{ type: "text", text: "note" }] }),
    history("ok 1", { firstExtra: [{ type: "text", text: BINARY }] })), false)
  // a row more or fewer
  assert.equal(collapsedOlderToolOutputs(held, history(BIG_COLLAPSED).slice(0, -1)), false)
})

// A fake agy that runs four tool rounds in one prompt, then answers each
// later prompt in text. `stored(output)` is what the client sends of round
// 1's output from the prompt after that, `again(output)` from the one after.
async function run(stored, again = stored) {
  const stderr = captureStderr()
  const kit = await createBridgeKit({})
  try {
    kit.defaultPrompt = async (agent) => {
      if (agent.index === 0) {
        for (let step = 1; step <= 4; step++) await agent.tool("Read", { path: `/repo/${step}.txt` })
      }
      await agent.text(`reply ${agent.index}`)
      return { stopReason: "end_turn" }
    }
    const outputs = [BIG, "ok 2", "ok 3", "ok 4"]
    let messages = [user("read the four files")]
    let parsed = await readSse(await kit.request(baseBody({ messages })))
    for (let step = 0; parsed.stopReason === "tool_use"; step++) {
      const use = parsed.content.find((block) => block.type === "tool_use")
      messages = [...messages, assistant([use]), user([result(use.id, outputs[step])])]
      parsed = await readSse(await kit.request(baseBody({ messages })))
    }
    assert.equal(parsed.stopReason, "end_turn")
    const reply = (p) => assistant([{ type: "text", text: p.content.map((block) => block.text || "").join("") }])
    messages = [...messages, reply(parsed)]
    const withFirst = (output) => messages.map((m, i) => i === 2 ? user([{ ...m.content[0], content: output }]) : m)
    const next = [...withFirst(stored(BIG)), user("now compare them")]
    parsed = await readSse(await kit.request(baseBody({ messages: next })))
    assert.equal(parsed.stopReason, "end_turn")
    const last = [...withFirst(again(stored(BIG))), next.at(-1), reply(parsed), user("and the totals?")]
    parsed = await readSse(await kit.request(baseBody({ messages: last })))
    assert.equal(parsed.stopReason, "end_turn")
    return {
      drops: stderr.lines.filter((row) => row.action === "drop_live"),
      opened: stderr.lines.filter((row) => row.action === "session_new").map((row) => row.reason),
      sessions: kit.acpLog.filter((entry) => entry.method === "session/new").length,
    }
  } finally {
    await kit.dispose()
    stderr.restore()
  }
}

test("an older tool result Gemini CLI collapsed, then collapsed again, keeps the live ACP session", async () => {
  const collapse = (text) => text === BIG ? BIG_COLLAPSED
    : text === BIG_COLLAPSED ? "a".repeat(2048) + notice(Buffer.byteLength(notice(9608))) : text
  const { drops, opened, sessions } = await run(collapse, collapse)
  assert.deepEqual(drops, [], JSON.stringify(drops))
  assert.deepEqual(opened, ["no_live"])
  assert.equal(sessions, 1)
})

for (const [name, stored] of [
  ["another output under the same call", () => "b".repeat(2048) + notice(9608)],
  ["an edited older result", () => "a".repeat(2047) + "x" + notice(9608)],
  ["an output sharing the prefix but of another length", () => "a".repeat(2048) + notice(9000)],
]) test(`${name} still starts a new session`, async () => {
  const { opened } = await run(stored, (text) => text)
  assert.deepEqual(opened.slice(0, 2), ["no_live", "history"])
})
