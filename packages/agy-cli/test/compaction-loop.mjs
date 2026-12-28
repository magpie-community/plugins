// Guards for plugins#2490 on top of foldOverfull (0.1.259):
// 1. parkRebase must not session/resume an overfull or looping session when
//    the client folds earlier turns (while keeping #1693 side-turn rebases).
// 2. Mid-tool-turn message-reducing folds (e.g. Pi's <summary> format) must
//    also respect foldOverfull and back-to-back loop detection, without
//    breaking #2205 in-place tool-result clearing.
// 3. Back-to-back folds below half the model's window break the loop on a
//    per-turn counter (not defeated by multi-step tool turns or canonicalized
//    tool_use.input on the pending assistant message), while spaced folds
//    (#1401) still keep the live session.
//
// node --test packages/agy-cli/test/compaction-loop.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

globalThis.fetch = () => { throw new Error("offline fixture") }

const NEON = "agy-cli/gemini-4-neon"
const READ_TOOL = {
  name: "Read",
  description: "Read a file",
  input_schema: {
    type: "object",
    properties: { path: { type: "string" }, encoding: { type: "string" } },
    required: ["path"],
  },
}
const FOLD_TOOL = {
  name: "Fold",
  description: "Fold earlier steps",
  input_schema: { type: "object", properties: { note: { type: "string" } } },
}
const DISPATCH_TOOL = {
  name: "Dispatch",
  description: "Hand work to a worker",
  input_schema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
}

const BILI_SUMMARY_1 = "[Compressed conversation section] — first fold\nRead files 0..10; build passes."
const BILI_SUMMARY_2 = "[Compressed conversation section] — second fold\nCompacted again; still waiting."
const PI_SUMMARY_1 = "<summary>The conversation history before this point was compacted.</summary>"
const PI_SUMMARY_2 = "<summary>The conversation history was compacted a second time.</summary>"

const countMethod = (kit, method) => kit.acpLog.filter((entry) => entry.method === method).length
const promptsOf = (kit) => kit.acpLog
  .filter((entry) => entry.method === "session/prompt")
  .map((entry) => (entry.params?.prompt || []).map((part) => part.text || "").join("\n"))

async function withKit(options, fn) {
  // The historical #2490 fixtures used Neon's server-default 512K window.
  const kit = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true, env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }, ...options })
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

for (const [label, env, cachedReadTokens] of [
  ["512K opt-out", { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }, 435_089],
  ["1M default", {}, 800_000],
]) test(`overfull idle fold preserving the opening turn opens a fresh session instead of rebasing (plugins#2490, ${label})`, async () => {
  await withKit({ env }, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      await agent.text(`reply ${promptIdx}`)
      return {
        stopReason: "end_turn",
        usage: promptIdx <= 3
          ? { inputTokens: 11_554, cachedReadTokens, outputTokens: 900 }
          : { inputTokens: 35_000, cachedReadTokens: 0, outputTokens: 200 },
      }
    }
    const meta = { user_id: "overfull-idle-no-rebase" }
    let messages = [{ role: "user", content: "turn one " + "x".repeat(600) }]
    let r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")

    messages = [...messages, { role: "assistant", content: "reply 1" }, { role: "user", content: "turn two " + "y".repeat(600) }]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")

    messages = [...messages, { role: "assistant", content: "reply 2" }, { role: "user", content: "turn three " + "z".repeat(600) }]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 1)

    // Preserving turn 1 (user + assistant) before the summary gives parkRebase
    // a shared 2-row prefix; it must still open a fresh session rather than
    // session/resume the overfull session.
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: BILI_SUMMARY_1 }] },
      { role: "assistant", content: "reply 3" },
      { role: "user", content: "turn four after fold" },
    ]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 2, "must open a fresh session instead of reusing or rebasing")
    assert.equal(countMethod(kit, "session/resume"), 0, "must not session/resume the overfull session via parkRebase")
    assert.ok(promptsOf(kit).at(-1).includes("<conversation_history>"))
    assert.ok(promptsOf(kit).at(-1).includes(BILI_SUMMARY_1))
  })
})

