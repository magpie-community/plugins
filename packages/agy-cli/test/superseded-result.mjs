// Oh My Pi, at the end of every prompt, replaces the older read of a file it
// has read again with "[Superseded by a newer read of this file]". agy holds
// that read whole, so the next message goes on in its session; it used to
// open a new one and type the whole chat into it. Once a quarter of the
// client's chat is out, a new session with the smaller chat opens, as before:
// agy would carry all of it on. (agy-tui has the same rule.)

import { after, test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agy-superseded-result-test-"))
const entry = new URL("../index.mjs", import.meta.url)
fs.writeFileSync(path.join(workspace, "bridge.mjs"), fs.readFileSync(entry, "utf8")
  .replace(/from "(\.\/[^"\n]+)"/g, (_, target) => `from ${JSON.stringify(new URL(target, entry).href)}`) +
  "\nexport { historyMatchKind };\n")
const { historyMatchKind } = await import(pathToFileURL(path.join(workspace, "bridge.mjs")).href)
after(() => fs.rmSync(workspace, { recursive: true, force: true }))

globalThis.fetch = () => { throw new Error("offline fixture") }

const NOTE = "[Superseded by a newer read of this file]"
const KB = 1024
const IDLE = 11 * 60 * 1000
const methods = (kit, method) => kit.acpLog.filter((entry) => entry.method === method)
const count = (text, part) => text.split(part).length - 1
const file = (name, size) => `${name} ` + "a line of the file. ".repeat(Math.ceil(size / 20))


async function withKit(options, fn) {
  const kit = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true, ...options })
  try { return await fn(kit) } finally { await kit.dispose() }
}

// One conversation. say(text, reads) is a prompt whose answer reads each file
// ([path, content]) in a step of its own, then does `end`; what agy was
// handed for it is given back.
const answers = (text, usage) => async (_kit, agent) => {
  await agent.text(`Answer to ${text}.`)
  return { stopReason: "end_turn", ...usage ? { usage } : {} }
}
function chat(kit, first = {}, usage = null, headers = undefined) {
  let body = baseBody({ messages: [], ...first })
  const send = async (reads, end) => {
    const typed = []
    kit.defaultPrompt = async (agent) => {
      typed.push(JSON.stringify(agent.prompt))
      for (const [file] of reads) await agent.tool("Read", { path: file })
      return end(kit, agent)
    }
    let parsed = await readSse(await kit.request(body, headers ? { headers } : {}))
    for (const [, content] of reads) {
      assert.equal(parsed.error, null, JSON.stringify(parsed.error))
      if (content === undefined) break
      assert.equal(parsed.stopReason, "tool_use")
      body = continueWithToolResults(body, parsed, () => content)
      parsed = await readSse(await kit.request(body, headers ? { headers } : {}))
    }
    return { typed: typed.join("\n"), parsed }
  }
  const add = (...messages) => { body = { ...body, messages: [...body.messages, ...messages] } }
  return {
    send, add,
    async say(text, reads = []) {
      add({ role: "user", content: text })
      const { typed, parsed } = await send(reads, answers(text, usage))
      assert.equal(parsed.error, null, JSON.stringify(parsed.error))
      add({ role: "assistant", content: parsed.content.map((block) => ({ type: "text", text: block.text })) })
      return typed
    },
    get messages() { return body.messages },
    set messages(messages) { body = { ...body, messages } },
  }
}

// what the client puts in the place of the results `takes` picks
const cleared = (messages, takes, note = NOTE) => messages.map((message) => !Array.isArray(message.content) ? message : {
  ...message,
  content: message.content.map((block) => block.type === "tool_result" && takes(block) ? { ...block, content: note } : block),
})
const has = (part) => (block) => JSON.stringify(block.content).includes(part)

// two prompts, each reading the notes and a large file of its own: the first
// read of the notes is 160 KB before the end of the chat
async function twoPrompts(c, notes = 6 * KB) {
  await c.say("TASK-1", [["/repo/notes.md", file("NOTES-1", notes)], ["/repo/a.txt", file("FILE-A", 80 * KB)]])
  await c.say("TASK-2", [["/repo/notes.md", file("NOTES-2", notes)], ["/repo/b.txt", file("FILE-B", 80 * KB)]])
}
const OLDER = ["TASK-1", "FILE-A", "FILE-B", "NOTES-1", "NOTES-2"]
function onlyNew(kit, typed, text) {
  assert.equal(methods(kit, "session/new").length, 1, "no new session")
  assert.equal(count(typed, text), 1)
  for (const part of OLDER) assert.equal(count(typed, part), 0, `${part} isn't sent again`)
  assert.ok(typed.length < 8 * KB, "the chat was 170 KB")
}

