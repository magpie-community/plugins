// plugins#2136 (saiswj): a client that never sends a tool call's result
// leaves the turn going on in agy. The bridge's still-running note has the
// model run again, and agy records each of those calls, but the turn ends
// by stopping its agy (the tool timeout, a reclaim, an error). Only the
// next response of the same agy booked what a left turn owed
// (Proc.endedTurns), and only on the estimate path, so none of those calls
// was booked: on the step store path not even owed, on the estimate path
// the whole request, its tool_use response included. What agy ran for a
// turn no response settled now goes to the next response on the same
// account and model, as magpie_deferred.
//
// bun test ./owed-usage.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { baseBody, createBridgeKit, readSse, sleep } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000
const FIELDS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]
const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const counts = (usage) => Object.fromEntries(FIELDS.map((key) => [key, usage?.[key] || 0]))

let openSqlite = null
try {
  const { Database } = createRequire(import.meta.url)("bun:sqlite")
  openSqlite = (file) => {
    const db = new Database(file)
    return { run: (sql, ...args) => db.prepare(sql).run(...args), close: () => db.close() }
  }
} catch {
  try {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
    openSqlite = (file) => {
      const db = new DatabaseSync(file)
      return { run: (sql, ...args) => db.prepare(sql).run(...args), close: () => db.close() }
    }
  } catch {}
}

// one gen_metadata row of agy's step store, as usage-settlement.mjs writes it
const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return out }
const field = (n, bytes) => [n * 8 + 2, ...varint(bytes.length), ...bytes]
const genBlob = ({ input, output, read = 0 }) => new Uint8Array(field(1, field(4, [
  0x10, ...varint(input), 0x18, ...varint(output), ...(read ? [0x28, ...varint(read)] : []),
])))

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

async function withKit(env, fn) {
  const stderr = captureStderr()
  const kit = await createBridgeKit({
    env: { AGY_BRIDGE_IDE_CALL_DEADLINE_MS: "40", AGY_BRIDGE_TOOL_TIMEOUT_MS: "300", ...env },
  })
  kit.rows = stderr.lines
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
    stderr.restore()
  }
}