test("overfull idle compaction in a custom summary format also refuses parkRebase (plugins#2490)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      await agent.text(`reply ${promptIdx}`)
      return {
        stopReason: "end_turn",
        usage: promptIdx <= 3
          ? { inputTokens: 11_554, cachedReadTokens: 435_089, outputTokens: 900 }
          : { inputTokens: 32_000, cachedReadTokens: 0, outputTokens: 200 },
      }
    }
    const meta = { user_id: "overfull-pi-idle-no-rebase" }
    let messages = [{ role: "user", content: "turn one " + "x".repeat(600) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    messages = [...messages, { role: "assistant", content: "reply 1" }, { role: "user", content: "turn two " + "y".repeat(600) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    messages = [...messages, { role: "assistant", content: "reply 2" }, { role: "user", content: "turn three " + "z".repeat(600) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))

    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: PI_SUMMARY_1 }] },
      { role: "assistant", content: "reply 3" },
      { role: "user", content: "turn four after pi fold" },
    ]
    const r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 2, "must open a fresh session")
    assert.equal(countMethod(kit, "session/resume"), 0, "must not session/resume the 446k session")
  })
})

test("overfull mid-tool-turn compaction opens a fresh session instead of reusing or rebasing (plugins#2490)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      if (promptIdx === 1) {
        await agent.text("ready")
        // Seed live session at 390k tokens (xiangsam's Pi trace on Neon)
        return { stopReason: "end_turn", usage: { inputTokens: 60_000, cachedReadTokens: 330_000, outputTokens: 200 } }
      }
      if (promptIdx === 2) {
        await agent.tool("Read", { path: "/a.txt" })
        await agent.tool("Read", { path: "/b.txt" })
        await agent.tool("Fold", { note: "compact" })
        await agent.tool("Dispatch", { task: "should not drain on bloated session" })
        await agent.text("done old")
        return { stopReason: "end_turn" }
      }
      await agent.text("fresh session answer")
      return { stopReason: "end_turn", usage: { inputTokens: 58_000, cachedReadTokens: 0, outputTokens: 200 } }
    }
    const meta = { user_id: "overfull-mid-turn-pi" }
    const tools = [READ_TOOL, FOLD_TOOL, DISPATCH_TOOL]
    let messages = [{ role: "user", content: "start work " + "x".repeat(400) }]
    let r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(r.stopReason, "end_turn")

    messages = [...messages, { role: "assistant", content: "ready" }, { role: "user", content: "run tools" }]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    for (const expectedName of ["Read", "Read", "Fold"]) {
      assert.equal(r.stopReason, "tool_use")
      const call = r.content.find((b) => b.type === "tool_use")
      assert.equal(call.name, expectedName)
      if (expectedName === "Fold") {
        // Keep opening user+assistant + Pi summary + pending Fold tool_use/tool_result
        messages = [
          messages[0],
          messages[1],
          { role: "user", content: [{ type: "text", text: PI_SUMMARY_1 }] },
          { role: "assistant", content: [call] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] },
        ]
      } else {
        messages = [
          ...messages,
          { role: "assistant", content: [call] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "file body ".repeat(100) }] },
        ]
      }
      r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    }
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 2, "high-context mid-turn compaction must start a fresh session")
    assert.equal(countMethod(kit, "session/resume"), 0, "must not rebase onto the 390k session")
  })
})

test("in-place tool result clearing on an overfull session still keeps the live session and buffered calls (#2205)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      if (promptIdx === 1) {
        await agent.text("ready")
        return { stopReason: "end_turn", usage: { inputTokens: 60_000, cachedReadTokens: 330_000, outputTokens: 200 } }
      }
      await agent.tool("Read", { path: "/a.txt" })
      await agent.tool("Fold", { note: "clear old results" })
      await agent.tool("Dispatch", { task: "must still drain" })
      await agent.text("done")
      return { stopReason: "end_turn" }
    }
    const meta = { user_id: "clear-overfull-mid-turn" }
    const tools = [READ_TOOL, FOLD_TOOL, DISPATCH_TOOL]
    let messages = [{ role: "user", content: "start work" }]
    let r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(r.stopReason, "end_turn")

    messages = [...messages, { role: "assistant", content: "ready" }, { role: "user", content: "run tools" }]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    const seen = []
    for (let step = 0; step < 4 && r.stopReason === "tool_use"; step++) {
      const call = r.content.find((b) => b.type === "tool_use")
      seen.push(call.name)
      if (call.name === "Fold") {
        messages = messages.map((row) => row.role !== "user" || !Array.isArray(row.content) ? row : {
          ...row,
          content: row.content.map((b) => b.type === "tool_result" ? { ...b, content: "[Old tool result content cleared]" } : b),
        })
      }
      messages = [
        ...messages,
        { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "file body ".repeat(100) }] },
      ]
      r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    }
    assert.deepEqual(seen, ["Read", "Fold", "Dispatch"])
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 1, "in-place tool result clearing keeps the live session")
  })
})

