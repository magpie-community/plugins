// Adversarial regressions for in-session tool steering (`Proc.steerInSession`):
// MCP commit barrier (`waitAcpToolsCommitted`), concurrent request re-entrancy
// (`turn.steering` busy guard), held trailing sibling MCP calls, generation
// chunk wakeup + suppression, natural turn completion / child crash wakeup,
// deferred (`LONGTOOL`) self-poll vs non-polled `withoutAnswered` filtering,
// `AGY_BRIDGE_MCP_COMMIT_WAIT_MS` bounds, and stale MCP socket rejection before
// the next `session/prompt` starts (`turn.promptInFlight`).
//
// Every order a test is about is waited for as a state: the steer is under
// way, the poll is waiting, the other request has its answer. A sleep is only
// a window in which a broken bridge would show itself, never what makes the
// right order happen (#1853). Where a test is not about the commit wait's
// timeout, the wait is the longest there is, so a busy machine can't run it
// out; where a test is about waking it, the bound is half that wait.

import { test } from "node:test"
import assert from "node:assert/strict"
import {
  baseBody, continueWithToolResults, createBridgeKit, READ_TOOL, readSse, sleep,
} from "./testkit.mjs"

const USAGE = { inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 5, totalTokens: 105 }
// MAX_MCP_COMMIT_WAIT_MS: a commit that is never woken waits this long
const LONG_COMMIT_WAIT = "60000"
// well inside LONG_COMMIT_WAIT, and far past any wake on a busy machine
const WOKEN_WITHIN_MS = 30_000
// bun's 5s default per test is itself a duration a busy machine runs out
// (#1853); a broken bridge still shows red, by an assertion or by this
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

function liveProc(kit) {
  const procs = [...kit.module.__agyTestAllProcs]
  return procs.find((proc) => proc.turn) ?? procs[0]
}

function steering(kit) {
  return until("the steer to be under way", () => liveProc(kit)?.turn?.steering === true)
}

// A promise the test resolves, for the fake agy to wait on.
function gate() {
  let open
  const opened = new Promise((resolve) => { open = resolve })
  return { open, opened }
}

function steerBody(body, prev, text = "Steer to new instruction", resultFn = () => "REAL_RESULT_42") {
  const next = continueWithToolResults(body, prev, resultFn)
  next.messages.at(-1).content.push({ type: "text", text })
  return next
}

function cancelCount(kit) {
  return kit.acpLog.filter((entry) => entry.method === "session/cancel").length
}

async function settleResponse(resPromise) {
  const res = await resPromise
  if (res.status !== 200) {
    return { status: res.status, body: await res.text() }
  }
  const parsed = await readSse(res)
  return {
    status: 200,
    stopReason: parsed.stopReason,
    text: parsed.content.filter((b) => b.type === "text").map((b) => b.text).join(""),
    tools: parsed.content.filter((b) => b.type === "tool_use").map((b) => b.input),
    error: parsed.error,
  }
}