test("an older read replaced between prompts: the session goes on with only the new message", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.messages = cleared(c.messages, has("NOTES-1"))
    onlyNew(kit, await c.say("TASK-3", [["/repo/notes.md", file("NOTES-3", 6 * KB)]]), "TASK-3")
    // and at the end of the next prompt, the read after it
    c.messages = cleared(c.messages, has("NOTES-2"))
    onlyNew(kit, await c.say("TASK-4"), "TASK-4")
    // nothing more came out
    onlyNew(kit, await c.say("TASK-5"), "TASK-5")
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("the same after the idle session's agy was stopped: it is resumed, and the count goes on", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c, 24 * KB)
    // the next request stops an agy idle this long before it looks for one
    kit.clock.advance(IDLE)
    c.messages = cleared(c.messages, has("NOTES-1"))
    onlyNew(kit, await c.say("TASK-3"), "TASK-3")
    assert.equal(methods(kit, "session/resume").length, 1)
    // resumed once more with nothing out, then 48 KB of 160 KB
    kit.clock.advance(IDLE)
    onlyNew(kit, await c.say("TASK-4"), "TASK-4")
    assert.equal(methods(kit, "session/resume").length, 2)
    kit.clock.advance(IDLE)
    c.messages = cleared(c.messages, has("NOTES-2"))
    const typed = await c.say("TASK-5")
    assert.equal(methods(kit, "session/new").length, 2)
    assert.equal(count(typed, "FILE-A"), 1)
  })
})

test("a chat whose session was stopped and then changed another way opens a new one", async () => {
  const changes = {
    "a note over two lines": (messages) => cleared(messages, has("NOTES-1"), "[Superseded]\nby a newer read"),
    "another result changed too": (messages) => cleared(cleared(messages, has("NOTES-1")), has("FILE-A"), "a.txt is empty"),
    "a message changed too": (messages) => cleared(messages, has("NOTES-1")).map((message, i) => i ? message : { ...message, content: "TASK-0" }),
  }
  for (const [name, change] of Object.entries(changes)) {
    await withKit({}, async (kit) => {
      const c = chat(kit)
      await twoPrompts(c)
      kit.clock.advance(IDLE)
      c.messages = change(c.messages)
      await c.say("TASK-3")
      assert.equal(methods(kit, "session/new").length, 2, name)
      assert.equal(methods(kit, "session/resume").length, 0, name)
    })
  }
})

const REFUSED = "\n⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h7m3s.\n"
const refused = async (_kit, agent) => { await agent.text(REFUSED); return { stopReason: "end_turn" } }

test("the same after a step Antigravity refused: the session goes on from that step", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.add({ role: "user", content: "TASK-3" })
    const failed = await c.send([["/repo/notes.md", file("NOTES-3", 6 * KB)]], refused)
    assert.ok(failed.parsed.error)
    // the prompt ended, so the older reads are replaced; the user types on
    c.messages = cleared(c.messages, (block) => has("NOTES-1")(block) || has("NOTES-2")(block))
    c.add({ role: "user", content: "GO-ON" })
    const { typed, parsed } = await c.send([], answers("go on"))
    assert.equal(parsed.error, null)
    onlyNew(kit, typed, "GO-ON")
    assert.equal(count(typed, "NOTES-3"), 1, "with the refused step's result")
    assert.equal(count(typed, "TASK-3"), 0)
  })
  // the refused step's own result was cleared as well: agy gets the line
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.add({ role: "user", content: "TASK-3" })
    await c.send([["/repo/notes.md", file("NOTES-3", 6 * KB)]], refused)
    c.messages = cleared(c.messages, has("NOTES-3"))
    c.add({ role: "user", content: "GO-ON" })
    const { typed, parsed } = await c.send([], answers("go on"))
    assert.equal(parsed.error, null)
    onlyNew(kit, typed, "GO-ON")
    assert.equal(count(typed, NOTE), 1)
  })
  // and with the message in the refused request's own last one
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.add({ role: "user", content: "TASK-3" })
    await c.send([["/repo/notes.md", file("NOTES-3", 6 * KB)]], refused)
    const last = c.messages.at(-1)
    c.messages = cleared([...c.messages.slice(0, -1), { ...last, content: [...last.content, { type: "text", text: "GO-ON" }] }], has("NOTES-1"))
    const { typed, parsed } = await c.send([], answers("go on"))
    assert.equal(parsed.error, null)
    onlyNew(kit, typed, "GO-ON")
  })
})

