// Concurrent conversation forks sharing a conversationKey (issue #1471,
// post-turn background tasks running beside a user follow-up, and side chats
// opened while a main turn streams).
//
// bun test ./test/concurrent-fork.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

function captureStderr() {
  const lines = []
  const original = process.stderr.write
  process.stderr.write = function write(chunk, ...rest) {
    const text = String(chunk)
    if (text.startsWith("[agy-bridge] ")) {
      try { lines.push(JSON.parse(text.slice("[agy-bridge] ".length))) } catch {}
      return true
    }
    return original.call(this, chunk, ...rest)
  }
  return { lines, restore: () => { process.stderr.write = original } }
}

const openGates = new Set()

function gate() {
  let open
  const opened = new Promise((resolve) => { open = resolve })
  const entry = {
    opened,
    open: () => {
      openGates.delete(entry)
      open()
    },
  }
  openGates.add(entry)
  return entry
}

const promptText = (agent) => (agent.prompt || []).map((part) => part.text || "").join("")

async function waitStarted(startedGate, reqPromise) {
  const outcome = await Promise.race([
    startedGate.opened.then(() => ({ ok: true })),
    reqPromise.then(async (res) => ({ ok: false, status: res.status, text: res.status === 200 ? "" : await res.clone().text() })),
  ])
  if (!outcome.ok && outcome.status !== 200) {
    assert.fail(`expected request to start streaming (200), got ${outcome.status}: ${outcome.text}`)
  }
}

async function withKit(options, fn) {
  const kit = await createBridgeKit({ sessionResume: true, ...options })
  try {
    return await fn(kit)
  } finally {
    for (const g of [...openGates]) g.open()
    await kit.dispose()
  }
}

test("post-turn background tool loop does not block a concurrent main-thread follow-up with 503", async () => {
  const captured = captureStderr()
  try {
    await withKit({}, async (kit) => {
      const bgStreaming = gate()
      const releaseBg = gate()
      const seenPrompts = []
      kit.defaultPrompt = async (agent) => {
        const text = promptText(agent)
        seenPrompts.push(text)
        if (text.includes("BACKGROUND_EXTRACT")) {
          const toolReply = await agent.tool("Read", { path: "/notes/memory.md" })
          bgStreaming.open()
          await releaseBg.opened
          await agent.text(`bg-done:${toolReply?.result?.content?.[0]?.text || ""}`)
          return { stopReason: "end_turn" }
        }
        if (text.includes("MAIN_FOLLOWUP")) {
          await agent.text("main-reply")
          return { stopReason: "end_turn" }
        }
        await agent.text("initial-reply")
        return { stopReason: "end_turn" }
      }

      const headers = { "x-magpie-session": "client:session-bg-fork" }
      const opening = baseBody({
        system: "shared system prompt",
        messages: [{ role: "user", content: "opening turn" }],
      })
      const turn1 = await readSse(await kit.request(opening, { headers }))
      assert.equal(turn1.stopReason, "end_turn")
      const sharedHistory = [...opening.messages, { role: "assistant", content: turn1.content }]

      // Background task starts on the shared prefix and enters a multi-step tool loop.
      const bgStart = {
        ...opening,
        messages: [...sharedHistory, { role: "user", content: "BACKGROUND_EXTRACT save summary" }],
      }
      const bgStep1 = await readSse(await kit.request(bgStart, { headers }))
      assert.equal(bgStep1.stopReason, "tool_use")
      const bgContinue = continueWithToolResults(bgStart, bgStep1, () => "stored-ok")
      const bgStep2Promise = kit.request(bgContinue, { headers })
      await bgStreaming.opened

      // User follow-up arrives on the main branch while background turn is still streaming.
      const mainRes = await kit.request({
        ...opening,
        messages: [...sharedHistory, { role: "user", content: "MAIN_FOLLOWUP next question" }],
      }, { headers })
      assert.equal(mainRes.status, 200, mainRes.status === 200 ? "" : await mainRes.clone().text())
      const mainParsed = await readSse(mainRes)
      assert.equal(mainParsed.stopReason, "end_turn")
      assert.equal(mainParsed.content.find((b) => b.type === "text")?.text, "main-reply")

      // Background turn is preserved and finishes cleanly on its original process.
      releaseBg.open()
      const bgStep2Res = await bgStep2Promise
      assert.equal(bgStep2Res.status, 200)
      const bgStep2 = await readSse(bgStep2Res)
      assert.equal(bgStep2.stopReason, "end_turn")
      assert.equal(bgStep2.content.find((b) => b.type === "text")?.text, "bg-done:stored-ok")

      assert.equal(kit.acpSpawns.length, 2, "primary and fork run in separate processes")
      const forkPrompt = seenPrompts.find((p) => p.includes("MAIN_FOLLOWUP"))
      assert.ok(forkPrompt && !forkPrompt.includes("BACKGROUND_EXTRACT"), "fork replays only its own branch")
    })
  } finally {
    captured.restore()
  }

  const forks = captured.lines.filter((row) => row.action === "session_new" && row.reason === "concurrent_fork")
  assert.equal(forks.length, 1, JSON.stringify(captured.lines.filter((r) => r.action === "session_new")))
  assert.equal(forks[0].resumed, false)
  assert.ok(!JSON.stringify(forks).includes("MAIN_FOLLOWUP"), "session event stays content-free")
})

