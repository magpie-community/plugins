// A step Google refuses for now (a 429, "no capacity", a 5xx) or leaves
// unanswered past the time limit used to end agy's session with it. magpie
// then sends the same request again, which opened a new session and typed the
// whole chat into it: a chat of 400K tokens was sent whole for every try. The
// session is kept instead, at the rows it shares with the client, and the
// same request goes on in it with only its own last messages.

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

globalThis.fetch = () => { throw new Error("offline fixture") }

const REFUSED = "I1122 13:27:37.072566 6120 run.go:316] Run: attempt 1 failed (RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).), retrying in 4s\n"
const NO_CAPACITY = "I1125 13:34:23.878000 6120 run.go:88] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-argon-low on the server), retrying in 4s\n"
const EXHAUSTED = "\n⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h7m3s.\n"
const BUSY = "\n⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-argon-low on the server)\n"

const until = async (check) => {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(check())
}

// agy's own check of a call, before it runs it, met the 429 (repeat-batch.mjs)
const GLOG = "I1125 09:01:18.087145  355050 llm_monitor.go:706] "
const PRECHECK = `I1125 09:01:18.087145  355050 runner.go:957] Monitor sir_flash_lite FINISHED: triggered=false, reason="Failed: LLM call failed: modelAPI stream error: RESOURCE_EXHAUSTED (code 429): Resource has been exhausted."\n` +
  `${GLOG}Monitor severe_internal_risks_agy: parent sir_flash_lite failed, running it anyway\n`

const methods = (kit, method) => kit.acpLog.filter((entry) => entry.method === method)
const count = (text, part) => text.split(part).length - 1
const logOf = (kit) => { const { args } = kit.acpSpawns.at(-1); return args[args.indexOf("--log-file") + 1] }
const result = (n) => `RESULT-${n} ` + `line ${n} of a file. `.repeat(40)

async function withKit(options, fn) {
  const kit = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true, ...options })
  try { return await fn(kit) } finally { await kit.dispose() }
}

// agy's silent retry: a line in its log, then nothing until it is cancelled
const logged = (line) => async (kit, agent) => {
  fs.appendFileSync(logOf(kit), line)
  await agent.waitCancel()
  return { stopReason: "cancelled" }
}
// agy's own ending: the notice as the reply's last text
const ending = (text) => async (_kit, agent) => {
  await agent.text(text)
  return { stopReason: "end_turn" }
}
const silent = async (_kit, agent) => {
  await agent.waitCancel()
  return { stopReason: "cancelled" }
}

const FAILURES = {
  "agy's own check of a call refused with a 429": [logged(PRECHECK), /pre-check was rate limited/],
  "a 429 agy retries in silence": [logged(REFUSED), /rate limit/],
  "a 429 agy ends the turn on": [ending(EXHAUSTED), /rate_limit_error/],
  "no capacity agy ends the turn on": [ending(BUSY), /no capacity/],
}

// Two tool steps, then the third model call fails. Gives the failed request
// (its last message holds step 2's result) and what agy was handed since.
async function failedAfterSteps(kit, fail, steps = 2, first = baseBody()) {
  const seen = { prompts: [], errors: [] }
  const tools = []
  kit.prompts.push(async (agent) => {
    for (let n = 1; n <= steps; n++) tools.push(await agent.tool("Read", { path: `/fixture/${n}` }))
    return fail(kit, agent)
  })
  kit.defaultPrompt = async (agent) => {
    seen.prompts.push(JSON.stringify(agent.prompt))
    await agent.text("All done.")
    return { stopReason: "end_turn" }
  }
  let body = first
  let parsed = await readSse(await kit.request(body))
  for (let n = 1; n <= steps; n++) {
    assert.equal(parsed.stopReason, "tool_use", `step ${n}`)
    body = continueWithToolResults(body, parsed, () => result(n))
    parsed = await readSse(await kit.request(body))
  }
  assert.equal(tools.length, steps, "agy had every result in its own turn")
  return { seen, body, error: parsed.error }
}

