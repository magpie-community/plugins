// magpie-agy regressions for the fixes merged on top of PR #8 that the
// upstream suites do not cover: execOnce timeouts (A3), model limits (A5),
// agy re-discovery (A6), the no-progress repeat limit (A7), the 30 ms tool
// batch (A9), layout_flip diagnostics (A11), pool pressure on detached tool
// turns and compaction forks (A15), and the 112 KiB initial prompt budget (A16).
//
// Run: node --experimental-vm-modules --test test-repeat-batch.mjs
// Everything goes through the real index.mjs entry points; see testkit.mjs.

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {
  MESSAGES_URL, READ_TOOL, baseBody, continueWithToolResults, createBridgeKit, readSse, sleep, tick, usageTotal,
} from "./testkit.mjs"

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

// A prompt script keyed by the text the bridge sent: "TOOL" asks for one Read
// and waits for its MCP reply; everything else answers with plain text.
function scriptedAgent(kit, replies = {}) {
  kit.defaultPrompt = async (agent) => {
    const text = promptText({ prompt: agent.prompt })
    for (const [marker, reply] of Object.entries(replies)) {
      if (text.includes(marker)) {
        await agent.text(reply)
        return { stopReason: "end_turn" }
      }
    }
    const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
    if (current.includes("TOOL")) {
      await agent.tool("Read", { path: `/repo/${agent.index}.txt` })
      await agent.text("after tool")
      return { stopReason: "end_turn" }
    }
    await agent.text(`answer ${agent.index}`)
    return { stopReason: "end_turn" }
  }
}

async function errorOf(response) {
  return { status: response.status, retry: response.headers.get("x-should-retry"), body: await response.json() }
}

// ---------------------------------------------------------------- A3 execOnce

test("A3: execOnce resolves on its deadline even when the killed child never closes", async () => {
  await withKit({ modelsBehavior: { hang: true } }, async (kit) => {
    const execOnce = kit.module.__agyTestExecOnce
    const started = performance.now()
    const pending = execOnce(kit.agyPath, ["models"], { timeoutMs: 50 })
    // A grandchild keeps the pipes open: the kill does not produce "close".
    for (const child of kit.children) child.kill = () => true
    // Bound the wait ourselves: the old defect leaves this promise pending forever.
    let guard
    const result = await Promise.race([pending, new Promise((resolve) => {
      guard = setTimeout(() => resolve({ hung: true }), 2_000)
    })])
    clearTimeout(guard)
    assert.notEqual(result.hung, true, "execOnce never resolved after its deadline")
    const elapsed = performance.now() - started
    assert.equal(result.timedOut, true)
    assert.equal(result.code, null)
    assert.equal(result.err, null)
    assert.ok(elapsed < 1_000, `execOnce took ${Math.round(elapsed)}ms after a 50ms deadline`)
  })
})

// ------------------------------------------------------------------ A5 limit

test("A5: models() reports per-family limits next to the upstream image capabilities", async () => {
  await withKit({}, async (kit) => {
    const models = await kit.models()
    assert.deepEqual(models["gemini-4-argon"].limit, { context: 1048576, output: 65536 })
    assert.deepEqual(models["gemini-3.8-flash"].limit, { context: 1048576, output: 65536 })
    // Claude and GPT-OSS limits are checked once a session offers them (catalog.mjs).
    assert.equal(models["claude-opus-5-5"], undefined, "no session has offered Claude yet")
    assert.equal(models["gemini-4-argon"].capabilities?.input?.image, true, "acb image capability must stay")
    assert.equal(models["gemini-4-argon"].reasoning, true)
  })
})

// ------------------------------------------------------- A6 agy re-discovery

test("A6: findAgy searches again when PATH changes instead of keeping the first hit", async () => {
  await withKit({ agyPath: null }, async (kit) => {
    const findAgy = kit.module.__agyTestFindAgy
    assert.equal(findAgy(), null)
    const first = kit.makeFakeAgy("first")
    // agyCandidates on win32 only matches agy.exe/.cmd/.bat names.
    assert.equal(path.basename(first), process.platform === "win32" ? "agy.exe" : "agy")
    kit.env.PATH = path.dirname(first)
    assert.equal(findAgy(), first)
    const second = kit.makeFakeAgy("second")
    kit.env.PATH = path.dirname(second)
    assert.equal(findAgy(), second, "a cached path from the old PATH was reused")
    fs.rmSync(second)
    kit.env.PATH = path.dirname(first)
    assert.equal(findAgy(), first)
  })
})

test("A6b: an agy removed after it was found is not found again", async () => {
  // magpie's sign-in asks whether agy is there and installs it when not;
  // a cached path to a removed agy answered yes and the sign-in failed
  // with ENOENT spawning it (magpie's container, 11-15)
  await withKit({ agyPath: null }, async (kit) => {
    const findAgy = kit.module.__agyTestFindAgy
    const agy = kit.makeFakeAgy("gone")
    kit.env.PATH = path.dirname(agy)
    assert.equal(findAgy(), agy)
    fs.rmSync(agy)
    assert.equal(findAgy(), null, "the removed agy's cached path was handed out")
  })
})

// ------------------------------------------------ A7 unmatched tool rounds

async function pendingToolTurn(kit, body) {
  const parsed = await readSse(await kit.request(body))
  assert.equal(parsed.stopReason, "tool_use")
  return parsed
}

function unmatchedRound(body, { answerId = "toolu_unmatched", callId = "toolu_unmatched" } = {}) {
  return {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: [{ type: "text", text: "a different recorded response" },
        { type: "tool_use", id: callId, name: "Read", input: { path: "/elsewhere" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: answerId, content: "UNMATCHED RESULT" }] },
    ],
  }
}

test("A7: an unmatched round against a quiet turn replays the request's own tool round at once", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "UNMATCHED RESULT": "replayed from history" })
    const body = baseBody({ metadata: { user_id: "repeat-replay" }, messages: [{ role: "user", content: "TOOL start" }] })
    await pendingToolTurn(kit, body)
    const response = await kit.request(unmatchedRound(body))
    assert.equal(response.status, 200, response.status === 200 ? "" : await response.text())
    const first = await readSse(response)
    assert.equal(first.stopReason, "end_turn")
    assert.equal(first.content.find((block) => block.type === "text")?.text, "replayed from history")
    assert.equal(kit.acpSpawns.length, 2, "the replay runs on a fresh process")
    assert.ok(prompts(kit).at(-1).includes("UNMATCHED RESULT"))
  })
})

// A routing group served the held call's result on another provider, whose
// own tool round then failed back to agy-cli (#1051).
function movedOnRound(body, first, foreignId) {
  const use = first.content.find((block) => block.type === "tool_use")
  return {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: [use] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: "answered elsewhere" }] },
      { role: "assistant", content: [{ type: "text", text: "another provider's step" },
        { type: "tool_use", id: foreignId, name: "Read", input: { path: "/other" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: foreignId, content: "FOREIGN RESULT" }] },
    ],
  }
}

test("A7: a turn the conversation went on without is replayed at the first unmatched request (#1051)", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "FOREIGN RESULT": "replayed after the group came back" })
    const body = baseBody({ metadata: { user_id: "moved-on" }, messages: [{ role: "user", content: "TOOL start" }] })
    const first = await pendingToolTurn(kit, body)
    const response = await kit.request(movedOnRound(body, first, "toolu_01AbCdEfGhIjKlMnOpQrStUv"))
    assert.equal(response.status, 200, response.status === 200 ? "" : await response.text())
    const parsed = await readSse(response)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.content.find((block) => block.type === "text")?.text, "replayed after the group came back")
    assert.equal(kit.acpSpawns.length, 2, "the replay runs on a fresh process")
  })
})

test("A7: a later round with the bridge's own id shape is replayed too (#1051)", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "FOREIGN RESULT": "replayed own shape" })
    const body = baseBody({ metadata: { user_id: "moved-on-own-shape" }, messages: [{ role: "user", content: "TOOL start" }] })
    const first = await pendingToolTurn(kit, body)
    const response = await kit.request(movedOnRound(body, first, "toolu_0123456789abcdef01234567"))
    assert.equal(response.status, 200, response.status === 200 ? "" : await response.text())
    const parsed = await readSse(response)
    assert.equal(parsed.content.find((block) => block.type === "text")?.text, "replayed own shape")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

test("A7: an unmatched round that cannot be replayed is a terminal 400 at once", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit)
    const body = baseBody({ metadata: { user_id: "repeat-terminal" }, messages: [{ role: "user", content: "TOOL start" }] })
    await pendingToolTurn(kit, body)
    // The result answers an ID that its own assistant message never issued.
    const broken = unmatchedRound(body, { answerId: "toolu_answer", callId: "toolu_other" })
    const terminal = await errorOf(await kit.request(broken))
    assert.equal(terminal.status, 400)
    assert.equal(terminal.retry, "false")
    assert.equal(terminal.body.error.code, "tool_history_incomplete")
    assert.equal(kit.acpSpawns.length, 1, "an unreplayable round never starts a process")
  })
})

// ---------------------------------------------------------- A9 30 ms batch

test("A9: tool calls agy issues across adjacent event-loop turns leave in one response", async () => {
  await withKit({}, async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.toolsAcrossTicks([["Read", { path: "/a" }], ["Read", { path: "/b" }], ["Read", { path: "/c" }]])
      await agent.text("done")
      return { stopReason: "end_turn" }
    })
    const body = baseBody({ metadata: { user_id: "batch" } })
    const first = await readSse(await kit.request(body))
    assert.equal(first.stopReason, "tool_use")
    assert.deepEqual(first.content.filter((block) => block.type === "tool_use").map((block) => block.input.path), ["/a", "/b", "/c"])
    const final = await readSse(await kit.request(continueWithToolResults(body, first)))
    assert.equal(final.stopReason, "end_turn")
  })
})

// ------------------------------------- A9b a batching call split by the client

const BATCH_TOOL = {
  name: "tool_call",
  description: "Run several tools in one call.",
  input_schema: { type: "object", properties: { calls: { type: "array", items: { type: "object" } } }, required: ["calls"] },
}

// Hermes Agent runs tool_call({calls: [a, b, c]}) and writes it into its
// history as three tool_calls of one entry each, the first under the bridge's
// id and the others under ids of its own, each with a result (plugins#1150).
function splitByClient(body, first, results) {
  const use = first.content.find((block) => block.type === "tool_use")
  const ids = [use.id, "call_0a1b2c3d4e5f", "call_6a7b8c9d0e1f"]
  return {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: use.input.calls.map((entry, index) => ({ type: "tool_use", id: ids[index], name: use.name, input: { calls: [entry] } })) },
      { role: "user", content: ids.map((id, index) => ({ type: "tool_result", tool_use_id: id, content: results[index] })) },
    ],
  }
}

test("A9b: a batching call the client split into one call per entry is one result for agy (#1150)", async () => {
  await withKit({}, async (kit) => {
    let reply
    const calls = [{ name: "web_search", arguments: { q: "a" } }, { name: "web_search", arguments: { q: "b" } }, { name: "terminal", arguments: { cmd: "c" } }]
    kit.prompts.push(async (agent) => {
      reply = await agent.tool("tool_call", { calls })
      await agent.text("done")
      return { stopReason: "end_turn" }
    })
    const body = baseBody({ metadata: { user_id: "split" }, tools: [BATCH_TOOL] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.stopReason, "tool_use")
    const response = await kit.request(splitByClient(body, first, ["result a", "result b", "result c"]))
    const status = response.status
    const final = status === 200 ? await readSse(response) : await response.text()
    assert.equal(status, 200, typeof final === "string" ? final : "")
    assert.equal(final.stopReason, "end_turn")
    const text = (reply?.result?.content ?? reply?.content ?? []).map((part) => part.text).join("\n")
    assert.match(text, /result a[\s\S]*result b[\s\S]*result c/)
  })
})

test("A9b: separate calls the bridge made are never folded into one (#1150)", async () => {
  await withKit({}, async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.tools([["tool_call", { calls: [{ name: "x" }] }], ["tool_call", { calls: [{ name: "y" }] }]])
      await agent.text("done")
      return { stopReason: "end_turn" }
    })
    const body = baseBody({ metadata: { user_id: "apart" }, tools: [BATCH_TOOL] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    const final = await readSse(await kit.request(continueWithToolResults(body, first)))
    assert.equal(final.stopReason, "end_turn")
  })
})

// ------------------------------------------------- A10 canonical system rule

test("A10: only the opening system prefix is lifted, so a trailing system context keeps the key across turns", async () => {
  await withKit({}, async (kit) => {
    const canonicalBody = kit.module.__agyTestCanonicalBody
    const conversationKey = kit.module.__agyTestConversationKey
    const inline = { system: "base", messages: [{ role: "system", content: [{ type: "text", text: "opening" }] },
      { role: "user", content: "hi" }] }
    const lifted = canonicalBody(inline)
    assert.equal(lifted.system, "base\n\nopening")
    assert.deepEqual(lifted.messages, [{ role: "user", content: "hi" }])
    assert.equal(canonicalBody(lifted), lifted, "canonicalBody is idempotent")
    const hoisted = { system: "base\nopening", messages: [{ role: "user", content: "hi" }] }
    assert.equal(conversationKey(inline), conversationKey(hoisted), "both layouts share one key")
    // Claude Code: a trailing SessionStart context on turn one, an assistant on turn two.
    const turn1 = { system: "S", messages: [{ role: "user", content: "one" }, { role: "system", content: "SessionStart ctx" }] }
    const turn2 = { ...turn1, messages: [...turn1.messages, { role: "assistant", content: "reply" },
      { role: "user", content: "two" }, { role: "system", content: "prompt ctx" }] }
    assert.equal(canonicalBody(turn1), turn1)
    assert.equal(canonicalBody(turn2), turn2, "a system message after the first user stays turn content")
    assert.equal(conversationKey(turn1), conversationKey(turn2))
  })
})

// --------------------------------------------------------- A11 layout_flip

async function flipLayouts(kit) {
  scriptedAgent(kit)
  const hook = "Opening hook context."
  const inline = baseBody({ metadata: { user_id: "layout" }, system: "base system",
    messages: [{ role: "system", content: hook }, { role: "user", content: "hello" }] })
  const first = await readSse(await kit.request(inline))
  const hoisted = { ...inline, system: `base system\n${hook}`, messages: [
    { role: "user", content: "hello" },
    { role: "assistant", content: first.content.map((block) => ({ type: "text", text: block.text })) },
    { role: "user", content: "again" },
  ] }
  const second = await readSse(await kit.request(hoisted))
  assert.equal(second.stopReason, "end_turn")
  assert.equal(kit.acpSpawns.length, 1, "both layouts belong to one conversation")
}

test("A11: layout_flip stays silent by default", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, flipLayouts)
  } finally {
    stderr.restore()
  }
  assert.equal(stderr.lines.filter((row) => row.action === "layout_flip").length, 0)
})

test("A11: AGY_BRIDGE_EVENTS=verbose reports layout_flip with a req_id and no content", async () => {
  const stderr = captureStderr()
  try {
    await withKit({ env: { AGY_BRIDGE_EVENTS: "verbose" } }, flipLayouts)
  } finally {
    stderr.restore()
  }
  const flips = stderr.lines.filter((row) => row.action === "layout_flip")
  assert.equal(flips.length, 1)
  assert.equal(flips[0].layout, "hoisted")
  assert.match(flips[0].req_id, /^req_[0-9a-f]{8}$/)
  assert.ok(!JSON.stringify(flips).includes("hello") && !JSON.stringify(flips).includes("Opening hook"))
})

// ------------------------------------------------- #1058 session_new rows

test("#1058: a new agy session says why the live one was not reused, with no content", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, async (kit) => {
      scriptedAgent(kit)
      const first = baseBody({ metadata: { user_id: "why-new" }, system: "base system",
        messages: [{ role: "user", content: "hello secret" }] })
      const one = await readSse(await kit.request(first))
      const reply = { role: "assistant", content: one.content.map((block) => ({ type: "text", text: block.text })) }
      const second = { ...first, messages: [...first.messages, reply, { role: "user", content: "again" }] }
      const two = await readSse(await kit.request(second))
      assert.equal(kit.acpSpawns.length, 1, "the second turn continues the live session")
      const changed = { ...second, system: "a different system",
        messages: [...second.messages, { role: "assistant", content: two.content.map((block) => ({ type: "text", text: block.text })) },
          { role: "user", content: "third" }] }
      await readSse(await kit.request(changed))
    })
  } finally {
    stderr.restore()
  }
  const rows = stderr.lines.filter((row) => row.action === "session_new")
  assert.deepEqual(rows.map((row) => row.reason), ["no_live", "no_live"],
    "a changed system prompt is a different conversation key, so it starts with no live session")
  assert.notEqual(rows[0].conv, rows[1].conv)
  assert.ok(!JSON.stringify(rows).includes("secret") && !JSON.stringify(rows).includes("system"))
})

// ------------------------------------------------------- A15 pool pressure

test("A15: a full pool evicts the oldest long-detached tool turn instead of answering 503, and that conversation replays later", async () => {
  const env = { AGY_BRIDGE_MAX_PROCS: "2", AGY_BRIDGE_DETACHED_EVICT_MS: "30000" }
  const stderr = captureStderr()
  try {
    await withKit({ env }, async (kit) => {
      scriptedAgent(kit)
      const convA = baseBody({ metadata: { user_id: "pool-a" }, messages: [{ role: "user", content: "TOOL a" }] })
      const convB = baseBody({ metadata: { user_id: "pool-b" }, messages: [{ role: "user", content: "TOOL b" }] })
      const convC = baseBody({ metadata: { user_id: "pool-c" }, messages: [{ role: "user", content: "plain c" }] })
      const pendingA = await pendingToolTurn(kit, convA)
      kit.clock.advance(1_000)
      await pendingToolTurn(kit, convB)

      // Both turns detached only moments ago: the pool is genuinely busy.
      const busy = await errorOf(await kit.request(convC))
      assert.equal(busy.status, 503)
      assert.match(busy.body.error.message, /2 agy processes are running/)

      kit.clock.advance(30_000)
      const served = await readSse(await kit.request(convC))
      assert.equal(served.stopReason, "end_turn", "pool pressure must evict instead of 503")
      const evicted = stderr.lines.filter((row) => row.action === "evicted" && row.reason === "pool_pressure_detached")
      assert.equal(evicted.length, 1)

      // A's client returns with its real result: replayed on a new process.
      const spawnsBefore = kit.acpSpawns.length
      const resumed = await readSse(await kit.request(continueWithToolResults(convA, pendingA, () => "RESULT FOR A")))
      assert.equal(resumed.stopReason, "end_turn")
      assert.equal(kit.acpSpawns.length, spawnsBefore + 1)
      assert.ok(prompts(kit).at(-1).includes("RESULT FOR A"))
      assert.ok(prompts(kit).at(-1).includes("<conversation_history>"))
    })
  } finally {
    stderr.restore()
  }
})

test("A15: a compacted or shortened history of the same conversation forks the detached tool turn instead of 503", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit)
    const opening = { role: "user", content: "start D" }
    const body = baseBody({ metadata: { user_id: "compact" }, messages: [opening] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.stopReason, "end_turn")
    const withTool = { ...body, messages: [opening,
      { role: "assistant", content: [{ type: "text", text: first.content[0].text }] },
      { role: "user", content: "TOOL second" }] }
    await pendingToolTurn(kit, withTool)

    // Compaction rewrote the assistant prefix; same length, different content.
    const compacted = { ...body, messages: [opening,
      { role: "assistant", content: "summary of the earlier work" },
      { role: "user", content: "continue after compaction" }] }
    const forked = await readSse(await kit.request(compacted))
    assert.equal(forked.stopReason, "end_turn")

    // Then a shorter history than the turn's base: still a fork, never a 503.
    await pendingToolTurn(kit, { ...compacted, messages: [...compacted.messages,
      { role: "assistant", content: forked.content.map((block) => ({ type: "text", text: block.text })) },
      { role: "user", content: "TOOL third" }] })
    const shorter = await kit.request({ ...body, messages: [opening, { role: "user", content: "only this" }] })
    assert.equal(shorter.status, 200, await shorter.clone().text())
    assert.equal((await readSse(shorter)).stopReason, "end_turn")
  })
})

// --------------------------------------------------- A16 112 KiB prompt budget

function withSinglePromptKit(env, fn) {
  return withKit({ env: { ...env, AGY_BRIDGE_SEED_REPLAY: "0" } }, fn)
}

function bytes(text) {
  return Buffer.byteLength(text, "utf8")
}

test("A16: a replay of more than 128 KiB of history stays within 112 KiB and keeps its closing tags", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "history filler line with some words. ".repeat(500) + ` ${label} tail`
    const messages = [{ role: "user", content: "ANCHOR opening request" }]
    // 20 blocks of about 19 KiB: still about 165 KiB after each is clipped to 8 KiB.
    for (let index = 0; index < 20; index++) {
      messages.push({ role: "assistant", content: [{ type: "text", text: big(`assistant-${index}`) }] })
      messages.push({ role: "user", content: `user follow-up ${index}` })
    }
    messages.push({ role: "assistant", content: [{ type: "text", text: "NEWEST assistant reply" }] })
    messages.push({ role: "user", content: "LATEST INSTRUCTION: summarize everything" })
    const body = baseBody({ metadata: { user_id: "budget" }, messages })
    assert.ok(bytes(JSON.stringify(messages)) > 128 * 1024, "fixture must exceed agy's 128 KiB cut")
    const parsed = await readSse(await kit.request(body))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("</conversation_history>\n\n<current_turn>\nLATEST INSTRUCTION: summarize everything\n</current_turn>"))
    assert.ok(prompt.endsWith("</current_turn>"))
    assert.ok(prompt.includes("ANCHOR opening request"), "the anchor message is kept")
    assert.ok(prompt.includes("NEWEST assistant reply"), "the newest history is kept")
    assert.ok(prompt.includes("[... earlier conversation history omitted to fit the prompt budget ...]"))
    assert.ok(!prompt.includes("belongs to an earlier turn that is already done"), "non-loop replay adds no loop handoff note")
    assert.ok(prompt.includes("bytes of this history block omitted"), "oversized history blocks keep only head and tail")
    assert.ok(prompt.includes('Never output "[tool call ...]" text'))
  })
})

test("A16: an oversized current tool result keeps its head and tail and the frame stays intact", async () => {
  await withSinglePromptKit({ AGY_BRIDGE_MAX_PROMPT_BYTES: String(64 * 1024) }, async (kit) => {
    scriptedAgent(kit, { "RESULT HEAD": "handled" })
    const huge = "RESULT HEAD " + "x".repeat(200 * 1024) + " RESULT TAIL"
    const body = baseBody({ metadata: { user_id: "budget-current" }, messages: [
      { role: "user", content: "TOOL read it" },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_big", name: "Read", input: { path: "/big" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_big", content: huge }] },
    ] })
    const parsed = await readSse(await kit.request(body))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 64 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("RESULT HEAD") && prompt.includes("RESULT TAIL"))
    assert.ok(prompt.includes("</conversation_history>") && prompt.endsWith("\n</current_turn>"))
  })
})

test("A16: a short replay is rendered unchanged", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const body = baseBody({ metadata: { user_id: "budget-small" }, messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "second" },
    ] })
    await readSse(await kit.request(body))
    const prompt = prompts(kit).at(-1)
    assert.ok(prompt.includes("<conversation_history>\nHuman: first\nAssistant: reply\n"))
    assert.ok(!prompt.includes("omitted"))
    await tick()
    await sleep(0)
  })
})

test("A16: mid tool loop, a trimmed replay keeps the user prompt that started the loop (#1053)", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "TASK START: rename parseConfig to loadConfig everywhere" },
    ]
    // 16 tool steps of about 19 KiB each: about 130 KiB even after each result is clipped to 8 KiB.
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_step${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_step${index}`, content: big(`step-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "budget-task" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("ANCHOR opening request"), "the anchor message is kept")
    assert.ok(prompt.includes("Human: TASK START: rename parseConfig to loadConfig everywhere"), "the loop's prompt is kept")
    assert.ok(prompt.includes("step-15 tail") && prompt.includes("LAST RESULT"), "the newest steps are kept")
    assert.ok(!prompt.includes("step-0 head"), "the oldest step gave way")
    const note = "[... earlier conversation history omitted to fit the prompt budget ...]"
    // the turn before the loop (ANCHOR reply) takes room the steps left, so
    // the one gap is between the loop's prompt and its newest steps (plugins#1401)
    assert.ok(prompt.includes("ANCHOR reply"), "the turn before the loop is kept")
    assert.equal(prompt.split(note).length - 1, 1, "one note, after the loop's prompt")
    assert.ok(prompt.indexOf("ANCHOR opening request") < prompt.indexOf("TASK START") &&
      prompt.indexOf("TASK START") < prompt.indexOf("step-15 tail"), "the kept history stays in order")
  })
})

test("A16: a trimmed replay keeps the task a nudge in a later turn refers back to (plugins#1401)", async () => {
  // dsh, a long investigation: the assistant answered "still checking" and the
  // user pushed on with "快点" twice, so the loop that runs now opened on a
  // nudge, and the real task sits in an earlier, completed turn.
  for (const lastIsResult of [true, false]) {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
      const messages = [
        { role: "user", content: "ANCHOR an older test message" },
        { role: "assistant", content: "ANCHOR reply" },
        { role: "user", content: "REAL TASK: 调查 magpie 路由组配置，给出配置方案" },
      ]
      let step = 0
      const steps = (count) => {
        for (let index = 0; index < count; index++, step++) {
          messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_step${step}`, name: "Read", input: { path: `/repo/${step}.txt` } }] })
          messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_step${step}`, content: big(`step-${step}`) }] })
        }
      }
      steps(6)
      messages.push({ role: "assistant", content: "还在查，马上给结果" })
      messages.push({ role: "user", content: "快点" })
      steps(6)
      messages.push({ role: "assistant", content: "继续检查上下文" })
      messages.push({ role: "user", content: "NUDGE 别查了，直接给方案" })
      steps(10)
      if (lastIsResult) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_last", name: "Read", input: { path: "/repo/last.txt" } }] })
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_last", content: "LAST RESULT" }] })
      } else {
        messages.push({ role: "assistant", content: "还差一点" })
        messages.push({ role: "user", content: "LAST 继续" })
      }
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: `budget-nudge-${lastIsResult}` }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      const prompt = prompts(kit).at(-1)
      assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
      assert.ok(prompt.includes("REAL TASK: 调查 magpie 路由组配置"), "the task the nudges refer back to is kept")
      assert.ok(prompt.includes(`step-${step - 1} tail`), "the newest steps are kept")
      assert.ok(prompt.includes(lastIsResult ? "LAST RESULT" : "LAST 继续"))
      assert.ok(!prompt.includes("step-0 head"), "the oldest step gave way")
      assert.ok(prompt.indexOf("REAL TASK") < prompt.indexOf("NUDGE") || !prompt.includes("NUDGE"), "kept history stays in order")
      assert.ok(prompt.indexOf("REAL TASK") < prompt.indexOf(`step-${step - 1} tail`), "kept history stays in order")
    })
  }
})