test("back-to-back folds below half the window still break the loop across a multi-step tool turn (plugins#2490)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      if (promptIdx === 4) {
        // Multi-step tool turn right after the first fold: must advance the
        // turn counter by 1, not by toolResponseCount + 1.
        await agent.tool("Read", { path: "/one.txt" })
        await agent.tool("Read", { path: "/two.txt" })
        await agent.text("reply 4 after tools")
        return { stopReason: "end_turn", usage: { inputTokens: 5_000, cachedReadTokens: 60_000, outputTokens: 100 } }
      }
      await agent.text(`reply ${promptIdx}`)
      return { stopReason: "end_turn", usage: { inputTokens: 5_000, cachedReadTokens: 60_000, outputTokens: 100 } }
    }
    const meta = { user_id: "loop-across-tool-turn" }
    const tools = [READ_TOOL]
    let messages = [{ role: "user", content: "turn 1 " + "a".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    messages = [...messages, { role: "assistant", content: "reply 1" }, { role: "user", content: "turn 2 " + "b".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    messages = [...messages, { role: "assistant", content: "reply 2" }, { role: "user", content: "turn 3 " + "c".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))

    // Fold #1 at 65k (< 229k Neon half-window): reused once, then runs a 2-tool turn.
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: BILI_SUMMARY_1 }] },
      { role: "assistant", content: "reply 3" },
      { role: "user", content: "turn 4 with tools" },
    ]
    let r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(countMethod(kit, "session/new"), 1, "first fold below half-window reuses the session")
    while (r.stopReason === "tool_use") {
      const call = r.content.find((b) => b.type === "tool_use")
      messages = [
        ...messages,
        { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] },
      ]
      r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    }
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 1)

    // Fold #2 immediately on the very next turn after the multi-step tool turn:
    // must still trip foldLooping and block parkRebase.
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: BILI_SUMMARY_2 }] },
      { role: "assistant", content: "reply 4 after tools" },
      { role: "user", content: "turn 5" },
    ]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 2, "multi-step tool turn must not defeat the back-to-back fold loop guard")
    assert.equal(countMethod(kit, "session/resume"), 0, "must not rebase back onto the looping session")
  })
})