test("steerInSession: duplicate steer and plain continuation during waitAcpToolsCommitted return 503 without early cancel", { timeout: TEST_TIMEOUT }, async () => {
  // Duplicate steer hitting waitAcpToolsCommitted window
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    let cancelBeforeCommit = null
    const second = gate()
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      const reply = await agent.tool("Read", { path: "/a" })
      assert.equal(reply?.result?.content?.[0]?.text, "REAL_RESULT_42")
      // the call stays uncommitted until the second request has its answer
      await second.opened
      cancelBeforeCommit = agent.cancelPending
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text(`steered:${agent.index}`)
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const steered = steerBody(body, first)
    const reqA = kit.request(steered)
    await steering(kit)
    const resB = await settleResponse(kit.request(steered))
    second.open()
    const resA = await settleResponse(reqA)

    assert.equal(cancelBeforeCommit, false, "duplicate steer must not trigger session/cancel before tool_call_update")
    assert.equal(resA.status, 200)
    assert.equal(resA.stopReason, "end_turn")
    assert.equal(resA.text, "steered:1")
    assert.equal(resB.status, 503)
    assert.match(resB.body, /already steering/)
    assert.equal(kit.acpSpawns.length, 1)
  })

  // Plain non-steer continuation hitting waitAcpToolsCommitted window
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    let cancelBeforeCommit = null
    const second = gate()
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await second.opened
      cancelBeforeCommit = agent.cancelPending
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text(`steered:${agent.index}`)
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const reqA = kit.request(steerBody(body, first))
    await steering(kit)
    const resB = await settleResponse(kit.request(continueWithToolResults(body, first, () => "REAL_RESULT_42")))
    second.open()
    const resA = await settleResponse(reqA)

    assert.equal(cancelBeforeCommit, false)
    assert.equal(resA.status, 200)
    assert.equal(resA.text, "steered:1")
    assert.equal(resB.status, 503)
    assert.match(resB.body, /already steering/)
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("steerInSession: parallel same-name tool calls wait until every in-flight ACP toolCallId commits", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    let cancelAfterSecondOnly = null
    let seenReplies = null
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c2", status: "in_progress" })
      const replies = await agent.tools([["Read", { path: "/a" }], ["Read", { path: "/b" }]])
      seenReplies = replies.map((r) => r?.result?.content?.[0]?.text)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed" })
      // a window for a bridge that stopped waiting at c2 to send its cancel
      await sleep(80)
      cancelAfterSecondOnly = agent.cancelPending
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("parallel steered")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((b) => b.type === "tool_use").length, 2)

    const res = await settleResponse(kit.request(steerBody(body, first, "Steer", (_b, i) => `RES_${i}`)))
    assert.deepEqual(seenReplies, ["RES_0", "RES_1"])
    assert.equal(cancelAfterSecondOnly, false, "must wait for c1 even after c2 completed")
    assert.equal(res.status, 200)
    assert.equal(res.text, "parallel steered")
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("steerInSession: trailing sibling MCP call during steer is held quiet and its socket destroyed on finalize", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    let heldPromise = null
    let heldSettledBeforeCancel = false
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c2", status: "in_progress" })
      heldPromise = agent.tool("Read", { path: "/late-sibling" }).then((reply) => {
        if (!agent.cancelPending) heldSettledBeforeCancel = true
        return reply
      })
      await until("the sibling call to be held", () => liveProc(kit).turn?.cancelledMcpSockets.size === 1)
      // a window for a bridge that answers the held call to do it
      await sleep(40)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("steered cleanly")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const res = await settleResponse(kit.request(steerBody(body, first)))
    assert.equal(res.status, 200)
    assert.equal(res.text, "steered cleanly")
    assert.equal(kit.acpSpawns.length, 1, "held sibling call must not break cancelTurn or force a new session")
    assert.equal(heldSettledBeforeCancel, false, "held sibling socket must stay quiet until cancel/finalize")

    const heldOutcome = await Promise.race([heldPromise, sleep(20_000).then(() => "hung")])
    assert.equal(heldOutcome, null, "finalizeTurn must destroy held sibling sockets so MCP helpers never hang")
  })
})

test("steerInSession: generation output (text or thought) wakes commit wait early and is suppressed on steered turn", { timeout: TEST_TIMEOUT }, async () => {
  for (const kind of ["text", "thought"]) {
    await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
      kit.prompts.push(async (agent) => {
        // Deliberately omit tool_call_update: moving on to generation proves MCP committed.
        agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
        await agent.tool("Read", { path: "/a" })
        if (kind === "text") await agent.text("STALE_POST_TOOL_TEXT")
        else await agent.thought("STALE_POST_TOOL_THOUGHT")
        await agent.waitCancel()
        return { stopReason: "cancelled", usage: USAGE }
      })
      kit.defaultPrompt = async (agent) => {
        await agent.text(`steered-${kind}`)
        return { stopReason: "end_turn", usage: USAGE }
      }

      const body = baseBody()
      const first = await readSse(await kit.request(body))
      const [proc] = [...kit.module.__agyTestAllProcs]
      const turn1 = proc.turn

      const startedAt = Date.now()
      const res = await settleResponse(kit.request(steerBody(body, first)))
      const elapsed = Date.now() - startedAt

      assert.equal(res.status, 200)
      assert.equal(res.text, `steered-${kind}`)
      assert.equal(kit.acpSpawns.length, 1, `${kind} chunk must resolve waitAcpToolsCommitted and keep session`)
      assert.ok(elapsed < WOKEN_WITHIN_MS, `${kind} chunk should wake waitAcpToolsCommitted, not wait it out: took ${elapsed}ms`)
      assert.equal(
        turn1.events.some((ev) => ev.type === "text" || ev.type === "thinking"),
        false,
        `steered turn must suppress ${kind} chunks from the cancelled step`,
      )
    })
  }
})