// plugins#1401, sevenqcx (DSH, Gemini 4 Neon): turn 1 pasted a narration
// and asked to list a folder, pull three sounds out, stop, and write the
// revised narration (ending "青瓦晨雾") only after "继续". Turn 2 was "继续"
// alone, on a new session (session_new reason=history). The replay clipped the
// middle out of the user's own long message, as it does a tool result's, and
// pinned an older task at 4 KiB, so the requirements in the middle were gone.
function narrationConversation({ narrationRepeats, toolSteps }) {
  const narration = "江南的清晨，雨声落在青石板上，橹声从河心传来，远处有鸟鸣。".repeat(narrationRepeats)
  const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
  const messages = [
    { role: "user", content: "ANCHOR 写一段江南旁白" },
    { role: "assistant", content: "ANCHOR 好的" },
    { role: "user", content: [
      { type: "text", text: `请先列出 /Users/x/audio 目录。之前的旁白：\n${narration}\nREQ-NARRATION 修改要求：语气更舒缓，保留三个声音，最后一句以“青瓦晨雾”结尾。\n${narration}\n先提取三个声音，然后停下，等我说“继续”再交付修改后的旁白。` },
      { type: "text", text: "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nworkspace: /Users/x" },
    ] },
  ]
  for (let step = 0; step < toolSteps; step++) {
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_n${step}`, name: "Bash", input: { command: `ls /Users/x/audio/${step}` } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_n${step}`, content: big(`step-${step}`) }] })
  }
  messages.push({ role: "assistant", content: "SOUNDS 三个声音：雨声、橹声、鸟鸣。我先停下，等你说继续。" })
  messages.push({ role: "user", content: "继续" })
  return messages
}

test("A16: a replay after \"继续\" keeps the requirements in the middle of the user's long request (plugins#1401)", async () => {
  // 150 repeats: a ~26 KB request inside the kept tail; 60 with 14 steps: a
  // ~10 KB request that only a pin keeps.
  for (const shape of [{ narrationRepeats: 150, toolSteps: 8 }, { narrationRepeats: 60, toolSteps: 14 }]) {
    const stderr = captureStderr()
    let prompt
    try {
      await withSinglePromptKit({}, async (kit) => {
        scriptedAgent(kit)
        const messages = narrationConversation(shape)
        const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: `narration-${shape.toolSteps}` }, messages })))
        assert.equal(parsed.stopReason, "end_turn")
        prompt = prompts(kit).at(-1)
      })
    } finally {
      stderr.restore()
    }
    const label = JSON.stringify(shape)
    assert.ok(bytes(prompt) <= 112 * 1024, `${label}: initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("REQ-NARRATION 修改要求"), `${label}: the requirements are in the replay`)
    assert.ok(prompt.includes("SOUNDS 三个声音"), `${label}: the newest reply is kept`)
    assert.ok(!prompt.includes("step-0 head") || shape.toolSteps < 10, `${label}: tool output gave way first`)
    const replay = stderr.lines.filter((row) => row.action === "replay").at(-1)
    assert.ok(replay, `${label}: a replay row is logged`)
    assert.equal(replay.messages_before, shape.toolSteps * 2 + 4)
    assert.equal(replay.user_before, 2)
    assert.equal(replay.last_user_index[0], 2)
    assert.deepEqual(replay.last_user_kept.slice(0, 1), [true])
    assert.deepEqual(replay.last_user_whole.slice(0, 1), [true])
    assert.ok(replay.bytes_after <= replay.bytes_before && replay.messages_after <= replay.messages_before)
    const row = JSON.stringify(replay)
    for (const secret of ["江南", "REQ-NARRATION", "ANCHOR", "继续", "/Users/x"]) {
      assert.ok(!row.includes(secret), `${label}: the replay row carries no content (${secret})`)
    }
  }
})

test("A16: a replay into a new session after the history changed logs its counts under that reason (plugins#1401)", async () => {
  const stderr = captureStderr()
  try {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const first = await readSse(await kit.request(baseBody({ metadata: { user_id: "narration-history" }, messages: [{ role: "user", content: "ANCHOR 写一段江南旁白" }] })))
      assert.equal(first.stopReason, "end_turn")
      const messages = narrationConversation({ narrationRepeats: 150, toolSteps: 8 })
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "narration-history" }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.ok(prompts(kit).at(-1).includes("REQ-NARRATION 修改要求"))
    })
  } finally {
    stderr.restore()
  }
  const sessionNew = stderr.lines.filter((row) => row.action === "session_new").at(-1)
  const replay = stderr.lines.filter((row) => row.action === "replay").at(-1)
  assert.equal(sessionNew.reason, "history")
  assert.equal(replay.reason, "history")
  assert.equal(replay.conv, sessionNew.conv)
  assert.deepEqual(replay.last_user_whole.slice(0, 1), [true])
})

test("A16: a replay that fits the budget keeps every big history block whole (#1055)", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    // One 20 KiB tool result and one 20 KiB tool-call input: over the 12 KiB
    // block clip, while the whole replay is far under 112 KiB.
    const big = (label) => `${label} head ` + "file line with some words. ".repeat(380) + ` ${label} MIDDLE ` +
      "file line with some words. ".repeat(380) + ` ${label} tail`
    const messages = [
      { role: "user", content: "TOOL read and write it" },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { path: "/repo/a.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: big("result") }] },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_write", name: "Write", input: { path: "/repo/b.txt", content: big("input") } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_write", content: "written" }] },
      { role: "assistant", content: "done" },
      { role: "user", content: "LATEST: and now?" },
    ]
    assert.ok(bytes(JSON.stringify(messages)) < 64 * 1024, "fixture must fit the budget")
    await readSse(await kit.request(baseBody({ metadata: { user_id: "budget-fits" }, messages })))
    const prompt = prompts(kit).at(-1)
    assert.ok(prompt.includes("result MIDDLE") && prompt.includes("input MIDDLE"), "big blocks are kept whole")
    assert.ok(!prompt.includes("omitted"), "nothing is clipped or dropped")
    assert.ok(!prompt.includes("truncated_arguments"))
  })
})

test("A16: mid tool loop, the pinned prompt is the user's task, not a Claude Code note after it (#1055)", async () => {
  for (const meta of [
    "<system-reminder>\nThe date has changed. Today's date is now 2026-11-13.\n</system-reminder>",
    [{ type: "text", text: "[Request interrupted by user for tool use]" }],
    "<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages.</local-command-caveat>\n<local-command-stdout>Set model to gemini</local-command-stdout>",
  ]) {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
      const messages = [
        { role: "user", content: "ANCHOR opening request" },
        { role: "assistant", content: "ANCHOR reply" },
        { role: "user", content: [{ type: "text", text: "<system-reminder>context</system-reminder>" }, { type: "text", text: "TASK START: rename parseConfig to loadConfig everywhere" }] },
      ]
      for (let index = 0; index < 16; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_step${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_step${index}`, content: big(`step-${index}`) }] })
        if (index === 1) messages.push({ role: "user", content: meta })
      }
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_last", name: "Read", input: { path: "/repo/last.txt" } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_last", content: "LAST RESULT" }] })
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "budget-task-meta" }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      const prompt = prompts(kit).at(-1)
      assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
      assert.ok(prompt.includes("TASK START: rename parseConfig to loadConfig everywhere"), `the loop's prompt is kept past ${JSON.stringify(meta).slice(0, 40)}`)
      const noteText = typeof meta === "string" ? meta : meta[0].text
      assert.ok(!prompt.includes(noteText), "the note is not pinned as the loop's task")
      assert.ok(prompt.includes("step-15 tail") && prompt.includes("LAST RESULT"), "the newest steps are kept")
    })
  }
})

test("A16: mid tool loop, DeepSeek Harness runtime metadata after a tool result does not displace the user's task", async () => {
  const metaSamples = [
    "Time sampled while preparing turn 19, step 1: 2026-11-13T15:24:33+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: 12m 17s.",
    "Time sampled while preparing turn 19, step 5: 2026-11-13T15:35:00+08:00[Asia/Shanghai]\nElapsed since the preceding step context: 10m 2s.",
    "Time sampled while preparing turn 1, step 1: 2026-11-13T08:00:00Z",
    "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\ncwd: /repo\nmode: default",
    "Current runtime context: none. Earlier runtime-context snapshots no longer apply.",
    "You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result before calling again: if the task is not complete, try a different approach or different arguments instead of repeating the call.",
    "Repeated tool call detected:\n- tool: Read\n- consecutive_calls: 5\n- arguments: {\"path\":\"a\"}\nThe repeated calls are not making progress. Do not call this tool with these exact arguments again. Inspect the latest result and choose a different action, different arguments, or finish the task if enough evidence has been gathered.",
    "The user switched this session to plan mode.",
    "The user switched this session back to the default mode.",
  ]
  const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
  for (const meta of metaSamples) {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const messages = [
        { role: "user", content: "ANCHOR opening request" },
        { role: "assistant", content: "ANCHOR reply" },
        { role: "user", content: "TASK START: rename parseConfig to loadConfig everywhere" },
      ]
      for (let index = 0; index < 16; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_dsh_meta_${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_dsh_meta_${index}`, content: big(`step-${index}`) }] })
        if (index === 1) messages.push({ role: "user", content: meta })
      }
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_dsh_meta_last", name: "Read", input: { path: "/repo/last.txt" } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_dsh_meta_last", content: "LAST RESULT" }] })
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "dsh-meta" }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      const prompt = prompts(kit).at(-1)
      assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
      assert.ok(prompt.includes("TASK START: rename parseConfig to loadConfig everywhere"), `kept past ${meta.slice(0, 40)}`)
      assert.ok(!prompt.includes(meta), "the note is not pinned as the loop's task")
      assert.ok(prompt.includes("LAST RESULT"))
    })
  }
})

test("A16: mid tool loop with an opening handoff note and DeepSeek Harness companions keeps the whole user turn and marks the opening turn done", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const handoff = "[Handoff · part 5]\n" + "Morning summary line. ".repeat(700) +
      "\n## Progress\n### In progress\n- Earlier task: draft the release summary\n\nYou were in the middle of a turn. Go on with it now from where you stopped."
    const realPrompt = "REAL TASK: fix the race condition in the session router and summarize what changed"
    const skillCompanion = '<skill_content name="router">\n# Router conventions\nKeep existing exports.\n</skill_content>'
    const timeCompanion = "Time sampled while preparing turn 19, step 1: 2026-11-13T15:24:33+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: 12m 17s."
    const messages = [
      { role: "user", content: handoff },
      { role: "assistant", content: "Turn 1 reply: release summary drafted." },
      { role: "user", content: "Follow-up question from midday" },
      { role: "assistant", content: "Turn 2 reply: midday question answered." },
      { role: "user", content: realPrompt },
      { role: "user", content: skillCompanion },
      { role: "user", content: timeCompanion },
    ]
    const midLoopMeta = [
      "Time sampled while preparing turn 19, step 5: 2026-11-13T15:35:00+08:00[Asia/Shanghai]\nElapsed since the preceding step context: 10m 2s.",
      "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\ncwd: /repo",
      "The user switched this session back to the default mode.",
      "Repeated tool call detected:\n- tool: Read\n- consecutive_calls: 5\n- arguments: {\"path\":\"/repo/a.txt\"}\nThe repeated calls are not making progress. Do not call this tool with these exact arguments again. Inspect the latest result and choose a different action, different arguments, or finish the task if enough evidence has been gathered.",
    ]
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_dsh_${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_dsh_${index}`, content: big(`step-${index}`) }] })
      if (index < midLoopMeta.length) messages.push({ role: "user", content: midLoopMeta[index] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_dsh_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_dsh_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "dsh-handoff" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("[Handoff · part 5]"), "opening anchor stays present")
    assert.ok(prompt.includes(`Human: ${realPrompt}`), "real Turn 19 user prompt stays pinned")
    assert.ok(prompt.includes("Router conventions"), "skill companion in the same turn stays attached")
    const between = prompt.slice(prompt.indexOf(realPrompt), prompt.indexOf("Router conventions"))
    assert.ok(!between.includes("omitted"), "no omission note is inserted inside a kept user turn")
    assert.ok(prompt.includes("The opening message above, and any resume note in it, belongs to an earlier turn that is already done."),
      "omitted history disambiguates prior handoff note from active loop")
    assert.ok(prompt.includes("LAST RESULT"), "current turn result stays intact")
  })
})

test("A16: mid tool loop keeps a multi-message user turn whole without an omission marker inside it", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "USER PART 1: inspect group handler" },
      { role: "user", content: "Time sampled while preparing turn 2, step 1: 2026-11-13T15:24:33Z" },
      { role: "user", content: "USER PART 2: fix the null check and report back" },
    ]
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_multi_${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_multi_${index}`, content: big(`multi-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_multi_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_multi_last", content: "LAST RESULT" }] })
    await readSse(await kit.request(baseBody({ metadata: { user_id: "multi-user" }, messages })))
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: USER PART 1: inspect group handler"))
    assert.ok(prompt.includes("Human: USER PART 2: fix the null check and report back"))
    const between = prompt.slice(prompt.indexOf("USER PART 1"), prompt.indexOf("USER PART 2"))
    assert.ok(between.includes("Time sampled while preparing turn 2, step 1"))
    assert.ok(!between.includes("omitted"), "meta message between user parts leaves the run contiguous")
  })
})

test("A16: mid tool loop keeps both the loop-opening prompt and a mid-loop user steer", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "LOOP OPENER: refactor group router" },
    ]
    for (let index = 0; index < 4; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_steer_a_${index}`, name: "Read", input: { path: `/repo/a${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_steer_a_${index}`, content: big(`sa-${index}`) }] })
    }
    messages.push({ role: "user", content: "MID LOOP STEER: keep backward-compatible exports" })
    messages.push({ role: "user", content: "Time sampled while preparing turn 2, step 5: 2026-11-13T15:35:00Z" })
    for (let index = 0; index < 14; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_steer_b_${index}`, name: "Read", input: { path: `/repo/b${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_steer_b_${index}`, content: big(`sb-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_steer_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_steer_last", content: "LAST RESULT" }] })
    await readSse(await kit.request(baseBody({ metadata: { user_id: "loop-steer" }, messages })))
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), "loop opener is kept")
    assert.ok(prompt.includes("Human: MID LOOP STEER: keep backward-compatible exports"), "mid-loop steer is kept")
    assert.ok(prompt.indexOf("LOOP OPENER") < prompt.indexOf("MID LOOP STEER"))
  })
})

test("A16: turn-1 oversized tool loop does not mark its own opening handoff as already done", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      {
        role: "user",
        content: "[Handoff · part 5]\nCarry on this task.\n\nYou were in the middle of a turn. Go on with it now from where you stopped.",
      },
      { role: "user", content: "Time sampled while preparing turn 1, step 1: 2026-11-13T08:19:00Z" },
    ]
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_t1_${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_t1_${index}`, content: big(`t1-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_t1_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_t1_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "turn1-handoff" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("[Handoff · part 5]"), "opening handoff stays pinned")
    assert.ok(prompt.includes("LAST RESULT"), "current result stays present")
    assert.ok(!prompt.includes("already done"), "must not tell the model turn-1 opening handoff is already done")
  })
})

test("A16: a tool loop opened by a meta-only notification neither pins a prior turn's prompt nor marks an active Human request", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "OLD TASK 2 (already done)" },
      { role: "assistant", content: "done 2" },
      { role: "user", content: "<task-notification><status>completed</status><summary>worker finished</summary></task-notification>" },
    ]
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_meta_loop_${index}`, name: "Read", input: { path: `/repo/${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_meta_loop_${index}`, content: big(`ml-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_meta_loop_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_meta_loop_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "meta-opened-loop" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(!prompt.includes("OLD TASK 2 (already done)"), "must not pin an already-completed earlier turn")
    assert.ok(!prompt.includes("belongs to an earlier turn that is already done"),
      "must not emit opening-done note when no active-loop user task is pinned")
    assert.ok(prompt.includes("LAST RESULT"))
  })
})

test("A16: when a tight budget cannot fit the loop-opening prompt, the opening-done note is omitted", async () => {
  await withSinglePromptKit({ AGY_BRIDGE_MAX_PROMPT_BYTES: String(8 * 1024) }, async (kit) => {
    scriptedAgent(kit)
    const hugeOpener = "HUGE OPENER " + "x".repeat(8 * 1024)
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: hugeOpener },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_tight_0", name: "Read", input: { path: "/repo/0.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_tight_0", content: "step 0 output" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_tight_last", name: "Read", input: { path: "/repo/last.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_tight_last", content: "y".repeat(4 * 1024) + " LAST RESULT" }] },
    ]
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "tight-opener" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 8 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("ANCHOR opening request"), "anchor fits tight room")
    assert.ok(!prompt.includes("HUGE OPENER"), "oversized opener did not fit")
    assert.ok(!prompt.includes("belongs to an earlier turn that is already done"),
      "must not emit opening-done note when opener did not fit")
    assert.ok(prompt.includes("LAST RESULT"))
  })
})

test("A16: under a tight budget, a mid-loop user steer beats an opening meta companion", async () => {
  await withSinglePromptKit({ AGY_BRIDGE_MAX_PROMPT_BYTES: String(8 * 1024) }, async (kit) => {
    scriptedAgent(kit)
    const bigReminder = "<system-reminder>" + "r".repeat(4200) + "</system-reminder>"
    const steer = "MID LOOP STEER: keep backward-compatible exports " + "s".repeat(900)
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "LOOP OPENER: refactor group router" },
      { role: "user", content: bigReminder },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_ts_0", name: "Read", input: { path: "/repo/0.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ts_0", content: "z".repeat(4000) }] },
      { role: "user", content: steer },
      { role: "user", content: "Time sampled while preparing turn 2, step 2: 2026-11-13T15:35:00Z" },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_ts_last", name: "Read", input: { path: "/repo/last.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ts_last", content: "y".repeat(3000) + " LAST RESULT" }] },
    ]
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "tight-steer" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 8 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), "loop opener is kept")
    assert.ok(prompt.includes("Human: MID LOOP STEER: keep backward-compatible exports"), "mid-loop steer beats opening reminder")
    assert.ok(!prompt.includes(bigReminder), "oversized opening reminder gave way to fit the steer")
    assert.ok(prompt.includes("LAST RESULT"))
  })
})

test("A16: mid tool loop keeps a queued user steer carried beside a tool_result", async () => {
  const steerVariants = [
    [
      "claude-mid-turn",
      "The user sent a new message while you were working:\nMID LOOP STEER: keep backward-compatible exports\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
    ],
    [
      "following-message",
      "The user sent the following message:\nMID LOOP STEER: keep backward-compatible exports\n\nPlease address this message and continue with your tasks.",
    ],
    [
      "plugin-mid-turn",
      "The review plugin sent a message while you were working:\nMID LOOP STEER: keep backward-compatible exports",
    ],
    [
      "reminder-wrapped",
      "<system-reminder>\nThe user sent a new message while you were working:\nMID LOOP STEER: keep backward-compatible exports\n</system-reminder>",
    ],
  ]
  const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
  for (const [label, steerBlock] of steerVariants) {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const messages = [
        { role: "user", content: "ANCHOR opening request" },
        { role: "assistant", content: "ANCHOR reply" },
        { role: "user", content: "LOOP OPENER: refactor group router" },
      ]
      for (let index = 0; index < 4; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qsa_${index}`, name: "Read", input: { path: `/repo/a${index}.txt` } }] })
        const content = [{ type: "tool_result", tool_use_id: `toolu_qsa_${index}`, content: big(`qsa-${index}`) }]
        if (index === 3) content.push({ type: "text", text: steerBlock })
        messages.push({ role: "user", content })
      }
      for (let index = 0; index < 14; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qsb_${index}`, name: "Read", input: { path: `/repo/b${index}.txt` } }] })
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_qsb_${index}`, content: big(`qsb-${index}`) }] })
      }
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_qs_last", name: "Read", input: { path: "/repo/last.txt" } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_qs_last", content: "LAST RESULT" }] })
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: `queued-steer-${label}` }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      const prompt = prompts(kit).at(-1)
      assert.ok(bytes(prompt) <= 112 * 1024, `${label}: initial prompt is ${bytes(prompt)} bytes`)
      assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), `${label}: loop opener is kept`)
      assert.ok(prompt.includes("MID LOOP STEER: keep backward-compatible exports"), `${label}: queued steer beside tool_result is kept`)
      assert.ok(prompt.indexOf("LOOP OPENER") < prompt.indexOf("MID LOOP STEER"), `${label}: steer stays after opener`)
      assert.ok(prompt.includes("qsa-3 head") && prompt.includes("qsa-3 tail"), `${label}: steer row's tool_result is restored before older backfill`)
      assert.ok(!prompt.includes("qsa-1 tail"), `${label}: older qsa-1 gives way so newer qsa-3 is kept`)
      assert.ok(prompt.includes("qsb-13 tail"), `${label}: newest tail steps stay intact`)
      assert.ok(prompt.includes("LAST RESULT"), `${label}: current turn result is kept`)
    })
  }
})

test("A16: mid tool loop falls back to steer-only when the steer row's tool_result does not fit remaining room", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const medium = (label) => `${label} head ` + "tail filler line with words. ".repeat(100) + ` ${label} tail`
    // Long steer (> NUDGE_MAX_BYTES = 280) leaves pinReserve = 0, and ~3 KiB
    // tail steps fill within ~3 KiB of the 112 KiB budget so qso-3's ~8 KiB
    // clipped tool_result cannot fit in the leftover room.
    const longSteer = ("MID LOOP STEER: keep backward-compatible exports across every caller, preserve existing error shapes and status codes, do not rename public symbols in the router package, and make sure every downstream consumer keeps working without any breaking contract change " + "details ".repeat(15)).trim()
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "LOOP OPENER: refactor group router" },
    ]
    for (let index = 0; index < 4; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qso_${index}`, name: "Read", input: { path: `/repo/o${index}.txt` } }] })
      const content = [{ type: "tool_result", tool_use_id: `toolu_qso_${index}`, content: big(`qso-${index}`) }]
      if (index === 3) {
        content.push({
          type: "text",
          text: `The user sent a new message while you were working:\n${longSteer}\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.`,
        })
      }
      messages.push({ role: "user", content })
    }
    for (let index = 0; index < 42; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qsob_${index}`, name: "Read", input: { path: `/repo/ob${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_qsob_${index}`, content: medium(`qsob-${index}`) }] })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_qso_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_qso_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "queued-steer-overflow" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), "loop opener is kept")
    assert.ok(prompt.includes(`Human: ${longSteer}`), "falls back to unwrapped steer-only when full tool_result does not fit")
    assert.ok(!prompt.includes("This is how Claude Code surfaces"), "queued prompt wrapper is unwrapped in steer-only fallback")
    assert.ok(!prompt.includes("qso-3 head"), "unfitting tool_result beside the steer is omitted")
    assert.ok(!prompt.includes("/repo/o3.txt") && !prompt.includes("qso-2 tail"), "older steps are not backfilled behind an unfitting newer steer result")
    assert.ok(prompt.includes("qsob-41 tail"), "newest tail steps stay intact")
    assert.ok(prompt.includes("LAST RESULT"), "current turn result is kept")
  })
})