test("pending-turn fold with canonicalized tool_use.input still records reuse and breaks a subsequent fold loop (plugins#2490)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      if (promptIdx === 1) {
        await agent.text("ready")
        return { stopReason: "end_turn", usage: { inputTokens: 5_000, cachedReadTokens: 60_000, outputTokens: 100 } }
      }
      if (promptIdx === 2) {
        await agent.tool("Read", { path: "/a.txt" })
        await agent.tool("Read", { path: "/b.txt" })
        await agent.tool("Read", { path: "/c.txt" })
        await agent.text("old turn done")
        return { stopReason: "end_turn" }
      }
      await agent.text("fresh session answer")
      return { stopReason: "end_turn", usage: { inputTokens: 10_000, cachedReadTokens: 0, outputTokens: 100 } }
    }
    const meta = { user_id: "pending-fold-canonicalized-input" }
    const tools = [READ_TOOL]
    let messages = [{ role: "user", content: "turn 1 " + "a".repeat(400) }]
    let r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(r.stopReason, "end_turn")

    messages = [...messages, { role: "assistant", content: "ready" }, { role: "user", content: "read three files" }]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))

    // Step 1: normal tool result
    assert.equal(r.stopReason, "tool_use")
    let call = r.content.find((b) => b.type === "tool_use")
    messages = [
      ...messages,
      { role: "assistant", content: [call] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "body a ".repeat(80) }] },
    ]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))

    // Step 2: client BOTH compacts earlier history into Pi <summary> AND
    // canonicalizes tool_use.input on the pending assistant call (adds encoding).
    assert.equal(r.stopReason, "tool_use")
    call = r.content.find((b) => b.type === "tool_use")
    const canonicalCall2 = { ...call, input: { ...call.input, encoding: "utf-8" } }
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: PI_SUMMARY_1 }] },
      { role: "assistant", content: [canonicalCall2] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "body b ".repeat(80) }] },
    ]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(countMethod(kit, "session/new"), 1, "first mid-turn fold below half-window reuses the session")

    // Step 3: immediately compacts AGAIN in the same turn (with canonicalized
    // tool_use.input again) -> must detect the loop and start a fresh session.
    assert.equal(r.stopReason, "tool_use")
    call = r.content.find((b) => b.type === "tool_use")
    const canonicalCall3 = { ...call, input: { ...call.input, encoding: "utf-8" } }
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: PI_SUMMARY_2 }] },
      { role: "assistant", content: [canonicalCall3] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "body c" }] },
    ]
    r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, tools, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 2, "second back-to-back fold must break the loop even with canonicalized tool_use.input")
    assert.equal(countMethod(kit, "session/resume"), 0, "must not rebase onto the looping session")
  })
})

test("spaced incremental folds below half the window still keep the live session (plugins#1401)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      await agent.text(`reply ${promptIdx}`)
      return { stopReason: "end_turn", usage: { inputTokens: 5_000, cachedReadTokens: 60_000, outputTokens: 100 } }
    }
    const meta = { user_id: "spaced-folds-keep" }
    let messages = [{ role: "user", content: "turn 1 " + "a".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    messages = [...messages, { role: "assistant", content: "reply 1" }, { role: "user", content: "turn 2 " + "b".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    messages = [...messages, { role: "assistant", content: "reply 2" }, { role: "user", content: "turn 3 " + "c".repeat(400) }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))

    // Fold #1 on turn 4 -> reused
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: BILI_SUMMARY_1 }] },
      { role: "assistant", content: "reply 3" },
      { role: "user", content: "turn 4" },
    ]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(countMethod(kit, "session/new"), 1)

    // Turn 5: normal non-folded turn in between
    messages = [...messages, { role: "assistant", content: "reply 4" }, { role: "user", content: "turn 5 normal" }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(countMethod(kit, "session/new"), 1)

    // Fold #2 on turn 6 (spaced by a full normal turn) -> still kept!
    messages = [
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: BILI_SUMMARY_2 }] },
      { role: "assistant", content: "reply 5" },
      { role: "user", content: "turn 6" },
    ]
    const r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/new"), 1, "spaced folds below half-window should keep the live session")
  })
})

test("dropping a trailing side turn on an overfull session still rebases cleanly (plugins#1693)", async () => {
  await withKit({}, async (kit) => {
    let promptIdx = 0
    kit.defaultPrompt = async (agent) => {
      promptIdx++
      await agent.text(`reply ${promptIdx}`)
      return { stopReason: "end_turn", usage: { inputTokens: 20_000, cachedReadTokens: 350_000, outputTokens: 100 } }
    }
    const meta = { user_id: "trailing-side-rebase" }
    const turn1 = [{ role: "user", content: "opening question" }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages: turn1 })))

    const withSide = [...turn1, { role: "assistant", content: "reply 1" }, { role: "user", content: "side question" }]
    await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages: withSide })))
    assert.equal(countMethod(kit, "session/new"), 1)

    const continued = [...turn1, { role: "assistant", content: "reply 1" }, { role: "user", content: "real follow-up" }]
    const r = await readSse(await kit.request(baseBody({ model: NEON, metadata: meta, messages: continued })))
    assert.equal(r.stopReason, "end_turn")
    assert.equal(countMethod(kit, "session/resume"), 1, "trailing side-turn drop should still rebase")
  })
})