test("steerInSession: natural end_turn and child crash during commit wait wake immediately and handle session state cleanly", { timeout: TEST_TIMEOUT }, async () => {
  // Natural end_turn without tool_call_update or chunks: wakes immediately, finalizes turn1, reuses session
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await sleep(20)
      return { stopReason: "end_turn", usage: USAGE }
    })
    let prompt2Text = ""
    kit.defaultPrompt = async (agent) => {
      prompt2Text = JSON.stringify(agent.prompt)
      await agent.text("steered after natural end")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const startedAt = Date.now()
    const res = await settleResponse(kit.request(steerBody(body, first)))
    const elapsed = Date.now() - startedAt

    assert.equal(res.status, 200)
    assert.equal(res.text, "steered after natural end")
    assert.equal(kit.acpSpawns.length, 1, "natural completion must finalize turn1 and keep the live session")
    assert.equal(cancelCount(kit), 0)
    assert.ok(elapsed < WOKEN_WITHIN_MS, `Turn.complete() must wake waitAcpToolsCommitted, not wait it out: took ${elapsed}ms`)
    assert.equal(prompt2Text.includes("REAL_RESULT_42"), false)
    assert.equal(prompt2Text.includes("Steer to new instruction"), true)
  })

  // Child SIGKILL during commit wait: wakes immediately and replays in a fresh session
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await sleep(20)
      for (const child of [...kit.children]) child.kill("SIGKILL")
      return new Promise(() => {})
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("replayed after crash")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const startedAt = Date.now()
    const res = await settleResponse(kit.request(steerBody(body, first)))
    const elapsed = Date.now() - startedAt

    assert.equal(res.status, 200)
    assert.equal(res.text, "replayed after crash")
    assert.equal(kit.acpSpawns.length, 2)
    assert.ok(elapsed < WOKEN_WITHIN_MS, `Turn.fail() must wake waitAcpToolsCommitted, not wait it out: took ${elapsed}ms`)
  })
})

test("steerInSession: deferred LONGTOOL result goes via MCP when self-polled, or in steer prompt when unpolled", { timeout: TEST_TIMEOUT }, async () => {
  // Unpolled deferred call: agy received "still running" and moved on without polling -> steer prompt MUST carry REAL_RESULT
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "50" } }, async (kit) => {
    const movedOn = gate()
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      const firstReply = await agent.tool("Read", { path: "/long" })
      assert.match(firstReply?.result?.content?.[0]?.text || "", /still running/)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      movedOn.open()
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    let prompt2 = ""
    kit.defaultPrompt = async (agent) => {
      prompt2 = JSON.stringify(agent.prompt)
      await agent.text("steered unpolled")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await movedOn.opened
    const res = await settleResponse(kit.request(steerBody(body, first, "Steer", () => "LONG_RESULT_77")))

    assert.equal(res.status, 200)
    assert.equal(res.text, "steered unpolled")
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal((prompt2.match(/LONG_RESULT_77/g) || []).length, 1, "unpolled deferred result must be sent in steer prompt")
  })

  // Self-polled deferred call: waiter is active when steer arrives -> delivered via MCP poll, NOT duplicated in steer prompt
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "180" } }, async (kit) => {
    let pollReplyText = null
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/long" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      // the poll waits for the steer however long the machine takes to send it
      kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "600000"
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c2", status: "in_progress" })
      const pollReply = await agent.tool("Read", { path: "/long" })
      pollReplyText = pollReply?.result?.content?.[0]?.text
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    let prompt2 = ""
    kit.defaultPrompt = async (agent) => {
      prompt2 = JSON.stringify(agent.prompt)
      await agent.text("steered polled")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("agy's poll to wait for the result", () => liveProc(kit).turn?.awaitCalls.length === 1)
    const res = await settleResponse(kit.request(steerBody(body, first, "Steer", () => "LONG_RESULT_77")))

    assert.equal(res.status, 200)
    assert.equal(res.text, "steered polled")
    assert.equal(pollReplyText, "LONG_RESULT_77")
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal((prompt2.match(/LONG_RESULT_77/g) || []).length, 0, "live self-polled result must not be duplicated in steer prompt")
  })
})