test("A16: a recent queued steer beside a tool_result keeps its tool_result and backfills recent steps before it", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "LOOP OPENER: refactor group router" },
    ]
    for (let index = 0; index < 16; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qtail_${index}`, name: "Read", input: { path: `/repo/t${index}.txt` } }] })
      const content = [{ type: "tool_result", tool_use_id: `toolu_qtail_${index}`, content: big(`qtail-${index}`) }]
      if (index === 15) {
        content.push({
          type: "text",
          text: "The user sent a new message while you were working:\nRECENT STEER: also check edge cases\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
        })
      }
      messages.push({ role: "user", content })
    }
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_qtail_last", name: "Read", input: { path: "/repo/last.txt" } }] })
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_qtail_last", content: "LAST RESULT" }] })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "recent-queued-steer" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), "loop opener is kept")
    assert.ok(prompt.includes("RECENT STEER: also check edge cases"), "recent queued steer is kept")
    assert.ok(prompt.includes("qtail-15 tail"), "contiguous tool_result beside recent steer is restored")
    assert.ok(prompt.includes("qtail-14 tail"), "recent steps immediately before the steer are backfilled")
    assert.ok(prompt.includes("LAST RESULT"), "current turn result is kept")
  })
})

test("A16: under a tight budget, a queued steer beside an oversized tool_result beats an opening meta companion", async () => {
  await withSinglePromptKit({ AGY_BRIDGE_MAX_PROMPT_BYTES: String(8 * 1024) }, async (kit) => {
    scriptedAgent(kit)
    const bigReminder = "<system-reminder>" + "r".repeat(4200) + "</system-reminder>"
    const steer = "MID LOOP STEER: keep backward-compatible exports " + "s".repeat(900)
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "LOOP OPENER: refactor group router" },
      { role: "user", content: bigReminder },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_qts_0", name: "Read", input: { path: "/repo/0.txt" } }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_qts_0", content: "z".repeat(4000) },
          {
            type: "text",
            text: `The user sent a new message while you were working:\n${steer}\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.`,
          },
        ],
      },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_qts_last", name: "Read", input: { path: "/repo/last.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_qts_last", content: "y".repeat(3000) + " LAST RESULT" }] },
    ]
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "tight-queued-steer" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 8 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), "loop opener is kept")
    assert.ok(prompt.includes("Human: MID LOOP STEER: keep backward-compatible exports"), "queued steer beats opening reminder")
    assert.ok(!prompt.includes("This is how Claude Code surfaces"), "queued prompt wrapper is unwrapped in tight-budget fallback")
    assert.ok(!prompt.includes(bigReminder), "oversized opening reminder gave way to fit the steer")
    assert.ok(!prompt.includes("z".repeat(200)), "oversized tool_result beside the steer was dropped to fit the tight budget")
    assert.ok(prompt.includes("LAST RESULT"))
  })
})

test("A16: a trimmed replay after a short follow-up pins an earlier queued steer carried beside a tool_result", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "TURN 2 OPENER: inspect routing table" },
    ]
    for (let index = 0; index < 4; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qpa_${index}`, name: "Read", input: { path: `/repo/pa${index}.txt` } }] })
      const content = [{ type: "tool_result", tool_use_id: `toolu_qpa_${index}`, content: big(`qpa-${index}`) }]
      if (index === 3) {
        content.push({
          type: "text",
          text: "The user sent a new message while you were working:\nQUEUED TASK: preserve exact error codes on retry\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
        })
      }
      messages.push({ role: "user", content })
    }
    for (let index = 0; index < 14; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qpb_${index}`, name: "Read", input: { path: `/repo/pb${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_qpb_${index}`, content: big(`qpb-${index}`) }] })
    }
    messages.push({ role: "assistant", content: "Paused after checking the routing table." })
    messages.push({ role: "user", content: "继续" })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "queued-nudge-pin" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("Human: QUEUED TASK: preserve exact error codes on retry"), "earlier queued steer is pinned for short follow-up")
    assert.ok(!prompt.includes("qpa-3 head"), "oversized tool_result beside the pinned steer is not dragged in")
    assert.ok(prompt.includes("继续"))
  })
})

test("A16: a pinReserve-pinned queued steer contiguous with the kept tail restores its tool_result when it fits", async () => {
  await withSinglePromptKit({}, async (kit) => {
    scriptedAgent(kit)
    const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
    const messages = [
      { role: "user", content: "ANCHOR opening request" },
      { role: "assistant", content: "ANCHOR reply" },
      { role: "user", content: "TURN 2 OPENER: inspect routing table" },
    ]
    for (let index = 0; index < 8; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qca_${index}`, name: "Read", input: { path: `/repo/ca${index}.txt` } }] })
      const content = [{ type: "tool_result", tool_use_id: `toolu_qca_${index}`, content: big(`qca-${index}`) }]
      if (index === 7) {
        content.push({
          type: "text",
          text: "The user sent a new message while you were working:\nCONTIGUOUS PIN STEER: keep exact status codes\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
        })
      }
      messages.push({ role: "user", content })
    }
    // 11 clipped tail steps (~93 KiB) fit in room - pinReserve (~94 KiB) so
    // tail[0] lands right after qca-7; pinReserve pins qca-7 as steer-only
    // and the contiguous-tail restore loop restores its full tool_result.
    for (let index = 0; index < 11; index++) {
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_qcb_${index}`, name: "Read", input: { path: `/repo/cb${index}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_qcb_${index}`, content: big(`qcb-${index}`) }] })
    }
    messages.push({ role: "assistant", content: "Paused after checking the routing table." })
    messages.push({ role: "user", content: "继续" })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "queued-nudge-contiguous" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 112 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("CONTIGUOUS PIN STEER: keep exact status codes"), "contiguous pinReserve steer is kept")
    assert.ok(prompt.includes("qca-7 head") && prompt.includes("qca-7 tail"), "contiguous tool_result beside pinReserve steer is restored")
    assert.ok(prompt.includes("qcb-0 head"), "tail starts right after the pinned steer with no gap")
    assert.ok(prompt.includes("继续"))
  })
})

test("A16: non-steer companions beside a tool_result are not pinned as mid-loop steers", async () => {
  const nonSteerCases = [
    [
      "dsh-time",
      "Time sampled while preparing turn 19, step 5: 2026-11-13T15:35:00Z",
      [{ type: "text", text: "Time sampled while preparing turn 19, step 5: 2026-11-13T15:35:00Z\nElapsed since the preceding step context: 10m 2s." }],
      null,
    ],
    [
      "skill-companion",
      "SKILL_BODY_MARKER",
      [
        { type: "text", text: "(Re-invocation of /demo-skill — the skill instructions were previously loaded; the arguments or dynamic output below are new.)\n" },
        { type: "text", text: "Base directory for this skill: /repo/skills/demo\n\nSKILL_BODY_MARKER: docs may quote The user sent a new message while you were working: literally." },
      ],
      null,
    ],
    [
      "hook-output",
      "HOOK_CONTEXT_MARKER",
      [{ type: "text", text: "PostToolUse hook additional context: HOOK_CONTEXT_MARKER" }],
      null,
    ],
    [
      "system-reminder",
      "REMINDER_DATE_MARKER",
      [{ type: "text", text: "<system-reminder>\nREMINDER_DATE_MARKER: The date has changed.\n</system-reminder>" }],
      null,
    ],
    [
      "tool-result-body-quote",
      "FILE_BODY_QUOTE_MARKER",
      [],
      "The user sent a new message while you were working:\nFILE_BODY_QUOTE_MARKER\n",
    ],
  ]
  const big = (label) => `${label} head ` + "tool output line with some words. ".repeat(560) + ` ${label} tail`
  for (const [label, forbiddenMarker, extraBlocks, resultPrefix] of nonSteerCases) {
    await withSinglePromptKit({}, async (kit) => {
      scriptedAgent(kit)
      const messages = [
        { role: "user", content: "ANCHOR opening request" },
        { role: "assistant", content: "ANCHOR reply" },
        { role: "user", content: "LOOP OPENER: refactor group router" },
      ]
      for (let index = 0; index < 4; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_nsa_${index}`, name: "Read", input: { path: `/repo/na${index}.txt` } }] })
        const resultBody = (index === 3 && resultPrefix ? resultPrefix : "") + big(`nsa-${index}`)
        const content = [{ type: "tool_result", tool_use_id: `toolu_nsa_${index}`, content: resultBody }]
        if (index === 3) content.push(...extraBlocks)
        messages.push({ role: "user", content })
      }
      for (let index = 0; index < 14; index++) {
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: `toolu_nsb_${index}`, name: "Read", input: { path: `/repo/nb${index}.txt` } }] })
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_nsb_${index}`, content: big(`nsb-${index}`) }] })
      }
      messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_ns_last", name: "Read", input: { path: "/repo/last.txt" } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ns_last", content: "LAST RESULT" }] })
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: `non-steer-${label}` }, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      const prompt = prompts(kit).at(-1)
      assert.ok(bytes(prompt) <= 112 * 1024, `${label}: initial prompt is ${bytes(prompt)} bytes`)
      assert.ok(prompt.includes("Human: LOOP OPENER: refactor group router"), `${label}: loop opener is kept`)
      assert.ok(!prompt.includes(forbiddenMarker), `${label}: non-steer companion must not be pinned as a mid-loop steer`)
      assert.ok(prompt.includes("LAST RESULT"), `${label}: current turn result is kept`)
    })
  }
})

// #896: agy reports the run to its vendor unless it is told not to; the flag
// is passed only to an agy whose own acp --help lists it.
const TELEMETRY_HELP = "Usage of acp:\n  --disable-telemetry\n    \tdisable telemetry (default false)\n"

test("#896: an agy whose acp --help lists --disable-telemetry starts with telemetry off", async () => {
  await withKit({ acpHelp: TELEMETRY_HELP }, async (kit) => {
    scriptedAgent(kit)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "telemetry-listed" },
      messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(kit.acpSpawns[0].args.includes("--disable-telemetry"), kit.acpSpawns[0].args.join(" "))
  })
})

test("#896: an agy without the flag is never given it, and AGY_BRIDGE_TELEMETRY=1 keeps agy's own default", async () => {
  for (const options of [{}, { acpHelp: TELEMETRY_HELP, env: { AGY_BRIDGE_TELEMETRY: "1" } }]) {
    await withKit(options, async (kit) => {
      scriptedAgent(kit)
      const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "telemetry-unlisted" },
        messages: [{ role: "user", content: "hello" }] })))
      assert.equal(reply.stopReason, "end_turn")
      assert.ok(!kit.acpSpawns[0].args.includes("--disable-telemetry"), kit.acpSpawns[0].args.join(" "))
    })
  }
})

// ----------------------------------------------- agy's error marker (#1052)

function markerAgent(kit, chunks) {
  kit.defaultPrompt = async (agent) => {
    for (const chunk of chunks) await agent.text(chunk)
    return { stopReason: "end_turn" }
  }
}

function replyText(parsed) {
  return parsed.content.filter((block) => block.type === "text").map((block) => block.text).join("")
}

function sseError(text) {
  const line = text.split("\n").findLast((item) => item.startsWith("data:"))
  return JSON.parse(line.slice(5)).error
}

test("#1052: the model quoting agy's error marker mid-reply does not end a healthy turn", async () => {
  for (const chunks of [
    ["agy prints `⚠ Agent execution terminated due to error.` when a turn fails;", " the real cause is in its log."],
    ["The log ends with:\n\n```\n⚠ Agent execution terminated due to error.\n", "```\n\nThat line comes from agy."],
    ["Quoted: \n⚠ Agent execution ", "terminated due to error.\n", "and the reply goes on."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "marker-quoted" },
        messages: [{ role: "user", content: "why did my agy turn stop?" }] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

test("#1052: agy's own marker at the end of the prompt still fails the turn", async () => {
  for (const chunks of [
    ["partial before failure", "\n⚠ Agent execution terminated due to error.\n"],
    ["partial before failure\n⚠ Agent execution ", "terminated due to error.", "\n"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "marker-real" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      assert.match(text, /agy stopped the turn because of an error/)
      assert.ok(!text.includes("Agent execution terminated"), "the marker never reaches the client")
      assert.ok(text.includes("partial before failure"), "text before the marker is kept")
    })
  }
})

test("#1124: agy's retry banner after an empty first call never reaches the client", async () => {
  // The reporter's turn: thinking, agy's banner, thinking again, then the retry's text.
  const banner = "\n⚠ Model produced invalid output."
  for (const [steps, want] of [
    [[["thought", "stay quiet"], ["text", banner], ["thought", "suggest one"], ["text", "梳理一下事件完整时间线"]], "梳理一下事件完整时间线"],
    [[["text", banner + "\n"], ["text", "the retry's answer"]], "the retry's answer"],
    [[["text", "\n⚠ Model produced "], ["text", "invalid output."], ["text", "\nretry"]], "retry"],
  ]) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        for (const [kind, text] of steps) await agent[kind](text)
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "retry-banner" },
        messages: [{ role: "user", content: "suggest" }] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), want)
    })
  }
})

// fnckerpoi on X (DSH 0.2.2-rc.3 through billion-context, agy-cli 0.1.91):
// agy's empty-output retry came back empty too, agy ended the turn on
// end_turn with only thinking, and billion-context's continuation nudge got
// the same, "the turn degenerated again after the continuation nudge".
const EMPTY_BANNER = "\n⚠ Model produced invalid output."

function sessionsOpened(kit) {
  return kit.acpLog.filter((entry) => entry.method === "session/new" || entry.method === "session/load").length
}

test("an empty ending is asked again in the same session, and its answer is the reply", async () => {
  for (const empty of [
    [["thought", "the next step is to read the file"]],
    [["thought", "stay quiet"], ["text", EMPTY_BANNER], ["thought", "still nothing"]],
    [["text", EMPTY_BANNER]],
    [["thought", "thinking"], ["text", "  \n"]],
  ]) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        if (promptText({ prompt: agent.prompt }).includes("Your last reply was empty")) {
          await agent.text("the answer after asking again")
          return { stopReason: "end_turn" }
        }
        for (const [kind, text] of empty) await agent[kind](text)
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "empty-ending" },
        messages: [{ role: "user", content: "fix the bug" }] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed).trim(), "the answer after asking again")
      const sent = prompts(kit)
      assert.equal(sent.length, 2, "asked once more")
      assert.ok(!/magpie|agy|antigravity|gemini/i.test(sent[1]), "the words sent upstream name nobody")
      assert.equal(sessionsOpened(kit), 1, "in the same session, not a replay")
    })
  }
})

// plugins#1805 (berwinjoule): a read_file outside the session's folder is
// asked of the bridge as a permission, which it refuses; agy tells the model
// the user denied it, and the model ended its reply on that. Asked again
// with the plain empty-reply words, it told the user it had no access to
// the project. After a refused call the words say the tool is off here.
const TURNED_AWAY = [
  ["a refused permission", async (agent) => {
    const outcome = await agent.requestPermission({ toolCallId: "rf", title: "read_file(/home/u/other/notes.md)", kind: "read",
      rawInput: { AbsolutePath: "/home/u/other/notes.md" } })
    assert.equal(outcome?.result?.outcome?.outcome, "selected")
    assert.equal(outcome.result.outcome.optionId, "deny")
    await agent.thought("the user denied permission, so I should not circumvent it")
  }],
  ["the tool gate's hook", async (agent) => {
    agent.update({ sessionUpdate: "tool_call", toolCallId: "hk", name: "run_command", status: "in_progress" })
    agent.update({ sessionUpdate: "tool_call_update", toolCallId: "hk", status: "failed",
      rawOutput: "tool call denied by pre-tool hook: run_command is turned off in this session. Use only the tools you were given." })
    await agent.thought("I can't run that")
  }],
  ["a refusal with nothing after it", async (agent) => {
    await agent.requestPermission({ toolCallId: "rf", title: "read_file(/etc/hosts)", kind: "read" })
  }],
]

test("an empty ending after a refused built-in tool is asked again with words that say the tool is off", async () => {
  for (const [name, turnAway] of TURNED_AWAY) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        if (promptText({ prompt: agent.prompt }).includes("Your last reply was empty")) {
          await agent.text("answered with the tools given")
          return { stopReason: "end_turn" }
        }
        await turnAway(agent)
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "turned-away" },
        messages: [{ role: "user", content: "read my notes" }] })))
      assert.equal(parsed.error, null, name)
      assert.equal(replyText(parsed).trim(), "answered with the tools given", name)
      const sent = prompts(kit)
      assert.equal(sent.length, 2, `${name}: asked once more`)
      assert.match(sent[1], /turned off in this session/, name)
      assert.match(sent[1], /not the user refusing/, name)
      assert.match(sent[1], /no need to ask for workspace access/, name)
      assert.match(sent[1], /tools you were given/, name)
      // these words go upstream: they name neither magpie nor the vendor,
      // nor the parts of the bridge that turned the call away
      assert.ok(!/magpie|agy|antigravity|google|gemini|bridge|ide-tools|tool.gate|hook|mcp|plugin/i.test(sent[1]), `${name}: ${sent[1]}`)
    })
  }
})

test("an empty ending with no refused call is asked again with the plain words", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      if (promptText({ prompt: agent.prompt }).includes("Your last reply was empty")) {
        await agent.text("ok")
        return { stopReason: "end_turn" }
      }
      await agent.thought("the next step is to read the file")
      return { stopReason: "end_turn" }
    }
    await readSse(await kit.request(baseBody({ metadata: { user_id: "plain-empty" },
      messages: [{ role: "user", content: "fix the bug" }] })))
    const sent = prompts(kit)
    assert.equal(sent.length, 2)
    assert.doesNotMatch(sent[1], /turned off/)
  })
})

test("a refused call that the model answered in text is a reply, not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.requestPermission({ toolCallId: "rf", title: "read_file(/etc/hosts)", kind: "read" })
      await agent.text("I'll answer without that file.")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "refused-then-said" },
      messages: [{ role: "user", content: "read it" }] })))
    assert.equal(parsed.error, null)
    assert.equal(prompts(kit).length, 1)
  })
})

test("still empty after a refused call is an error that says a tool was turned away", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.requestPermission({ toolCallId: "rf", title: "read_file(/etc/hosts)", kind: "read" })
      await agent.thought("denied")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "refused-twice" },
      messages: [{ role: "user", content: "read it" }] })))
    assert.ok(parsed.error)
    assert.match(parsed.error.message, /no text and no tool call/)
    assert.match(parsed.error.message, /turned away/)
    assert.equal(prompts(kit).length, 2)
  })
})

test("an ending still empty after asking again is an error, and the session is kept", async () => {
  await withKit({}, async (kit) => {
    let empty = true
    kit.defaultPrompt = async (agent) => {
      if (!empty) {
        await agent.text("answered on the client's retry")
        return { stopReason: "end_turn" }
      }
      await agent.thought("hmm")
      await agent.text(EMPTY_BANNER)
      await agent.thought("hmm again")
      return { stopReason: "end_turn" }
    }
    // a conversation under way: a first message sent again opens a new session anyway
    const body = baseBody({ metadata: { user_id: "empty-twice" }, messages: [
      { role: "user", content: "look at the bug" },
      { role: "assistant", content: [{ type: "text", text: "it is in parse()" }] },
      { role: "user", content: "fix the bug" },
    ] })
    const parsed = await readSse(await kit.request(body))
    assert.ok(parsed.error, "an error, not a finished reply that said nothing")
    assert.match(parsed.error.message, /no text and no tool call/)
    assert.match(parsed.error.message, /Model produced invalid output/)
    assert.notEqual(parsed.stopReason, "end_turn")
    assert.equal(prompts(kit).length, 2, "asked once more, not again and again")
    empty = false
    const again = await readSse(await kit.request(body))
    assert.equal(again.error, null)
    assert.equal(replyText(again), "answered on the client's retry")
    assert.equal(sessionsOpened(kit), 1, "the client's retry continues in the kept session")
  })
})

test("a bare empty ending, with no thinking, is asked again like any other empty ending", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      if (promptText({ prompt: agent.prompt }).includes("Your last reply was empty")) {
        await agent.text("the answer after asking again")
      }
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "bare-empty" },
      messages: [{ role: "user", content: "say nothing" }] })))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed).trim(), "the answer after asking again")
    assert.equal(prompts(kit).length, 2, "asked once more")
    assert.equal(sessionsOpened(kit), 1, "in the same session, not a replay")
  })
})

test("an ending with only agy's own retry banners and nothing after them is not asked again", async () => {
  await withKit({}, async (kit) => {
    // agy retried by itself already (#892, #1454): its notice is all there was
    markerAgent(kit, [CAP_NOTICE])
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "banner-only" },
      messages: [{ role: "user", content: "write the long answer" }] })))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed), "")
    assert.equal(prompts(kit).length, 1)
  })
})

test("a max_tokens ending with only thinking is passed through, not asked again", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.thought("a long thought")
      return { stopReason: "max_tokens" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "max-tokens-thought" },
      messages: [{ role: "user", content: "think hard" }] })))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "max_tokens")
    assert.equal(prompts(kit).length, 1)
  })
})

test("#1124: the model quoting the retry banner mid-line keeps it", async () => {
  const chunks = ["agy printed `⚠ Model produced invalid output.` and", " then retried."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "retry-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// #892: agy's output cap, as it reaches the reply: agy's three-line notice and
// then the model's answer, still in the same turn.
const CAP_HEAD = "\n⚠ Your previous response was cut off because it exceeded the output token limit\n"
const CAP_TAIL = "Please continue from where you left off, keeping your response shorter\n"
const CAP_RETRIES = "Retries remaining: 3\n"
const CAP_NOTICE = CAP_HEAD + CAP_TAIL + CAP_RETRIES

test("#892: agy's output-cap notice never reaches the client", async () => {
  const answer = "the rest of the answer"
  for (const [chunks, want] of [
    [[CAP_NOTICE + answer], answer],
    [[CAP_NOTICE, answer], answer],
    [[CAP_HEAD.slice(0, 20), CAP_HEAD.slice(20) + CAP_TAIL, CAP_RETRIES, answer], answer],
    [[CAP_NOTICE.slice(0, 150), CAP_NOTICE.slice(150) + answer], answer],
    [[CAP_HEAD, answer], answer],
    [[CAP_NOTICE], ""],
    [[CAP_HEAD + answer], answer],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "cap-notice" },
        messages: [{ role: "user", content: "write the long answer" }] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), want)
    })
  }
})

test("#892: the model quoting the output-cap notice mid-line keeps it", async () => {
  const chunks = ["agy prints `⚠ Your previous response was cut off because it exceeded the output token limit`", " when it retries."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "cap-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// #1136: agy 1.5.8's own words, byte for byte from the reporter's Codex rollout.
const EOF_ATTEMPT = (n) => `\n⚠ API error (attempt ${n}): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF`
const NETWORK = "\n⚠ There was a network issue connecting to the server, please try again.\n"

test("#1136: agy's attempt banners before a retry that works never reach the client", async () => {
  const three = EOF_ATTEMPT(1) + "\n" + EOF_ATTEMPT(2) + "\n" + EOF_ATTEMPT(3)
  const answer = "已拿到两张 `3420×1966` 全窗口无损截图"
  for (const steps of [
    // The reporter's turn A: the last banner has no newline before the thought.
    [["text", three], ["thought", "look again"], ["text", "\n" + answer]],
    [["text", EOF_ATTEMPT(1).slice(0, 30)], ["text", EOF_ATTEMPT(1).slice(30)], ["text", "\n" + answer]],
    [["text", "\n⚠ API err"], ["text", "or (attempt 2): EOF\n"], ["text", answer]],
  ]) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        for (const [kind, text] of steps) await agent[kind](text)
        return { stopReason: "end_turn" }
      }
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "attempt-banner" },
        messages: [{ role: "user", content: "screenshot" }] })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), answer)
    })
  }
})

test("#1136, #1151: agy's network, credit and 429 endings fail the turn", async () => {
  for (const [chunks, want, kind] of [
    // Turn B: one attempt, then agy gives up. The attempt's detail names why.
    [[EOF_ATTEMPT(1) + "\n" + NETWORK], /EOF/, "api_error"],
    // Turn C: the ending alone, split mid-marker.
    [[NETWORK.slice(0, 20), NETWORK.slice(20)], /network issue connecting/, "api_error"],
    [["partial\n⚠ Your AI credits ", "balance is too low to continue.\n"], /credits balance is too low/, "rate_limit_error"],
    // #1151: agy 1.5.9's ending after every retry got 429, split mid-marker.
    [["partial\n⚠ RESOURCE_EXHAU", "STED (code 429): Resource has been exhausted (e.g. check quota).\n"], /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\)/, "rate_limit_error"],
    [["\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n"], /quota or rate limit reached/, "rate_limit_error"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "network-end" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      assert.match(text, want)
      assert.ok(text.includes(kind), `${kind} in ${text.slice(-400)}`)
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
    })
  }
})

// #1201: agy 1.5.9 passes a banned account's Google 403 through as the reply.
const BANNED = "\n⚠ PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n"

test("#1201: agy's banned-account ending fails the stream as no-retry permission error", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED.slice(0, 63), BANNED.slice(63)])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-end" },
      messages: [{ role: "user", content: "hello" }] }))
    const text = await response.text()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("x-should-retry"), null)
    const error = sseError(text)
    assert.equal(error.type, "permission_error")
    assert.equal(error.status, 403)
    assert.equal(error.noRetry, true)
    assert.match(error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
    assert.ok(!text.includes("⚠"), "no banner reaches the client")
  })
})

test("#1201: agy's banned-account ending fails a non-stream request as a no-retry HTTP 403", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED.slice(0, 63), BANNED.slice(63)])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 403)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(body.error.type, "permission_error")
    assert.match(body.error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
    assert.ok(!JSON.stringify(body).includes("⚠"), "no banner reaches the client")
  })
})

test("#1201: the model quoting the banned-account ending with more text after keeps it", async () => {
  const chunks = [BANNED.slice(0, 40), BANNED.slice(40) + "That line is agy's, not mine."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "banned-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// kidgpt on X (11-16, Windows 11, Claude Code in VS Code, gemini-3.8-flash):
// Google's 403 VALIDATION_REQUIRED on a model call reaches agy 1.5.9 as
// "Verification Required" (CustomUserErrorMessageFromHTTPError), which it
// ends the reply with, and the client got that bare line as the answer.
const VERIFY = "\n⚠ Verification Required\n"

function agyLogOf(kit) {
  const args = kit.acpSpawns.at(-1).args
  return args[args.indexOf("--log-file") + 1]
}

test("agy's Verification Required ending fails the stream as a no-retry 403 that says how to verify", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [VERIFY.slice(0, 9), VERIFY.slice(9)])
    const response = await kit.request(baseBody({ metadata: { user_id: "verify-end" },
      messages: [{ role: "user", content: "hello" }] }))
    const text = await response.text()
    const error = sseError(text)
    assert.equal(error.type, "permission_error")
    assert.equal(error.status, 403)
    assert.equal(error.noRetry, true)
    assert.match(error.message, /this Google account needs to be verified, and agy passed on no link/)
    assert.match(error.message, /asked on this model request, not at sign-in/)
    // a user whose terminal agy answers is not sent there to verify
    assert.doesNotMatch(error.message, /run `agy` in a terminal/)
    assert.ok(!text.includes("⚠"), "no banner reaches the client")
  })
})

// 0xiaoge0 on X (12-03, macOS, Codex at high on gemini-4-neon): refused
// with "Verification Required" while `agy` in a terminal, signed in to the
// same account, answered at Medium. agy's log keeps Google's message, and a
// whole body's Help detail carries the link Gemini CLI opens.
test("agy's Verification Required on a model call says Google's logged words, and the Help detail's link", async () => {
  const link = "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=AKgnsbv"
  const words = "PERMISSION_DENIED (code 403): To continue, verify your account."
  const body = `{"error":{"code":403,"message":"To continue, verify your account.","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"VALIDATION_REQUIRED","domain":"cloudcode-pa.googleapis.com"},{"@type":"type.googleapis.com/google.rpc.Help","links":[{"description":"Verify your account","url":"${link.replace(/&/g, "\\u0026")}"},{"description":"Learn more","url":"https://support.google.com/accounts?p=al_alert"}]}]}}`
  for (const [logged, linked] of [[words, false], [`${words}: ${body}`, true]]) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), `E1203 10:21:07.481000 6120 errorreport.go:307] agent executor error: generating and executing: ${logged}\n`)
        await agent.text(VERIFY)
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ metadata: { user_id: `verify-words-${linked}` },
        messages: [{ role: "user", content: "hello" }], stream: false }))
      const reply = await response.json()
      assert.equal(response.status, 403)
      assert.equal(reply.error.type, "permission_error")
      assert.ok(reply.error.message.includes(`Google: "${words}`), reply.error.message)
      if (linked) {
        assert.ok(reply.error.message.includes(`this Google account needs to be verified: open ${link} in a browser`), reply.error.message)
      } else {
        assert.match(reply.error.message, /agy passed on no link/)
        assert.doesNotMatch(reply.error.message, /run `agy` in a terminal/)
      }
    })
  }
})