const errorText = (error) => JSON.stringify(error)

// The same request again: agy's own session goes on, handed only the step it
// failed on.
async function goesOn(kit, { seen, body }, steps = 2) {
  const again = await readSse(await kit.request(body))
  assert.equal(again.error, null, errorText(again.error))
  assert.equal(methods(kit, "session/new").length, 1, "no new session")
  assert.equal(methods(kit, "session/resume").length, 1)
  assert.equal(methods(kit, "session/resume")[0].params.sessionId, "fake-session-1")
  assert.equal(seen.prompts.length, 1)
  const [sent] = seen.prompts
  assert.equal(count(sent, `RESULT-${steps} `), 1, "the failed step's result is there, once")
  for (let n = 1; n < steps; n++) assert.equal(count(sent, `RESULT-${n} `), 0, `step ${n} isn't sent again`)
  assert.equal(count(sent, "start the task"), 0, "nor the start of the chat")
  assert.equal(count(sent, "was cut off before it was done"), 1, "it is told what came of the first try")
  return again
}

for (const [name, [fail, message]] of Object.entries(FAILURES)) {
  test(`${name} after tool steps: the same request goes on in the same session`, async () => {
    await withKit({}, async (kit) => {
      const failed = await failedAfterSteps(kit, fail)
      assert.match(errorText(failed.error), message)
      const again = await goesOn(kit, failed)
      // and the chat goes on from there: a new message alone is typed
      const next = {
        ...failed.body,
        messages: [...failed.body.messages,
          { role: "assistant", content: again.content.map((block) => ({ type: "text", text: block.text })) },
          { role: "user", content: "NEXT-MESSAGE" }],
      }
      const later = await readSse(await kit.request(next))
      assert.equal(later.error, null)
      assert.equal(methods(kit, "session/new").length, 1)
      assert.equal(count(failed.seen.prompts[1], "RESULT-"), 0)
      assert.equal(count(failed.seen.prompts[1], "NEXT-MESSAGE"), 1)
    })
  })
}

test("agy silent past the time limit after tool steps: the same request goes on in the same session, once", async () => {
  await withKit({ env: { AGY_BRIDGE_TURN_TIMEOUT_MS: "700" } }, async (kit) => {
    const failed = await failedAfterSteps(kit, silent, 6)
    assert.ok(failed.error, "the client heard of it")
    kit.prompts.push(async (agent) => {
      failed.seen.prompts.push(JSON.stringify(agent.prompt))
      return silent(kit, agent)
    })
    // it is silent again: a session that hangs twice isn't gone on with
    const second = await readSse(await kit.request(failed.body))
    assert.ok(second.error)
    assert.equal(methods(kit, "session/new").length, 1)
    assert.equal(count(failed.seen.prompts[0], "RESULT-6 "), 1)
    assert.equal(count(failed.seen.prompts[0], "RESULT-5 "), 0)
    const third = await readSse(await kit.request(failed.body))
    assert.equal(third.error, null)
    assert.equal(methods(kit, "session/new").length, 2, "the third try gets a new session")
    assert.equal(count(failed.seen.prompts[1], "RESULT-5 "), 1)
    assert.equal(count(failed.seen.prompts[1], "RESULT-6 "), 1)
  })
})

