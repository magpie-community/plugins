import assert from "node:assert/strict"
import { test } from "node:test"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

const session = "client-" + "a".repeat(8)
const other = "client-" + "b".repeat(8)
const plain = "client-" + "c".repeat(8)
// the two headers a client that rewrites its history sends, and the shapes it
// sends them in when the suite says a request goes without one
const headers = (id = session, history = "rewrite") => ({
  ...(id ? { "x-magpie-session": id } : {}),
  ...(history ? { "x-client-history": history } : {}),
})
// the header the declaration used to be read from, which magpie never forwards
const RETIRED = "x-magpie-" + "history"
// a session id and the retired header, in the place of the declaration
const retired = { ...headers(plain, null), [RETIRED]: "rewrite" }
const request = (cover, detail) => baseBody({ messages: [
  { role: "user", content: [{ type: "text", text: "Closed work\n" }, { type: "text", text: cover }] },
  { role: "assistant", content: detail },
  { role: "user", content: "continue" },
] })

async function exercise(fn, options = {}) {
  const kit = await createBridgeKit({ sessionClose: true, sessionResume: true, ...options })
  const tools = []
  kit.defaultPrompt = async agent => {
    tools.push((await agent.listTools()).result.tools)
    await agent.text("done")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  const send = async (body, sent = headers()) => {
    const reply = await readSse(await kit.request(body, { headers: sent }))
    assert.equal(reply.stopReason, "end_turn")
    return reply
  }
  try {
    await fn(send, method => kit.acpLog.filter(e => e.method === "session/" + method), tools, kit)
  } finally {
    await kit.dispose()
  }
}

test("an appending turn keeps its session, then a rewritten transcript replays in a new session in the same folder", async () => {
  await exercise(async (send, calls, tools, kit) => {
    const prefix = "fold 1: complete\n".repeat(600)
    const first = request(prefix + "old detail", "discarded history")
    const reply = await send(first)
    await send({ ...first, messages: [...first.messages, { role: "assistant", content: reply.content }, { role: "user", content: "next" }] })
    assert.equal(calls("new").length, 1)
    await send(request(prefix + "fold 2: summary", "kept history"))
    const sessions = calls("new")
    assert.equal(sessions.length, 2)
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(sessions[0].params.cwd, sessions[1].params.cwd)
    assert.ok(sessions[0].params.cwd)
    assert.equal(calls("resume").length, 0)
    const prompts = calls("prompt")
    assert.equal(prompts.length, 3)
    assert.equal(prompts[0].sessionId, prompts[1].sessionId)
    assert.notEqual(prompts[1].sessionId, prompts[2].sessionId)
    assert.deepEqual(calls("close").map(e => e.params.sessionId), [prompts[0].sessionId])
    const [before, , after] = prompts.map(e => e.params.prompt.map(p => p.text).join(""))
    assert.ok(before.includes(prefix) && before.includes("discarded history"))
    assert.ok(after.startsWith(before.slice(0, before.indexOf("old detail"))))
    assert.ok(after.includes("fold 2: summary") && after.includes("kept history"))
    assert.doesNotMatch(after, /discarded history|old detail/)
    assert.ok(tools[0].length)
    assert.deepEqual(tools[0], tools[2])
  })
})

for (const [label, one, two, change, options] of [
  ["different session", headers(session), headers(other)],
  ["no declaration header", headers(plain, null), headers(plain, null)],
  ["declaration without a session", headers(""), headers("")],
  ["another declaration", headers(session, "keep"), headers(session, "keep")],
  ["the retired declaration header", retired, retired],
  ["different system", headers(), headers(), { system: "another system" }],
  ["different tools", headers(), headers(), { tools: [] }],
  ["no close support", headers(), headers(), {}, { sessionClose: false }],
]) {
  test("replay isolation: " + label, async () => {
    await exercise(async (send, calls) => {
      await send(request("first", "old"), one)
      await send({ ...request("second", "new"), ...change }, two)
      const sessions = calls("new")
      assert.equal(sessions.length, 2)
      assert.notEqual(sessions[0].params.cwd, sessions[1].params.cwd)
    }, options)
  })
}

test("both pending calls are delivered before the conversation is replaced", async () => {
  await exercise(async (send, calls, tools, kit) => {
    const normal = kit.defaultPrompt
    const delivered = []
    kit.defaultPrompt = async agent => {
      for (const path of ["/one", "/two"]) {
        await agent.tool("Read", { path })
        delivered.push(path)
      }
      await agent.text("done")
      return { stopReason: "end_turn" }
    }
    let body = request("first", "old")
    for (const path of ["/one", "/two"]) {
      const reply = await readSse(await kit.request(body, { headers: headers() }))
      assert.equal(reply.stopReason, "tool_use")
      assert.equal(reply.content.find(b => b.type === "tool_use").input.path, path)
      assert.equal(calls("close").length, 0)
      body = continueWithToolResults(body, reply)
    }
    await send(body)
    assert.deepEqual(delivered, ["/one", "/two"])
    assert.equal(calls("new").length, 1)
    kit.defaultPrompt = normal
    await send(request("second", "summary"))
    assert.equal(calls("new").length, 2)
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("an opening with no remaining assistant turns replaces the session repeatedly", async () => {
  await exercise(async (send, calls, tools, kit) => {
    await send(request("first", "old"))
    for (const content of ["second cover", "third cover"]) {
      await send(baseBody({ messages: [{ role: "user", content }] }))
    }
    assert.equal(calls("new").length, 3)
    assert.equal(calls("close").length, 2)
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(new Set(calls("prompt").map(e => e.sessionId)).size, 3)
  })
})
