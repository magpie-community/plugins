// One generation whose model issued several tool calls: agy runs them one at
// a time, but all of them go to the client in the first response (read back
// from agy's store, #planSiblings). A steer that answers the whole batch
// while agy is still at the first call keeps the live session: the calls agy
// has not reached yet are answered when it gets to them, before its
// session/cancel. A call that was never planned, generation output with a
// planned call unanswered, or a planned call that never arrives all fail the
// steer back to a fresh session.
//
// bun test ./planned-siblings.mjs

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createRequire } from "node:module"
import { baseBody, continueWithToolResults, createBridgeKit, READ_TOOL, readSse, sleep } from "./testkit.mjs"

globalThis.fetch = () => { throw new Error("offline fixture") }

const localRequire = createRequire(import.meta.url)
let openSqlite = null
try {
  const { Database } = localRequire("bun:sqlite")
  openSqlite = (file) => {
    const db = new Database(file)
    return {
      exec: (sql) => db.exec(sql),
      run: (sql, ...args) => {
        const stmt = db.prepare(sql)
        try { return stmt.run(...args) } finally { stmt.finalize() }
      },
      close: () => db.close(),
    }
  }
} catch {
  try {
    const { DatabaseSync } = localRequire("node:sqlite")
    openSqlite = (file) => {
      const db = new DatabaseSync(file)
      return {
        exec: (sql) => db.exec(sql),
        run: (sql, ...args) => db.prepare(sql).run(...args),
        close: () => db.close(),
      }
    }
  } catch {}
}

// protobuf: the planner response is field 20 of step_payload; each call is its
// repeated field 7 (1 id, 2 name, 3 args), as agy writes them.
const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return out }
const bytesField = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes]
const utf8 = (s) => [...new TextEncoder().encode(s)]
function plannerPayload(calls) {
  const entries = calls.flatMap(([name, args], i) =>
    bytesField(7, [...bytesField(1, utf8(`call_${i}`)), ...bytesField(2, utf8(name)), ...bytesField(3, utf8(JSON.stringify(args)))]))
  return new Uint8Array([...bytesField(1, utf8("x")), ...bytesField(20, [...bytesField(1, utf8("thinking")), ...entries])])
}

// The store rows agy has written when the generation's first call reaches
// MCP: the planner response, step_type 15 done.
function writePlan(dbFile, calls, idx = 1) {
  // The conversations folder is agy's own lazily; this test writes ahead of it.
  fs.mkdirSync(path.dirname(dbFile), { recursive: true })
  const db = openSqlite(dbFile)
  try {
    db.run("CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB)")
    db.run("INSERT OR REPLACE INTO steps VALUES (?, 15, 3, ?, ?)", idx, new Uint8Array(), plannerPayload(calls))
  } finally {
    db.close()
  }
}

const usage = () => ({ inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 5, totalTokens: 105 })
const textOf = (parsed) => (parsed.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("")

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

function steerBody(body, parsed, steerText = "Steer to new instruction") {
  const next = continueWithToolResults(body, parsed, (block, index) => `result-${index}`)
  next.messages.at(-1).content.push({ type: "text", text: steerText })
  return next
}

test("planned siblings: one generation's calls reach the client in one response", { skip: !openSqlite }, async () => {
  await withKit({}, async (kit) => {
    const seen = {}
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      seen.one = await agent.tool("Read", { path: "/one" })
      seen.two = await agent.tool("Read", { path: "/two" })
      await agent.text("both done")
      return { stopReason: "end_turn", usage: usage() }
    })
    const first = await readSse(await kit.request(baseBody()))
    assert.equal(first.stopReason, "tool_use")
    const uses = first.content.filter((block) => block.type === "tool_use")
    assert.equal(uses.length, 2, "both calls of the generation go to the client with the first response")
    assert.deepEqual(uses.map((use) => use.input.path).sort(), ["/one", "/two"])

    const second = await readSse(await kit.request(continueWithToolResults(baseBody(), first, (block, index) => `result-${index}`)))
    assert.equal(second.stopReason, "end_turn")
    assert.equal(textOf(second), "both done")
    const texts = [seen.one, seen.two].map((reply) => reply?.result?.content?.[0]?.text).sort()
    assert.deepEqual(texts, ["result-0", "result-1"], "each planned call is answered with its own result when agy reaches it")
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("planned siblings: no store or a store without a plan leaves the generation serial", { skip: !openSqlite }, async () => {
  await withKit({}, async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/serial-one" })
      await agent.text("after first")
      return { stopReason: "end_turn", usage: usage() }
    })
    const first = await readSse(await kit.request(baseBody()))
    assert.equal(first.stopReason, "tool_use")
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 1)
    const second = await readSse(await kit.request(continueWithToolResults(baseBody(), first)))
    assert.equal(second.stopReason, "end_turn")
  })
})