// The client is still running the call when a 429 ends the turn: its results
// belong to a session that never took them, so they come with the whole chat.
test("a turn refused while the client runs its call: every result is typed once, in a new session", async () => {
  await withKit({}, async (kit) => {
    const seen = []
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/fixture/1" })
      agent.tool("Read", { path: "/fixture/2" }).catch(() => {})
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    })
    kit.defaultPrompt = async (agent) => { seen.push(JSON.stringify(agent.prompt)); await agent.text("ok"); return { stopReason: "end_turn" } }
    let body = baseBody()
    for (let n = 1; n <= 2; n++) {
      const step = await readSse(await kit.request(body))
      assert.equal(step.stopReason, "tool_use")
      if (n === 2) {
        fs.appendFileSync(logOf(kit), REFUSED)
        await until(() => !fs.existsSync(kit.acpSpawns[0].cwd))
      }
      body = continueWithToolResults(body, step, () => result(n))
    }
    // the turn's own ending is what the results meet first
    assert.equal((await readSse(await kit.request(body))).error.type, "rate_limit_error")
    assert.equal((await readSse(await kit.request(body))).error, null)
    assert.equal(methods(kit, "session/new").length, 2)
    assert.equal(count(seen.at(-1), "RESULT-1 "), 1)
    assert.equal(count(seen.at(-1), "RESULT-2 "), 1)
  })
})

test("a new message refused in a chat with history: asked again, only that message is typed", async () => {
  for (const line of [REFUSED, NO_CAPACITY]) {
    await withKit({}, async (kit) => {
      const seen = []
      kit.prompts.push(async (agent) => { await agent.text("FIRST-REPLY " + "words. ".repeat(300)); return { stopReason: "end_turn" } })
      const first = baseBody()
      const reply = await readSse(await kit.request(first))
      const body = { ...first, messages: [...first.messages,
        { role: "assistant", content: [{ type: "text", text: reply.content.map((block) => block.text).join("") }] },
        { role: "user", content: "SECOND-MESSAGE" }] }
      kit.prompts.push((agent) => logged(line)(kit, agent))
      kit.defaultPrompt = async (agent) => { seen.push(JSON.stringify(agent.prompt)); await agent.text("ok"); return { stopReason: "end_turn" } }
      const refused = await readSse(await kit.request(body))
      assert.ok(refused.error)
      const again = await readSse(await kit.request(body))
      assert.equal(again.error, null)
      assert.equal(methods(kit, "session/new").length, 1)
      assert.equal(count(seen[0], "SECOND-MESSAGE"), 1)
      assert.ok(seen[0].length < 1000, `the reply before it isn't typed again: ${seen[0].length}`)
    })
  }
})

// "continue" typed after the failure, as clients send it: in the message that
// held the results, after them, or as one of its own behind the error the
// client wrote down as a reply.
test("a new message after a failed step brings the step's results and the message, nothing else", async () => {
  for (const how of ["same message", "own message", "after the error"]) {
    await withKit({}, async (kit) => {
      const { seen, body } = await failedAfterSteps(kit, logged(REFUSED))
      const messages = structuredClone(body.messages)
      const typed = { type: "text", text: "CONTINUE-PLEASE" }
      if (how === "same message") messages.at(-1).content.push(typed)
      else {
        if (how === "after the error") messages.push({ role: "assistant", content: [{ type: "text", text: "API Error: 429 rate limited" }] })
        messages.push({ role: "user", content: [typed] })
      }
      const parsed = await readSse(await kit.request({ ...body, messages }))
      assert.equal(parsed.error, null)
      assert.equal(methods(kit, "session/new").length, 1, how)
      assert.equal(count(seen.prompts[0], "CONTINUE-PLEASE"), 1, how)
      assert.equal(count(seen.prompts[0], "RESULT-2 "), 1, how)
      assert.equal(count(seen.prompts[0], "RESULT-1 "), 0, how)
    })
  }
})

test("a request that only shares the start with the failed one leaves its session alone", async () => {
  await withKit({}, async (kit) => {
    const { seen, body } = await failedAfterSteps(kit, logged(REFUSED))
    const messages = structuredClone(body.messages)
    messages.at(-1).content[0].content = "ANOTHER-RESULT"
    messages.at(-1).content.push({ type: "text", text: "CONTINUE-PLEASE" })
    assert.equal((await readSse(await kit.request({ ...body, messages }))).error, null)
    assert.equal(methods(kit, "session/new").length, 2)
    assert.equal(count(seen.prompts[0], "RESULT-1 "), 1)
    assert.equal(count(seen.prompts[0], "ANOTHER-RESULT"), 1)
  })
})