test("read-only side chat while main turn streams succeeds without disturbing main session continuity", async () => {
  await withKit({}, async (kit) => {
    const mainStreaming = gate()
    const releaseMain = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("MAIN_LONG_TURN")) {
        mainStreaming.open()
        await releaseMain.opened
        await agent.text("main-turn-2-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("SIDE_CHAT_ASK")) {
        await agent.text("side-answer")
        return { stopReason: "end_turn" }
      }
      if (text.includes("MAIN_TURN_3")) {
        await agent.text("main-turn-3-done")
        return { stopReason: "end_turn" }
      }
      await agent.text("turn-1-done")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:side-chat-1471" }
    const opening = baseBody({ system: "shared system", messages: [{ role: "user", content: "hello" }] })
    const turn1 = await readSse(await kit.request(opening, { headers }))
    const history1 = [...opening.messages, { role: "assistant", content: turn1.content }]

    const mainTurn2Req = kit.request({
      ...opening,
      messages: [...history1, { role: "user", content: "MAIN_LONG_TURN work" }],
    }, { headers })
    await mainStreaming.opened

    const sideRes = await kit.request({
      ...opening,
      tools: undefined,
      messages: [...history1, { role: "user", content: "SIDE_CHAT_ASK quick question" }],
    }, { headers })
    assert.equal(sideRes.status, 200, sideRes.status === 200 ? "" : await sideRes.clone().text())
    const sideParsed = await readSse(sideRes)
    assert.equal(sideParsed.stopReason, "end_turn")
    assert.equal(sideParsed.content.find((b) => b.type === "text")?.text, "side-answer")

    releaseMain.open()
    const mainTurn2 = await readSse(await mainTurn2Req)
    assert.equal(mainTurn2.stopReason, "end_turn")
    assert.equal(mainTurn2.content.find((b) => b.type === "text")?.text, "main-turn-2-done")

    // Main thread continues on its original live process without replaying.
    const spawnsBeforeTurn3 = kit.acpSpawns.length
    const mainTurn3 = await readSse(await kit.request({
      ...opening,
      messages: [
        ...history1,
        { role: "user", content: "MAIN_LONG_TURN work" },
        { role: "assistant", content: mainTurn2.content },
        { role: "user", content: "MAIN_TURN_3 follow up" },
      ],
    }, { headers }))
    assert.equal(mainTurn3.stopReason, "end_turn")
    assert.equal(mainTurn3.content.find((b) => b.type === "text")?.text, "main-turn-3-done")
    assert.equal(kit.acpSpawns.length, spawnsBeforeTurn3, "main conversation keeps its live session")
  })
})

test("multi-turn follow-ups on a forked branch reuse the forked session both during and after the primary turn", async () => {
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    const prompts = []
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      prompts.push(text)
      if (text.includes("BG_SLOW")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-finished")
        return { stopReason: "end_turn" }
      }
      if (text.includes("USER_TURN_3")) {
        await agent.text("reply-3")
        return { stopReason: "end_turn" }
      }
      if (text.includes("USER_TURN_2")) {
        await agent.text("reply-2")
        return { stopReason: "end_turn" }
      }
      if (text.includes("USER_TURN_1")) {
        await agent.text("reply-1")
        return { stopReason: "end_turn" }
      }
      await agent.text("base-reply")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-reuse" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "seed" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({
      ...opening,
      messages: [...history0, { role: "user", content: "BG_SLOW extract" }],
    }, { headers })
    await bgStreaming.opened

    // Fork turn 1
    const u1 = { ...opening, messages: [...history0, { role: "user", content: "USER_TURN_1" }] }
    const r1 = await readSse(await kit.request(u1, { headers }))
    assert.equal(r1.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2)

    // Fork turn 2 while primary is still running: must reuse fork process (delta only)
    const u2 = {
      ...opening,
      messages: [...u1.messages, { role: "assistant", content: r1.content }, { role: "user", content: "USER_TURN_2" }],
    }
    const r2 = await readSse(await kit.request(u2, { headers }))
    assert.equal(r2.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "fork turn 2 must reuse the forked process")
    assert.ok(!prompts.at(-1).includes("USER_TURN_1"), "fork turn 2 sends only the new delta")

    // Primary finishes and goes idle on its own branch.
    releaseBg.open()
    const bgRes = await readSse(await bgPromise)
    assert.equal(bgRes.stopReason, "end_turn")

    // Fork turn 3 after primary is idle: still reuses the forked process without cold replay.
    const u3 = {
      ...opening,
      messages: [...u2.messages, { role: "assistant", content: r2.content }, { role: "user", content: "USER_TURN_3" }],
    }
    const r3 = await readSse(await kit.request(u3, { headers }))
    assert.equal(r3.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "fork turn 3 must reuse the warm forked process")
    assert.ok(!prompts.at(-1).includes("USER_TURN_2"), "fork turn 3 sends only the new delta")
  })
})