// The timeout the steer handed to the commit wait, read where it is used.
function recordCommitWaits(kit) {
  const turn = liveProc(kit).turn
  const waits = []
  const wait = turn.waitAcpToolsCommitted
  turn.waitAcpToolsCommitted = function (ids, timeoutMs) {
    waits.push(timeoutMs)
    return wait.call(this, ids, timeoutMs)
  }
  return waits
}

test("steerInSession: AGY_BRIDGE_MCP_COMMIT_WAIT_MS clamps int32 overflow and supports 0ms immediate fallback", { timeout: TEST_TIMEOUT }, async () => {
  // > 2^31 - 1 must clamp to 60s instead of overflowing setTimeout to 1ms
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "3000000000" } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await sleep(80)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("clamped ok")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const waits = recordCommitWaits(kit)
    const res = await settleResponse(kit.request(steerBody(body, first)))
    assert.deepEqual(waits, [60_000], "the commit wait is clamped to MAX_MCP_COMMIT_WAIT_MS")
    assert.equal(res.status, 200)
    assert.equal(res.text, "clamped ok")
    assert.equal(kit.acpSpawns.length, 1, "clamped timeout must not fire at 1ms before tool_call_update")
  })

  // "0" immediately falls back to replay without waiting 5s when uncommitted
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "0" } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("zero-wait replay")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const waits = recordCommitWaits(kit)
    const res = await settleResponse(kit.request(steerBody(body, first)))

    assert.deepEqual(waits, [0], "0ms commit wait should fall back at once, not wait the default 5s")
    assert.equal(res.status, 200)
    assert.equal(res.text, "zero-wait replay")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