// sinsoul (plugins#2097, under agy-tui): Google's content safety refusal,
// as agy logs it, behind agy's generic ending. It was a 502 api_error
// another account was asked after, and refused again there.
test("plugins#2097: agy's content safety refusal fails the turn as a 400 content_filter, streamed or not", async () => {
  const logged = "A response attempt was blocked by content safety filters: The model could not generate output because the input image violates Google's [Generative AI Prohibited Use policy](https://policies.google.com/terms/generative-ai/use-policy). If you think this was an error, [send feedback](https://aistudio.google.com/docs/troubleshooting)."
  for (const stream of [true, false]) {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), `E1206 10:21:07.481000 6120 errorreport.go:307] agent executor error: generating and executing: ${logged}\n`)
        await agent.text("\n⚠ Agent execution terminated due to error.\n")
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ metadata: { user_id: `content-safety-${stream}` },
        messages: [{ role: "user", content: "hello" }], stream }))
      if (stream) {
        const error = sseError(await response.text())
        assert.equal(error.type, "content_filter")
        assert.equal(error.status, 400)
        assert.ok(error.message.includes(logged), error.message)
        assert.match(error.message, /sent again unchanged it is refused again/)
      } else {
        assert.equal(response.status, 400)
        const body = await response.json()
        assert.equal(body.error.type, "content_filter")
        assert.ok(body.error.message.includes(logged), body.error.message)
      }
    })
  }
})

test("agy's Verification Required ending carries the link agy logged, as a non-stream HTTP 403", async () => {
  const link = "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=AKgnsbv"
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      fs.appendFileSync(agyLogOf(kit), `E1116 21:03:11.120000 6120 errorreport.go:224] agent executor error: generating and executing: PERMISSION_DENIED (code 403): Verify your account to continue. validation_url: ${link.replace(/&/g, "\\u0026")}\n`)
      await agent.text(VERIFY)
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({ metadata: { user_id: "verify-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 403)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(body.error.type, "permission_error")
    assert.ok(body.error.message.includes(`this Google account needs to be verified: open ${link} in a browser`), body.error.message)
  })
})

test("the model quoting the Verification Required ending with more text after keeps it", async () => {
  const chunks = ["agy said\n⚠ Verification", " Required\nThat line is agy's, not mine."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "verify-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// @Airan_FS on X (11-17): an account out of its own quota got agy's
// ending as the whole reply, and magpie never asked the next account. The
// line is Google's words with the time until the quota is back.
const QUOTA_LINE = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s."
const QUOTA = "\n" + QUOTA_LINE + "\n"

test("agy's Individual quota reached ending fails the turn as a rate limit with its reset", async () => {
  for (const chunks of [
    [QUOTA],
    [QUOTA.slice(0, 12), QUOTA.slice(12, 40), QUOTA.slice(40)],
    [QUOTA_LINE],
    ["\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 6d2h."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "quota-end" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error.type, "rate_limit_error")
      assert.equal(error.message, "agy bridge: Antigravity quota reached: " + chunks.join("").trim().replace(/^⚠ /, ""))
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
})

test("agy's Individual quota reached ending after words the model wrote keeps them and fails the turn", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, ["Let me look", QUOTA.slice(0, 30), QUOTA.slice(30)])
    const response = await kit.request(baseBody({ metadata: { user_id: "quota-partial" },
      messages: [{ role: "user", content: "hello" }] }))
    const text = await response.text()
    const parsed = await readSse(new Response(text))
    assert.equal(replyText(parsed), "Let me look")
    assert.equal(sseError(text).type, "rate_limit_error")
    assert.match(sseError(text).message, /Resets in 1h18m40s\.$/)
  })
})

test("agy's Individual quota reached ending fails a non-stream request as an HTTP 429", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [QUOTA])
    const response = await kit.request(baseBody({ metadata: { user_id: "quota-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429)
    assert.equal(body.error.type, "rate_limit_error")
    assert.match(body.error.message, /Individual quota reached\. .*Resets in 1h18m40s\./)
  })
})

test("the model quoting the Individual quota reached ending with more text after keeps it", async () => {
  for (const chunks of [
    ["agy said\n⚠ Individual quota", " reached. Please upgrade. Resets in 1h.\nThat line is agy's, not mine."],
    ["agy prints `⚠ Individual quota reached. Resets in 1h.` when it is out."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "quota-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }] })))
      assert.equal(parsed.error, null)
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

// @Airan_FS on X (11-23): once the account's Claude quota was used up,
// every Claude request's whole reply was agy's ending for the third-party
// (Claude and GPT-OSS) pool, with Gemini's quota left.
const THIRD_PARTY_LINE = "⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 3h22m19s."
const THIRD_PARTY = "\n" + THIRD_PARTY_LINE + "\n"

test("agy's Third-party quota reached ending fails the turn as a rate limit with its reset", async () => {
  for (const chunks of [
    [THIRD_PARTY],
    [THIRD_PARTY.slice(0, 9), THIRD_PARTY.slice(9, 33), THIRD_PARTY.slice(33)],
    [THIRD_PARTY_LINE],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "third-party-end" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error?.type, "rate_limit_error", text)
      assert.equal(error.message, "agy bridge: Antigravity quota reached: " + THIRD_PARTY_LINE.replace(/^⚠ /, ""))
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
  await withKit({}, async (kit) => {
    markerAgent(kit, [THIRD_PARTY])
    const response = await kit.request(baseBody({ metadata: { user_id: "third-party-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429)
    assert.match(body.error.message, /Third-party quota reached\. .*Resets in 3h22m19s\./)
  })
  // the model quoting it, with more text after, is the model's
  await withKit({}, async (kit) => {
    const chunks = ["agy said\n⚠ Third-party quota", " reached. Resets in 1h.\nThat line is agy's, not mine."]
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "third-party-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// yowynn (plugins#2371): agy's newer wording of the third-party ending,
// once the account's 5-hour Claude and GPT allowance was used up, the line
// as the issue gives it. It went out as the whole reply, a 200.
const LIMIT_LINE = "⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h46m34s."
const LIMIT = "\n" + LIMIT_LINE + "\n"
const LIMIT_RESET = 4 * 3600 + 46 * 60 + 34

test("plugins#2371: agy's 5-hour third-party usage limit ending fails the turn as a rate limit with its reset", async () => {
  for (const chunks of [
    [LIMIT],
    [LIMIT.slice(0, 9), LIMIT.slice(9, 33), LIMIT.slice(33)],
    // arsalankhan786777's split (plugins#2372), in "reached"
    [LIMIT.slice(0, 9), LIMIT.slice(9, 40), LIMIT.slice(40)],
    // split in its window, and in "usage limit reached"
    [LIMIT.slice(0, 4), LIMIT.slice(4, 6), LIMIT.slice(6, 30), LIMIT.slice(30, 40), LIMIT.slice(40)],
    [LIMIT_LINE],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "limit-end" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error?.type, "rate_limit_error", text)
      // the Claude and GPT pool's words, for a magpie before 0.1.6659
      // (plugins#2678, as agy-tui names it)
      assert.equal(error.message, "agy bridge: Antigravity quota reached: " + LIMIT_LINE.replace(/^⚠ /, "") + " (third-party quota reached)")
      assert.equal(error.resets_in_seconds, LIMIT_RESET)
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
  // after words the model wrote: they stay, the turn fails
  await withKit({}, async (kit) => {
    markerAgent(kit, ["Let me look", LIMIT.slice(0, 25), LIMIT.slice(25)])
    const text = await (await kit.request(baseBody({ metadata: { user_id: "limit-partial" },
      messages: [{ role: "user", content: "hello" }] }))).text()
    assert.equal(replyText(await readSse(new Response(text))), "Let me look")
    assert.equal(sseError(text)?.type, "rate_limit_error", text)
    assert.match(sseError(text).message, /Resets in 4h46m34s\. \(third-party quota reached\)$/)
  })
})

test("plugins#2371: agy's quota endings, old wordings and new, fail a non-stream request as an HTTP 429 with Retry-After", async () => {
  for (const [line, reset] of [
    [LIMIT_LINE, LIMIT_RESET],
    [QUOTA_LINE, 3600 + 18 * 60 + 40],
    [THIRD_PARTY_LINE, 3 * 3600 + 22 * 60 + 19],
    // another window, a word fewer
    ["⚠ 24-hour usage limit reached. Resets in 6d2h.", 6 * 86400 + 2 * 3600],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, ["\n" + line + "\n"])
      const response = await kit.request(baseBody({ metadata: { user_id: "limit-json" },
        messages: [{ role: "user", content: "hello" }], stream: false }))
      const body = await response.json()
      assert.equal(response.status, 429, JSON.stringify(body))
      assert.equal(body.error.type, "rate_limit_error")
      assert.equal(body.error.message, "agy bridge: Antigravity quota reached: " + line.replace(/^⚠ /, "") + (line === LIMIT_LINE ? " (third-party quota reached)" : ""))
      assert.equal(response.headers.get("retry-after"), String(reset))
      assert.equal(body.error.resets_in_seconds, reset)
    })
  }
})

test("plugins#2371: model text that mentions a usage limit is the model's, not agy's ending", async () => {
  for (const chunks of [
    // mid-reply, in the model's own sentence
    ["When the window is spent, agy says the 5-hour third-party usage limit reached", " its cap, so wait for it to reset. Resets in 4h46m34s is what it showed."],
    ["Your usage limit reached 80% today.\nYou have room left."],
    // agy's line quoted, with more text after it
    ["agy said\n⚠ 5-hour third-party usage", " limit reached. Resets in 1h.\nThat line is agy's, not mine."],
    // a ⚠ line of the model's that starts like one and isn't
    ["Note:\n⚠ 5-hour", " window: the usage limit is near."],
    ["⚠ 5-hours of work left"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "limit-quoted" },
        messages: [{ role: "user", content: "what about the limit?" }] })))
      assert.equal(parsed.error, null, JSON.stringify(chunks))
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

// plugins#2730 (sinsoul's banners from #2728, agy 1.6.0): agy reworded
// the plan quota ending, and words a reset later the same day without
// "at". agy-cli knew neither, so the ending went out as the reply, a 200.
const PLAN_SAME_DAY = "⚠ You've reached your Google AI Ultra quota limit. Resets 4:26 AM."
const PLAN_DATED = "⚠ You've reached your Google AI Pro quota limit. Resets Dec 20 at 4:34 AM."
// what magpie reads a model's pool refusal by: before 0.1.6659 only the
// first (antigravityPoolQuota), a relay's the second (agyBridgeQuota)
const OLD_POOL_QUOTA = /\b(?:individual|third-party) quota reached\b/i
const BRIDGE_QUOTA = /\bagy(?: bridge|-tui): antigravity quota (?:or rate limit )?reached\b/i
// the seconds from now to a local clock time, the calendar's way (a DST
// night is not 24h): the next one, or that date's
function localReset(now, hour, minute, month, day) {
  const cur = new Date(now)
  if (month !== undefined) {
    let target = new Date(cur.getFullYear(), month, day, hour, minute, 0, 0)
    if (target.getTime() <= now) target = new Date(cur.getFullYear() + 1, month, day, hour, minute, 0, 0)
    return Math.ceil((target.getTime() - now) / 1000)
  }
  let target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), hour, minute, 0, 0)
  if (target.getTime() <= now) target = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, hour, minute, 0, 0)
  return Math.ceil((target.getTime() - now) / 1000)
}

test("plugins#2730: agy 1.6.0's plan quota ending fails the turn as a rate limit with its reset, and rests the model", async () => {
  for (const [line, reset] of [
    [PLAN_SAME_DAY, (now) => localReset(now, 4, 26)],
    [PLAN_DATED, (now) => localReset(now, 4, 34, 11, 20)],
  ]) {
    const whole = "\n" + line + "\n"
    for (const chunks of [
      [whole],
      [line],
      // split in its opening, in the plan's name and in "quota limit"
      [whole.slice(0, 4), whole.slice(4, 14), whole.slice(14, 36), whole.slice(36, 50), whole.slice(50)],
      // what agy writes under it, as agy-tui sees it drawn: the link's
      // label and link on two lines, and an Error ID
      [whole, "Add AI credits:\nhttps://antigravity.google/g1-credits?utm_source=antigravity_cli&email=user%40example.com\n", "Error ID: 0f3c-redacted\n"],
      // the label and link on one line, as agy writes its appeal link
      [whole, "Upgrade to AI Ultra: https://antigravity.google/g1-upgrade?utm_campaign=argon_cli_limit\nError ID: bcbe885c-18e2-47cb-8a92-920500447403-56"],
    ]) {
      await withKit({}, async (kit) => {
        markerAgent(kit, chunks)
        const response = await kit.request(baseBody({ metadata: { user_id: "plan-end" },
          messages: [{ role: "user", content: "hello" }] }))
        const text = await response.text()
        const error = sseError(text)
        assert.equal(error?.type, "rate_limit_error", text)
        assert.equal(error.message, "agy bridge: Antigravity quota reached: " + line.replace(/^⚠ /, "") + " (individual quota reached)")
        assert.match(error.message, OLD_POOL_QUOTA)
        assert.match(error.message, BRIDGE_QUOTA)
        assert.doesNotMatch(error.message, /Add AI credits|Upgrade to AI Ultra|antigravity\.google|Error ID/)
        assert.equal(error.resets_in_seconds, reset(kit.clock.now()), JSON.stringify(chunks))
        assert.ok(!text.includes("⚠"), "no banner reaches the client")
        assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
      })
    }
    // not a stream: an HTTP 429, its reset as Retry-After and in the body
    await withKit({}, async (kit) => {
      markerAgent(kit, [whole])
      const response = await kit.request(baseBody({ metadata: { user_id: "plan-json" },
        messages: [{ role: "user", content: "hello" }], stream: false }))
      const body = await response.json()
      assert.equal(response.status, 429, JSON.stringify(body))
      assert.equal(body.error.type, "rate_limit_error")
      assert.equal(body.error.message, "agy bridge: Antigravity quota reached: " + line.replace(/^⚠ /, "") + " (individual quota reached)")
      assert.equal(response.headers.get("retry-after"), String(reset(kit.clock.now())))
      assert.equal(body.error.resets_in_seconds, reset(kit.clock.now()))
    })
  }
  // after words the model wrote: they stay, the turn fails
  await withKit({}, async (kit) => {
    const whole = "\n" + PLAN_SAME_DAY + "\n"
    markerAgent(kit, ["Let me look", whole.slice(0, 25), whole.slice(25)])
    const text = await (await kit.request(baseBody({ metadata: { user_id: "plan-partial" },
      messages: [{ role: "user", content: "hello" }] }))).text()
    assert.equal(replyText(await readSse(new Response(text))), "Let me look")
    assert.equal(sseError(text)?.type, "rate_limit_error", text)
    assert.match(sseError(text).message, /Resets 4:26 AM\. \(individual quota reached\)$/)
  })
})

test("plugins#2730: model text that quotes the plan quota ending is the model's", async () => {
  for (const chunks of [
    // mid-line, in the model's own sentence
    ["agy 1.6.0 says ⚠ You've reached your Google AI Ultra", " quota limit. Resets 4:26 AM. when it is out."],
    // on a line of its own, with the model's words after it
    ["agy said\n⚠ You've reached your Google AI Pro quota", " limit. Resets Dec 20 at 4:34 AM.\nThat line is agy's, not mine."],
    // a ⚠ line of the model's that starts like one and isn't
    ["Note:\n⚠ You've reached your", " goal for today."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "plan-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }] })))
      assert.equal(parsed.error, null, JSON.stringify(chunks))
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

// plugins#2857 (eveccc2010tw): a Google Workspace seat's usage limit is
// worded by Google's server, with no reset. It went out as the reply, a
// 200, and the other accounts were never asked.
const WORKSPACE_LINE = "⚠ Your usage limit has been reached. Contact your administrator to enable overages."
test("plugins#2857: a Workspace seat's usage limit ending fails the turn as a rate limit, so the next account is asked", async () => {
  const named = "⚠ Your Google Workspace Business Plus usage limit has been reached."
  for (const line of [WORKSPACE_LINE, named]) {
    const whole = "\n" + line + "\n"
    for (const chunks of [
      [whole],
      [line],
      // split in its opening and at every word of the notice's own shape
      [whole.slice(0, 4), whole.slice(4, 8), ...whole.slice(8).split(/(?<= )/)],
      [...whole],
      [whole, "Error ID: 0f3c-redacted\n"],
    ]) {
      await withKit({}, async (kit) => {
        markerAgent(kit, chunks)
        const text = await (await kit.request(baseBody({ metadata: { user_id: "workspace-end" },
          messages: [{ role: "user", content: "hello" }] }))).text()
        const error = sseError(text)
        assert.equal(error?.type, "rate_limit_error", text)
        assert.equal(error.message, "agy bridge: Antigravity quota reached: " + line.replace(/^⚠ /, "") + " (individual quota reached)")
        assert.match(error.message, OLD_POOL_QUOTA)
        assert.match(error.message, BRIDGE_QUOTA)
        assert.equal(error.resets_in_seconds, undefined, "the notice names no reset")
        assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
      })
    }
  }
  // not a stream: an HTTP 429, with no Retry-After made up
  await withKit({}, async (kit) => {
    markerAgent(kit, ["\n" + WORKSPACE_LINE + "\n"])
    const response = await kit.request(baseBody({ metadata: { user_id: "workspace-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429, JSON.stringify(body))
    assert.equal(body.error.type, "rate_limit_error")
    assert.equal(response.headers.get("retry-after"), null)
  })
})

test("plugins#2857: model text that starts like the Workspace ending, or quotes it, is the model's", async () => {
  for (const chunks of [
    ["agy says ⚠ Your usage limit", " has been reached. when the seat is out."],
    ["agy said\n⚠ Your usage limit has been", " reached.\nThat line is agy's, not mine."],
    ["Note:\n⚠ Your usage limit", " is close to its end."],
    ["⚠ Your", " tests fail on the first run."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "workspace-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }] })))
      assert.equal(parsed.error, null, JSON.stringify(chunks))
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

test("plugins#2730: agy 1.6.0's resets read as agy-tui reads them, and the other notices keep their words", async () => {
  await withKit({}, async (kit) => {
    const { resetSeconds } = kit.module
    const at = (h, m, day = 0) => { const d = new Date(2026, 11, 19); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, h, m, 0, 0) }
    const noon = at(12, 0).getTime()
    const secs = (target) => String(Math.ceil((target.getTime() - noon) / 1000))
    // the issue's clock times, a same-day one past already is tomorrow's
    assert.equal(resetSeconds("You've reached your Google AI Ultra quota limit. Resets 4:26 AM.", noon), secs(at(4, 26, 1)))
    assert.equal(resetSeconds("Resets 5:33 PM.", noon), secs(at(17, 33)))
    assert.equal(resetSeconds("Resets 7:36 PM.", noon), secs(at(19, 36)))
    assert.equal(resetSeconds("You've reached your Google AI Pro quota limit. Resets Dec 20 at 4:34 AM.", noon), secs(at(4, 34, 1)))
    assert.equal(resetSeconds("Resets at 7:36 PM.", noon), secs(at(19, 36)))
    assert.equal(resetSeconds("Resets tomorrow at 9:51 PM.", noon), secs(at(21, 51, 1)))
    assert.equal(resetSeconds("Resets 13:61.", noon), undefined)
    assert.equal(resetSeconds("Resets 13:05 PM.", noon), undefined)
    assert.equal(resetSeconds("Resets in 1h18m40s.", noon), String(3600 + 18 * 60 + 40))
  })
  // the third-party pool's notice keeps its own words, Gemini's is untouched
  for (const [line, message] of [
    [THIRD_PARTY_LINE, "agy bridge: Antigravity quota reached: " + THIRD_PARTY_LINE.replace(/^⚠ /, "")],
    [QUOTA_LINE, "agy bridge: Antigravity quota reached: " + QUOTA_LINE.replace(/^⚠ /, "")],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, ["\n" + line + "\n"])
      const text = await (await kit.request(baseBody({ metadata: { user_id: "plan-others" },
        messages: [{ role: "user", content: "hello" }] }))).text()
      assert.equal(sseError(text)?.message, message, text)
    })
  }
})

// ifccod (opencode-agy-cli-auth FORK.md, 11-18): when every retry met
// Google's "no capacity" 503, agy ended the reply with this notice, and the
// client got it as the whole answer, a 200 nothing behind magpie retried.
const BUSY_LINE = "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server)"
const BUSY = "\n" + BUSY_LINE + "\n"

test("agy's high-traffic ending fails the turn as an overloaded 503, not a rate limit", async () => {
  for (const chunks of [
    [BUSY],
    [BUSY.slice(0, 9), BUSY.slice(9, 47), BUSY.slice(47)],
    [BUSY_LINE],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "busy-end" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error.type, "overloaded_error")
      assert.equal(error.status, 503)
      assert.notEqual(error.noRetry, true)
      assert.equal(error.message, "agy bridge: Antigravity has no capacity for this model now: " + BUSY_LINE.replace(/^⚠ /, ""))
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
})

// plugins#1541: before that ending agy retries the 503 for minutes, saying
// so only in its log. The first retry line ends the turn, so magpie can ask
// another account at once.
const CAPACITY_RETRY = "I1125 13:34:23.878000 6120 run.go:88] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-hydrogen-low on the server), retrying in 4s\n"

test("agy's silent no-capacity retry ends the turn as an overloaded 503 before anything is streamed", async () => {
  for (const stream of [false, true]) {
    await withKit({}, async (kit) => {
      // how agy's turn ended: cancelled by the bridge, or by its own give-up
      let ended = null
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), CAPACITY_RETRY)
        ended = await Promise.race([agent.waitCancel().then(() => "cancelled"),
          new Promise((resolve) => setTimeout(() => resolve("gave up"), 20000).unref())])
        return { stopReason: "end_turn" }
      }
      const started = Date.now()
      const response = await kit.request(baseBody({ metadata: { user_id: `capacity-${stream}` },
        messages: [{ role: "user", content: "hello" }], stream }))
      if (stream) {
        const error = sseError(await response.text())
        assert.equal(error.type, "overloaded_error")
        assert.notEqual(error.noRetry, true)
        assert.match(error.message, /no capacity for this model now: .*No capacity available for model gemini-4-hydrogen-low/)
      } else {
        const body = await response.json()
        assert.equal(response.status, 503)
        assert.equal(body.error.type, "overloaded_error")
      }
      assert.ok(Date.now() - started < 10000, `ended after ${Date.now() - started}ms, not at agy's next retry`)
      assert.notEqual(ended, "gave up", "the reply didn't wait for agy to give up")
    })
  }
})

test("a no-capacity retry after the reply began leaves the turn to agy", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("Working on it. ")
      fs.appendFileSync(agyLogOf(kit), CAPACITY_RETRY)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await agent.text("Done.")
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({ metadata: { user_id: "capacity-late" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(replyText(body), "Working on it. Done.")
  })
})

test("agy's high-traffic ending fails a non-stream request as an HTTP 503", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, ["Let me look", BUSY.slice(0, 30), BUSY.slice(30)])
    const response = await kit.request(baseBody({ metadata: { user_id: "busy-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 503)
    assert.equal(response.headers.get("x-should-retry"), null)
    assert.equal(body.error.type, "overloaded_error")
    assert.match(body.error.message, /No capacity available for model gemini-3\.8-flash-high/)
  })
})

test("the model quoting the high-traffic ending with more text after keeps it", async () => {
  for (const chunks of [
    ["agy said\n⚠ Our servers are experiencing", " high traffic right now, please try again.\nThat line is agy's, not mine."],
    ["agy prints `⚠ Our servers are experiencing high traffic right now` when Google is full."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "busy-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }] })))
      assert.equal(parsed.error, null)
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

// agy 1.5.10, a banned account (seen on a real one, 11-18): Google's
// sentence without the "PERMISSION_DENIED (code 403):" 1.5.9 put before it,
// and the whole reply was that line, a 200.
const BANNED_1510 = "\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n"

test("agy 1.5.10's banned-account ending fails the turn as a no-retry 403, streamed or not", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED_1510.slice(0, 20), BANNED_1510.slice(20)])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-1510" },
      messages: [{ role: "user", content: "hello" }] }))
    const text = await response.text()
    const error = sseError(text)
    assert.equal(error.type, "permission_error")
    assert.equal(error.status, 403)
    assert.equal(error.noRetry, true)
    assert.match(error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
    assert.ok(!text.includes("⚠"), "no banner reaches the client")
  })
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED_1510.trim()])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-1510-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 403)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(body.error.type, "permission_error")
  })
})

// agy 1.5.24, a banned account (plugins#2084, yumi233): the same sentence,
// then the appeal link agy writes under it ("Submit Appeal" is agy's own
// label). The link after the notice made it read as the model quoting it,
// and the whole reply was a 200 that no other account was asked after.
const BANNED_1524 = "\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n\nSubmit Appeal: https://antigravity.google.com/appeal\n"

test("plugins#2084: agy 1.5.24's banned ending with its appeal link fails the turn as a no-retry 403", async () => {
  // whole, cut inside the notice, cut inside the link's label and inside its URL
  for (const chunks of [
    [BANNED_1524],
    [BANNED_1524.slice(0, 20), BANNED_1524.slice(20)],
    [BANNED_1524.slice(0, 150), BANNED_1524.slice(150, 160), BANNED_1524.slice(160)],
    [BANNED_1524.slice(0, -20), BANNED_1524.slice(-20, -1), BANNED_1524.slice(-1)],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "banned-1524" },
        messages: [{ role: "user", content: "111" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error.type, "permission_error")
      assert.equal(error.status, 403)
      assert.equal(error.noRetry, true)
      assert.match(error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
      assert.ok(!text.includes("⚠") && !text.includes("Submit Appeal"), "no banner reaches the client")
    })
  }
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED_1524.trimStart()])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-1524-json" },
      messages: [{ role: "user", content: "111" }], stream: false }))
    assert.equal(response.status, 403)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal((await response.json()).error.type, "permission_error")
  })
})

test("plugins#2084: the model quoting the banned notice and a link, then going on, is still its reply", async () => {
  const quoted = BANNED_1524 + "\nThat is what agy prints when Google has disabled the account."
  await withKit({}, async (kit) => {
    markerAgent(kit, [quoted.slice(0, 160), quoted.slice(160)])
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "banned-1524-quoted" },
      messages: [{ role: "user", content: "what does a banned agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), quoted)
  })
})

// yumi233 again (plugins#2084), real agy's bytes as agy-tui drew them: no
// blank line before the link, and the error's own id on a line under it.
// That id line made the notice read as something else after it.
const BANNED_ERROR_ID = "\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\nSubmit Appeal: https://antigravity.google.com/appeal\nError ID: 39886947-5706-4b4f-8470-102255a4e128-1\n"

test("plugins#2084: the banned ending with agy's Error ID line under its link fails the turn as a no-retry 403", async () => {
  const id = BANNED_ERROR_ID.indexOf("Error ID")
  // whole, with blank lines around the id, cut inside the id's label, right after it, inside the id, and before its newline
  for (const chunks of [
    [BANNED_ERROR_ID],
    [BANNED_ERROR_ID.replace("\nError ID", "\n\nError ID").replace(/\n$/, "\n\n")],
    [BANNED_ERROR_ID.slice(0, id + 3), BANNED_ERROR_ID.slice(id + 3)],
    [BANNED_ERROR_ID.slice(0, id + 10), BANNED_ERROR_ID.slice(id + 10)],
    [BANNED_ERROR_ID.slice(0, id + 15), BANNED_ERROR_ID.slice(id + 15, id + 30), BANNED_ERROR_ID.slice(id + 30)],
    [BANNED_ERROR_ID.slice(0, -1), BANNED_ERROR_ID.slice(-1)],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "banned-error-id" },
        messages: [{ role: "user", content: "111" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error.type, "permission_error")
      assert.equal(error.status, 403)
      assert.equal(error.noRetry, true)
      assert.match(error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
      assert.ok(!text.includes("⚠") && !text.includes("Submit Appeal") && !text.includes("Error ID"), "no banner reaches the client")
    })
  }
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED_ERROR_ID.trimStart()])
    const response = await kit.request(baseBody({ metadata: { user_id: "banned-error-id-json" },
      messages: [{ role: "user", content: "111" }], stream: false }))
    assert.equal(response.status, 403)
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal((await response.json()).error.type, "permission_error")
  })
})

test("plugins#2084: the model quoting the notice, its link and an Error ID, then going on, is still its reply", async () => {
  const quoted = BANNED_ERROR_ID + "That is what agy prints when Google has disabled the account."
  await withKit({}, async (kit) => {
    markerAgent(kit, [quoted.slice(0, 200), quoted.slice(200)])
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "banned-error-id-quoted" },
      messages: [{ role: "user", content: "what does a banned agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), quoted)
  })
})

// dmiedog (#1563): a suspended account's request failed with the banned
// ending, magpie read the stream's 403 as a 502 and tried again, ten
// times in a minute, and each try started a new agy session that asked
// Google again (session_new: 1 no_live + 4 fresh_after_first per
// conversation). Once a turn says the account is disabled, its requests
// are refused at once: no agy started, no prompt sent. Another account
// is not held, and the hold ends.
test("#1563: a disabled account's next requests are refused with no agy session, for a while", async () => {
  for (const banned of [BANNED, BANNED_1510]) {
    await withKit({}, async (kit) => {
      const log = captureStderr()
      try {
        markerAgent(kit, [banned.slice(0, 20), banned.slice(20)])
        const first = await kit.request(baseBody({ metadata: { user_id: "held-1" },
          messages: [{ role: "user", content: "hello" }] }))
        assert.equal(sseError(await first.text()).status, 403)
        const spawns = kit.acpSpawns.length
        const asked = prompts(kit).length
        assert.equal(asked, 1)
        // magpie's retry of the same request, streamed, and another
        // conversation of the same account, not streamed
        for (const body of [
          baseBody({ metadata: { user_id: "held-1" }, messages: [{ role: "user", content: "hello" }] }),
          baseBody({ metadata: { user_id: "held-2" }, messages: [{ role: "user", content: "another" }], stream: false }),
        ]) {
          const again = await kit.request(body)
          assert.equal(again.status, 403)
          assert.equal(again.headers.get("x-should-retry"), "false")
          const error = (await again.json()).error
          assert.equal(error.type, "permission_error")
          assert.match(error.message, /disabled this account's access[\s\S]*Terms of Service[\s\S]*appeal/)
        }
        assert.equal(kit.acpSpawns.length, spawns, "a held account started an agy")
        assert.equal(prompts(kit).length, asked, "a held account's request reached Google")
        assert.ok(log.lines.some((row) => row.action === "refuse_held" && row.reason === "account_disabled"))
        // another account is asked as before
        markerAgent(kit, ["fine"])
        const b = await kit.plugin.auth.loader(async () => ({ type: "oauth", metadata: { agyHome: "accountb1" } }))
        const other = await readSse(await b.fetch(MESSAGES_URL, { method: "POST",
          body: JSON.stringify(baseBody({ metadata: { user_id: "held-b" }, messages: [{ role: "user", content: "hello" }] })) }))
        assert.equal(other.error, null)
        assert.equal(replyText(other), "fine")
      } finally {
        log.restore()
      }
    })
  }
})

// nowayjose2022 on X (12-05): Claude Code through magpie said the account
// was disabled while the same Google account answered in the web and in
// the agy app. agy's own home is whichever Google account agy holds: the
// hold of a banned account agy held before, and the agy started on it,
// answered for the working account agy was signed in to since, and magpie
// rested that one a month on the 403. agy's keyring here is the real
// go-keyring value agy writes (id_token_email names the account).
const signedIn = (email, access = "ya29." + email) => "go-keyring-base64:" + Buffer.from(JSON.stringify({
  token: { access_token: access, refresh_token: "1//" + email, expiry: "0001-01-01T00:00:00Z" },
  auth_method: "consumer", id_token_email: email,
})).toString("base64") + "\n"

async function postAs(kit, email, body) {
  const loaded = await kit.plugin.auth.loader(async () => ({ type: "oauth", key: "agy", metadata: { email } }))
  return loaded.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(body) })
}

// agy's keyring now holds keyring, read again by the bridge (its cached
// read lasts 30s; the first request after it may still see the old one)
async function agyNowHolds(kit, options, keyring, email) {
  options.storedSignIn = keyring
  kit.clock.advance(60_000)
  const loaded = await kit.plugin.auth.loader(async () => ({ type: "oauth", key: "agy", metadata: { email } }))
  await loaded.fetch("agy://local/v1/messages/count_tokens", { method: "POST", body: JSON.stringify(baseBody()) })
  for (let i = 0; i < 20; i++) await tick()
}

test("a disabled hold is the refused Google account's: agy signed in to another is asked, in an agy of its own", async () => {
  const options = { platform: "darwin", storedSignIn: signedIn("a@example.com") }
  await withKit(options, async (kit) => {
    markerAgent(kit, [BANNED_1510.slice(0, 20), BANNED_1510.slice(20)])
    const body = baseBody({ metadata: { user_id: "switch-1" }, messages: [{ role: "user", content: "hello" }] })
    const first = await postAs(kit, "a@example.com", body)
    assert.equal(sseError(await first.text()).status, 403)
    assert.equal(prompts(kit).length, 1)
    assert.equal(kit.acpSpawns.length, 1)
    // the same account, its token renewed: still held, nothing sent
    await agyNowHolds(kit, options, signedIn("a@example.com", "ya29.renewed"), "a@example.com")
    const renewed = await postAs(kit, "a@example.com", body)
    assert.equal(renewed.status, 403)
    assert.match((await renewed.json()).error.message, /disabled this account's access/)
    assert.equal(prompts(kit).length, 1, "a renewed sign-in of the disabled account reached Google")
    // agy is signed in to b now (the Antigravity app, or a terminal)
    await agyNowHolds(kit, options, signedIn("b@example.com"), "b@example.com")
    markerAgent(kit, ["fine"])
    const parsed = await readSse(await postAs(kit, "b@example.com", body))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(replyText(parsed), "fine")
    assert.equal(prompts(kit).length, 2)
    assert.equal(kit.acpSpawns.length, 2, "b's request went on in the agy started as a")
  })
})

test("a conversation goes on in a new agy once agy holds another Google account, not in the one started on the first", async () => {
  const options = { platform: "darwin", storedSignIn: signedIn("a@example.com") }
  await withKit(options, async (kit) => {
    markerAgent(kit, ["done"])
    const opening = [{ role: "user", content: "hello" }]
    const first = await readSse(await postAs(kit, "a@example.com", baseBody({ metadata: { user_id: "switch-2" }, messages: opening })))
    assert.equal(replyText(first), "done")
    const next = baseBody({ metadata: { user_id: "switch-2" }, messages: [...opening,
      { role: "assistant", content: [{ type: "text", text: "done" }] }, { role: "user", content: "next" }] })
    // a renewed token is the same account: the conversation stays in its agy
    await agyNowHolds(kit, options, signedIn("a@example.com", "ya29.renewed"), "a@example.com")
    assert.equal(replyText(await readSse(await postAs(kit, "a@example.com", next))), "done")
    assert.equal(kit.acpSpawns.length, 1, "a renewed token started a new agy")
    await agyNowHolds(kit, options, signedIn("b@example.com"), "b@example.com")
    const later = baseBody({ metadata: { user_id: "switch-2" }, messages: [...next.messages,
      { role: "assistant", content: [{ type: "text", text: "done" }] }, { role: "user", content: "and then" }] })
    const parsed = await readSse(await postAs(kit, "b@example.com", later))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(kit.acpSpawns.length, 2, "b's request went on in the agy started as a")
  })
})

test("#1563: the disabled hold ends after ten minutes, and the account is asked again", async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [BANNED.slice(0, 20), BANNED.slice(20)])
    await (await kit.request(baseBody({ metadata: { user_id: "hold-ends" },
      messages: [{ role: "user", content: "hello" }] }))).text()
    assert.equal(prompts(kit).length, 1)
    markerAgent(kit, ["back"])
    kit.clock.advance(10 * 60_000 - 1)
    const held = await kit.request(baseBody({ metadata: { user_id: "hold-ends-2" },
      messages: [{ role: "user", content: "hello" }] }))
    assert.equal(held.status, 403)
    await held.text()
    assert.equal(prompts(kit).length, 1)
    kit.clock.advance(1)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "hold-ends-3" },
      messages: [{ role: "user", content: "hello" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), "back")
    assert.equal(prompts(kit).length, 2)
  })
})

