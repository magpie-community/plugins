// plugins#1961: a client tool call agy stopped waiting for (past
// ideCallDeadline, answered "still running") whose result reaches the bridge
// after the model has streamed its final reply. Before, the bridge sent the
// late result in a second session/prompt of the same response, and the
// model's second reply was glued onto the first in one assistant message.
// The turn now ends on the reply, and the late results open the next prompt
// in the same session. A reply the client was never sent is another case
// (late-before-seen.mjs).

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, continueWithToolResults, createBridgeKit, readSse, sleep } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

// Wait for a state, never a duration; the cap only bounds a hang.
async function until(what, check, capMs = 20_000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > capMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(5)
  }
}

const textOf = (parsed) => parsed.content.filter((block) => block.type === "text").map((block) => block.text).join("")
const promptText = (agent) => (agent.prompt || []).map((part) => part.text || "").join("")
// the client's request, with the fast call's result and not the slow one's
const onlyFast = (request) => {
  const message = request.messages.at(-1)
  message.content = message.content.filter((block) => /fast/i.test(JSON.stringify(block)))
  return request
}
const lateResult = (call, text) => ({ call, block: { tool_use_id: call.id }, result: { content: [{ type: "text", text }], isError: false } })
const prompts = (kit) => kit.acpLog.filter((item) => item.method === "session/prompt")

test("late results after a streamed final reply wait for the next turn, never a second reply in the same message", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "40" } }, async (kit) => {
    let deferredReplies = null
    let deferred = false
    let firstPromptDone = false
    const seen = []
    // Two client calls at once, both past the deadline. The client comes back
    // with the fast one's result alone, and is sent the model's final reply
    // while the slow one still runs.
    kit.prompts.push(async (agent) => {
      deferredReplies = await agent.tools([["Read", { path: "/fast" }], ["Read", { path: "/slow" }]])
      deferred = true
      await until("the client to be back", () => kit.turns[0].attached)
      await agent.text("FINAL ANSWER from the first reply.")
      firstPromptDone = true
      return { stopReason: "end_turn", usage: { inputTokens: 1000, outputTokens: 20 } }
    })
    // Whatever prompt comes next answers with a second reply.
    kit.prompts.push(async (agent) => {
      seen.push(promptText(agent))
      await agent.text("SECOND REPLY.")
      return { stopReason: "end_turn", usage: { inputTokens: 1200, outputTokens: 5 } }
    })

    const body = baseBody({ messages: [{ role: "user", content: "read both files" }] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.stopReason, "tool_use")
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    await until("agy to stop waiting", () => deferred)
    for (const reply of deferredReplies) assert.match(JSON.stringify(reply), /still running/)

    const results = continueWithToolResults(body, first, (block) => `LATE-${block.input.path.slice(1).toUpperCase()}`)
    onlyFast(results)
    const response = readSse(await kit.request(results))
    await until("agy to end its prompt on the reply", () => firstPromptDone)
    const { proc, calls } = kit.turns[0]
    proc.continueWith([lateResult(calls[1], "LATE-SLOW")])
    const second = await response
    assert.equal(second.stopReason, "end_turn")
    assert.equal(textOf(second), "FINAL ANSWER from the first reply.", "one reply in the message, not two glued together")
    assert.equal(prompts(kit).length, 1, "no follow-up prompt in the same response")

    // The late results are not lost: the next prompt, in the same session,
    // opens with them, the user's new message after.
    const next = {
      ...results,
      messages: [
        ...results.messages,
        { role: "assistant", content: second.content.map((block) => ({ type: "text", text: block.text })) },
        { role: "user", content: "what did they say?" },
      ],
    }
    const third = await readSse(await kit.request(next))
    assert.equal(third.stopReason, "end_turn")
    assert.equal(textOf(third), "SECOND REPLY.")
    assert.equal(prompts(kit).length, 2)
    assert.equal(new Set(prompts(kit).map((item) => item.params.sessionId)).size, 1, "the same session goes on")
    assert.equal(kit.acpSpawns.length, 1)
    const [prompt] = seen
    assert.match(prompt, /still running when you last replied have finished since/)
    assert.match(prompt, /LATE-FAST/)
    assert.match(prompt, /LATE-SLOW/)
    assert.match(prompt, /what did they say\?/)
    assert.ok(prompt.indexOf("LATE-SLOW") < prompt.indexOf("what did they say?"), "the results come before the new message")
  })
})

test("a session holding late results for its next prompt is not parked, so a resume can't lose them", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "40" } }, async (kit) => {
    let deferred = false
    let firstPromptDone = false
    kit.prompts.push(async (agent) => {
      await agent.tools([["Read", { path: "/fast" }], ["Read", { path: "/slow" }]])
      deferred = true
      await until("the client to be back", () => kit.turns[0].attached)
      await agent.text("FINAL ANSWER.")
      firstPromptDone = true
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("agy to stop waiting", () => deferred)
    const response = readSse(await kit.request(onlyFast(continueWithToolResults(body, first, (block) => block.input.path))))
    await until("agy to end its prompt on the reply", () => firstPromptDone)
    const { proc, calls } = kit.turns[0]
    proc.continueWith([lateResult(calls[1], "LATE-PAYLOAD")])
    assert.equal(textOf(await response), "FINAL ANSWER.")
    assert.match(JSON.stringify(proc.lateUnsent), /LATE-PAYLOAD/)
    assert.equal(proc.canPark(), false)
  })
})

test("late results with nothing said since the call still go in a follow-up prompt of the same response", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "40" } }, async (kit) => {
    let firstPromptDone = false
    let late = ""
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/slow" })
      firstPromptDone = true
      return { stopReason: "end_turn" }
    })
    kit.prompts.push(async (agent) => {
      late = promptText(agent)
      await agent.text("answer after the late result")
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("agy to end its prompt", () => firstPromptDone)
    const second = await readSse(await kit.request(continueWithToolResults(body, first, () => "LATE-PAYLOAD")))
    assert.equal(textOf(second), "answer after the late result")
    assert.equal(prompts(kit).length, 2)
    assert.match(late, /Client tool calls that were still running have finished\. Their real results:/)
    assert.match(late, /LATE-PAYLOAD/)
    assert.ok(!kit.turns[0].proc.lateUnsent)
  })
})