test("the same after an interrupted call: the session goes on from the step before it", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.add({ role: "user", content: "TASK-3" })
    const { parsed } = await c.send([["/repo/c.txt", undefined]], answers("TASK-3"))
    const use = parsed.content.find((block) => block.type === "tool_use")
    c.messages = cleared(c.messages, has("NOTES-1"))
    c.add({ role: "assistant", content: [{ type: "text", text: "I will read it." }, { type: "tool_use", id: use.id, name: use.name, input: use.input }] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: use.id, content: "The user doesn't want to proceed with this tool use.", is_error: true },
        { type: "text", text: "[Request interrupted by user for tool use]" },
        { type: "text", text: "GO-ON" },
      ] })
    const next = await c.send([], answers("go on"))
    assert.equal(next.parsed.error, null, JSON.stringify(next.parsed.error))
    onlyNew(kit, next.typed, "GO-ON")
  })
})

test("the same after the user stopped the answer to a result", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await twoPrompts(c)
    c.add({ role: "user", content: "TASK-3" })
    const { parsed } = await c.send([["/repo/c.txt", undefined]], async (_kit, agent) => {
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    })
    const calls = parsed.content.filter((block) => block.type === "tool_use")
    c.add({ role: "assistant", content: calls }, { role: "user", content: [{ type: "tool_result", tool_use_id: calls[0].id, content: "RESULT-C" }] })
    const controller = new AbortController()
    const stopped = kit.request(baseBody({ messages: c.messages }), { signal: controller.signal }).catch(() => null)
    await new Promise((resolve) => setTimeout(resolve, 300))
    controller.abort()
    await stopped
    c.messages = cleared(c.messages, has("NOTES-1"))
    c.add({ role: "user", content: "GO-ON" })
    const next = await c.send([], answers("go on"))
    assert.equal(next.parsed.error, null, JSON.stringify(next.parsed.error))
    onlyNew(kit, next.typed, "GO-ON")
  })
})

test("the same after a side question the client left out, in a session over half full", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit, { model: "agy-cli/gemini-4-neon" }, { inputTokens: 11_554, cachedReadTokens: 800_000, outputTokens: 900 })
    await twoPrompts(c)
    const before = c.messages
    await c.say("ASIDE")
    // no compaction of the chat, which such a session isn't kept through
    c.messages = cleared(before, has("NOTES-1"))
    onlyNew(kit, await c.say("TASK-3"), "TASK-3")
    assert.equal(methods(kit, "session/resume").length, 1)
  })
})

test("a quarter of the chat out, added up over its prompts: a new session with the smaller chat", async () => {
  // for a client that declares its rewrites the new session is in the same agy
  for (const headers of [undefined, { "x-magpie-session": `client-${"a".repeat(8)}`, "x-client-history": "rewrite" }]) {
    await withKit({ sessionClose: true }, async (kit) => {
      const c = chat(kit, {}, null, headers)
      // five reads of a 20 KB file beside 40 KB that stays
      await c.say("TASK-0", [["/repo/a.txt", file("FILE-A", 40 * KB)]])
      for (let n = 1; n <= 5; n++) await c.say(`TASK-${n}`, [["/repo/notes.md", file(`NOTES-${n}`, 20 * KB)]])
      c.messages = cleared(c.messages, has("NOTES-1"))
      await c.say("SECOND")
      assert.equal(methods(kit, "session/new").length, 1, "20 KB of 120 KB")
      c.messages = cleared(c.messages, has("NOTES-2"))
      const typed = await c.say("THIRD")
      assert.equal(methods(kit, "session/new").length, 2, "40 KB of 100 KB")
      for (const part of ["FILE-A", "NOTES-3", "THIRD"]) assert.equal(count(typed, part), 1, part)
      assert.equal(count(typed, "NOTES-2"), 0)
      // the new session holds the chat as it is: the count starts again
      c.messages = cleared(c.messages, has("NOTES-3"))
      await c.say("FOURTH")
      assert.equal(methods(kit, "session/new").length, 2, "20 KB of 80 KB")
      if (headers) assert.equal(kit.acpSpawns.length, 1)
    })
  }
})