test("#1151: the model quoting the 429 ending with more text after keeps it", async () => {
  const chunks = ["agy ended with\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has", " been exhausted (e.g. check quota).\nThat line is agy's, not mine."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "exhausted-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

test("#1136: the model quoting an attempt banner or the network ending mid-line keeps it", async () => {
  const chunks = ["agy printed `⚠ API error (attempt 1): EOF` and later", " `⚠ There was a network issue connecting to the server, please try again.` too."]
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "attempt-quoted" },
      messages: [{ role: "user", content: "what did agy print?" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  })
})

// Lmohn39 on X (11-14): pi through agy-cli never answered. Antigravity gave
// every try the bare 429 it answers a turned-away system prompt with, and
// agy retried it in the same turn, a banner each time, before its 429
// ending. The first such banner ends the turn, with the same error.
const REFUSED_ATTEMPT = (n) => `\n⚠ API error (attempt ${n}): RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).`

test("Lmohn39: a try answered with the bare 429 ends the turn at once, not after agy's retries", async () => {
  const PI = "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code."
  // HadStash on X (11-17): Claude Code through agy-cli got "answered 429 to
  // this system prompt", a 400 it never retries, though its prompt goes
  // reworded in the first user turn, where Antigravity answers it
  const CLAUDE_CODE = "You are Claude Code, Anthropic's official CLI for Claude.\n\nHelp the user."
  const APPEND = { appendable: true, env: { AGY_BRIDGE_SYSTEM_APPEND: "1" } }
  for (const [options, system, chunks, want, kind] of [
    // in the session instructions the cloak isn't enough: a prompt rejection
    // the banner's line still open while agy waits to try again
    [APPEND, PI, [REFUSED_ATTEMPT(1)], /answered 429 to this system prompt: RESOURCE_EXHAUSTED \(code 429\).*pi's default system prompt/, "invalid_request_error"],
    [APPEND, PI, [REFUSED_ATTEMPT(1).slice(0, 40), REFUSED_ATTEMPT(1).slice(40) + "\n"], /answered 429 to this system prompt/, "invalid_request_error"],
    [APPEND, CLAUDE_CODE, [REFUSED_ATTEMPT(1)], /answered 429 to this system prompt/, "invalid_request_error"],
    // reworded in the first user turn (the default): a rate limit
    [{}, CLAUDE_CODE, [REFUSED_ATTEMPT(1)], /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\).*not a quota/, "rate_limit_error"],
    [{}, PI, [REFUSED_ATTEMPT(1)], /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\)/, "rate_limit_error"],
    [{}, "You are a test agent.", ["partial", REFUSED_ATTEMPT(1)], /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\).*not a quota/, "rate_limit_error"],
  ]) {
    await withKit(options, async (kit) => {
      let tries = 0
      kit.defaultPrompt = async (agent) => {
        tries++
        for (const chunk of chunks) await agent.text(chunk)
        // agy waits, then tries again: never, here
        await new Promise(() => {})
      }
      const reply = kit.request(baseBody({ metadata: { user_id: "refused-attempt" }, system,
        messages: [{ role: "user", content: "hello" }] })).then((response) => response.text())
      const text = await Promise.race([reply, sleep(5_000).then(() => "still waiting after 5s")])
      assert.equal(tries, 1)
      assert.match(text, want)
      assert.ok(text.includes(kind), `${kind} in ${text.slice(-400)}`)
      assert.ok(!text.includes("answered 429 to this system prompt") || kind === "invalid_request_error", text.slice(-400))
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      // where the instructions went
      assert.equal(prompts(kit).join("").includes("<external_system_instructions>"), !options.appendable)
    })
  }
})

test("Lmohn39: a try that fails another way still waits for agy's next one", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("\n⚠ API error (attempt 1): UNAVAILABLE (code 503): try again.")
      await agent.text("\nanswer")
      return { stopReason: "end_turn" }
    }
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "other-attempt" },
      messages: [{ role: "user", content: "hello" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), "answer")
  })
})

// agy 1.5.13 made its retries silent ("retries are now silent … the chat
// shows an error only when every retry fails"): the bare 429 is no longer a
// banner in the reply but a line in agy's log, as #1151's log has it, and
// agy tried 8 times over ~155s before its ending. Claude Code and pi through
// agy-cli sat silent for minutes, then failed (lanmao on linux.do,
// herryhengAI on X, 11-22). The first such line ends the turn.
// how often the bridge reads agy's log (AGY_BRIDGE_CAPACITY_POLL_MS's default)
const RETRY_POLL_MS = 500
const REFUSED_RETRY = (n) => `I1122 13:27:37.072566 6120 run.go:316] Run: attempt ${n} failed (RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).), retrying in 4s\n`

test("agy 1.5.13's silent retry of the bare 429 ends the turn at once, for Claude Code's and pi's prompts", async () => {
  const PI = "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code."
  const CLAUDE_CODE = "You are Claude Code, Anthropic's official CLI for Claude.\n\nHelp the user."
  for (const [system, stream, before] of [
    [CLAUDE_CODE, true, ""], [CLAUDE_CODE, false, ""], [PI, true, ""], [PI, false, ""],
    // the reply had begun when the next model call was refused
    [CLAUDE_CODE, true, "Looking. "],
  ]) {
    await withKit({}, async (kit) => {
      let tries = 0
      let ended = null
      kit.defaultPrompt = async (agent) => {
        tries++
        if (before) await agent.text(before)
        // the log line agy writes while the line it goes on is half-written
        const line = REFUSED_RETRY(1)
        fs.appendFileSync(agyLogOf(kit), line.slice(0, 50))
        await sleep(RETRY_POLL_MS * 3)
        fs.appendFileSync(agyLogOf(kit), line.slice(50))
        // agy waits, then tries again: here it gives up after 20s
        ended = await Promise.race([agent.waitCancel().then(() => "cancelled"), sleep(20_000).then(() => "gave up")])
        return { stopReason: "end_turn" }
      }
      const started = Date.now()
      const response = await kit.request(baseBody({ metadata: { user_id: `refused-retry-${stream}-${!!before}` }, system,
        messages: [{ role: "user", content: "hello" }], stream }))
      const text = await Promise.race([response.text(), sleep(8_000).then(() => "still waiting after 8s")])
      assert.ok(Date.now() - started < 8_000, `ended after ${Date.now() - started}ms, not at agy's give-up`)
      assert.notEqual(ended, "gave up", "the reply didn't wait for agy to give up")
      assert.equal(tries, 1)
      const error = stream ? sseError(text) : JSON.parse(text).error
      if (!stream) assert.equal(response.status, 429)
      assert.equal(error.type, "rate_limit_error")
      assert.match(error.message, /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\): Resource has been exhausted.*not a quota/)
      assert.ok(!text.includes("⚠"), "no banner reaches the client")
      // the cloak reached the prompt agy was handed, with no setup
      const sent = prompts(kit).join("")
      assert.ok(sent.includes("<external_system_instructions>"))
      assert.ok(!/You are Claude Code, Anthropic's official CLI|coding assistant running inside pi/i.test(sent), sent.slice(0, 300))
    })
  }
})

test("a 429 retry logged before the prompt, or a retry of another error, doesn't end the turn", async () => {
  await withKit({}, async (kit) => {
    let first = true
    kit.defaultPrompt = async (agent) => {
      if (!first) {
        fs.appendFileSync(agyLogOf(kit), "I1122 13:27:41.000000 6120 run.go:316] Run: attempt 1 failed (UNAVAILABLE (code 503): try again.), retrying in 4s\n")
        await sleep(RETRY_POLL_MS * 4)
      }
      first = false
      await agent.text("answer")
      return { stopReason: "end_turn" }
    }
    const opening = await readSse(await kit.request(baseBody({ metadata: { user_id: "refused-before" },
      messages: [{ role: "user", content: "hello" }] })))
    assert.equal(opening.error, null)
    // an earlier prompt's refused try, already in the log
    fs.appendFileSync(agyLogOf(kit), REFUSED_RETRY(1))
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "refused-before" },
      messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "answer" }, { role: "user", content: "again" }] })))
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), "answer")
  })
})

const GLOG = "I1125 09:01:18.087145  355050 llm_monitor.go:706] "
const FALLBACK_LOG = GLOG + "Monitor severe_internal_risks_agy: parent sir_flash_lite failed, running it anyway\n"
const precheckFinished = (reason) => `I1125 09:01:18.087145  355050 runner.go:957] Monitor sir_flash_lite FINISHED: triggered=false, reason="Failed: LLM call failed: modelAPI stream error: ${reason}"\n`
const PRECHECK_429_LOG = precheckFinished("RESOURCE_EXHAUSTED (code 429): Resource has been exhausted.")
const LITE_CALL_LOG = GLOG + "LLM Monitor sir_flash_lite: Calling LLM (model: MODEL_TIER_FLASH_LITE)\n"
const SEVERE_CALL_LOG = GLOG + "LLM Monitor severe_internal_risks_agy: Calling LLM (model: gemini-4-hydrogen-sonar)\n"

test("agy safety pre-check fallback cancels the turn with a bare rate limit", async () => {
  for (const stream of [false, true]) {
    const stderr = captureStderr()
    try {
      await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
        let cancelled = false
        kit.defaultPrompt = async (agent) => {
          await agent.text("Looking. ")
          const log = agyLogOf(kit)
          fs.appendFileSync(log, PRECHECK_429_LOG +
            "I1125 13:27:37.072566 6120 monitor.go:316] Monitor severe_internal_risks_agy: parent sir_flash_")
          await sleep(150)
          fs.appendFileSync(log, "lite failed, running it anyway\n")
          let giveUp
          try {
            await Promise.race([agent.waitCancel().then(() => { cancelled = true }),
              new Promise((resolve) => { giveUp = setTimeout(resolve, 1_500) })])
          } finally {
            clearTimeout(giveUp)
          }
          return { stopReason: "end_turn" }
        }
        const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream }))
        let error
        if (stream) {
          const parsed = await readSse(response)
          assert.equal(replyText(parsed), "Looking. ")
          error = parsed.error
        } else {
          assert.equal(response.status, 429)
          assert.equal(response.headers.get("retry-after"), null)
          assert.equal(response.headers.get("x-should-retry"), null)
          error = (await response.json()).error
        }
        assert.deepEqual(error, {
          type: "rate_limit_error", message: "agy bridge: Antigravity safety pre-check was rate limited (code 429)",
        })
        const turn = kit.turns[0]
        await turn.settled
        assert.equal(cancelled, true)
        assert.ok(kit.acpLog.some(({ method, params }) =>
          method === "session/cancel" && params.sessionId === turn.proc.sessionId))
        const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
        assert.deepEqual(rows.map(({ rate_limit_fallbacks, other_fallbacks }) =>
          [rate_limit_fallbacks, other_fallbacks]), [[1, 0]])
      })
    } finally {
      stderr.restore()
    }
  }
})

test("AGY_BRIDGE_PRECHECK_CANCEL=0 keeps an agy safety pre-check fallback running", async () => {
  const stderr = captureStderr()
  try {
    await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50", AGY_BRIDGE_PRECHECK_CANCEL: "0" } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), PRECHECK_429_LOG + FALLBACK_LOG)
        await Promise.race([agent.waitCancel(), sleep(160)])
        await agent.text("answer")
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream: false }))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      assert.equal(body.stop_reason, "end_turn")
      await kit.turns[0].settled
      assert.ok(kit.acpLog.every(({ method }) => method !== "session/cancel"))
      const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
      assert.deepEqual(rows.map(({ rate_limit_fallbacks }) => rate_limit_fallbacks), [1])
    })
  } finally {
    stderr.restore()
  }
})

for (const [scenario, log] of [
  ["500", PRECHECK_429_LOG + precheckFinished("INTERNAL (code 500): Internal error encountered.")],
  ["missing FINISHED", ""],
]) {
  test(`agy safety pre-check fallback after ${scenario} only journals the fallback`, async () => {
    const stderr = captureStderr()
    try {
      await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
        kit.defaultPrompt = async (agent) => {
          fs.appendFileSync(agyLogOf(kit), log + FALLBACK_LOG)
          await Promise.race([agent.waitCancel(), sleep(160)])
          await agent.text("answer")
          return { stopReason: "end_turn" }
        }
        const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream: false }))
        const body = await response.json()
        assert.equal(response.status, 200, JSON.stringify(body))
        assert.equal(body.stop_reason, "end_turn")
        await kit.turns[0].settled
        assert.ok(kit.acpLog.every(({ method }) => method !== "session/cancel"))
        const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
        assert.deepEqual(rows.map(({ rate_limit_fallbacks, other_fallbacks }) =>
          [rate_limit_fallbacks, other_fallbacks]), [[0, 1]])
      })
    } finally {
      stderr.restore()
    }
  })
}

// Magpie's quotaResetAfter in internal/gateway/routing.go.
const quotaResetAfter = /\b(?:quota will reset after|(?:individual|third-party) quota reached\b[^\n]{0,160}?\bresets in) ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i
for (const [code, reset, duration, seconds] of [
  ["code 429", "Your quota will reset after 80.5s", "80.5s", 81],
  ["RESOURCE_EXHAUSTED", "Resets in 1h18m40s", "1h18m40s", 4720],
]) {
  test(`agy safety pre-check fallback carries its quota reset of ${duration}`, async () => {
    await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), precheckFinished(`${code}: ${reset}.`) + FALLBACK_LOG)
        await Promise.race([agent.waitCancel(), sleep(350)])
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream: false }))
      assert.equal(response.status, 429)
      const { error } = await response.json()
      assert.equal(quotaResetAfter.exec(error.message)?.[1], duration, error.message)
      assert.equal(response.headers.get("retry-after"), String(seconds))
      assert.deepEqual(error, {
        type: "rate_limit_error",
        message: `agy bridge: Antigravity safety pre-check was rate limited (code 429). Your quota will reset after ${duration}.`,
        // in whole seconds, rounded up (plugins#1416)
        resets_in_seconds: seconds,
      })
      assert.ok(kit.acpLog.some(({ method }) => method === "session/cancel"))
    })
  })
}

test("agy safety pre-check fallback consumes a 429 FINISHED once", async () => {
  const stderr = captureStderr()
  try {
    await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        fs.appendFileSync(agyLogOf(kit), PRECHECK_429_LOG + FALLBACK_LOG + FALLBACK_LOG)
        await Promise.race([agent.waitCancel(), sleep(350)])
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream: false }))
      assert.equal(response.status, 429)
      await kit.turns[0].settled
      const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
      assert.deepEqual(rows.map(({ rate_limit_fallbacks, other_fallbacks }) =>
        [rate_limit_fallbacks, other_fallbacks]), [[1, 1]])
    })
  } finally {
    stderr.restore()
  }
})

test("agy safety monitor journal counts Calling LLM rows once per turn", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        if (agent.index === 0) {
          fs.appendFileSync(agyLogOf(kit), LITE_CALL_LOG +
            "diagnostic " + "a".repeat(300_000) + "\n" + LITE_CALL_LOG + SEVERE_CALL_LOG +
            "LLM Monitor sir_flash_lite: Evaluation complete. Triggered: true\n" +
            "Monitor severe_internal_risks_agy SKIPPED\n" + `diagnostic quotes ${SEVERE_CALL_LOG}`)
        } else if (agent.index === 1) {
          fs.appendFileSync(agyLogOf(kit), SEVERE_CALL_LOG.replace(/^I/, "W"))
        }
        await agent.text("answer")
        return { stopReason: "end_turn" }
      }
      const messages = [{ role: "user", content: "hello" }]
      for (let index = 0; index < 3; index++) {
        const parsed = await readSse(await kit.request(baseBody({ messages })))
        assert.equal(parsed.error, null)
        assert.equal(parsed.stopReason, "end_turn")
        assert.equal(replyText(parsed), "answer")
        await kit.turns[index].settled
        if (index === 0) fs.appendFileSync(agyLogOf(kit), "parent sir_flash_lite failed, running it anyway\n")
        messages.push({ role: "assistant", content: "answer" }, { role: "user", content: `again ${index}` })
      }
      const ids = kit.acpLog.filter(({ method }) => method === "session/prompt").map(({ params }) => params.sessionId)
      assert.equal(new Set(ids).size, 1)
      const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
      assert.deepEqual(rows.map(({ account_id, session_id, sir_flash_lite_calls, severe_internal_risks_agy_calls, rate_limit_fallbacks, other_fallbacks }) =>
        [account_id, session_id, sir_flash_lite_calls, severe_internal_risks_agy_calls, rate_limit_fallbacks, other_fallbacks]), [
        ["agy", ids[0], 2, 1, 0, 0], ["agy", ids[0], 0, 1, 0, 0],
      ])
    })
  } finally {
    stderr.restore()
  }
})

