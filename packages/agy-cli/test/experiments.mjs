// plugins#2297: a conversation gone quiet has its session parked; its next
// turn resumes it in an agy just started, and that turn's model saw none of
// the client's ide-tools (the next turn did). agy applies the workspace's
// customizations only once it has the experiments it fetches after signing
// in, some seconds after it starts (agy-tui #1997: 7 of 7 messages sent
// before them had none of the caller's tools, 17 of 17 after had them). A
// session/new takes agy seconds, a session/resume some 40ms, so only a
// resumed session's prompt beat them. A session that declares tools now
// waits until agy's log says it has its experiments, or couldn't fetch them,
// AGY_BRIDGE_EXPERIMENTS_MS at most.
//
// bun test ./experiments.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { READ_TOOL, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const QUIET = 60_000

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

async function withKit(options, fn) {
  const stderr = captureStderr()
  const kit = await createBridgeKit({ sessionClose: true, sessionResume: true, ...options })
  kit.defaultPrompt = async (agent) => {
    await agent.text("done")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    return await fn(kit, stderr.lines)
  } finally {
    await kit.dispose()
    stderr.restore()
  }
}

const opening = (user, tools = [READ_TOOL]) => baseBody({
  metadata: { user_id: user },
  messages: [{ role: "user", content: `task of ${user}` }],
  tools,
})

async function send(kit, body) {
  const reply = await readSse(await kit.request(body))
  assert.equal(reply.error, null, JSON.stringify(reply.error))
  assert.equal(reply.stopReason, "end_turn")
  return reply
}

const rows = (lines) => lines.filter((row) => row.event === "agy_bridge_session" && row.action === "session_new")

// a's session parked (b took its quiet agy), and a's follow-up resumed in
// an agy of its own (the reporter's row: resumed, parked, not a spare)
async function parkAndResume(kit, tools) {
  const a = opening("a", tools)
  const reply = await send(kit, a)
  kit.clock.advance(QUIET)
  await send(kit, opening("b", tools))
  await send(kit, {
    ...a,
    messages: [...a.messages, { role: "assistant", content: reply.content }, { role: "user", content: "go on" }],
  })
  const resumed = kit.acpLog.filter((entry) => entry.method === "session/resume")
  assert.equal(resumed.length, 1)
  assert.equal(resumed[0].spawn, 1, "a's follow-up resumed in an agy of its own")
}

test("a session resumed in an agy just started sends its prompt only once agy has its experiments", async () => {
  await withKit({ experimentsDelayMs: 300 }, async (kit, lines) => {
    await parkAndResume(kit)
    // old code: the resumed session's prompt came before them (spawn 1: false)
    assert.deepEqual(kit.promptExperimented, [
      { spawn: 0, experimented: true },
      { spawn: 0, experimented: true },
      { spawn: 1, experimented: true },
    ])
    const resumedRow = rows(lines).find((row) => row.resumed)
    assert.equal(resumedRow?.parked, true)
    assert.equal(resumedRow?.experiments, "seen")
    // b took a's agy, which had said so already: no wait
    assert.equal(rows(lines).find((row) => row.idle_reuse)?.experiments, "earlier")
  })
})

test("agy saying it couldn't fetch its experiments ends the wait", async () => {
  const env = { AGY_BRIDGE_EXPERIMENTS_MS: "30000" }
  const experimentsLine = "Failed to refresh experiments: rpc error: code = Unavailable"
  await withKit({ env, experimentsDelayMs: 100, experimentsLine }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.deepEqual(kit.promptExperimented, [{ spawn: 0, experimented: true }])
    assert.equal(rows(lines)[0]?.experiments, "failed")
  })
})

test("an agy that never says goes on after AGY_BRIDGE_EXPERIMENTS_MS, and isn't waited for again", async () => {
  await withKit({ env: { AGY_BRIDGE_EXPERIMENTS_MS: "200" }, experimentsDelayMs: null }, async (kit, lines) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    assert.equal(kit.acpSpawns.length, 1)
    assert.deepEqual(rows(lines).map((row) => row.experiments), ["unseen", "earlier"])
  })
})

test("a session with no tools doesn't wait", async () => {
  await withKit({ env: { AGY_BRIDGE_EXPERIMENTS_MS: "600000" }, experimentsDelayMs: null }, async (kit, lines) => {
    await send(kit, opening("a", []))
    assert.deepEqual(kit.promptExperimented, [{ spawn: 0, experimented: false }])
    assert.equal(rows(lines)[0]?.experiments, undefined)
  })
})
