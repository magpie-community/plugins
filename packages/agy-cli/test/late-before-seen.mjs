// A client tool that waits for a person (an ask-the-user card) outlasts
// ideCallDeadline, so agy is told "still running" and the model goes on with
// no client connected. The client's next request brings the answer. What the
// model wrote meanwhile must not be sent as the reply to that answer.

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, continueWithToolResults, createBridgeKit, readSse, sleep } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000
const deadline = (ms) => ({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: String(ms) } })

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

async function until(what, check, capMs = 20_000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > capMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(5)
  }
}

const textOf = (parsed) => parsed.content.filter((block) => block.type === "text").map((block) => block.text).join("")
const promptText = (agent) => (agent.prompt || []).map((part) => part.text || "").join("")
const prompts = (kit) => kit.acpLog.filter((item) => item.method === "session/prompt")

test("a reply written before the answer came, and never sent, gives way to one that has read it", { timeout: TEST_TIMEOUT }, async () => {
  await withKit(deadline(40), async (kit) => {
    let written = false
    let late = ""
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/card" })
      await agent.text("Pick one when you can. Waiting.")
      written = true // the prompt may or may not have ended when the answer comes
      return { stopReason: "end_turn" }
    })
    kit.prompts.push(async (agent) => {
      late = promptText(agent)
      await agent.text("You picked B.")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("the early reply", () => written)
    const second = await readSse(await kit.request(continueWithToolResults(body, first, () => "ANSWER-B")))
    assert.equal(second.stopReason, "end_turn")
    assert.equal(textOf(second), "You picked B.")
    assert.equal(prompts(kit).length, 2)
    assert.match(late, /ANSWER-B/)
    assert.match(late, /was not sent/)
    assert.ok(!kit.turns[0].proc.lateUnsent)
  })
})

test("a reply the answer finds half written is dropped whole, also what agy still writes of it", { timeout: TEST_TIMEOUT }, async () => {
  await withKit(deadline(40), async (kit) => {
    let half = false
    let late = ""
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/card" })
      await agent.text("Pick one ")
      half = true
      await until("the client to be back", () => kit.turns[0].attached && kit.turns[0].calls[0].result)
      await agent.text("when you can. Waiting.")
      return { stopReason: "end_turn" }
    })
    kit.prompts.push(async (agent) => {
      late = promptText(agent)
      await agent.text("You picked B.")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("half a reply", () => half)
    const second = await readSse(await kit.request(continueWithToolResults(body, first, () => "ANSWER-B")))
    assert.equal(textOf(second), "You picked B.")
    assert.equal(prompts(kit).length, 2)
    assert.match(late, /ANSWER-B/)
  })
})

test("a model that asks again and is given the answer is heard from there on", { timeout: TEST_TIMEOUT }, async () => {
  await withKit(deadline(40), async (kit) => {
    let deferred = false
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/card" })
      await agent.text("Still waiting. ")
      deferred = true
      await until("the answer", () => kit.turns[0].attached && kit.turns[0].calls[0].result)
      const again = JSON.stringify(await agent.tool("Read", { path: "/card" }))
      await agent.text(/ANSWER-B/.test(again) ? "You picked B." : "No answer.")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("agy to stop waiting", () => deferred)
    const second = await readSse(await kit.request(continueWithToolResults(body, first, () => "ANSWER-B")))
    assert.equal(textOf(second), "You picked B.")
    assert.equal(prompts(kit).length, 1)
  })
})

test("an answer that is in reaches the model with the next tool result, before it replies", { timeout: TEST_TIMEOUT }, async () => {
  await withKit(deadline(1000), async (kit) => {
    let asked = false
    let toolReply = ""
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/card" })
      asked = true
      toolReply = JSON.stringify(await agent.tool("Read", { path: "/status" }))
      await agent.text(/ANSWER-B/.test(toolReply) ? "You picked B." : "Still waiting for you.")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("the second call", () => asked && kit.turns[0].calls.length === 2)
    const answered = continueWithToolResults(body, first, () => "ANSWER-B")
    const second = await readSse(await kit.request(answered))
    assert.equal(second.stopReason, "tool_use")
    const third = await readSse(await kit.request(continueWithToolResults(answered, second, () => "STATUS-OK")))
    assert.equal(third.stopReason, "end_turn")
    assert.equal(textOf(third), "You picked B.")
    assert.match(toolReply, /STATUS-OK/)
    assert.equal(toolReply.split("ANSWER-B").length - 1, 1, "given once")
    assert.equal(prompts(kit).length, 1)
    assert.ok(!kit.turns[0].proc.lateUnsent)
  })
})

test("a late answer sent after another result in the same request still goes in with it", { timeout: TEST_TIMEOUT }, async () => {
  await withKit(deadline(1000), async (kit) => {
    let toolReply = ""
    let reads = null
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/card" })
      toolReply = JSON.stringify(await agent.tool("Read", { path: "/status" }))
      await agent.text(/ANSWER-B/.test(toolReply) ? "You picked B." : "Still waiting for you.")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    await readSse(await kit.request(body))
    const turn = kit.turns[0]
    await until("the second call", () => turn.calls.length === 2)
    const [card, status] = turn.calls
    const item = (call, text) => ({ call, block: { tool_use_id: call.id }, result: { content: [{ type: "text", text }], isError: false } })
    reads = turn.proc.continueWith([item(status, "STATUS-OK"), item(card, "ANSWER-B")])
    assert.equal(reads, 2)
    await until("the reply", () => turn.done)
    assert.match(toolReply, /STATUS-OK/)
    assert.match(toolReply, /ANSWER-B/)
  })
})