test("forked branch can execute its own tool loop while primary turn is still active", async () => {
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("BG_HOLD")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-complete")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_TOOL")) {
        const res = await agent.tool("Read", { path: "/fork/file" })
        await agent.text(`fork-got:${res?.result?.content?.[0]?.text || ""}`)
        return { stopReason: "end_turn" }
      }
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-tools" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({
      ...opening,
      messages: [...history0, { role: "user", content: "BG_HOLD" }],
    }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_TOOL read" }] }
    const forkStep1Res = await kit.request(forkBody, { headers })
    assert.equal(forkStep1Res.status, 200)
    const forkStep1 = await readSse(forkStep1Res)
    assert.equal(forkStep1.stopReason, "tool_use")

    const forkStep2Res = await kit.request(continueWithToolResults(forkBody, forkStep1, () => "fork-data"), { headers })
    assert.equal(forkStep2Res.status, 200)
    const forkStep2 = await readSse(forkStep2Res)
    assert.equal(forkStep2.stopReason, "end_turn")
    assert.equal(forkStep2.content.find((b) => b.type === "text")?.text, "fork-got:fork-data")

    releaseBg.open()
    const bgDone = await readSse(await bgPromise)
    assert.equal(bgDone.stopReason, "end_turn")
    assert.equal(bgDone.content.find((b) => b.type === "text")?.text, "bg-complete")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

test("duplicate resends (primary, forked, after primary settles) and premature continuations still return 503", async () => {
  await withKit({}, async (kit) => {
    const primaryStreaming = gate()
    const releasePrimary = gate()
    const forkStreaming = gate()
    const releaseFork = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("PRIMARY_WORK")) {
        primaryStreaming.open()
        await releasePrimary.opened
        await agent.text("primary-ok")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_WORK")) {
        forkStreaming.open()
        await releaseFork.opened
        await agent.text("fork-ok")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:resend-guard" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "init" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const primaryBody = { ...opening, messages: [...history0, { role: "user", content: "PRIMARY_WORK" }] }
    const primaryPromise = kit.request(primaryBody, { headers })
    await primaryStreaming.opened

    // 1. Exact duplicate resend of primary multi-turn request -> 503
    const dupPrimary = await kit.request(primaryBody, { headers })
    assert.equal(dupPrimary.status, 503)
    assert.match(await dupPrimary.text(), /unfinished response/)

    // 2. Premature continuation past primary's started prompt -> 503
    const premature = await kit.request({
      ...opening,
      messages: [
        ...primaryBody.messages,
        { role: "assistant", content: "partial" },
        { role: "user", content: "keep going" },
      ],
    }, { headers })
    assert.equal(premature.status, 503)
    assert.match(await premature.text(), /unfinished response/)

    // 3. Distinct fork succeeds and starts running on a second process
    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_WORK" }] }
    const forkPromise = kit.request(forkBody, { headers })
    await waitStarted(forkStreaming, forkPromise)
    assert.equal(kit.acpSpawns.length, 2)

    // 4. Duplicate resend of the running forked request -> 503 (must not spawn a 3rd proc)
    const dupFork = await kit.request(forkBody, { headers })
    assert.equal(dupFork.status, 503)
    assert.match(await dupFork.text(), /unfinished response/)
    assert.equal(kit.acpSpawns.length, 2)

    // 5. Primary finishes while fork is still running; resend of fork -> still 503!
    releasePrimary.open()
    const primaryDone = await readSse(await primaryPromise)
    assert.equal(primaryDone.stopReason, "end_turn")

    const dupForkAfterPrimary = await kit.request(forkBody, { headers })
    assert.equal(dupForkAfterPrimary.status, 503)
    assert.match(await dupForkAfterPrimary.text(), /unfinished response/)
    assert.equal(kit.acpSpawns.length, 2)

    releaseFork.open()
    const forkDone = await readSse(await forkPromise)
    assert.equal(forkDone.stopReason, "end_turn")
  })
})