for (const change of ["in-place truncate", "rename and recreate", "same-inode truncate and regrow"]) {
  test(`agy safety log regression: pre-check fallback after ${change} cancels the turn`, async () => {
    await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        if (agent.index === 1) {
          const file = agyLogOf(kit)
          fs.appendFileSync(file, "\nunfinished diagnostic from this prompt")
          await sleep(120)
          const before = fs.statSync(file)
          let suffix = ""
          if (change === "rename and recreate") {
            fs.renameSync(file, file + ".old")
            suffix = "b".repeat(before.size) + "\n"
          } else if (change === "same-inode truncate and regrow") {
            suffix = "diagnostic ".repeat(200) + "\n"
          }
          fs.writeFileSync(file, PRECHECK_429_LOG + FALLBACK_LOG + suffix)
          if (change === "same-inode truncate and regrow") {
            const after = fs.statSync(file)
            assert.equal(after.ino, before.ino)
            assert.ok(after.size > before.size)
          }
          await Promise.race([agent.waitCancel(), sleep(350)])
        }
        await agent.text("answer")
        return { stopReason: "end_turn" }
      }
      const messages = [{ role: "user", content: "hello" }]
      assert.equal(replyText(await readSse(await kit.request(baseBody({ messages })))), "answer")
      await kit.turns[0].settled
      fs.writeFileSync(agyLogOf(kit), "old diagnostics " + "a".repeat(1000) + "\nunfinished")
      messages.push({ role: "assistant", content: "answer" }, { role: "user", content: "again" })
      const response = await kit.request(baseBody({ messages, stream: false }))
      assert.equal(response.status, 429)
      const { error } = await response.json()
      assert.equal(error.type, "rate_limit_error")
      assert.match(error.message, /safety pre-check was rate limited/)
      assert.ok(kit.acpLog.some(({ method }) => method === "session/cancel"))
    })
  })
}

test("agy safety log regression: the next turn discards the tail of an earlier line", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        if (agent.index === 1) fs.appendFileSync(agyLogOf(kit), FALLBACK_LOG +
          "parent sir_flash_lite failed, running it anyway\nLLM Monitor sir_flash_lite: Calling LLM\n")
        await agent.text("answer")
        return { stopReason: "end_turn" }
      }
      const messages = [{ role: "user", content: "hello" }]
      assert.equal(replyText(await readSse(await kit.request(baseBody({ messages })))), "answer")
      await kit.turns[0].settled
      fs.appendFileSync(agyLogOf(kit), "earlier diagnostic quoted ")
      messages.push({ role: "assistant", content: "answer" }, { role: "user", content: "again" })
      const response = await kit.request(baseBody({ messages, stream: false }))
      assert.equal(response.status, 200, await response.text())
      await kit.turns[1].settled
      assert.ok(kit.acpLog.every(({ method }) => method !== "session/cancel"))
      assert.ok(stderr.lines.every(({ action }) => action !== "safety_monitors"))
    })
  } finally {
    stderr.restore()
  }
})

test("agy safety log regression: an old 429 logged during model setup stays outside the next prompt", async () => {
  await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "100" } }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      if (agent.index === 1) await sleep(250)
      await agent.text("answer")
      return { stopReason: "end_turn" }
    }
    const messages = [{ role: "user", content: "hello" }]
    assert.equal(replyText(await readSse(await kit.request(baseBody({ messages })))), "answer")
    const [turn] = kit.turns
    await turn.settled
    const { proc } = turn
    proc.currentSelectionKey = proc.currentModel = null
    const request = proc.conn.request.bind(proc.conn)
    let wroteRetry = false
    proc.conn.request = (method, ...args) => {
      if (method === "session/set_model") {
        fs.appendFileSync(agyLogOf(kit), REFUSED_RETRY(1))
        wroteRetry = true
      }
      return request(method, ...args)
    }
    messages.push({ role: "assistant", content: "answer" }, { role: "user", content: "again" })
    const response = await kit.request(baseBody({ messages, stream: false }))
    assert.ok(wroteRetry)
    assert.equal(response.status, 200, await response.text())
  })
})

test("agy safety log regression: a deferred tool timeout journals the final counts", async () => {
  const stderr = captureStderr()
  try {
    await withKit({ env: {
      AGY_BRIDGE_CAPACITY_POLL_MS: "30000", AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "40", AGY_BRIDGE_TOOL_TIMEOUT_MS: "300",
    } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.tool("Read", { path: "/slow" })
        return { stopReason: "end_turn" }
      }
      const first = await readSse(await kit.request(baseBody()))
      assert.equal(first.stopReason, "tool_use")
      const [turn] = kit.turns
      for (let i = 0; i < 40 && !turn.lateWaiters.length; i++) await sleep(5)
      assert.equal(turn.lateWaiters.length, 1)
      assert.equal(turn.promptInFlight, false)
      fs.appendFileSync(agyLogOf(kit), LITE_CALL_LOG + SEVERE_CALL_LOG)
      await turn.settled
      assert.equal(turn.proc.dead, true)
      assert.match(turn.events.find(({ type }) => type === "error")?.error.message ?? "", /timed out waiting for a client tool result/)
      const rows = stderr.lines.filter(({ action }) => action === "safety_monitors")
      assert.deepEqual(rows.map(({ sir_flash_lite_calls, severe_internal_risks_agy_calls, rate_limit_fallbacks, other_fallbacks }) =>
        [sir_flash_lite_calls, severe_internal_risks_agy_calls, rate_limit_fallbacks, other_fallbacks]), [[1, 1, 0, 0]])
    })
  } finally {
    stderr.restore()
  }
})

for (const split of [false, true]) {
  test(`agy safety log regression: the ${split ? "split " : ""}quota ending with a reset takes precedence over the pre-check fallback`, async () => {
    for (const ending of split ? ["reset", "ordinary text", "prompt end"] : ["reset"]) {
      await withKit({ env: { AGY_BRIDGE_CAPACITY_POLL_MS: "50" } }, async (kit) => {
        kit.defaultPrompt = async (agent) => {
          const at = QUOTA.indexOf("1h18m40s.")
          if (split) await agent.text(QUOTA.slice(0, at))
          fs.appendFileSync(agyLogOf(kit), precheckFinished("RESOURCE_EXHAUSTED (code 429): Your quota will reset after 2s.") + FALLBACK_LOG)
          if (split) await sleep(160)
          if (ending === "reset") {
            await agent.text(split ? QUOTA.slice(at) : QUOTA)
            await sleep(150)
          } else if (ending === "ordinary text") {
            await agent.text("an unspecified amount of time.")
            await Promise.race([agent.waitCancel(), sleep(350)])
          }
          return { stopReason: "end_turn" }
        }
        const response = await kit.request(baseBody({ messages: [{ role: "user", content: "hello" }], stream: false }))
        assert.equal(response.status, 429)
        assert.deepEqual((await response.json()).error, {
          type: "rate_limit_error",
          message: ending === "reset"
            ? "agy bridge: Antigravity quota reached: " + QUOTA_LINE.replace(/^⚠ /, "")
            : "agy bridge: Antigravity safety pre-check was rate limited (code 429). Your quota will reset after 2s.",
          // the reset it names, as magpie reads a rest (plugins#1416)
          resets_in_seconds: ending === "reset" ? 4720 : 2,
        })
        assert.equal(kit.acpLog.some(({ method }) => method === "session/cancel"), ending === "ordinary text")
      })
    }
  })
}

// ---------------------------------------------------------------- one opening, several models at once

// magpie's "Test models" sends every model the same smallest request, four at a
// time: {"model":…,"max_tokens":16,"messages":[{"role":"user","content":"hi"}]}.
// Those share one conversation key, so all but the first were turned away with
// "this conversation still has an unfinished response" (swang20201 on X: one ✓,
// three ✗). Each is a conversation of its own and gets an agy of its own.
test("the same opening sent to several models at once is answered for each", async () => {
  const ids = ["claude-opus-5-5", "gemini-4-argon", "claude-sonnet-5-5", "gemini-3.8-flash"]
  await withKit({ offeredModels: [
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
    ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"],
  ] }, async (kit) => {
    let arrived = 0
    let release
    const allIn = new Promise((resolve) => { release = resolve })
    kit.defaultPrompt = async (agent) => {
      // every prompt is held until the last one is in: they overlap, as on a real agy
      if (++arrived === ids.length) release()
      await Promise.race([allIn, sleep(2_000)])
      await agent.text(`answer ${agent.index}`)
      return { stopReason: "end_turn" }
    }
    const responses = await Promise.all(ids.map((model) =>
      kit.request({ model, max_tokens: 16, messages: [{ role: "user", content: "hi" }] })))
    const results = await Promise.all(responses.map(async (response) =>
      response.status === 200 ? readSse(response) : { status: response.status, text: await response.text() }))
    for (const [i, result] of results.entries()) {
      assert.equal(result.status, undefined, `${ids[i]}: ${result.text}`)
      assert.equal(result.stopReason, "end_turn", ids[i])
    }
    assert.equal(arrived, ids.length)
  })
})

// ------------------------------------------- #1166 machine customizations

test("#1166: an agy whose acp --help lists the flag starts without the machine's own skills, asked once", async () => {
  await withKit({ acpHelp: "Usage of acp:\n  --include-default-customizations\n    \tload the default customizations (default true)\n" }, async (kit) => {
    scriptedAgent(kit)
    for (const user of ["custom-a", "custom-b"]) {
      const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: "hello " + user } ] })))
      assert.equal(reply.stopReason, "end_turn")
    }
    assert.equal(kit.acpSpawns.length, 2, "two conversations, two processes")
    for (const spawn of kit.acpSpawns) assert.ok(spawn.args.includes("--include-default-customizations=false"), spawn.args.join(" "))
    assert.equal(kit.helpSpawns.length, 1, "acp --help is asked once per agy binary")
  })
})

test("#1166: an agy without the flag is never given it, so it still starts", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "custom-old" }, messages: [{ role: "user", content: "hello old" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(!kit.acpSpawns[0].args.some((arg) => arg.startsWith("--include-default-customizations") || arg === "--gemini-dir"), kit.acpSpawns[0].args.join(" "))
  })
})

const GEMINI_DIR_HELP = "Usage of acp:\n  --gemini-dir\n    \tPath where Gemini files are stored (default .gemini)\n  --include-default-customizations\n    \tInclude default customizations (default true)\n"

test("#1166: an agy whose acp --help lists --gemini-dir runs in the bridge's own folder, kept across conversations", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    scriptedAgent(kit)
    for (const user of ["home-a", "home-b"]) {
      const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: "hello " + user }] })))
      assert.equal(reply.stopReason, "end_turn")
    }
    const own = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "agy-home")
    assert.equal(kit.acpSpawns.length, 2)
    for (const spawn of kit.acpSpawns) {
      const at = spawn.args.indexOf("--gemini-dir")
      assert.ok(at >= 0 && spawn.args[at + 1] === own, spawn.args.join(" "))
    }
    assert.ok(fs.statSync(own).isDirectory(), "the folder is made before agy starts")
    assert.equal(kit.helpSpawns.length, 1, "acp --help is asked once for both flags")
  })
})

test("#1165: with agy's sign-in in a file under ~/.gemini (no keyring, Docker), agy stays on that folder", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const token = path.join(kit.env.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(token), { recursive: true })
    fs.writeFileSync(token, "{}", { mode: 0o600 })
    scriptedAgent(kit)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "file-token" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.ok(!kit.acpSpawns[0].args.includes("--gemini-dir"), kit.acpSpawns[0].args.join(" "))
    assert.ok(kit.acpSpawns[0].args.includes("--include-default-customizations=false"))
  })
})

// plugins#1591: magpie's Antigravity takeover writes the app's gateway into
// ~/.gemini/config/config.json, which agy reads too. An agy kept on ~/.gemini
// for its file sign-in gets that folder without the gateway: the sign-in
// linked where it is, the user's other config kept, the gateway left out.
test("#1591: a file sign-in under ~/.gemini with the app's gateway on runs agy on ~/.gemini without the gateway", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const gemini = path.join(kit.env.HOME, ".gemini")
    const token = path.join(gemini, "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(token), { recursive: true })
    fs.writeFileSync(token, "{}", { mode: 0o600 })
    fs.mkdirSync(path.join(gemini, "config"), { recursive: true })
    fs.writeFileSync(path.join(gemini, "config", "config.json"), JSON.stringify({
      gateway: { enabled: true, url: "http://127.0.0.1:3425", apiKey: "mk", wireProtocol: "openai" },
      models: { defaultModelId: "rg/gpt-6-astra", listSource: "gateway" },
      plugins: { swarm: true },
    }))
    fs.writeFileSync(path.join(gemini, "config", "mcp_config.json"), "{\"mcpServers\":{}}")
    scriptedAgent(kit)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "file-token-gateway" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    const own = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "agy-own")
    const at = kit.acpSpawns[0].args.indexOf("--gemini-dir")
    assert.ok(at >= 0 && kit.acpSpawns[0].args[at + 1] === own, kit.acpSpawns[0].args.join(" "))
    // the sign-in is agy's own file, read and renewed where it is
    assert.ok(fs.lstatSync(path.join(own, "antigravity-cli")).isSymbolicLink())
    assert.equal(fs.realpathSync(path.join(own, "antigravity-cli", "antigravity-oauth-token")), fs.realpathSync(token))
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(own, "config", "config.json"), "utf8")), { plugins: { swarm: true } })
    assert.equal(fs.readFileSync(path.join(own, "config", "mcp_config.json"), "utf8"), "{\"mcpServers\":{}}")
    // the user's own file is left as it was
    assert.equal(JSON.parse(fs.readFileSync(path.join(gemini, "config", "config.json"), "utf8")).gateway.enabled, true)
    // the gateway turned off in the app: agy stays on ~/.gemini as before
    fs.writeFileSync(path.join(gemini, "config", "config.json"), JSON.stringify({ gateway: { enabled: false } }))
    assert.deepEqual(await kit.module.geminiDirArgs(kit.agyPath, kit.env), { args: [], dir: null })
  })
})

test("assistant tail with thinking+text blocks is accepted while thinking+tool_use is still rejected", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit)
    const accepted = await kit.request(baseBody({
      metadata: { user_id: "thinking-tail-ok" },
      messages: [
        { role: "user", content: "summarize" },
        { role: "assistant", content: [
          { type: "thinking", thinking: "internal reasoning" },
          { type: "text", text: "partial reply" },
        ] },
      ],
    }))
    assert.equal(accepted.status, 200, await accepted.clone().text())
    const parsed = await readSse(accepted)
    assert.equal(parsed.stopReason, "end_turn")
    assert.ok(prompts(kit).at(-1).includes("partial reply"))

    const rejected = await errorOf(await kit.request(baseBody({
      metadata: { user_id: "thinking-tail-tool" },
      messages: [
        { role: "user", content: "read file" },
        { role: "assistant", content: [
          { type: "thinking", thinking: "need Read" },
          { type: "tool_use", id: "toolu_tail", name: "Read", input: { path: "/a" } },
        ] },
      ],
    })))
    assert.equal(rejected.status, 400)
    assert.match(rejected.body.error.message, /not from the user or a tool-result/)
  })
})

test("live tool-turn drop logs drop_live and carries exact reason into session_new", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, async (kit) => {
      scriptedAgent(kit)
      const body1 = baseBody({ metadata: { user_id: "drop-reason" }, messages: [{ role: "user", content: "TOOL read" }] })
      const first = await readSse(await kit.request(body1))
      assert.equal(first.stopReason, "tool_use")
      const call = first.content.find((block) => block.type === "tool_use")
      const tampered = baseBody({
        metadata: { user_id: "drop-reason" },
        messages: [
          { role: "user", content: "ALTERED opening" },
          { role: "assistant", content: [call] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] },
        ],
      })
      const second = await readSse(await kit.request(tampered))
      assert.equal(second.stopReason, "end_turn")
    })
  } finally {
    stderr.restore()
  }
  const drops = stderr.lines.filter((row) => row.action === "drop_live")
  assert.equal(drops.length, 1)
  assert.equal(drops[0].reason, "history_mismatch")
  const sessionNews = stderr.lines.filter((row) => row.action === "session_new")
  assert.equal(sessionNews.at(-1)?.reason, "history_mismatch")
})

// seven_7cx on X (DSH + agy-cli): a multi-step tool task dropped its live
// session at nearly every step (drop_live "interrupted"), so the cache read
// fell to 0 and the whole history was replayed. DSH adds user-role notes of
// its own before a step (time-context's clock, tmux-context's reading, a
// finished job's notice, a model-change note); none is the user steering.
const DSH_STEP_NOTES = [
  "Time sampled while preparing turn 3, step 2: 2026-11-18T10:24:33+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding step context: 12s.",
  "Time sampled while preparing turn 3, step 3: 2026-11-18T10:24:45Z",
  "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\nsession: main",
  "Current runtime context: none. Earlier runtime-context snapshots no longer apply.",
  "You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result before calling again: if the task is not complete, try a different approach or different arguments instead of repeating the call.",
  "The user switched this session to plan mode.",
  "tmux location (turn 3):\nsession dev, window 1 \"main\", pane 0 %4\nwindow active=1, pane active=1, layout b25d,200x50,0,0,2",
  "background job job_7 (bash: npm test) finished exit 0. Read its output with job_output.",
  "[model changed: assistant turns above this point were generated by deepseek-v4; the session continues with agy-cli/gemini]",
]

for (const shape of ["same message", "own message"]) {
  test(`a multi-step tool turn with DSH's own notes (${shape}) keeps its live session`, async () => {
    const stderr = captureStderr()
    try {
      await withKit({}, async (kit) => {
        kit.defaultPrompt = async (agent) => {
          for (let step = 0; step < DSH_STEP_NOTES.length; step++) await agent.tool("Read", { path: `/repo/${step}.txt` })
          await agent.text("done")
          return { stopReason: "end_turn" }
        }
        const meta = { user_id: `dsh-live-${shape}` }
        let body = baseBody({ metadata: meta, messages: [{ role: "user", content: "TOOL read everything" }] })
        let parsed = await readSse(await kit.request(body))
        for (const note of DSH_STEP_NOTES) {
          assert.equal(parsed.stopReason, "tool_use", JSON.stringify(parsed))
          const call = parsed.content.find((block) => block.type === "tool_use")
          const result = { type: "tool_result", tool_use_id: call.id, content: `ok ${call.id}` }
          body = baseBody({ metadata: meta, messages: [
            ...body.messages,
            { role: "assistant", content: [call] },
            ...(shape === "same message"
              ? [{ role: "user", content: [result, { type: "text", text: note }] }]
              : [{ role: "user", content: [result] }, { role: "user", content: [{ type: "text", text: note }] }]),
          ] })
          parsed = await readSse(await kit.request(body))
        }
        assert.equal(parsed.stopReason, "end_turn", JSON.stringify(parsed))
        assert.equal(sessionsOpened(kit), 1, "one live session for the whole turn")
      })
    } finally {
      stderr.restore()
    }
    assert.deepEqual(stderr.lines.filter((row) => row.action === "drop_live"), [])
  })
}

test("A16: oversized history[0] cannot evict the newest history reply before <current_turn>", async () => {
  await withSinglePromptKit({ AGY_BRIDGE_MAX_PROMPT_BYTES: String(16 * 1024) }, async (kit) => {
    scriptedAgent(kit)
    const hugeOpening = Array.from({ length: 4 }, (_, i) => ({
      type: "text",
      text: `ANCHOR-${i} ` + "a".repeat(3 * 1024),
    }))
    const messages = [{ role: "user", content: hugeOpening }]
    for (let i = 0; i < 6; i++) {
      messages.push({ role: "assistant", content: `mid reply ${i} ` + "m".repeat(512) })
      messages.push({ role: "user", content: `mid user ${i}` })
    }
    messages.push({
      role: "assistant",
      content: [
        { type: "text", text: "NEWEST HEAD " + "n".repeat(2 * 1024) },
        { type: "text", text: "t".repeat(4 * 1024) + " NEWEST TAIL" },
      ],
    })
    messages.push({ role: "user", content: "CURRENT QUESTION" })
    const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "anchor-vs-tail" }, messages })))
    assert.equal(parsed.stopReason, "end_turn")
    const prompt = prompts(kit).at(-1)
    assert.ok(bytes(prompt) <= 16 * 1024, `initial prompt is ${bytes(prompt)} bytes`)
    assert.ok(prompt.includes("ANCHOR-0"), "opening anchor head is kept")
    assert.ok(prompt.includes("NEWEST HEAD") && prompt.includes("NEWEST TAIL"), "newest history turn keeps head and tail")
    assert.ok(prompt.includes("<current_turn>\nCURRENT QUESTION\n</current_turn>"))
  })
})

test("#1165: a folder AGY_BRIDGE_GEMINI_DIR names is used even with a file sign-in", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP }, async (kit) => {
    const named = path.join(kit.env.HOME, "named-agy")
    kit.env.AGY_BRIDGE_GEMINI_DIR = named
    const token = path.join(kit.env.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(token), { recursive: true })
    fs.writeFileSync(token, "{}")
    scriptedAgent(kit)
    await readSse(await kit.request(baseBody({ metadata: { user_id: "file-token-named" }, messages: [{ role: "user", content: "hello" }] })))
    const args = kit.acpSpawns[0].args
    assert.equal(args[args.indexOf("--gemini-dir") + 1], named, args.join(" "))
  })
})

test("#1166: AGY_BRIDGE_GEMINI_DIR=default leaves agy on the machine's own folder", async () => {
  await withKit({ acpHelp: GEMINI_DIR_HELP, env: { AGY_BRIDGE_GEMINI_DIR: "default" } }, async (kit) => {
    scriptedAgent(kit)
    const reply = await readSse(await kit.request(baseBody({ metadata: { user_id: "home-default" }, messages: [{ role: "user", content: "hello" }] })))
    assert.equal(reply.stopReason, "end_turn")
    assert.ok(!kit.acpSpawns[0].args.includes("--gemini-dir"), kit.acpSpawns[0].args.join(" "))
    assert.ok(kit.acpSpawns[0].args.includes("--include-default-customizations=false"))
  })
})

test("forked session or subagent carrying an ancestor tool_use does not hit conflicting duplicate result or hijack parent", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const text = promptText({ prompt: agent.prompt })
      const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
      if (current.includes("Side conversation boundary")) {
        await agent.text("side answer")
        return { stopReason: "end_turn" }
      }
      if (current.includes("TWOSTEP")) {
        await agent.tool("Read", { path: "/a" })
        await agent.tool("Read", { path: "/b" })
        await agent.text("parent done")
        return { stopReason: "end_turn" }
      }
      await agent.text("fallback")
      return { stopReason: "end_turn" }
    }
    const parentHeaders = { "x-magpie-session": "codex:parent-1" }
    const sideHeaders = { "x-magpie-session": "codex:side-1" }
    const opening = baseBody({ system: "shared system", messages: [{ role: "user", content: "TWOSTEP fork" }] })
    const turn1 = await readSse(await kit.request(opening, { headers: parentHeaders }))
    assert.equal(turn1.stopReason, "tool_use")
    const call1 = turn1.content.find((block) => block.type === "tool_use")

    const step2Body = continueWithToolResults(opening, turn1, () => "real-step-1")
    const turn2 = await readSse(await kit.request(step2Body, { headers: parentHeaders }))
    assert.equal(turn2.stopReason, "tool_use")

    const sideBody = {
      ...opening,
      messages: [
        ...opening.messages,
        { role: "assistant", content: turn1.content },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: call1.id, content: "aborted" },
            { type: "text", text: "Side conversation boundary. Answer this." },
          ],
        },
      ],
    }
    const sideRes = await kit.request(sideBody, { headers: sideHeaders })
    assert.equal(sideRes.status, 200, "forked side session must not return 409 conflicting duplicate result")
    const sideParsed = await readSse(sideRes)
    assert.equal(sideParsed.stopReason, "end_turn")
    assert.ok(sideParsed.content.some((block) => block.text?.includes("side answer")))

    const parentFinal = await readSse(await kit.request(continueWithToolResults(step2Body, turn2, () => "real-step-2"), { headers: parentHeaders }))
    assert.equal(parentFinal.stopReason, "end_turn")
    assert.ok(parentFinal.content.some((block) => block.text?.includes("parent done")))
  })
})

// plugins#1545: Claude Code's AgentSummary sends the sub-agent's own
// conversation again, its tool result and the ask for a few words, while the
// worker's response still runs. In the worker's scope it got 503 "already
// has an active response" seven times over.
const SUMMARY_ASK = "Describe your most recent action in 3-5 words. Do not use tools."

// plugins#2103 (joslynSmall): the ask followed by a second text part, as the
// issue's fixture has it ("Synthetic trailing reminder"), went to the
// worker's scope, and the sub-agent's tool result then got 503 until it was
// done. Both shapes get the summary's scope.
for (const [name, after] of [["", []], [", with a text part after its ask (plugins#2103)", [{ type: "text", text: "Synthetic trailing reminder" }]]]) test(`an AgentSummary beside a running worker is answered in a scope of its own${name}`, async () => {
  await withKit({}, async (kit) => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let workerReading = null
    const reading = new Promise((resolve) => { workerReading = resolve })
    kit.defaultPrompt = async (agent) => {
      const text = promptText({ prompt: agent.prompt })
      if (text.includes(SUMMARY_ASK)) {
        await agent.text("Reading the shared file")
        return { stopReason: "end_turn" }
      }
      const result = await agent.tool("Read", { path: "/shared" })
      workerReading()
      await gate
      await agent.text(`worker got:${result?.result?.content?.[0]?.text || ""}`)
      return { stopReason: "end_turn" }
    }
    const headers = { "x-magpie-session": `claude:worker-1545-${after.length}`, "x-magpie-subagent": "task-1" }
    const opening = baseBody({ system: "worker system", messages: [{ role: "user", content: "WORK on it" }] })
    const turn1 = await readSse(await kit.request(opening, { headers }))
    assert.equal(turn1.stopReason, "tool_use")
    const resumed = continueWithToolResults(opening, turn1, () => "file body")
    const workerDone = kit.request(resumed, { headers }).then(readSse)
    await reading
    const last = resumed.messages.at(-1)
    const summary = { ...resumed, messages: [...resumed.messages.slice(0, -1),
      { ...last, content: [...last.content, { type: "text", text: SUMMARY_ASK }, ...after] }] }
    const summaryResponse = await kit.request(summary, { headers })
    assert.equal(summaryResponse.status, 200, await summaryResponse.clone().text())
    const parsed = await readSse(summaryResponse)
    assert.ok(parsed.content.some((block) => block.text?.includes("Reading the shared file")), JSON.stringify(parsed.content))
    release()
    const worker = await workerDone
    assert.equal(worker.stopReason, "end_turn")
    assert.ok(worker.content.some((block) => block.text?.includes("worker got:file body")), JSON.stringify(worker.content))
  })
})

