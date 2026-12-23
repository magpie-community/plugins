// A bare empty ending: agy ends the turn on end_turn having sent no text, no
// thinking, and no tool call. On the unpatched bridge the turn completes as a
// finished reply that said nothing; the bounded recovery that already exists
// for an ending after thinking (emptyEnding) never runs.
//
// The same file is run twice: against the unpatched index.mjs (it reproduces
// the defect) and with the candidate patch applied (regression). Everything
// goes through the real index.mjs entry points; see testkit.mjs.

import { test } from "node:test"
import assert from "node:assert/strict"
import { READ_TOOL, baseBody, createBridgeKit, continueWithToolResults, readSse } from "./testkit.mjs"

const ASKED_AGAIN = "Your last reply was empty"

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

function promptText(params) {
  return (params?.prompt || []).map((part) => (part.type === "text" ? part.text : "")).join("")
}

function prompts(kit) {
  return kit.acpLog.filter((entry) => entry.method === "session/prompt").map((entry) => promptText(entry.params))
}

function sessionsOpened(kit) {
  return kit.acpLog.filter((entry) => entry.method === "session/new" || entry.method === "session/load").length
}

function replyText(parsed) {
  return (parsed.content || []).filter((block) => block.type === "text").map((block) => block.text).join("")
}

function toolUses(parsed) {
  return (parsed.content || []).filter((block) => block.type === "tool_use")
}

function request(kit, tag, message) {
  return kit.request(baseBody({ metadata: { user_id: tag }, messages: [{ role: "user", content: message }] }))
}

// 1. bare empty end_turn: no text, no tool call, no thinking, no turned-away call.
//    Asked once more in the same session; that answer is the reply.
test("1 a bare empty ending is asked once more in the same session, and its answer is the reply", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      if (promptText({ prompt: agent.prompt }).includes(ASKED_AGAIN)) {
        await agent.text("the answer after asking again")
        return { stopReason: "end_turn" }
      }
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await request(kit, "bare-empty-recover", "what is the answer?"))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed).trim(), "the answer after asking again")
    assert.equal(prompts(kit).length, 2, "asked once more")
    assert.equal(sessionsOpened(kit), 1, "in the same session, not a replay")
  })
})

// 2a. still bare-empty after being asked again: a bounded error, not a loop.
test("2a a second bare empty ending is an error that says the reply was empty, and the session is kept", async () => {
  await withKit({}, async (kit) => {
    let empty = true
    kit.defaultPrompt = async (agent) => {
      if (!empty) {
        await agent.text("answered on the client's retry")
        return { stopReason: "end_turn" }
      }
      return { stopReason: "end_turn" }
    }
    // a conversation under way: a first message sent again opens a new session anyway
    const body = baseBody({ metadata: { user_id: "bare-empty-twice" }, messages: [
      { role: "user", content: "look at the bug" },
      { role: "assistant", content: [{ type: "text", text: "it is in parse()" }] },
      { role: "user", content: "fix the bug" },
    ] })
    let failed = null
    try {
      const parsed = await readSse(await kit.request(body))
      if (parsed.error) failed = parsed.error.message
    } catch (error) {
      failed = String(error.message)
    }
    assert.ok(failed, "an error, not a finished reply that said nothing")
    assert.match(failed, /no text and no tool call/)
    assert.doesNotMatch(failed, /Model produced invalid output|turned away/, "nothing of agy's retry or a refused call")
    assert.equal(prompts(kit).length, 2, "asked once more, not again and again")
    empty = false
    const again = await readSse(await kit.request(body))
    assert.equal(again.error, null)
    assert.equal(replyText(again), "answered on the client's retry")
    assert.equal(sessionsOpened(kit), 1, "the client's retry continues in the kept session")
  })
})

// 2a'. agy's own retry banners with nothing after them are the one empty
//       ending left as it is: agy has retried by itself already.
const CAP_NOTICE = "\n⚠ Your previous response was cut off because it exceeded the output token limit\n" +
  "Please continue from where you left off, keeping your response shorter\nRetries remaining: 3\n"