test("fork from an earlier prefix succeeds while a later turn is actively streaming", async () => {
  await withKit({}, async (kit) => {
    const turn3Streaming = gate()
    const releaseTurn3 = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("TURN_3_MAIN")) {
        turn3Streaming.open()
        await releaseTurn3.opened
        await agent.text("turn-3-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("EARLIER_SIDE")) {
        await agent.text("earlier-side-done")
        return { stopReason: "end_turn" }
      }
      await agent.text(`reply-${agent.index}`)
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:earlier-prefix" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "m1" }] })
    const r1 = await readSse(await kit.request(opening, { headers }))
    const h2 = [...opening.messages, { role: "assistant", content: r1.content }]
    const m2Body = { ...opening, messages: [...h2, { role: "user", content: "m2" }] }
    const r2 = await readSse(await kit.request(m2Body, { headers }))
    const h4 = [...m2Body.messages, { role: "assistant", content: r2.content }]

    const turn3Promise = kit.request({ ...opening, messages: [...h4, { role: "user", content: "TURN_3_MAIN" }] }, { headers })
    await turn3Streaming.opened

    const sideRes = await kit.request({ ...opening, messages: [...h2, { role: "user", content: "EARLIER_SIDE" }] }, { headers })
    assert.equal(sideRes.status, 200, sideRes.status === 200 ? "" : await sideRes.clone().text())
    const sideParsed = await readSse(sideRes)
    assert.equal(sideParsed.stopReason, "end_turn")
    assert.equal(sideParsed.content.find((b) => b.type === "text")?.text, "earlier-side-done")

    releaseTurn3.open()
    const turn3Done = await readSse(await turn3Promise)
    assert.equal(turn3Done.stopReason, "end_turn")
    assert.equal(turn3Done.content.find((b) => b.type === "text")?.text, "turn-3-done")
  })
})

test("concurrent fork respects AGY_BRIDGE_MAX_PROCS and returns 503 without evicting active turn", async () => {
  await withKit({ env: { AGY_BRIDGE_MAX_PROCS: "1" } }, async (kit) => {
    const streaming = gate()
    const release = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("ACTIVE_ONLY")) {
        streaming.open()
        await release.opened
        await agent.text("still-alive")
        return { stopReason: "end_turn" }
      }
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:max-procs" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const activePromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "ACTIVE_ONLY" }] }, { headers })
    await streaming.opened

    const blocked = await kit.request({ ...opening, messages: [...history0, { role: "user", content: "FORK_OVER_LIMIT" }] }, { headers })
    assert.equal(blocked.status, 503)
    assert.match(await blocked.text(), /unfinished responses/)

    release.open()
    const activeDone = await readSse(await activePromise)
    assert.equal(activeDone.stopReason, "end_turn")
    assert.equal(activeDone.content.find((b) => b.type === "text")?.text, "still-alive")
  })
})

test("steering a forked branch's tool turn keeps the forked session and does not disturb the active primary turn", async () => {
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("BG_ACTIVE")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-intact")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_STEER_STEP")) {
        agent.update({ sessionUpdate: "tool_call", toolCallId: "fc1", status: "in_progress" })
        await agent.tool("Read", { path: "/fork/steer" })
        agent.update({ sessionUpdate: "tool_call_update", toolCallId: "fc1", status: "completed" })
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      if (text.includes("STEER_NOW")) {
        await agent.text("fork-steered-ok")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-steer" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "BG_ACTIVE" }] }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_STEER_STEP" }] }
    const forkTool = await readSse(await kit.request(forkBody, { headers }))
    assert.equal(forkTool.stopReason, "tool_use")
    const call = forkTool.content.find((b) => b.type === "tool_use")
    const steeredBody = {
      ...forkBody,
      messages: [
        ...forkBody.messages,
        { role: "assistant", content: forkTool.content },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: call.id, content: "tool-out" },
            { type: "text", text: "STEER_NOW pivot" },
          ],
        },
      ],
    }
    const steeredRes = await kit.request(steeredBody, { headers })
    assert.equal(steeredRes.status, 200, steeredRes.status === 200 ? "" : await steeredRes.clone().text())
    const steered = await readSse(steeredRes)
    assert.equal(steered.stopReason, "end_turn")
    assert.equal(steered.content.find((b) => b.type === "text")?.text, "fork-steered-ok")
    assert.equal(kit.acpSpawns.length, 2, "steer kept the forked process without spawning a third")

    releaseBg.open()
    const bgDone = await readSse(await bgPromise)
    assert.equal(bgDone.stopReason, "end_turn")
    assert.equal(bgDone.content.find((b) => b.type === "text")?.text, "bg-intact")
  })
})