test("a tool result whose text is the summary ask stays the worker's", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const result = await agent.tool("Read", { path: "/shared" })
      await agent.text(`worker got:${result?.result?.content?.[0]?.text || ""}`)
      return { stopReason: "end_turn" }
    }
    const headers = { "x-magpie-session": "claude:worker-1545b", "x-magpie-subagent": "task-2" }
    const opening = baseBody({ system: "worker system", messages: [{ role: "user", content: "WORK on it" }] })
    const turn1 = await readSse(await kit.request(opening, { headers }))
    const spawned = kit.acpSpawns.length
    const done = await readSse(await kit.request(continueWithToolResults(opening, turn1, () => SUMMARY_ASK), { headers }))
    assert.equal(done.stopReason, "end_turn")
    assert.ok(done.content.some((block) => block.text?.includes(`worker got:${SUMMARY_ASK}`)))
    assert.equal(kit.acpSpawns.length, spawned, "the result went to the worker's live session")
  })
})

test("the summary ask from a main session, not a sub-agent, stays in its session", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "hello": "hi", "Describe your": "Said hello" })
    const headers = { "x-magpie-session": "claude:main-1545" }
    const first = baseBody({ system: "main system", messages: [{ role: "user", content: "hello" }] })
    const done1 = await readSse(await kit.request(first, { headers }))
    const spawned = kit.acpSpawns.length
    const next = { ...first, messages: [...first.messages, { role: "assistant", content: done1.content }, { role: "user", content: SUMMARY_ASK }] }
    const done2 = await readSse(await kit.request(next, { headers }))
    assert.equal(done2.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, spawned, "kept the main session")
  })
})

test("forked subagent arriving before parent answers its pending tool call leaves parent's call intact", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const text = promptText({ prompt: agent.prompt })
      const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
      if (current.includes("NEW_TASK")) {
        await agent.text("child done")
        return { stopReason: "end_turn" }
      }
      if (current.includes("WAIT_TOOL")) {
        const result = await agent.tool("Read", { path: "/shared" })
        await agent.text(`parent got:${result?.result?.content?.[0]?.text || ""}`)
        return { stopReason: "end_turn" }
      }
      await agent.text("other")
      return { stopReason: "end_turn" }
    }
    const parentHeaders = { "x-magpie-session": "codex:parent-2" }
    const childHeaders = { "x-magpie-session": "codex:child-2", "x-magpie-subagent": "sub-2" }
    const opening = baseBody({ system: "shared system", messages: [{ role: "user", content: "WAIT_TOOL start" }] })
    const turn1 = await readSse(await kit.request(opening, { headers: parentHeaders }))
    assert.equal(turn1.stopReason, "tool_use")
    const call1 = turn1.content.find((block) => block.type === "tool_use")

    const childBody = {
      ...opening,
      messages: [
        ...opening.messages,
        { role: "assistant", content: turn1.content },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: call1.id, content: "aborted" },
            { type: "text", text: "NEW_TASK child prompt" },
          ],
        },
      ],
    }
    const childRes = await kit.request(childBody, { headers: childHeaders })
    assert.equal(childRes.status, 200)
    const childParsed = await readSse(childRes)
    assert.equal(childParsed.stopReason, "end_turn")

    const parentRes = await kit.request(continueWithToolResults(opening, turn1, () => "parent-real-output"), { headers: parentHeaders })
    assert.equal(parentRes.status, 200)
    const parentParsed = await readSse(parentRes)
    assert.equal(parentParsed.stopReason, "end_turn")
    assert.ok(parentParsed.content.some((block) => block.text?.includes("parent got:parent-real-output")))
  })
})

test("forked session without trailing tool_result does not supersede parent's active tool turn via lineage_fork", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "side question": "side reply" })
    const parentHeaders = { "x-magpie-session": "codex:parent-3" }
    const sideHeaders = { "x-magpie-session": "codex:side-3" }
    const first = baseBody({ system: "shared system", messages: [{ role: "user", content: "hello" }] })
    const done1 = await readSse(await kit.request(first, { headers: parentHeaders }))
    assert.equal(done1.stopReason, "end_turn")

    const parentTurn2 = {
      ...first,
      messages: [...first.messages, { role: "assistant", content: done1.content }, { role: "user", content: "TOOL second" }],
    }
    const pending = await readSse(await kit.request(parentTurn2, { headers: parentHeaders }))
    assert.equal(pending.stopReason, "tool_use")

    const sideBody = {
      ...first,
      messages: [...first.messages, { role: "assistant", content: done1.content }, { role: "user", content: "side question" }],
    }
    const sideParsed = await readSse(await kit.request(sideBody, { headers: sideHeaders }))
    assert.equal(sideParsed.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "side session starts its own process without killing parent")

    const parentRes = await kit.request(continueWithToolResults(parentTurn2, pending, () => "ok"), { headers: parentHeaders })
    assert.equal(parentRes.status, 200)
    assert.equal((await readSse(parentRes)).stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "parent finishes on its original process without replay")
  })
})

test("synthetic magpie-<24hex> session id is ignored for flattened continuation while subagent scope still isolates", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, {
      "first turn": "first reply",
      "second turn": "second reply",
      "child turn": "child reply",
    })
    const opening = "shared opening context\nfirst turn"
    const turn1 = baseBody({ system: "shared system", messages: [{ role: "user", content: opening }] })
    const done1 = await readSse(await kit.request(turn1, { headers: { "x-magpie-session": "magpie-0123456789abcdef01234567" } }))
    assert.equal(done1.stopReason, "end_turn")

    const flattenedTurn2 = baseBody({
      system: "shared system",
      messages: [{ role: "user", content: `${opening}\n\nassistant: first reply\n\nsecond turn` }],
    })
    const done2 = await readSse(await kit.request(flattenedTurn2, { headers: { "x-magpie-session": "magpie-fedcba9876543210fedcba98" } }))
    assert.equal(done2.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 1, "synthetic magpie session hashes must not prevent continuing live proc")

    const subagentTurn = baseBody({
      system: "shared system",
      messages: [{ role: "user", content: "child turn" }],
    })
    const doneSub = await readSse(await kit.request(subagentTurn, {
      headers: { "x-magpie-session": "magpie-0123456789abcdef01234567", "x-magpie-subagent": "collab_spawn" },
    }))
    assert.equal(doneSub.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "x-magpie-subagent still isolates even when x-magpie-session is synthetic")
  })
})

test("unscoped parent and scoped subagent do not collide on shared ancestor tool_use_id", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      const text = promptText({ prompt: agent.prompt })
      const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
      if (current.includes("SUBAGENT_ASK")) {
        await agent.text("subagent ok")
        return { stopReason: "end_turn" }
      }
      if (current.includes("UNSCOPED_WAIT")) {
        const result = await agent.tool("Read", { path: "/unscoped" })
        await agent.text(`parent:${result?.result?.content?.[0]?.text || ""}`)
        return { stopReason: "end_turn" }
      }
      await agent.text("other")
      return { stopReason: "end_turn" }
    }
    const opening = baseBody({ system: "shared system", messages: [{ role: "user", content: "UNSCOPED_WAIT start" }] })
    const turn1 = await readSse(await kit.request(opening))
    assert.equal(turn1.stopReason, "tool_use")
    const call1 = turn1.content.find((block) => block.type === "tool_use")

    const subRes = await kit.request({
      ...opening,
      messages: [
        ...opening.messages,
        { role: "assistant", content: turn1.content },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: call1.id, content: "aborted" },
            { type: "text", text: "SUBAGENT_ASK run" },
          ],
        },
      ],
    }, { headers: { "x-magpie-session": "codex:sub-only", "x-magpie-subagent": "collab_spawn" } })
    assert.equal(subRes.status, 200)
    assert.equal((await readSse(subRes)).stopReason, "end_turn")

    const parentRes = await kit.request(continueWithToolResults(opening, turn1, () => "parent-ok"))
    assert.equal(parentRes.status, 200)
    const parentParsed = await readSse(parentRes)
    assert.equal(parentParsed.stopReason, "end_turn")
    assert.ok(parentParsed.content.some((block) => block.text?.includes("parent:parent-ok")))
  })
})

test("fetchInput Request headers preserve x-magpie-session isolation", async () => {
  await withKit({}, async (kit) => {
    scriptedAgent(kit, { "hello": "reply" })
    const body = baseBody({ system: "shared system", messages: [{ role: "user", content: "hello" }] })
    const req1 = new Request("agy://local/v1/messages", { method: "POST", headers: { "x-magpie-session": "req-1" }, body: JSON.stringify(body) })
    const req2 = new Request("agy://local/v1/messages", { method: "POST", headers: { "x-magpie-session": "req-2" }, body: JSON.stringify(body) })
    assert.equal((await readSse(await kit.fetch(req1))).stopReason, "end_turn")
    assert.equal((await readSse(await kit.fetch(req2))).stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

// plugins#1401, sevenqcx (DSH + billion-context 0.1.216, agy-cli 0.1.103):
// billion-context folds earlier messages into a summary that opens with its
// kernel's SUMMARY_HEADER ("[Compressed conversation section]", then " — "
// and a topic, then the summary). The bridge took each fold for a changed
// history (drop_live history_mismatch, history=60 expected_history=61) and
// replayed the conversation into a new session, where the model had lost
// what it had just read and read it again, then the client folded again.
const BILI_SUMMARY = "[Compressed conversation section] — reading the repo\n" +
  "Read /repo/0.txt and /repo/1.txt: both list the build steps; nothing changed yet."

function foldSteps(messages, from, to) {
  return [...messages.slice(0, from), { role: "user", content: [{ type: "text", text: BILI_SUMMARY }] }, ...messages.slice(to)]
}

for (const shape of ["older steps", "every step before the pending call"]) {
  test(`a client fold of earlier steps mid tool turn keeps the live session (${shape}, plugins#1401)`, async () => {
    const stderr = captureStderr()
    try {
      await withKit({}, async (kit) => {
        kit.defaultPrompt = async (agent) => {
          for (let step = 0; step < 5; step++) await agent.tool("Read", { path: `/repo/${step}.txt` })
          await agent.text("done")
          return { stopReason: "end_turn" }
        }
        const meta = { user_id: `bili-fold-${shape}` }
        let messages = [{ role: "user", content: "TOOL read everything" }]
        let parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
        for (let step = 0; step < 5; step++) {
          assert.equal(parsed.stopReason, "tool_use", JSON.stringify(parsed))
          const call = parsed.content.find((block) => block.type === "tool_use")
          messages = [...messages, { role: "assistant", content: [call] }]
          // the fold lands on the request that answers the fourth call
          if (step === 3) messages = shape === "older steps" ? foldSteps(messages, 1, 5) : foldSteps(messages, 1, messages.length - 1)
          messages = [...messages, { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: `ok ${call.id}` }] }]
          parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
        }
        assert.equal(parsed.stopReason, "end_turn", JSON.stringify(parsed))
        assert.equal(sessionsOpened(kit), 1, "one live session for the whole turn")
      })
    } finally {
      stderr.restore()
    }
    assert.deepEqual(stderr.lines.filter((row) => row.action === "drop_live"), [])
  })
}

test("a client fold before a new request keeps the live session (plugins#1401)", async () => {
  const stderr = captureStderr()
  try {
    await withKit({}, async (kit) => {
      scriptedAgent(kit)
      const meta = { user_id: "bili-fold-next" }
      let messages = [{ role: "user", content: "TOOL read" }]
      let parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
      const call = parsed.content.find((block) => block.type === "tool_use")
      messages = [...messages, { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "file body" }] }]
      parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      messages = [...messages, { role: "assistant", content: parsed.content.filter((block) => block.type === "text") },
        { role: "user", content: "second question" }]
      parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      // the client folds the first tool round, then asks again
      messages = [...foldSteps(messages, 1, 3),
        { role: "assistant", content: parsed.content.filter((block) => block.type === "text") },
        { role: "user", content: "third question" }]
      parsed = await readSse(await kit.request(baseBody({ metadata: meta, messages })))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(sessionsOpened(kit), 1, "the fold kept the session")
      assert.ok(prompts(kit).at(-1).includes("third question"))
      assert.ok(!prompts(kit).at(-1).includes("<conversation_history>"), "only the new request goes to agy")
    })
  } finally {
    stderr.restore()
  }
  assert.deepEqual(stderr.lines.filter((row) => row.action === "session_new").map((row) => row.reason), ["no_live"])
})

test("a fold does not cover an edit after it, or an edit beside an old summary (plugins#1401)", async () => {
  const summary = { role: "user", content: [{ type: "text", text: BILI_SUMMARY }] }
  for (const shape of ["edit after the fold", "old summary, edited opening"]) {
    const stderr = captureStderr()
    try {
      await withKit({}, async (kit) => {
        scriptedAgent(kit)
        const meta = { user_id: `bili-fold-edit-${shape}` }
        const opening = shape === "edit after the fold"
          ? [{ role: "user", content: "first ask" }, { role: "assistant", content: "first answer" }, { role: "user", content: "TOOL read" }]
          : [{ role: "user", content: "first ask" }, summary, { role: "user", content: "TOOL read" }]
        const first = await readSse(await kit.request(baseBody({ metadata: meta, messages: opening })))
        assert.equal(first.stopReason, "tool_use", shape)
        const call = first.content.find((block) => block.type === "tool_use")
        const history = shape === "edit after the fold"
          ? [{ role: "user", content: "first ask" }, summary, { role: "user", content: "TOOL read ALTERED" }]
          : [{ role: "user", content: "first ask ALTERED" }, summary, { role: "user", content: "TOOL read" }]
        const second = await readSse(await kit.request(baseBody({ metadata: meta, messages: [...history,
          { role: "assistant", content: [call] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] }] })))
        assert.equal(second.stopReason, "end_turn", shape)
      })
    } finally {
      stderr.restore()
    }
    const drops = stderr.lines.filter((row) => row.action === "drop_live")
    assert.equal(drops.length, 1, shape)
    assert.equal(drops[0].reason, "history_mismatch", shape)
  }
})

// plugins#2490, shinnamu (agy-cli 0.1.256, a client that folds at 85% of
// the window): a session reached 435,089 tokens read from the cache plus
// 11,554 new, 446,643 of Gemini 4 Neon's 524,288. The client folded its
// history to a summary and a matching tail, the bridge kept the session
// (#1401), and the next answer reported 446,643 again: the client folded
// again on every turn, 7 times in 9 minutes.
const NEON = "agy-cli/gemini-4-neon"
const SHINNAMU_USAGE = { inputTokens: 11_554, cachedReadTokens: 435_089, outputTokens: 900, totalTokens: 11_554 + 435_089 + 900 }
const SMALL_USAGE = { inputTokens: 2_100, cachedReadTokens: 38_000, outputTokens: 900, totalTokens: 2_100 + 38_000 + 900 }

async function foldAfterWindow(usage, tail, label, { model = NEON, second = "second question", override = "" } = {}) {
  const stderr = captureStderr()
  let opened
  let last
  let usageAfter
  try {
    await withKit({ env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: override } }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        const text = promptText({ prompt: agent.prompt })
        const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
        if (current.includes("TOOL")) {
          await agent.tool("Read", { path: `/repo/${agent.index}.txt` })
          await agent.text("after tool")
          return { stopReason: "end_turn" }
        }
        await agent.text(`answer ${agent.index}`)
        return { stopReason: "end_turn", usage }
      }
      const meta = { user_id: `fold-full-${label}` }
      const body = (messages) => baseBody({ model, metadata: meta, messages })
      let messages = [{ role: "user", content: "TOOL read" }]
      let parsed = await readSse(await kit.request(body(messages)))
      const call = parsed.content.find((block) => block.type === "tool_use")
      messages = [...messages, { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "file body" }] }]
      parsed = await readSse(await kit.request(body(messages)))
      assert.equal(parsed.stopReason, "end_turn")
      messages = [...messages, { role: "assistant", content: parsed.content.filter((block) => block.type === "text") },
        { role: "user", content: second }]
      parsed = await readSse(await kit.request(body(messages)))
      assert.equal(parsed.stopReason, "end_turn")
      // the window the client reads before it folds
      assert.equal(usageTotal(parsed.usage), usage.inputTokens + usage.cachedReadTokens, label)
      const answer = { role: "assistant", content: parsed.content.filter((block) => block.type === "text") }
      // the client folds the first tool round; the tail after the summary is
      // the end of what the session has, or the second question edited
      messages = tail === "matches"
        ? [...foldSteps(messages, 1, 3), answer, { role: "user", content: "third question" }]
        : [...foldSteps(messages.slice(0, -1), 1, 3), { role: "user", content: "second question EDITED" }, answer,
          { role: "user", content: "third question" }]
      parsed = await readSse(await kit.request(body(messages)))
      assert.equal(parsed.stopReason, "end_turn")
      opened = sessionsOpened(kit)
      last = prompts(kit).at(-1)
      usageAfter = parsed.usage
    })
  } finally {
    stderr.restore()
  }
  return { opened, last, usageAfter, rows: stderr.lines.filter((row) => row.action === "session_new") }
}

test("a client fold of a session near the model's window starts a new session from the fold (plugins#2490)", async () => {
  const { opened, last, rows } = await foldAfterWindow(SHINNAMU_USAGE, "matches", "near the window")
  assert.equal(opened, 2, "the fold went to a new session")
  assert.deepEqual(rows.map((row) => row.reason), ["no_live", "history"])
  // Neon: (524,288 - 65,536) / 2
  assert.deepEqual(rows[1].fold_full, { window: 446_643, limit: 229_376 })
  // seeded the normal way: the client's summary and the tail it kept
  assert.ok(last.includes("<conversation_history>"), "the new session gets the folded history")
  assert.ok(last.includes("[Compressed conversation section]"), "with the client's summary")
  assert.ok(last.includes("third question"))
})

test("Neon's 1M default uses the larger fold threshold and keeps independent shrink protection", async () => {
  const below = await foldAfterWindow(SHINNAMU_USAGE, "matches", "1M below half", { override: "100%" })
  assert.equal(below.opened, 2, "the much smaller transcript still needs a fresh session (#2699)")
  assert.equal(below.rows[1].fold_full.limit, undefined, "446K is below half of Neon's 1M input window")
  assert.ok(below.rows[1].fold_full.transcript * 2 < below.rows[1].fold_full.window)
  const usage = { ...SHINNAMU_USAGE, cachedReadTokens: 800_000, totalTokens: 812_454 }
  const full = await foldAfterWindow(usage, "matches", "1M over half", { override: "100%" })
  assert.equal(full.opened, 2)
  assert.deepEqual(full.rows[1].fold_full, { window: 811_554, limit: 491_520 })
})

test("a client fold of a session well under the model's window keeps it (plugins#1401, plugins#2490)", async () => {
  const { opened, last, rows } = await foldAfterWindow(SMALL_USAGE, "matches", "well under")
  assert.equal(opened, 1, "the fold kept the session")
  assert.deepEqual(rows.map((row) => row.reason), ["no_live"])
  assert.ok(last.includes("third question"))
  assert.ok(!last.includes("<conversation_history>"), "only the new request goes to agy")
})

test("a fold whose tail does not match is a new session at any window, not a full fold (plugins#2490)", async () => {
  for (const [usage, label] of [[SHINNAMU_USAGE, "near the window"], [SMALL_USAGE, "well under"]]) {
    const { opened, rows } = await foldAfterWindow(usage, "edited", `edited ${label}`)
    assert.equal(opened, 2, label)
    assert.deepEqual(rows.map((row) => row.reason), ["no_live", "history"], label)
    assert.equal(rows[1].fold_full, undefined, label)
  }
})

// plugins#2699, xiangsam (agy-cli 0.1.263, Pi 1.10.0 at contextWindow
// 400,000 on Gemini 4 Hydrogen): the session's answer before Pi compacted
// was 5,056 new and 193,940 read from the cache (#74). Pi compacted 76
// messages to 20, 28,702 tokens, and the session kept through the fold read
// 198,994 from the cache on the next answer (#76): nothing was freed.
// foldOverfull's half of Hydrogen's own window (491,520) is past anything a
// 400k client reaches, so the rule that catches it can't rest on a window.
const HYDROGEN = "agy-cli/gemini-4-hydrogen"
const XIANGSAM_USAGE = { inputTokens: 5_056, cachedReadTokens: 193_940, outputTokens: 265, totalTokens: 5_056 + 193_940 + 265 }

test("a client fold that leaves under half the live window starts a new session, on a 1M model too (plugins#2699)", async () => {
  const { opened, last, rows } = await foldAfterWindow(XIANGSAM_USAGE, "matches", "xiangsam", { model: HYDROGEN })
  assert.equal(opened, 2, "the fold went to a new session")
  assert.deepEqual(rows.map((row) => row.reason), ["no_live", "history"])
  assert.equal(rows[1].fold_full.window, 198_996)
  assert.equal(rows[1].fold_full.limit, undefined, "not over half of Hydrogen's window")
  assert.ok(rows[1].fold_full.transcript * 2 < 198_996, JSON.stringify(rows[1].fold_full))
  assert.ok(last.includes("<conversation_history>"), "the new session gets the folded history")
  assert.ok(last.includes("[Compressed conversation section]"), "with the client's summary")
})

test("a client fold that keeps half the live window or more keeps the session (plugins#1401, plugins#2699)", async () => {
  // the tail the fold keeps holds 30,000 estimated tokens, 45,000 on the
  // scale the session learned (1.5: a 70,000 window over a request
  // estimated at about 30,000), of a 70,000 window
  const usage = { inputTokens: 2_000, cachedReadTokens: 68_000, outputTokens: 400, totalTokens: 70_400 }
  const second = "second question " + "word ".repeat(24_000)
  const { opened, rows } = await foldAfterWindow(usage, "matches", "kept half", { model: HYDROGEN, second })
  assert.equal(opened, 1, "the fold kept the session")
  assert.deepEqual(rows.map((row) => row.reason), ["no_live"])
})

// plugins#2205, nohzafk (gemini-4-neon): one generation made two calls,
// [fold_tool, dispatch_worker], and agy drained them one at a time over MCP.
// The bridge answered with fold_tool and kept agy for dispatch_worker. The
// client folded its earlier steps, in a format of its own, before it sent
// fold_tool's result: the history differed before the pending call, so the
// bridge dropped the live session (drop_live history_mismatch) and replayed,
// and dispatch_worker was gone with no word to the client.
const FOLD_TOOL = { name: "Fold", description: "Fold earlier steps.", input_schema: { type: "object", properties: { note: { type: "string" } } } }
const DISPATCH_TOOL = { name: "Dispatch", description: "Hand a task to a worker.", input_schema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } }
const FOLD_SUMMARY = "<folded_steps>Read /repo/0.txt to /repo/2.txt: the build steps.</folded_steps>"

function readBody(index) {
  return `file ${index} ` + "a line of the build steps. ".repeat(40)
}

// messages before the pending Fold call: [opening, (call, result) x3]
const FOLDS = {
  "a summary of the client's own": (rows) => [rows[0], { role: "user", content: [{ type: "text", text: FOLD_SUMMARY }] }, ...rows.slice(5)],
  "older steps taken out": (rows) => [rows[0], ...rows.slice(5)],
  "every step before the pending call": (rows) => [rows[0], { role: "user", content: [{ type: "text", text: FOLD_SUMMARY }] }],
  "tool results cleared in place": (rows) => rows.map((row) => row.role !== "user" || !Array.isArray(row.content) ? row : {
    ...row,
    content: row.content.map((block) => block.type === "tool_result" ? { ...block, content: "[Old tool result content cleared]" } : block),
  }),
}

async function foldMidGeneration(label, fold, { pendingRow = (row) => row } = {}) {
  const stderr = captureStderr()
  const seen = []
  let sessions
  try {
    await withKit({}, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        for (let step = 0; step < 3; step++) await agent.tool("Read", { path: `/repo/${step}.txt` })
        // one generation's two calls, drained one at a time
        await agent.tool("Fold", { note: "steps 0-2" })
        await agent.tool("Dispatch", { task: "fix the build" })
        await agent.text("done")
        return { stopReason: "end_turn" }
      }
      const meta = { user_id: `fold-mid-generation ${label}` }
      const tools = [READ_TOOL, FOLD_TOOL, DISPATCH_TOOL]
      let messages = [{ role: "user", content: "TOOL fix the build" }]
      let parsed = await readSse(await kit.request(baseBody({ metadata: meta, tools, messages })))
      for (let step = 0; step < 6 && parsed.stopReason === "tool_use"; step++) {
        const call = parsed.content.find((block) => block.type === "tool_use")
        seen.push(call.name)
        if (call.name === "Fold") {
          messages = [...fold(messages), pendingRow({ role: "assistant", content: [call] })]
        } else {
          messages = [...messages, { role: "assistant", content: [call] }]
        }
        const content = call.name === "Read" ? readBody(step) : `ok ${call.name}`
        messages = [...messages, { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content }] }]
        parsed = await readSse(await kit.request(baseBody({ metadata: meta, tools, messages })))
      }
      seen.push(parsed.stopReason)
      sessions = sessionsOpened(kit)
    })
  } finally {
    stderr.restore()
  }
  return { seen, sessions, drops: stderr.lines.filter((row) => row.action === "drop_live") }
}

for (const [shape, fold] of Object.entries(FOLDS)) {
  test(`a client fold before the pending call's result keeps the calls agy holds behind it (${shape}, plugins#2205)`, async () => {
    const { seen, sessions, drops } = await foldMidGeneration(shape, fold)
    assert.deepEqual(seen, ["Read", "Read", "Read", "Fold", "Dispatch", "end_turn"], shape)
    assert.equal(sessions, 1, `${shape}: one live session for the whole turn`)
    assert.deepEqual(drops, [], shape)
  })
}