test("2a' an ending with only agy's own retry banners is not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text(CAP_NOTICE)
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await request(kit, "banner-only", "write the long answer"))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed), "")
    assert.equal(prompts(kit).length, 1)
  })
})

// 2b. the existing recovery for an ending after thinking, or after agy's own
//     invalid-output retry, is unchanged.
test("2b an empty ending after thinking is still asked again, with the plain words", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      if (promptText({ prompt: agent.prompt }).includes(ASKED_AGAIN)) {
        await agent.text("ok")
        return { stopReason: "end_turn" }
      }
      await agent.thought("the next step is to read the file")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await request(kit, "thought-empty", "fix the bug"))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed).trim(), "ok")
    assert.equal(prompts(kit).length, 2)
    assert.doesNotMatch(prompts(kit)[1], /turned off/)
  })
})

// 2c. a turn that gave the client a tool call keeps the rules it already had:
//     after the call's result, an ending with thinking is asked again, and a
//     silent one is the turn's own end. Neither asks for the tool again.
for (const [name, after, askedAgain] of [
  ["thinking only", async (agent) => { await agent.thought("the file says 42") }, true],
  ["nothing at all", async () => {}, false],
]) {
  test(`2c after a client tool call's result (${name}) is ${askedAgain ? "asked again" : "not asked again"}, as before`, async () => {
    await withKit({}, async (kit) => {
      kit.prompts.push(async (agent) => {
        await agent.tool("Read", { path: "/repo/a.txt" })
        await after(agent)
        return { stopReason: "end_turn" }
      })
      kit.defaultPrompt = async (agent) => {
        await agent.text("answered after asking again")
        return { stopReason: "end_turn" }
      }
      const body = baseBody({ metadata: { user_id: "tool-then-empty" },
        tools: [READ_TOOL],
        messages: [{ role: "user", content: "run the tool" }] })
      const first = await readSse(await kit.request(body))
      assert.equal(first.error, null, name)
      assert.equal(first.stopReason, "tool_use", name)
      assert.equal(toolUses(first).length, 1, name)
      const second = await readSse(await kit.request(continueWithToolResults(body, first)))
      assert.equal(second.error, null, name)
      assert.equal(second.stopReason, "end_turn", name)
      assert.equal(toolUses(second).length, 0, `${name}: the tool is not asked for again`)
      assert.equal(prompts(kit).length, askedAgain ? 2 : 1, `${name}: prompts sent`)
      assert.equal(replyText(second).trim(), askedAgain ? "answered after asking again" : "", `${name}: reply`)
      assert.equal(sessionsOpened(kit), 1, `${name}: in the same session`)
    })
  })
}

// 3. a client tool call was made this turn: the turn ends as a tool turn and
//    is never asked again, so the tool round-trip is never replayed.
test("3 a turn that made a client tool call ends as a tool turn and is not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.tool("Read", { path: "/repo/a.txt" })
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "tool-turn" },
      tools: [READ_TOOL],
      messages: [{ role: "user", content: "read the file" }] })))
    assert.equal(parsed.error, null)
    assert.equal(toolUses(parsed).length, 1)
    assert.equal(prompts(kit).length, 1, "not asked again")
  })
})

// 4a. visible text was delivered: a reply, never treated as empty.
test("4a a turn with visible text is a reply, not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("here is the answer")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await request(kit, "said-something", "what is the answer?"))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed).trim(), "here is the answer")
    assert.equal(prompts(kit).length, 1)
  })
})

// 4b. a non-end_turn ending with nothing in it (the output cap) is passed
//     through unchanged.
test("4b a max_tokens ending with nothing in it is passed through, not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async () => ({ stopReason: "max_tokens" })
    const parsed = await readSse(await request(kit, "max-tokens-empty", "think hard"))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "max_tokens")
    assert.equal(prompts(kit).length, 1)
  })
})