test("detached pending-MCP forked sibling recovers dropped, answered, and fork lineages while preserving 400 conflict", async () => {
  // 1. dropped (warm keep) + 400 conflict while primary is actively streaming
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    const prompts = []
    let droppedReply = null
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      prompts.push(text)
      if (text.includes("BG_KEEP_ALIVE")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-alive-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_DROP_CALL")) {
        await agent.text("Checking fork file.")
        agent.update({ sessionUpdate: "tool_call", toolCallId: "dc1", status: "in_progress" })
        droppedReply = await agent.tool("Read", { path: "/fork/drop" })
        agent.update({ sessionUpdate: "tool_call_update", toolCallId: "dc1", status: "failed" })
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      if (text.includes("AFTER_DROP_CALL")) {
        await agent.text("fork-kept-after-drop")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-lineage-dropped" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "BG_KEEP_ALIVE" }] }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_DROP_CALL" }] }
    const forkStep = await readSse(await kit.request(forkBody, { headers }))
    assert.equal(forkStep.stopReason, "tool_use")
    assert.equal(kit.acpSpawns.length, 2)

    // Unanswered pending tool_use on detached forked sibling still returns 400 tool_state_conflict.
    const conflictRes = await kit.request({
      ...forkBody,
      messages: [
        ...forkBody.messages,
        { role: "assistant", content: forkStep.content },
        { role: "user", content: "still no tool result" },
      ],
    }, { headers })
    assert.equal(conflictRes.status, 400)
    assert.match(await conflictRes.text(), /tool_state_conflict|pending tool call/)

    // Dropped pending call keeps the warm forked sibling without touching active primary.
    const droppedRes = await kit.request({
      ...forkBody,
      messages: [
        ...forkBody.messages,
        { role: "assistant", content: [{ type: "text", text: "Checking fork file." }] },
        { role: "user", content: "AFTER_DROP_CALL" },
      ],
    }, { headers })
    assert.equal(droppedRes.status, 200, droppedRes.status === 200 ? "" : await droppedRes.clone().text())
    const droppedParsed = await readSse(droppedRes)
    assert.equal(droppedParsed.stopReason, "end_turn")
    assert.equal(droppedParsed.content.find((b) => b.type === "text")?.text, "fork-kept-after-drop")
    assert.equal(kit.acpSpawns.length, 2, "dropped call kept the forked process without spawning a third")
    assert.equal(droppedReply?.result?.isError, true)
    assert.match(droppedReply?.result?.content?.[0]?.text ?? "", /not executed/)
    assert.ok(!prompts.at(-1).includes("FORK_DROP_CALL"), "kept fork sends only the new delta")

    releaseBg.open()
    const bgDone = await readSse(await bgPromise)
    assert.equal(bgDone.stopReason, "end_turn")
    assert.equal(bgDone.content.find((b) => b.type === "text")?.text, "bg-alive-done")
  })

  // 2. answered lineage while primary is still running
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    let supersededReply = null
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("BG_ANS_ALIVE")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-ans-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_ANS_CALL") && !text.includes("AFTER_ANSWERED")) {
        supersededReply = await agent.tool("Read", { path: "/fork/ans" })
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      if (text.includes("AFTER_ANSWERED")) {
        await agent.text("fork-answered-recovered")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-lineage-answered" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "BG_ANS_ALIVE" }] }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_ANS_CALL" }] }
    const forkStep = await readSse(await kit.request(forkBody, { headers }))
    assert.equal(forkStep.stopReason, "tool_use")
    const call = forkStep.content.find((b) => b.type === "tool_use")

    const answeredRes = await kit.request({
      ...forkBody,
      messages: [
        ...forkBody.messages,
        { role: "assistant", content: forkStep.content },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ans-value" }] },
        { role: "assistant", content: [{ type: "text", text: "already handled" }] },
        { role: "user", content: "AFTER_ANSWERED" },
      ],
    }, { headers })
    assert.equal(answeredRes.status, 200, answeredRes.status === 200 ? "" : await answeredRes.clone().text())
    const answeredParsed = await readSse(answeredRes)
    assert.equal(answeredParsed.stopReason, "end_turn")
    assert.equal(answeredParsed.content.find((b) => b.type === "text")?.text, "fork-answered-recovered")
    assert.match(supersededReply?.result?.content?.[0]?.text ?? "", /superseded/)

    releaseBg.open()
    const bgDone = await readSse(await bgPromise)
    assert.equal(bgDone.stopReason, "end_turn")
    assert.equal(bgDone.content.find((b) => b.type === "text")?.text, "bg-ans-done")
  })

  // 3. fork lineage after primary finishes and goes idle
  await withKit({}, async (kit) => {
    const bgStreaming = gate()
    const releaseBg = gate()
    let supersededReply = null
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("BG_FINISH_FIRST")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-finished")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_SUPERSEDE") && !text.includes("RECOVER_AFTER_PRIMARY")) {
        await agent.text("Original fork text.")
        supersededReply = await agent.tool("Read", { path: "/fork/old" })
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      if (text.includes("RECOVER_AFTER_PRIMARY")) {
        await agent.text("fork-superseded-ok")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-lineage-fork" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "start" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const bgPromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "BG_FINISH_FIRST" }] }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_SUPERSEDE" }] }
    const forkStep = await readSse(await kit.request(forkBody, { headers }))
    assert.equal(forkStep.stopReason, "tool_use")

    // Primary completes and goes idle while forked sibling remains detached pending-MCP.
    releaseBg.open()
    const bgDone = await readSse(await bgPromise)
    assert.equal(bgDone.stopReason, "end_turn")

    // Rewritten assistant text without the pending tool call -> lineage "fork" supersedes detached sibling.
    const forkRecoverRes = await kit.request({
      ...forkBody,
      messages: [
        ...forkBody.messages,
        { role: "assistant", content: [{ type: "text", text: "Different assistant text." }] },
        { role: "user", content: "RECOVER_AFTER_PRIMARY" },
      ],
    }, { headers })
    assert.equal(forkRecoverRes.status, 200, forkRecoverRes.status === 200 ? "" : await forkRecoverRes.clone().text())
    const forkRecoverParsed = await readSse(forkRecoverRes)
    assert.equal(forkRecoverParsed.stopReason, "end_turn")
    assert.equal(forkRecoverParsed.content.find((b) => b.type === "text")?.text, "fork-superseded-ok")
    assert.match(supersededReply?.result?.content?.[0]?.text ?? "", /superseded/)
  })
})