test("a refusal that isn't for now keeps nothing: the next try opens a new session", async () => {
  for (const notice of [
    "\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n",
    "\n⚠ INTERNAL (code 500): Internal error encountered.\n",
  ]) {
    await withKit({}, async (kit) => {
      const { seen, body, error } = await failedAfterSteps(kit, ending(notice))
      assert.ok(error, notice)
      const again = await readSse(await kit.request(body))
      assert.equal(again.error, null)
      assert.equal(methods(kit, "session/new").length, 2, notice)
      assert.equal(count(seen.prompts[0], "RESULT-1 "), 1)
      assert.equal(count(seen.prompts[0], "RESULT-2 "), 1)
    })
  }
})

test("a session agy can't resume: the whole chat is typed into a new one, every result once", async () => {
  await withKit({ sessionResumeError: { code: -32603, message: "no such session" } }, async (kit) => {
    const { seen, body } = await failedAfterSteps(kit, logged(REFUSED))
    const again = await readSse(await kit.request(body))
    assert.equal(again.error, null, errorText(again.error))
    assert.equal(methods(kit, "session/new").length, 2)
    const sent = seen.prompts.at(-1)
    assert.equal(count(sent, "RESULT-1 "), 1)
    assert.equal(count(sent, "RESULT-2 "), 1)
  })
})

test("the same step refused over and over: a new session at the 8th failure, or once the copies near the chat's size", async () => {
  // of two steps the last is about half the chat, so its second copy is too
  // many; of twenty the copies never come near it, and the 8th failure ends it
  for (const [steps, kept] of [[2, 1], [20, 7]]) {
    await withKit({}, async (kit) => {
      const failed = await failedAfterSteps(kit, logged(REFUSED), steps)
      let tries = 0
      while (methods(kit, "session/new").length === 1 && tries < 12) {
        tries++
        kit.prompts.push((agent) => logged(REFUSED)(kit, agent))
        const parsed = await readSse(await kit.request(failed.body))
        assert.ok(parsed.error)
      }
      assert.equal(tries, kept + 1, `${steps} steps: ${kept} tries in the same session, then a new one`)
    })
  }
})

// Two time-outs in a row end a session (above); a step or an answer between
// them says it is well.
test("a step that failed, went on and failed again later counts anew", async () => {
  for (const between of ["a step", "an answer"]) {
    await withKit({ env: { AGY_BRIDGE_TURN_TIMEOUT_MS: "700" } }, async (kit) => {
      const { body } = await failedAfterSteps(kit, silent, 4)
      if (between === "a step") {
        kit.prompts.push(async (agent) => {
          await agent.tool("Read", { path: "/fixture/5" })
          return silent(kit, agent)
        })
      } else {
        kit.prompts.push(async (agent) => { await agent.text("ANSWER"); return { stopReason: "end_turn" } })
        kit.prompts.push((agent) => silent(kit, agent))
      }
      const again = await readSse(await kit.request(body))
      assert.equal(again.stopReason, between === "a step" ? "tool_use" : "end_turn")
      const next = between === "a step" ? continueWithToolResults(body, again, () => result(5))
        : { ...body, messages: [...body.messages, { role: "assistant", content: [{ type: "text", text: "ANSWER" }] }, { role: "user", content: "NEXT-MESSAGE" }] }
      assert.ok((await readSse(await kit.request(next))).error, between)
      const last = await readSse(await kit.request(next))
      assert.equal(last.error, null)
      assert.equal(methods(kit, "session/new").length, 1, between)
      assert.equal(methods(kit, "session/resume").length, 2, between)
    })
  }
})