test("steerInSession: stale MCP socket arriving before next session/prompt is rejected instead of leaking a phantom tool_use", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    let agent1 = null
    kit.prompts.push(async (agent) => {
      agent1 = agent
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await sleep(15)
      await agent.text("clean next turn")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const [proc] = [...kit.module.__agyTestAllProcs]
    const origStartTurn = proc.startTurn
    let staleCall = null
    proc.startTurn = function (...args) {
      const nextTurn = origStartTurn.apply(this, args)
      // the fake agy's control socket is served in this same tick, so the
      // call is in before the turn's session/prompt goes out
      staleCall = agent1.tool("Read", { path: "/STALE_FROM_CANCELLED_TURN" })
      proc.startTurn = origStartTurn
      return nextTurn
    }

    const res = await settleResponse(kit.request(steerBody(body, first)))
    const staleReply = await staleCall

    assert.equal(res.status, 200)
    assert.equal(res.stopReason, "end_turn")
    assert.equal(res.tools.length, 0, "stale MCP call must never leak into the next turn as tool_use")
    assert.equal(res.text, "clean next turn")
    assert.match(staleReply?.error?.message || "", /no prompt in flight/)
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("steerInSession: pool pressure and repeated unmatched tool results cannot evict or reclaim an active steer", { timeout: TEST_TIMEOUT }, async () => {
  // Pool pressure (evictLRU) while steering
  await withKit({ env: { AGY_BRIDGE_MAX_PROCS: "1", AGY_BRIDGE_DETACHED_EVICT_MS: "10", AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    const other = gate()
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      // the steer stays under way until the other conversation has its answer
      await other.opened
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("survived pool pressure")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body1 = baseBody({ messages: [{ role: "user", content: "conversation one" }] })
    const first = await readSse(await kit.request(body1))
    const steerReq = kit.request(steerBody(body1, first))
    await steering(kit)
    kit.clock.advance(60_000)
    const body2 = baseBody({ messages: [{ role: "user", content: "conversation two" }] })
    const otherRes = await settleResponse(kit.request(body2))
    other.open()
    const steerRes = await settleResponse(steerReq)

    assert.equal(otherRes.status, 503, "pool pressure must reject new conversation rather than evicting steering turn")
    assert.match(otherRes.body, /unfinished responses/)
    assert.equal(steerRes.status, 200)
    assert.equal(steerRes.text, "survived pool pressure")
    assert.equal(kit.acpSpawns.length, 1)
  })

  // unmatched tool results while steering are busy (503, try again) and never reclaim
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    const repeated = gate()
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await repeated.opened
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("survived unmatched repeats")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody({ messages: [{ role: "user", content: "conversation repeat guard" }] })
    const first = await readSse(await kit.request(body))
    const steerReq = kit.request(steerBody(body, first))
    await steering(kit)

    const bogus = continueWithToolResults(body, first, () => "BOGUS")
    for (const block of bogus.messages.at(-1).content) {
      if (block.type === "tool_result") block.tool_use_id = "toolu_unmatched_bogus_id"
    }
    const boguses = []
    for (let i = 0; i < 3; i++) {
      boguses.push(await settleResponse(kit.request(bogus)))
    }
    repeated.open()
    const steerRes = await settleResponse(steerReq)

    assert.deepEqual(boguses.map((r) => r.status), [503, 503, 503])
    assert.equal(steerRes.status, 200)
    assert.equal(steerRes.text, "survived unmatched repeats")
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("steerInSession: deferred self-poll commit wait, foreign ACP tool isolation, failed status commit, and waitLate promptInFlight guard", { timeout: TEST_TIMEOUT }, async () => {
  // 1. Self-polled deferred call must wait for agy's ACP tool_call_update on the poll before session/cancel
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "180", AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    let cancelBeforeCommit = null
    let pollText = null
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/long" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      // the poll waits for the steer however long the machine takes to send it
      kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "600000"
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c2", status: "in_progress" })
      const poll = await agent.tool("Read", { path: "/long" })
      pollText = poll?.result?.content?.[0]?.text
      // a window for a bridge that doesn't wait for the poll's commit to cancel
      await sleep(120)
      cancelBeforeCommit = agent.cancelPending
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("polled deferred ok")
      return { stopReason: "end_turn", usage: USAGE }
    }
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    await until("agy's poll to wait for the result", () => liveProc(kit).turn?.awaitCalls.length === 1)
    const res = await settleResponse(kit.request(steerBody(body, first, "Steer", () => "LONG_77")))
    assert.equal(res.status, 200)
    assert.equal(pollText, "LONG_77")
    assert.equal(cancelBeforeCommit, false, "session/cancel went out before the polled call's tool_call_update")
    assert.equal(kit.acpSpawns.length, 1)
  })

  // 2. Unrelated agy-internal ACP tool in flight must not stall a steer that delivers no live MCP socket
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "50", AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/long" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "internal9", status: "in_progress" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("unpolled deferred ok")
      return { stopReason: "end_turn", usage: USAGE }
    }
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const turn1 = liveProc(kit).turn
    await until("the call deferred and agy's own tool in flight", () =>
      turn1.calls.some((call) => call.deferred) && turn1.activeAcpToolCalls.has("internal9"))
    const t0 = Date.now()
    const res = await settleResponse(kit.request(steerBody(body, first, "Steer", () => "LONG_77")))
    const elapsed = Date.now() - t0
    assert.equal(res.status, 200)
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(elapsed < WOKEN_WITHIN_MS, `stalled ${elapsed}ms on a foreign ACP tool`)
  })

  // 3. Stale MCP call arriving during waitLate between two prompts of the same turn is rejected
  await withKit({ env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "50" } }, async (kit) => {
    let agent1 = null
    kit.prompts.push(async (agent) => {
      agent1 = agent
      await agent.tool("Read", { path: "/long" })
      return { stopReason: "end_turn", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("late ok")
      return { stopReason: "end_turn", usage: USAGE }
    }
    const body = baseBody()
    await readSse(await kit.request(body))
    const [proc] = [...kit.module.__agyTestAllProcs]
    await until("the turn to wait for the late result", () => proc.turn?.lateWaiters.length === 1)
    assert.ok(proc.turn && !proc.turn.done, "turn should be waiting for the late result")
    const outcome = await Promise.race([
      agent1.tool("Read", { path: "/STALE_BETWEEN_PROMPTS" }),
      sleep(20_000).then(() => "accepted-and-pending"),
    ])
    assert.match(outcome?.error?.message || String(outcome), /no prompt in flight/)
  })

  // 4. tool_call_update with status "failed" (e.g. client tool_result is_error) counts as committed
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      await sleep(30)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("failed tool committed")
      return { stopReason: "end_turn", usage: USAGE }
    }
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const t0 = Date.now()
    const res = await settleResponse(kit.request(steerBody(body, first)))
    const elapsed = Date.now() - t0
    assert.equal(res.status, 200)
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(elapsed < WOKEN_WITHIN_MS, `failed status did not count as commit: ${elapsed}ms`)
  })
})