test("premature assistant-prefill and appended-user continuations are rejected with 503 on both primary and forked turns", async () => {
  await withKit({}, async (kit) => {
    const primaryStreaming = gate()
    const releasePrimary = gate()
    const forkStreaming = gate()
    const releaseFork = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("PRIMARY_GUARD")) {
        primaryStreaming.open()
        await releasePrimary.opened
        await agent.text("primary-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_GUARD")) {
        forkStreaming.open()
        await releaseFork.opened
        await agent.text("fork-done")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:prefill-appended-guard" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "init" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    const primaryBody = { ...opening, messages: [...history0, { role: "user", content: "PRIMARY_GUARD" }] }
    const primaryPromise = kit.request(primaryBody, { headers })
    await primaryStreaming.opened

    // Premature assistant-prefill continuation on primary -> 503
    const primaryPrefill = await kit.request({
      ...opening,
      messages: [...primaryBody.messages, { role: "assistant", content: "partial prefill" }],
    }, { headers })
    assert.equal(primaryPrefill.status, 503)
    assert.match(await primaryPrefill.text(), /unfinished response/)

    // Premature appended-user continuation on primary -> 503
    const primaryAppended = await kit.request({
      ...opening,
      messages: [...primaryBody.messages, { role: "user", content: "appended follow-up" }],
    }, { headers })
    assert.equal(primaryAppended.status, 503)
    assert.match(await primaryAppended.text(), /unfinished response/)

    // Distinct fork still succeeds
    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_GUARD" }] }
    const forkPromise = kit.request(forkBody, { headers })
    await waitStarted(forkStreaming, forkPromise)
    assert.equal(kit.acpSpawns.length, 2)

    // Premature assistant-prefill continuation on forked sibling -> 503
    const forkPrefill = await kit.request({
      ...opening,
      messages: [...forkBody.messages, { role: "assistant", content: "fork partial prefill" }],
    }, { headers })
    assert.equal(forkPrefill.status, 503)
    assert.match(await forkPrefill.text(), /unfinished response/)

    // Premature appended-user continuation on forked sibling -> 503
    const forkAppended = await kit.request({
      ...opening,
      messages: [...forkBody.messages, { role: "user", content: "fork appended user" }],
    }, { headers })
    assert.equal(forkAppended.status, 503)
    assert.match(await forkAppended.text(), /unfinished response/)
    assert.equal(kit.acpSpawns.length, 2, "premature continuations must not spawn extra processes")

    releaseFork.open()
    releasePrimary.open()
    assert.equal((await readSse(await forkPromise)).stopReason, "end_turn")
    assert.equal((await readSse(await primaryPromise)).stopReason, "end_turn")
  })
})