test("steerInSession over planned siblings: the live session is kept and every call is answered before cancel", { skip: !openSqlite }, async () => {
  await withKit({}, async (kit) => {
    const seen = {}
    let cancelsBeforeAnswers = 0
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-one", status: "in_progress" })
      seen.one = await agent.tool("Read", { path: "/one" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "acp-one", status: "completed" })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-two", status: "in_progress" })
      // agy reaches the second call only after the first was answered: the
      // steer is already waiting, the client answered both calls long ago.
      await sleep(60)
      if (agent.cancelPending) cancelsBeforeAnswers++
      seen.two = await agent.tool("Read", { path: "/two" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "acp-two", status: "completed" })
      if (agent.cancelPending) cancelsBeforeAnswers++
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: usage() }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("steered reply")
      return { stopReason: "end_turn", usage: usage() }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)

    const res = await kit.request(steerBody(body, first))
    const steered = await readSse(res)
    assert.equal(steered.status ?? 200, 200)
    assert.equal(steered.stopReason, "end_turn")
    assert.equal(textOf(steered), "steered reply")
    assert.equal(kit.acpSpawns.length, 1, "the steer keeps the live session")
    assert.deepEqual([seen.one, seen.two].map((reply) => reply?.result?.content?.[0]?.text), ["result-0", "result-1"])
    assert.equal(cancelsBeforeAnswers, 0, "session/cancel never precedes the second call's answer")
  })
})

test("steerInSession over planned siblings: an MCP call that was never planned fails the steer", { skip: !openSqlite }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "2000" } }, async (kit) => {
    let strayReply = "unsettled"
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-one", status: "in_progress" })
      await agent.tool("Read", { path: "/one" })
      // A call the client never sent a result for (agy improvising) is not
      // one of the generation's planned calls.
      agent.tool("Read", { path: "/stray" }).then((reply) => { strayReply = reply ?? "ended" }, () => { strayReply = "ended" })
      await sleep(120)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "acp-one", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: usage() }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("replayed reply")
      return { stopReason: "end_turn", usage: usage() }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    const steered = await readSse(await kit.request(steerBody(body, first)))
    assert.equal(steered.stopReason, "end_turn")
    assert.equal(strayReply?.result, undefined, "the stray call is never answered with a result it did not earn")
    assert.equal(kit.acpSpawns.length, 2, "the steer is given up and the turn replays in a fresh session")
  })
})

test("steerInSession over planned siblings: a same-name call with different arguments never takes a planned call's answer", { skip: !openSqlite }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "2000" } }, async (kit) => {
    let strayReply = "unsettled"
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-one", status: "in_progress" })
      await agent.tool("Read", { path: "/one" })
      // The client already answered /two with the steer, so a planned call
      // carrying a result is open. agy improvising the same tool with other
      // arguments is still not that call: no exact match, no answer it did
      // not earn, and the steer gives the session up.
      agent.tool("Read", { path: "/three" }).then((reply) => { strayReply = reply ?? "ended" }, () => { strayReply = "ended" })
      await sleep(120)
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "acp-one", status: "completed" })
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: usage() }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("replayed reply")
      return { stopReason: "end_turn", usage: usage() }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    const steered = await readSse(await kit.request(steerBody(body, first)))
    assert.equal(steered.stopReason, "end_turn")
    assert.equal(strayReply?.result, undefined, "the same-name improvised call is never answered with a planned call's result")
    assert.equal(kit.acpSpawns.length, 2, "the steer is given up and the turn replays in a fresh session")
  })
})

test("steerInSession over planned siblings: generation output with a planned call unanswered fails the steer", { skip: !openSqlite }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "2500" } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-one", status: "in_progress" })
      await agent.tool("Read", { path: "/one" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "acp-one", status: "completed" })
      // agy skips the second planned call and starts answering.
      await agent.text("i changed my mind")
      await agent.waitCancel()
      return { stopReason: "cancelled", usage: usage() }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("replayed reply")
      return { stopReason: "end_turn", usage: usage() }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    const steered = await readSse(await kit.request(steerBody(body, first)))
    assert.equal(steered.stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 2, "a generation short of the planned calls replays the turn")
  })
})

test("steerInSession over planned siblings: a planned call that never arrives fails the steer within the commit budget", { skip: !openSqlite }, async () => {
  await withKit({ env: { AGY_BRIDGE_MCP_COMMIT_WAIT_MS: "200" } }, async (kit) => {
    kit.prompts.push(async (agent) => {
      writePlan(path.join(kit.home, ".gemini", "antigravity-cli", "conversations", `${agent.sessionId}.db`), [
        ["mcp_ide-tools_Read", { path: "/one" }],
        ["mcp_ide-tools_Read", { path: "/two" }],
      ])
      agent.update({ sessionUpdate: "tool_call", toolCallId: "acp-one", status: "in_progress" })
      await agent.tool("Read", { path: "/one" })
      // The second call never reaches MCP: no update, no output either
      // (hung). The steer must give up within the commit budget.
      await sleep(2000)
      return { stopReason: "end_turn", usage: usage() }
    })
    kit.defaultPrompt = async (agent) => {
      await agent.text("replayed reply")
      return { stopReason: "end_turn", usage: usage() }
    }

    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.filter((block) => block.type === "tool_use").length, 2)
    const started = Date.now()
    const steered = await readSse(await kit.request(steerBody(body, first)))
    const waitedMs = Date.now() - started
    assert.equal(steered.stopReason, "end_turn")
    assert.ok(waitedMs < 1800, `the steer falls back within the commit budget (took ${waitedMs}ms)`)
    assert.equal(kit.acpSpawns.length, 2)
  })
})