test("a result and a message that come together, then refused: both are typed again, once", async () => {
  await withKit({}, async (kit) => {
    const seen = []
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/fixture/1" })
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    })
    // the message is typed into the running session (steerInSession)
    kit.prompts.push((agent) => logged(REFUSED)(kit, agent))
    kit.defaultPrompt = async (agent) => { seen.push(JSON.stringify(agent.prompt)); await agent.text("ok"); return { stopReason: "end_turn" } }
    const opening = baseBody()
    const step = await readSse(await kit.request(opening))
    const body = continueWithToolResults(opening, step, () => result(1))
    body.messages.at(-1).content.push({ type: "text", text: "AND-ALSO-THIS" })
    assert.match(errorText((await readSse(await kit.request(body))).error), /rate limit/)
    assert.equal((await readSse(await kit.request(body))).error, null)
    const sent = seen[0]
    assert.equal(count(sent, "RESULT-1 "), 1)
    assert.equal(count(sent, "AND-ALSO-THIS"), 1)
  })
})

// A call past agy's own deadline is answered "still running", and its result
// handed over later. Where the session doesn't hold it at the rows it is said
// to have, the session isn't gone on with.
test("a late result agy never took isn't lost to a refused step", async () => {
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "60" } }, async (kit) => {
    const seen = []
    let late = null
    kit.prompts.push(async (agent) => {
      late = JSON.stringify(await agent.tool("Read", { path: "/fixture/1" }))
      await agent.tool("Read", { path: "/fixture/2" })
      return logged(REFUSED)(kit, agent)
    })
    kit.defaultPrompt = async (agent) => { seen.push(JSON.stringify(agent.prompt)); await agent.text("ok"); return { stopReason: "end_turn" } }
    let body = baseBody()
    let parsed = await readSse(await kit.request(body))
    await until(() => late)
    assert.match(late, /still running/)
    body = continueWithToolResults(body, parsed, () => result(1))
    parsed = await readSse(await kit.request(body))
    assert.equal(parsed.stopReason, "tool_use")
    body = continueWithToolResults(body, parsed, () => result(2))
    assert.ok((await readSse(await kit.request(body))).error)
    assert.equal((await readSse(await kit.request(body))).error, null)
    assert.equal(count(seen[0], "RESULT-1 "), 1, "the result agy never had is typed")
    assert.equal(count(seen[0], "RESULT-2 "), 1)
  })
})

test("a late result that opened the refused prompt isn't lost", async () => {
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "60" } }, async (kit) => {
    const seen = []
    let replied = false
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/fixture/1" })
      await agent.text("FINAL ANSWER.")
      replied = true
      return { stopReason: "end_turn" }
    })
    kit.prompts.push(async (agent) => { seen.push(JSON.stringify(agent.prompt)); return logged(REFUSED)(kit, agent) })
    kit.defaultPrompt = async (agent) => { seen.push(JSON.stringify(agent.prompt)); await agent.text("ok"); return { stopReason: "end_turn" } }
    let body = baseBody()
    let parsed = await readSse(await kit.request(body))
    await until(() => replied)
    body = continueWithToolResults(body, parsed, () => result(1))
    parsed = await readSse(await kit.request(body))
    assert.equal(parsed.error, null)
    body = { ...body, messages: [...body.messages,
      { role: "assistant", content: [{ type: "text", text: "FINAL ANSWER." }] },
      { role: "user", content: "NEXT-MESSAGE" }] }
    assert.ok((await readSse(await kit.request(body))).error)
    assert.equal(count(seen[0], "RESULT-1 "), 1, "the refused prompt opened with it")
    assert.equal((await readSse(await kit.request(body))).error, null)
    assert.equal(count(seen[1], "RESULT-1 "), 1, "and so does the next try")
    assert.equal(count(seen[1], "NEXT-MESSAGE"), 1)
  })
})

test("a kept session's folder goes with its agy, and the session goes on in one of the same path", async () => {
  await withKit({}, async (kit) => {
    const failed = await failedAfterSteps(kit, logged(REFUSED))
    const folder = kit.acpSpawns[0].cwd
    // nobody may ever ask again
    await until(() => !fs.existsSync(folder))
    await goesOn(kit, failed)
    assert.equal(kit.acpSpawns[1].cwd, folder)
  })
})