test("auth retry on a normal-path forked process uses proc.convKey without colliding with active or idle primary", async () => {
  const AUTH_EXPIRED_ENDING = "\n⚠ Authentication expired. Please log back in.\n"
  await withKit({}, async (kit) => {
    const primaryStreaming = gate()
    const releasePrimary = gate()
    let fork1Calls = 0
    let fork2Calls = 0
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("PRIMARY_AUTH_HOLD")) {
        primaryStreaming.open()
        await releasePrimary.opened
        await agent.text("primary-turn-2-ok")
        return { stopReason: "end_turn" }
      }
      if (text.includes("PRIMARY_TURN_3_WARM")) {
        await agent.text("primary-turn-3-warm-ok")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_TURN_2_AUTH")) {
        fork2Calls++
        if (fork2Calls === 1) {
          await agent.text(AUTH_EXPIRED_ENDING)
          return { stopReason: "end_turn" }
        }
        await agent.text("fork-turn-2-retried-ok")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_TURN_1_AUTH")) {
        fork1Calls++
        if (fork1Calls === 1) {
          await agent.text(AUTH_EXPIRED_ENDING)
          return { stopReason: "end_turn" }
        }
        await agent.text("fork-turn-1-retried-ok")
        return { stopReason: "end_turn" }
      }
      await agent.text("seed-ok")
      return { stopReason: "end_turn" }
    }

    const headers = { "x-magpie-session": "client:fork-auth-retry" }
    const opening = baseBody({ system: "shared", messages: [{ role: "user", content: "seed" }] })
    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]

    // Primary streams while fork turn 1 hits auth retry on normal concurrent_fork path.
    const primaryTurn2Body = { ...opening, messages: [...history0, { role: "user", content: "PRIMARY_AUTH_HOLD" }] }
    const primaryPromise = kit.request(primaryTurn2Body, { headers })
    await primaryStreaming.opened

    const fork1Body = { ...opening, messages: [...history0, { role: "user", content: "FORK_TURN_1_AUTH" }] }
    const fork1Res = await kit.request(fork1Body, { headers })
    assert.equal(fork1Res.status, 200)
    const fork1 = await readSse(fork1Res)
    assert.equal(fork1.error, null)
    assert.equal(fork1.stopReason, "end_turn")
    assert.equal(fork1.content.find((b) => b.type === "text")?.text, "fork-turn-1-retried-ok")
    assert.equal(fork1Calls, 2, "fork turn 1 retried auth without colliding with active primary")

    // Primary finishes cleanly and stays idle under its canonical convKey.
    releasePrimary.open()
    const primaryTurn2 = await readSse(await primaryPromise)
    assert.equal(primaryTurn2.stopReason, "end_turn")
    assert.equal(primaryTurn2.content.find((b) => b.type === "text")?.text, "primary-turn-2-ok")

    // Fork turn 2 reuses the warm forked sibling and triggers auth retry: must NOT overwrite idle primary.
    const fork2Body = {
      ...opening,
      messages: [
        ...fork1Body.messages,
        { role: "assistant", content: fork1.content },
        { role: "user", content: "FORK_TURN_2_AUTH" },
      ],
    }
    const fork2 = await readSse(await kit.request(fork2Body, { headers }))
    assert.equal(fork2.error, null)
    assert.equal(fork2.stopReason, "end_turn")
    assert.equal(fork2.content.find((b) => b.type === "text")?.text, "fork-turn-2-retried-ok")
    assert.equal(fork2Calls, 2)

    // Primary turn 3 still reuses its intact idle session without spawning a new process.
    const spawnsBeforePrimary3 = kit.acpSpawns.length
    const primaryTurn3 = await readSse(await kit.request({
      ...opening,
      messages: [
        ...primaryTurn2Body.messages,
        { role: "assistant", content: primaryTurn2.content },
        { role: "user", content: "PRIMARY_TURN_3_WARM" },
      ],
    }, { headers }))
    assert.equal(primaryTurn3.stopReason, "end_turn")
    assert.equal(primaryTurn3.content.find((b) => b.type === "text")?.text, "primary-turn-3-warm-ok")
    assert.equal(kit.acpSpawns.length, spawnsBeforePrimary3, "idle primary session survived fork auth retry untouched")
  })
})