test("results cleared while a call is open are counted for the next prompt", async () => {
  await withKit({}, async (kit) => {
    const c = chat(kit)
    await c.say("TASK-1", [["/repo/notes.md", file("NOTES-1", 6 * KB)], ["/repo/a.txt", file("FILE-A", 40 * KB)], ["/repo/b.txt", file("FILE-B", 80 * KB)]])
    c.add({ role: "user", content: "TASK-2" })
    // in the middle of a turn the session always goes on (plugins#2205)
    kit.defaultPrompt = async (agent) => {
      await agent.tool("Read", { path: "/repo/c.txt" })
      await agent.text("Answer to TASK-2.")
      return { stopReason: "end_turn" }
    }
    const { parsed } = await c.send([["/repo/c.txt", undefined]], answers("TASK-2"))
    const call = parsed.content.filter((block) => block.type === "tool_use")
    c.messages = cleared(c.messages, has("FILE-A"))
    c.add({ role: "assistant", content: call }, { role: "user", content: [{ type: "tool_result", tool_use_id: call[0].id, content: "RESULT-C" }] })
    const rest = await readSse(await kit.request(baseBody({ messages: c.messages })))
    assert.equal(rest.error, null)
    c.add({ role: "assistant", content: rest.content.map((block) => ({ type: "text", text: block.text })) })
    assert.equal(methods(kit, "session/new").length, 1)
    // no more out: what came out before is no reason to stop
    await c.say("TASK-3")
    assert.equal(methods(kit, "session/new").length, 1)
    c.messages = cleared(c.messages, has("NOTES-1"))
    await c.say("TASK-4")
    assert.equal(methods(kit, "session/new").length, 2, "6 KB more, with 40 KB of 90 KB out already")
  })
})

test("only a tool result replaced by one line in brackets is still the session's history", () => {
  const user = (content) => ({ role: "user", content })
  const assistant = (content) => ({ role: "assistant", content })
  const call = (id) => assistant([{ type: "text", text: "Reading." }, { type: "tool_use", id, name: "Read", input: { path: id } }])
  const result = (id, content, rest = {}) => user([{ type: "tool_result", tool_use_id: id, content, ...rest }])
  const long = "a line of the file. ".repeat(30)
  const rows = (first, last = result("c2", "x ".repeat(3000))) => [user("start"), call("c1"), first, call("c2"), last, assistant("done")]
  const proc = (expectedMessages, more = {}) => ({ expectedMessages, siblingHistories: [], ...more })
  const same = (now, was = rows(result("c1", long)), more) => historyMatchKind(proc(was, more), now) != null

  for (const note of [NOTE, "[Uneventful result elided]", "[Old tool result content cleared]", "[旧的工具结果已清除]"]) {
    assert.ok(same(rows(result("c1", note))), note)
    assert.ok(same(rows(result("c1", [{ type: "text", text: note }]))), `${note} in a text block`)
    assert.ok(same(rows(result("c1", note)), rows(result("c1", [{ type: "text", text: long }]))))
  }
  // the newest result too
  assert.ok(same(rows(result("c1", long), result("c2", NOTE)), rows(result("c1", long), result("c2", long)), { instructions: "i ".repeat(3000) }))
  for (const other of ["", "Superseded", "[]", "[1]", '["a.txt"]', "[Superseded]\nand the file", "[Superseded] by [another]", `[${"a".repeat(202)}]`]) {
    assert.ok(!same(rows(result("c1", other))), JSON.stringify(other))
  }
  assert.ok(!same(rows(result("c1", [{ type: "text", text: NOTE }, { type: "text", text: "more" }]))))
  assert.ok(!same(rows(result("c1", NOTE)), rows(result("c1", "ok"))), "a result shorter than the line")
  assert.ok(!same(rows(result("c9", NOTE))), "another call's")
  assert.ok(!same(rows(result("c1", NOTE, { is_error: true }))), "now an error")
  assert.ok(!same(rows(result("c1", NOTE)).slice(0, -1)), "a row gone too")
  assert.ok(!same([user(NOTE), ...rows(result("c1", long)).slice(1)], [user(long), ...rows(result("c1", long)).slice(1)]), "the user's words")
  assert.ok(!same([...rows(result("c1", long)).slice(0, -1), assistant(NOTE)], [...rows(result("c1", long)).slice(0, -1), assistant(long)]), "the model's words")
  // tool inputs the client wrote another way, as without such a line
  const inputs = rows(result("c1", NOTE))
  inputs[1] = assistant([{ type: "text", text: "Reading." }, { type: "tool_use", id: "c1", name: "Read", input: { path: "c1", limit: null } }])
  assert.ok(same(inputs))
  // what came out before counts, and so do the instructions the client sends
  assert.ok(!same(rows(result("c1", NOTE)), undefined, { cleared: 1500 }))
  assert.ok(same(rows(result("c1", NOTE)), undefined, { cleared: 1500, instructions: "i ".repeat(12000) }))
  assert.ok(!same(rows(result("c1", NOTE)), undefined, { historyInvalid: true }))
})