function writeGenerations(kit, sessionId, rows) {
  const dir = path.join(kit.home, ".gemini", "antigravity-cli", "conversations")
  fs.mkdirSync(dir, { recursive: true })
  const db = openSqlite(path.join(dir, `${sessionId}.db`))
  try {
    db.run("CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
    for (const [idx, row] of rows) db.run("INSERT INTO gen_metadata VALUES (?, ?)", idx, genBlob(row))
  } finally {
    db.close()
  }
}

// A turn whose client takes the tool_use and never comes back: the model
// runs again after the bridge's still-running note (agent.tool returns it)
// and ends on text, and the turn times out waiting for the result.
async function leftOnToolCall(kit, { afterNote, usage }) {
  kit.prompts.push(async (agent) => {
    afterNote.before?.(agent)
    await agent.tool("Read", { path: "/slow" })
    afterNote.after?.(agent)
    await agent.text("It is still running.")
    return { stopReason: "end_turn", ...(usage ? { usage } : {}) }
  })
  const first = await readSse(await kit.request(baseBody({ messages: [{ role: "user", content: "left" }] })))
  assert.equal(first.error, null, JSON.stringify(first.error))
  assert.equal(first.stopReason, "tool_use")
  const [turn] = kit.turns
  await turn.settled
  for (let i = 0; i < 400 && kit.module.__agyTestAllProcs.has(turn.proc); i++) await sleep(5)
  assert.equal(turn.proc.dead, true, "the left turn's agy was not stopped")
  assert.equal(kit.module.__agyTestAllProcs.has(turn.proc), false)
  return first
}

async function next(kit, model, content) {
  kit.prompts.push(async (agent) => {
    await agent.text("next answer")
    return { stopReason: "end_turn", usage: { inputTokens: 1_200, cachedReadTokens: 200, outputTokens: 7 } }
  })
  const reply = await readSse(await kit.request(baseBody({
    ...(model ? { model } : {}), tools: undefined, messages: [{ role: "user", content }],
  })))
  assert.equal(reply.error, null, JSON.stringify(reply.error))
  assert.deepEqual(counts(reply.usage), { input_tokens: 1_000, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 7 })
  return reply
}

test("#2136: the model calls a left tool turn's agy ran after its tool_use are booked by the next response", { timeout: TEST_TIMEOUT, skip: !openSqlite }, async () => {
  await withKit({}, async (kit) => {
    const first = await leftOnToolCall(kit, {
      afterNote: {
        // the call that asked for the tool, then two more: the model ran
        // again for the bridge's note, twice
        before: (agent) => writeGenerations(kit, agent.sessionId, [[1, { input: 1_800, read: 18_200, output: 32 }]]),
        after: (agent) => writeGenerations(kit, agent.sessionId, [
          [2, { input: 300, read: 20_000, output: 40 }],
          [3, { input: 250, read: 20_300, output: 55 }],
        ]),
      },
    })
    // the tool_use response is the store's first call, booked as told
    assert.deepEqual(counts(first.usage), { input_tokens: 1_800, cache_read_input_tokens: 18_200, cache_creation_input_tokens: 0, output_tokens: 32 })
    assert.equal(first.usage.magpie_estimated, undefined)
    // another model's response doesn't take them
    const other = await next(kit, "agy-cli/claude-sonnet-4-6", "other model")
    assert.equal(other.usage.magpie_deferred, undefined)
    // the next on the same account and model does, once
    const reply = await next(kit, null, "same model")
    assert.deepEqual(plain(reply.usage.magpie_deferred), {
      input_tokens: 550, cache_read_input_tokens: 40_300, cache_creation_input_tokens: 0, output_tokens: 95,
    })
    const again = await next(kit, null, "same model again")
    assert.equal(again.usage.magpie_deferred, undefined)
    // and the plugin's log has a model_usage row for them, naming the ending
    const owedRow = kit.rows.find((row) => row.action === "model_usage" && row.owed)
    assert.ok(owedRow, "no model_usage row for the calls after the tool_use")
    assert.equal(owedRow.reason, "agy_stopped")
    assert.equal(owedRow.model_calls, 2)
    assert.match(owedRow.ending, /timed out waiting for a client tool result/)
  })
})

// agy's count for the turn, every call of it (inputTokens holds the cached read)
const RAW = { inputTokens: 60_000, cachedReadTokens: 50_000, cachedWriteTokens: 0, outputTokens: 400, thoughtTokens: 300 }
const COUNTED = { input_tokens: 10_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0, output_tokens: 400 }

test("#2136: with no step store, a left tool turn whose agy stopped books agy's count with the next response", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ AGY_BRIDGE_STEP_USAGE: "0" }, async (kit) => {
    const first = await leftOnToolCall(kit, { afterNote: {}, usage: RAW })
    // told, not booked: agy's count was to come with the turn's end
    assert.deepEqual(plain(first.usage.magpie_estimated), counts(first.usage))
    const reply = await next(kit, null, "same model")
    assert.deepEqual(plain(reply.usage.magpie_deferred), COUNTED)
  })
})

// plugins#1917: the test above with AGY_BRIDGE_OWED_CARRY=0
test("#1917: with AGY_BRIDGE_OWED_CARRY=0 what a stopped agy owed goes with no later response", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ AGY_BRIDGE_STEP_USAGE: "0", AGY_BRIDGE_OWED_CARRY: "0" }, async (kit) => {
    await leftOnToolCall(kit, { afterNote: {}, usage: RAW })
    // old code: agy's count for the left turn, as magpie_deferred
    const reply = await next(kit, null, "same model")
    assert.equal(reply.usage.magpie_deferred, undefined)
    // it is in the plugin's log, and booked nowhere
    const owedRow = kit.rows.find((row) => row.action === "model_usage" && row.owed)
    assert.ok(owedRow, "no model_usage row for the left turn")
    assert.equal(owedRow.reason, "agy_stopped")
    assert.equal(owedRow.carried, false)
    assert.deepEqual([owedRow.input_tokens, owedRow.cache_read_tokens, owedRow.cache_write_tokens, owedRow.output_tokens], [10_000, 50_000, 0, 400])
  })
})