test("derived # fork key does not consume primary legacyConvKey parked entry", async () => {
  await withKit({
    indexTransform: (source) =>
      source + "\nexport { takeParked as __testTakeParked, park as __testPark, parked as __testParked, conversationKey as __testConversationKey, sessionInstructions as __testSessionInstructions, sentInstructionsIdentity as __testSentInstructionsIdentity, digest as __testDigest };\n",
  }, async (kit) => {
    const {
      __testTakeParked: takeParked,
      __testPark: park,
      __testParked: parked,
      __testConversationKey: conversationKey,
      __testSessionInstructions: sessionInstructions,
      __testSentInstructionsIdentity: sentInstructionsIdentity,
      __testDigest: digest,
    } = kit.module

    const headers = { "x-magpie-session": "client:legacy-park-isolation" }
    const system = "You are Claude Code, Anthropic's official CLI for Claude.\n\nYou are powered by the model agy-cli/gemini-4-argon[1m]."
    const opening = baseBody({ system, messages: [{ role: "user", content: "seed legacy" }] })
    const convKey = conversationKey(opening, headers["x-magpie-session"], "", false, false)
    const legacyConvKey = conversationKey(opening, headers["x-magpie-session"], "", true, false)
    assert.notEqual(legacyConvKey, convKey, "model line produces distinct legacyConvKey")

    const instructions = sessionInstructions(opening, "")
    const history = [
      { role: "user", content: "seed legacy" },
      { role: "assistant", content: [{ type: "text", text: "primary-parked-reply" }] },
    ]
    park({
      convKey: legacyConvKey,
      sessionId: "sess-primary-legacy",
      resumable: true,
      hasSentFirstTurn: true,
      expectedMessages: history,
      workDir: null,
      instructions,
      media: false,
      search: false,
      orchestrator: false,
      dead: false,
      turn: null,
      historyInvalid: false,
      seeding: false,
      canPark() { return true },
    })
    parked.get(legacyConvKey).instructionsHash = digest(sentInstructionsIdentity(instructions, true))
    assert.equal(parked.has(legacyConvKey), true)

    // Direct lookup under derived # key must ignore legacyConvKey and leave primary's parked entry intact.
    const miss = {}
    const forkResume = takeParked(`${convKey}#req_fork1`, {
      legacyConvKey,
      workDir: null,
      instructions,
      history,
      messages: [...history, { role: "user", content: "fork message" }],
      media: false,
      search: false,
      orchestrator: false,
    }, miss)
    assert.equal(forkResume, null)
    assert.equal(miss.reason, "none")
    assert.equal(parked.has(legacyConvKey), true, "derived # key must not consume or delete primary legacyConvKey entry")

    // End-to-end drop_live on a forked # tool turn also leaves primary's legacyConvKey parked entry untouched.
    const bgStreaming = gate()
    const releaseBg = gate()
    kit.defaultPrompt = async (agent) => {
      const text = promptText(agent)
      if (text.includes("BG_LEGACY_HOLD")) {
        bgStreaming.open()
        await releaseBg.opened
        await agent.text("bg-legacy-done")
        return { stopReason: "end_turn" }
      }
      if (text.includes("FORK_DROP_LIVE") && !text.includes("DROP_LIVE_STEER")) {
        await agent.tool("Read", { path: "/fork/legacy" })
        await agent.waitCancel()
        return { stopReason: "cancelled" }
      }
      if (text.includes("DROP_LIVE_STEER")) {
        await agent.text("fork-replayed-ok")
        return { stopReason: "end_turn" }
      }
      await agent.text("primary-parked-reply")
      return { stopReason: "end_turn" }
    }

    const base = await readSse(await kit.request(opening, { headers }))
    const history0 = [...opening.messages, { role: "assistant", content: base.content }]
    const bgPromise = kit.request({ ...opening, messages: [...history0, { role: "user", content: "BG_LEGACY_HOLD" }] }, { headers })
    await bgStreaming.opened

    const forkBody = { ...opening, messages: [...history0, { role: "user", content: "FORK_DROP_LIVE" }] }
    const forkTool = await readSse(await kit.request(forkBody, { headers }))
    assert.equal(forkTool.stopReason, "tool_use")

    // Trigger drop_live (prefill/history_mismatch) on the forked tool turn.
    const call = forkTool.content.find((b) => b.type === "tool_use")
    const dropLiveRes = await kit.request({
      ...forkBody,
      messages: [
        { role: "user", content: "seed legacy" },
        { role: "assistant", content: [{ type: "text", text: "edited-history-forces-drop-live" }] },
        { role: "user", content: "FORK_DROP_LIVE" },
        { role: "assistant", content: forkTool.content },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "DROP_LIVE_STEER" }] },
      ],
    }, { headers })
    assert.equal(dropLiveRes.status, 200, dropLiveRes.status === 200 ? "" : await dropLiveRes.clone().text())
    const dropLiveParsed = await readSse(dropLiveRes)
    assert.equal(dropLiveParsed.stopReason, "end_turn")
    assert.equal(parked.has(legacyConvKey), true, "fork drop_live must leave primary legacyConvKey entry untouched")

    releaseBg.open()
    assert.equal((await readSse(await bgPromise)).stopReason, "end_turn")

    // Canonical convKey can still consume its legacyConvKey parked entry.
    const primaryResume = takeParked(convKey, {
      legacyConvKey,
      workDir: null,
      instructions,
      history,
      messages: [...history, { role: "user", content: "primary follow-up" }],
      media: false,
      search: false,
      orchestrator: false,
    })
    assert.ok(primaryResume, "canonical convKey must still resume from legacyConvKey")
    assert.equal(primaryResume.sessionId, "sess-primary-legacy")
  })
})