// plugins#1371 (_paper_hands on X): Claude Code with deferred tools declares
// each one ToolSearch loads only from the next request on, a tool-result
// request of the same turn. agy checks a call against the tools listed when
// its prompt began (#942), so that step ends; the session must not: the next
// prompt goes into it after agy has listed the grown catalog. Before, every
// load dropped the session and replayed the whole history into a new one.
test("steerInSession: a tool ToolSearch loads mid-turn keeps the session; the next prompt sees it", async () => {
  await withKit({}, async (kit) => {
    const SEARCH = { name: "ToolSearch", description: "Fetches deferred tools", input_schema: { type: "object", properties: { query: { type: "string" } } } }
    const LOADED = { name: "mcp__fake__tool_7", description: "Fake tool 7", input_schema: { type: "object", properties: { id: { type: "string" } } } }
    let secondPrompt = null
    let listedBeforeSecond = null
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      const reply = await agent.tool("ToolSearch", { query: "select:mcp__fake__tool_7" })
      assert.match(reply?.result?.content?.[0]?.text || "", /Loaded tool: mcp__fake__tool_7/)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.prompts.push(async (agent) => {
      secondPrompt = { sessionId: agent.sessionId, text: agent.prompt.map((p) => p.text || "").join("\n") }
      listedBeforeSecond = kit.listings.at(-1)?.tools || []
      await agent.tool("mcp__fake__tool_7", { id: "r7" })
      return { stopReason: "end_turn", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text(`done:${agent.index}`)
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody({ tools: [READ_TOOL, SEARCH] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.find((b) => b.type === "tool_use")?.name, "ToolSearch")
    const firstSession = kit.acpLog.find((e) => e.method === "session/prompt")?.params?.sessionId
    const second = continueWithToolResults(body, first, () => [{ type: "tool_reference", tool_name: "mcp__fake__tool_7" }])
    second.tools = [READ_TOOL, SEARCH, LOADED]
    const res = await readSse(await kit.request(second))

    assert.equal(kit.acpSpawns.length, 1, "no new agy")
    assert.equal(kit.acpLog.filter((e) => e.method === "session/new").length, 1, "no new session")
    assert.equal(secondPrompt?.sessionId, firstSession, "the next prompt goes into the same session")
    assert.ok(listedBeforeSecond.includes("mcp__fake__tool_7"), `agy listed the loaded tool first: ${listedBeforeSecond}`)
    assert.match(secondPrompt.text, /can be called now: mcp__fake__tool_7/)
    assert.doesNotMatch(secondPrompt.text, /conversation_history|start the task/, "nothing replayed")
    const calls = res.content.filter((b) => b.type === "tool_use")
    assert.deepEqual(calls.map((b) => b.name), ["mcp__fake__tool_7"])

    const third = continueWithToolResults(second, res, () => "record 7: ok")
    const done = await readSse(await kit.request(third))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(kit.acpLog.filter((e) => e.method === "session/new").length, 1)
  })
})

test("steerInSession: hyphenated tag like <channel-notification> beside tool_result steers instead of 400", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: LONG_COMMIT_WAIT } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      agent.update({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
      await agent.tool("Read", { path: "/a" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: USAGE }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("steered-channel-notification")
      return { stopReason: "end_turn", usage: USAGE }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    const notice = '<channel-notification source="slack" channel_id="C123">follow-up message</channel-notification>'
    const res = await settleResponse(kit.request(steerBody(body, first, notice)))

    assert.equal(res.status, 200)
    assert.equal(res.stopReason, "end_turn")
    assert.equal(res.text, "steered-channel-notification")
    assert.equal(kit.acpSpawns.length, 1)
  })
})