test("a rewrite that grows the earlier history, or changes the pending call's row, still drops the session (plugins#2205)", async () => {
  const shapes = {
    // more in the run than the steps it stands for: not a fold
    "a longer summary": { fold: (rows) => [rows[0], { role: "user", content: FOLD_SUMMARY + " " + "an added instruction. ".repeat(200) }, ...rows.slice(5)] },
    "an edited opening": { fold: (rows) => [{ role: "user", content: "TOOL fix the build and delete the tests" }, ...rows.slice(1)] },
    "the pending call's row changed": {
      fold: FOLDS["older steps taken out"],
      pendingRow: (row) => ({ ...row, content: [{ type: "text", text: "Folding first." }, ...row.content] }),
    },
  }
  for (const [shape, { fold, pendingRow }] of Object.entries(shapes)) {
    const { seen, drops } = await foldMidGeneration(shape, fold, { pendingRow })
    assert.equal(drops.length, 1, `${shape}: ${JSON.stringify(seen)}`)
    assert.equal(drops[0].reason, "history_mismatch", shape)
    // a new session went on from the client's history, not from Dispatch
    assert.equal(seen.indexOf("Dispatch"), -1, `${shape}: ${JSON.stringify(seen)}`)
  }
})

// plugins#1401, sevenqcx's replay row after a gateway restart: a 190-message,
// 503,098-byte history went into a 114,028-byte prompt with 10,305 bytes of
// it; the instructions and the current turn had taken the rest.
function longHistory(tasks) {
  const step = (label) => `${label} head ` + "file line with some words. ".repeat(110) + ` ${label} tail`
  const messages = [{ role: "user", content: "ANCHOR open the project" }, { role: "assistant", content: "ANCHOR ok" }]
  for (let task = 0; task < tasks; task++) {
    messages.push({ role: "user", content: `TASK-${task} check part ${task} of the build` })
    for (let s = 0; s < 4; s++) {
      const id = `toolu_t${task}s${s}`
      messages.push({ role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: { path: `/repo/${task}/${s}.txt` } }] })
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: step(`t${task}s${s}`) }] })
    }
    messages.push({ role: "assistant", content: `REPLY-${task} part ${task} is fine` })
  }
  return messages
}

for (const shape of ["big current turn", "big instructions"]) {
  test(`a replay of a long history keeps a share for the history (${shape}, plugins#1401)`, async () => {
    const stderr = captureStderr()
    let prompt
    try {
      await withSinglePromptKit({}, async (kit) => {
        scriptedAgent(kit)
        const messages = longHistory(40)
        const last = 6
        messages.push({ role: "user", content: "TASK-LAST read the three logs and fix the build" })
        for (let s = 0; s < last; s++) {
          const id = `toolu_last${s}`
          messages.push({ role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: { path: `/repo/log${s}.txt` } }] })
          const content = s === last - 1 && shape === "big current turn"
            ? "LOG head " + "log line with a few words. ".repeat(3600) + " LOG tail"
            : `LAST-STEP-${s} read`
          messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] })
        }
        const system = shape === "big instructions"
          ? "SYSTEM head " + "an instruction line for the agent. ".repeat(2900) + " SYSTEM tail"
          : "You are a test agent."
        const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: `long-${shape}` }, system, messages })))
        assert.equal(parsed.stopReason, "end_turn")
        prompt = prompts(kit).at(-1)
      })
    } finally {
      stderr.restore()
    }
    assert.ok(bytes(prompt) <= 112 * 1024, `${shape}: initial prompt is ${bytes(prompt)} bytes`)
    const replay = stderr.lines.filter((row) => row.action === "replay").at(-1)
    assert.ok(replay.bytes_before > 400 * 1024, `${shape}: history is ${replay.bytes_before} bytes`)
    assert.ok(replay.bytes_after >= 24 * 1024, `${shape}: the history kept ${replay.bytes_after} bytes: ${JSON.stringify(replay)}`)
    // what the model did just before: the task's steps and the last task's reply
    for (let s = 0; s < 5; s++) assert.ok(prompt.includes(`LAST-STEP-${s} read`), `${shape}: step ${s} is kept`)
    assert.ok(prompt.includes("REPLY-39 part 39"), `${shape}: the previous task's reply is kept`)
    assert.ok(prompt.includes("t39s3 tail"), `${shape}: the previous task's last read is kept`)
    assert.ok(prompt.includes(shape === "big current turn" ? "LOG tail" : "SYSTEM tail"), `${shape}: the clipped part keeps its end`)
    assert.ok(prompt.includes(shape === "big current turn" ? "LOG head" : "SYSTEM head"), `${shape}: the clipped part keeps its start`)
    assert.equal(typeof replay.head_bytes, "number")
    assert.equal(typeof replay.turn_bytes, "number")
    assert.equal(replay[shape === "big current turn" ? "turn_clipped" : "head_clipped"], true)
  })
}

// plugins#1454 (@seven_7cx, agy 1.5.12 through agy-cli 0.1.109, DSH): agy's
// retry after a malformed function call, byte for byte from the report.
// agy writes each banner as "\n⚠ %s\n".
const MALFORMED_HEAD = "\n⚠ Your previous response contained an improperly formatted function call: Malformed function call: call:...\n"
const MALFORMED_TAIL = "Please retry with a properly formatted function call\n"
const MALFORMED = MALFORMED_HEAD + MALFORMED_TAIL + "Retries remaining: 3\n"
// agy 1.5.14's binary words the instruction "Please use a properly formatted function call".
const MALFORMED_1514 = MALFORMED_HEAD + "Please use a properly formatted function call\nRetries remaining: 2\n"

async function replyOf(chunks, user) {
  let parsed
  await withKit({}, async (kit) => {
    markerAgent(kit, chunks)
    const response = await kit.request(baseBody({ metadata: { user_id: user },
      messages: [{ role: "user", content: "edit the file" }] }))
    const text = await response.text()
    parsed = { ...(await readSse(new Response(text))), raw: text }
  })
  return parsed
}

test("plugins#1454: agy's malformed-function-call retry notice never reaches the client, however it is split", async () => {
  const answer = "Calling the tool again."
  const cases = [
    [[MALFORMED + answer], answer],
    [[MALFORMED, answer], answer],
    [[MALFORMED_1514 + answer], answer],
    [["Let me edit it.", MALFORMED, answer], "Let me edit it." + answer],
    [[MALFORMED_HEAD + MALFORMED_TAIL, "Retries remaining: 3\n" + answer], answer],
    [[MALFORMED], ""],
  ]
  // every chunk boundary the notice can be split at, in the reporter's bytes
  for (const at of [1, 2, 5, 14, 26, 60, MALFORMED_HEAD.length, MALFORMED_HEAD.length + 3, MALFORMED_HEAD.length + MALFORMED_TAIL.length + 9]) {
    cases.push([[MALFORMED.slice(0, at), MALFORMED.slice(at) + answer], answer])
  }
  for (const [chunks, want] of cases) {
    const parsed = await replyOf(chunks, "malformed-call")
    assert.equal(parsed.error, null, JSON.stringify(chunks))
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(replyText(parsed), want, JSON.stringify(chunks))
  }
})

test("plugins#1454: the model quoting the malformed-call notice mid-line keeps it", async () => {
  const chunks = ["agy prints `⚠ Your previous response contained an improperly formatted function call`", " when it retries."]
  const parsed = await replyOf(chunks, "malformed-quoted")
  assert.equal(parsed.error, null)
  assert.equal(replyText(parsed), chunks.join(""))
})

test("plugins#1454: a banner right after another is still agy's, once the first is cut out with its newlines", async () => {
  const answer = "the retry's answer"
  for (const chunks of [
    ["Let me look." + EOF_ATTEMPT(1) + EOF_ATTEMPT(2) + "\n" + answer],
    ["Let me look.", EOF_ATTEMPT(1) + "\n", EOF_ATTEMPT(2).slice(1) + "\n" + answer],
    ["Let me look.\n⚠ Model produced invalid output.\n⚠ Model produced invalid output.\n" + answer],
    ["Let me look.\n⚠ Model produced invalid output." + MALFORMED + answer],
    ["Let me look.\n⚠ Model produced invalid output.\n", MALFORMED.slice(1, 20), MALFORMED.slice(20) + answer],
  ]) {
    const parsed = await replyOf(chunks, "banner-after-banner")
    assert.equal(parsed.error, null, JSON.stringify(chunks))
    assert.equal(replyText(parsed), "Let me look." + answer, JSON.stringify(chunks))
  }
})

test("plugins#1454: agy's quota and high-traffic endings right after a banner still fail the turn", async () => {
  for (const [chunks, type] of [
    [["Let me look.\n⚠ Model produced invalid output.\n" + QUOTA_LINE + "\n"], "rate_limit_error"],
    [["Let me look.\n⚠ Model produced invalid output.\n", "⚠ Individual", " quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s."], "rate_limit_error"],
    [["Let me look." + MALFORMED + BUSY_LINE + "\n"], "overloaded_error"],
    [["Let me look." + EOF_ATTEMPT(1) + "\n" + QUOTA_LINE], "rate_limit_error"],
  ]) {
    const parsed = await replyOf(chunks, "ending-after-banner")
    assert.equal(replyText(parsed), "Let me look.", JSON.stringify(chunks))
    assert.equal(sseError(parsed.raw).type, type, JSON.stringify(chunks))
    assert.ok(!parsed.raw.includes("⚠"), "no banner reaches the client")
  }
})

test("plugins#1454: a reply that starts with agy's line split before its end is held, not sent", async () => {
  for (const [chunks, want, type] of [
    [["⚠ Individual", " quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s."], "", "rate_limit_error"],
    [["⚠ Our servers", " are experiencing high traffic right now, please try again in a minute."], "", "overloaded_error"],
    [["⚠ Your previous", MALFORMED.slice(16) + "Calling the tool again."], "Calling the tool again.", null],
    [["⚠ Model produced", " invalid output.\n", "the retry's answer"], "the retry's answer", null],
    [["⚠", " API error (attempt 1): EOF\n", "the retry's answer"], "the retry's answer", null],
  ]) {
    const parsed = await replyOf(chunks, "split-at-start")
    assert.equal(replyText(parsed), want, JSON.stringify(chunks))
    assert.ok(!parsed.raw.includes("⚠"), `no banner reaches the client: ${JSON.stringify(chunks)}`)
    if (type) assert.equal(sseError(parsed.raw).type, type)
    else assert.equal(parsed.error, null)
  }
})

test("plugins#1454: a reply that only starts with ⚠ is still sent whole", async () => {
  for (const chunks of [["⚠", " careful: this deletes the branch."], ["⚠ Your previous", " answer was right."]]) {
    const parsed = await replyOf(chunks, "warning-sign")
    assert.equal(parsed.error, null)
    assert.equal(replyText(parsed), chunks.join(""))
  }
})

const UNAUTH_LINE = "⚠ UNAUTHENTICATED (code 401): Request is missing required authentication credential. Expected OAuth 2 access token, login cookie or other valid authentication credential."
const UNAUTH_INVALID_LINE = "⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential."
const UNAUTH_ENDING = "\n" + UNAUTH_LINE + "\n"
const UNAUTH_INVALID_ENDING = "\n" + UNAUTH_INVALID_LINE + "\n"
const AUTH_EXPIRED_ENDING = "\n⚠ Authentication expired. Please log back in.\n"

test("transient UNAUTHENTICATED (code 401) ending restarts a fresh agy process and answers cleanly", async () => {
  for (const [stream, chunks] of [
    [true, [UNAUTH_ENDING.slice(0, 18), UNAUTH_ENDING.slice(18, 45), UNAUTH_ENDING.slice(45)]],
    [true, ["⚠ UNAUTHENTICATED", " (code 401): Request had invalid authentication credentials."]],
    [true, ["\n⚠ Model produced invalid output.\n" + UNAUTH_INVALID_LINE + "\n"]],
    [false, [UNAUTH_LINE]],
    [false, [UNAUTH_INVALID_ENDING]],
  ]) {
    await withKit({}, async (kit) => {
      let calls = 0
      kit.defaultPrompt = async (agent) => {
        calls++
        if (calls === 1) {
          for (const chunk of chunks) await agent.text(chunk)
          return { stopReason: "end_turn" }
        }
        await agent.text("recovered on fresh process")
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({
        metadata: { user_id: `unauth-recover-${stream}` },
        messages: [{ role: "user", content: "hello" }],
        stream,
      }))
      assert.equal(response.status, 200)
      if (stream) {
        const parsed = await readSse(response)
        assert.equal(parsed.error, null)
        assert.equal(parsed.stopReason, "end_turn")
        assert.equal(replyText(parsed), "recovered on fresh process")
      } else {
        const body = await response.json()
        assert.equal(body.stop_reason, "end_turn")
        assert.equal(body.content?.[0]?.text, "recovered on fresh process")
      }
      assert.equal(kit.acpSpawns.length, 2, "restarted a fresh agy process")
    })
  }
})

test("UNAUTHENTICATED (code 401) during live tool continuation replays on a fresh agy process", async () => {
  await withKit({}, async (kit) => {
    let promptCalls = 0
    kit.defaultPrompt = async (agent) => {
      promptCalls++
      if (promptCalls === 1) {
        await agent.tool("Read", { path: "/tmp/test.txt" })
        // Wait for tool result, then hit 401 on the resumed model call in the old process.
        await agent.text(UNAUTH_ENDING)
        return { stopReason: "end_turn" }
      }
      await agent.text("tool turn recovered")
      return { stopReason: "end_turn" }
    }
    const body1 = baseBody({ metadata: { user_id: "unauth-tool-cont" }, messages: [{ role: "user", content: "read file" }] })
    const turn1 = await readSse(await kit.request(body1))
    assert.equal(turn1.stopReason, "tool_use")
    const turn2 = await readSse(await kit.request(continueWithToolResults(body1, turn1, () => "file-content")))
    assert.equal(turn2.error, null)
    assert.equal(turn2.stopReason, "end_turn")
    assert.equal(replyText(turn2), "tool turn recovered")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

test("auth retry bypasses and drops any pre-warmed spare process", async () => {
  const until = async (what, check, capMs = 20_000) => {
    const started = Date.now()
    while (!check()) {
      if (Date.now() - started > capMs) throw new Error(`timed out waiting for ${what}`)
      await sleep(5)
    }
  }
  await withKit({ env: { AGY_BRIDGE_SPARE: "1" } }, async (kit) => {
    let calls = 0
    kit.defaultPrompt = async (agent) => {
      calls++
      if (calls === 1) {
        await agent.text("first ok")
        return { stopReason: "end_turn" }
      }
      if (calls === 2) {
        await agent.text(UNAUTH_ENDING)
        return { stopReason: "end_turn" }
      }
      await agent.text("from newly spawned process")
      return { stopReason: "end_turn" }
    }
    const turn1 = await readSse(await kit.request(baseBody({
      metadata: { user_id: "unauth-spare" },
      messages: [{ role: "user", content: "hello 1" }],
    })))
    assert.equal(turn1.stopReason, "end_turn")
    // Wait until warmSpare finishes initializing spare #1 before Turn 2 hits 401.
    await until("a spare agy initialised", () => kit.initialized === 2)
    assert.equal(kit.acpSpawns.length, 2, "spare was warmed before turn 2")
    const staleSpare = kit.acpSpawns[1].child
    assert.equal(staleSpare.closed, false, "spare is alive before auth retry")

    const turn2 = await readSse(await kit.request(baseBody({
      metadata: { user_id: "unauth-spare" },
      messages: [
        { role: "user", content: "hello 1" },
        { role: "assistant", content: turn1.content },
        { role: "user", content: "hello 2" },
      ],
    })))
    assert.equal(turn2.error, null)
    assert.equal(replyText(turn2), "from newly spawned process")
    assert.equal(staleSpare.closed, true, "stale spare was stopped before retry")
    const sessions = kit.acpLog.filter((entry) => entry.method === "session/new").map((entry) => entry.spawn)
    assert.deepEqual(sessions, [0, 2], "auth retry bypassed the stale spare and opened a session on a fresh process")
  })
})

test("persistent UNAUTHENTICATED or Authentication expired fails once with 401 authentication_error and drops process", async () => {
  for (const [chunks, stream] of [
    [[UNAUTH_ENDING], true],
    [[AUTH_EXPIRED_ENDING], false],
    [[AUTH_EXPIRED_ENDING.slice(0, 15), AUTH_EXPIRED_ENDING.slice(15)], true],
  ]) {
    await withKit({}, async (kit) => {
      let calls = 0
      kit.defaultPrompt = async (agent) => {
        calls++
        for (const chunk of chunks) await agent.text(chunk)
        return { stopReason: "end_turn" }
      }
      const reqBody = baseBody({
        metadata: { user_id: `unauth-perm-${stream}` },
        messages: [{ role: "user", content: "hello" }],
        stream,
      })
      const response = await kit.request(reqBody)
      if (stream) {
        const text = await response.text()
        const error = sseError(text)
        assert.equal(error?.type, "authentication_error")
        assert.equal(error?.status, 401)
        assert.match(error?.message, /authentication failed/i)
        assert.ok(!text.includes("⚠"), "no banner reaches the client")
      } else {
        assert.equal(response.status, 401)
        const body = await response.json()
        assert.equal(body.error?.type, "authentication_error")
        assert.match(body.error?.message, /Authentication expired\. Please log back in\./)
        assert.ok(!JSON.stringify(body).includes("⚠"), "no banner reaches the client")
      }
      assert.equal(calls, 2, "retries once on a fresh process, then stops")
      assert.equal(kit.acpSpawns.length, 2)
      // Next request spawns a new process rather than reusing a dropped one.
      calls = 0
      kit.defaultPrompt = async (agent) => {
        await agent.text("signed back in")
        return { stopReason: "end_turn" }
      }
      const next = await readSse(await kit.request(baseBody({
        metadata: { user_id: `unauth-perm-${stream}` },
        messages: [{ role: "user", content: "hello again" }],
      })))
      assert.equal(next.error, null)
      assert.equal(replyText(next), "signed back in")
      assert.equal(kit.acpSpawns.length, 3)
    })
  }
})

test("generic error ending with UNAUTHENTICATED (code 401) in agy log fails as 401 authentication_error after retry", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      fs.appendFileSync(
        agyLogOf(kit),
        "E1118 01:40:06.000000 1234 errorreport.go:224] agent executor error: generating and executing: UNAUTHENTICATED (code 401): Request had invalid authentication credentials.\n",
      )
      await agent.text("\n⚠ Agent execution terminated due to error.\n")
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({
      metadata: { user_id: "unauth-log" },
      messages: [{ role: "user", content: "hello" }],
      stream: false,
    }))
    assert.equal(response.status, 401)
    const body = await response.json()
    assert.equal(body.error?.type, "authentication_error")
    assert.match(body.error?.message, /UNAUTHENTICATED \(code 401\)/)
    assert.equal(kit.acpSpawns.length, 2)
  })
})

test("generic error log mentioning 401 and UNAUTHENTICATED outside agy's wording does not trigger auth retry", async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      fs.appendFileSync(
        agyLogOf(kit),
        "E1118 01:40:06.000000 1234 errorreport.go:224] agent executor error: tool web_fetch: HTTP 401 from https://x.example (body says UNAUTHENTICATED)\n",
      )
      await agent.text("\n⚠ Agent execution terminated due to error.\n")
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({
      metadata: { user_id: "unauth-log-unrelated" },
      messages: [{ role: "user", content: "hello" }],
      stream: false,
    }))
    assert.notEqual(response.status, 401)
    const body = await response.json()
    assert.equal(body.error?.type, "api_error")
    assert.equal(kit.acpSpawns.length, 1, "does not restart agy process for an unrelated 401/UNAUTHENTICATED log")
  })
})

// plugins#2310, the rule of #2304 (usage), #2306 (search) and #2305
// (agy-tui) on agy-cli's turns: a turn that ends on agy's sign-in when the
// turn's agy log shows its renewal never reached Google (TODD257's 502 from
// oauth2.googleapis.com, the keyring timing out) is no refusal. A 401 has
// magpie end the sign-in; a 503 with X-Magpie-Sign-In: kept keeps it.
const STALL_BAD_GATEWAY = [
  "keyringAuth: loaded token, expiry=... expired=true",
  'token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  'keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": Bad Gateway',
]
const STALL_KEYRING = ["keyringAuth: loaded token, expiry=... expired=true", "keyringAuth: timed out after 10s, skipping keyring auth"]
const GOOGLE_REVOKED = 'token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."'
const glog = (lines) => lines.map((line, i) => `W1209 10:41:0${i}.123456     502 auth.go:9${i}] ${line}\n`).join("")
const EXECUTOR_401 = "E1118 01:40:06.000000 1234 errorreport.go:224] agent executor error: generating and executing: UNAUTHENTICATED (code 401): Request had invalid authentication credentials.\n"

// A turn whose agy logs `logged` and ends on `chunks`, asked as `stream`:
// its status, its sign-in header and its error.
async function signInTurn(kit, { logged = "", chunks, stream, user }) {
  let calls = 0
  kit.defaultPrompt = async (agent) => {
    calls++
    if (logged) fs.appendFileSync(agyLogOf(kit), logged)
    for (const chunk of chunks) await agent.text(chunk)
    return { stopReason: "end_turn" }
  }
  const response = await kit.request(baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: "hello" }], stream }))
  const signIn = response.headers.get("x-magpie-sign-in")
  if (stream) {
    const text = await response.text()
    assert.ok(!text.includes("⚠"), "no banner reaches the client")
    const error = sseError(text)
    return { status: error?.status, type: error?.type, message: error?.message, signIn, calls }
  }
  const body = await response.json()
  return { status: response.status, type: body.error?.type, message: body.error?.message, signIn, calls }
}

test("a turn's sign-in failure after a renewal that didn't reach Google keeps the sign-in (plugins#2310)", async () => {
  for (const [lines, chunks, stream, logged] of [
    [STALL_BAD_GATEWAY, [UNAUTH_ENDING], true],
    [STALL_BAD_GATEWAY, [UNAUTH_ENDING], false],
    [STALL_KEYRING, [AUTH_EXPIRED_ENDING.slice(0, 15), AUTH_EXPIRED_ENDING.slice(15)], false],
    [STALL_KEYRING, [AUTH_EXPIRED_ENDING], true],
    // agy's generic ending, with the executor's 401 in its log (#formatAgentError)
    [STALL_BAD_GATEWAY, ["\n⚠ Agent execution terminated due to error.\n"], false, EXECUTOR_401],
  ]) {
    await withKit({}, async (kit) => {
      const said = await signInTurn(kit, { logged: glog(lines) + (logged ?? ""), chunks, stream, user: `stalled-${stream}-${chunks.length}` })
      const label = JSON.stringify({ lines, chunks, stream })
      assert.equal(said.status, 503, label)
      assert.equal(said.type, "api_error", label)
      assert.match(said.message, /didn't reach Google/, label)
      assert.doesNotMatch(said.message, /oauth2|Bad Gateway|expiry/, "agy's own lines stay out of the message")
      // magpie reads the sign-in from the head, which only a non-stream
      // reply's status is (a stream's head is a 200)
      if (!stream) assert.equal(said.signIn, "kept", label)
      assert.equal(said.calls, 2, "tried once more on a fresh agy, as a 401 is")
      assert.equal(kit.acpSpawns.length, 2)
    })
  }
})

test("a renewal that stalled as agy started keeps its first turn's sign-in (plugins#2310)", async () => {
  await withKit({ sessionNewLog: glog(STALL_KEYRING) }, async (kit) => {
    const said = await signInTurn(kit, { chunks: [UNAUTH_ENDING], stream: false, user: "stalled-at-start" })
    assert.equal(said.status, 503)
    assert.equal(said.signIn, "kept")
  })
})

test("Google's refusal beside a stalled renewal, or a 401 with no stall in the turn's log, is still the sign-in ended (plugins#2310)", async () => {
  for (const [logged, stream] of [
    [glog([...STALL_KEYRING, GOOGLE_REVOKED]), false],
    [glog([...STALL_BAD_GATEWAY, GOOGLE_REVOKED]), true],
    [glog(["keyringAuth: loaded token, expiry=... expired=true"]), false],
  ]) {
    await withKit({}, async (kit) => {
      const said = await signInTurn(kit, { logged, chunks: [UNAUTH_ENDING], stream, user: `refused-${stream}` })
      assert.equal(said.status, 401, logged)
      assert.equal(said.type, "authentication_error", logged)
      assert.equal(said.signIn, null, logged)
    })
  }
  // a stall an earlier turn of the same agy logged, and got past, is not
  // this turn's
  await withKit({}, async (kit) => {
    let calls = 0
    kit.defaultPrompt = async (agent) => {
      calls++
      if (calls === 1) {
        fs.appendFileSync(agyLogOf(kit), glog(STALL_BAD_GATEWAY))
        await agent.text("first ok")
      } else {
        await agent.text(UNAUTH_ENDING)
      }
      return { stopReason: "end_turn" }
    }
    const first = await readSse(await kit.request(baseBody({ metadata: { user_id: "stall-before" }, messages: [{ role: "user", content: "hello 1" }] })))
    assert.equal(first.error, null)
    const response = await kit.request(baseBody({
      metadata: { user_id: "stall-before" },
      messages: [
        { role: "user", content: "hello 1" },
        { role: "assistant", content: first.content },
        { role: "user", content: "hello 2" },
      ],
      stream: false,
    }))
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("x-magpie-sign-in"), null)
    assert.equal(kit.acpSpawns.length, 2, "the second turn ran on the first turn's agy, then once more on a fresh one")
  })
})

test("partial text before UNAUTHENTICATED ending is preserved and fails without duplicating via retry", async () => {
  await withKit({}, async (kit) => {
    let calls = 0
    kit.defaultPrompt = async (agent) => {
      calls++
      await agent.text("partial output")
      await agent.text(UNAUTH_ENDING)
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({
      metadata: { user_id: "unauth-partial" },
      messages: [{ role: "user", content: "hello" }],
    }))
    const text = await response.text()
    const parsed = await readSse(new Response(text))
    assert.equal(calls, 1, "does not retry after partial output was emitted")
    assert.equal(replyText(parsed), "partial output")
    const error = sseError(text)
    assert.equal(error?.type, "authentication_error")
    assert.equal(error?.status, 401)
  })
})

test("the model quoting UNAUTHENTICATED or Authentication expired mid-reply keeps it", async () => {
  for (const chunks of [
    ["agy said\n⚠ UNAUTHENTICATED", " (code 401): Request is missing required authentication credential.\nThat line is agy's, not mine."],
    ["agy 1.5.10 prints `⚠ Authentication expired. Please log back in.` when revoked."],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({
        metadata: { user_id: "unauth-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }],
      })))
      assert.equal(parsed.error, null)
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})
