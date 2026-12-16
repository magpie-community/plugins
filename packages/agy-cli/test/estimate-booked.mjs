// plugins#1917 (saiswj): with no step store to read (or one the bridge
// stopped trusting), each response's usage is an estimate (responseUsage),
// and it went out with no mark, so magpie booked every tool step's window
// as a cost: a turn of tool steps booked its context once a step, while agy
// counted the turn once. An estimated tool step is now told the client and
// marked magpie_estimated, and the final response books agy's count for the
// turn. And an agy taken for a new conversation (reuse) kept the distrust
// of the old one's store, so every later conversation on it was estimated.
//
// bun test ./estimate-booked.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { baseBody, continueWithToolResults, createBridgeKit, readJson, readSse, sleep } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000
const FIELDS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const counts = (usage) => Object.fromEntries(FIELDS.map((key) => [key, usage?.[key] || 0]))

// What magpie books (Usage.billed in magpie's gateway): what a response
// tells, less magpie_estimated, plus magpie_deferred
function booked(usages) {
  const sum = Object.fromEntries(FIELDS.map((key) => [key, 0]))
  for (const usage of usages) {
    for (const key of FIELDS) {
      sum[key] += (usage[key] || 0) - (usage.magpie_estimated?.[key] || 0) + (usage.magpie_deferred?.[key] || 0)
    }
  }
  return sum
}

const READ_TOOL = [{ name: "Read", description: "read", input_schema: { type: "object", properties: { path: { type: "string" } } } }]

async function runTurn(kit, body, stream) {
  const responses = []
  let current = stream ? body : { ...body, stream: false }
  for (let guard = 0; guard < 16; guard++) {
    const response = await kit.request(current)
    const parsed = stream ? await readSse(response) : await readJson(response)
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    responses.push(parsed)
    if (parsed.stopReason !== "tool_use") return responses
    current = continueWithToolResults(current, parsed, () => "contents")
  }
  throw new Error("the turn did not end")
}

// agy's count for the turn (inputTokens holds the cached read here):
// 10,000 input, 30,000 read, 5,000 output
const RAW = { inputTokens: 40_000, cachedReadTokens: 30_000, cachedWriteTokens: 0, outputTokens: 5_000, thoughtTokens: 4_800 }
const COUNTED = { input_tokens: 10_000, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 0, output_tokens: 5_000 }

test("#1917: estimated tool steps are told, not booked, and the turn books what agy counted", { timeout: TEST_TIMEOUT }, async () => {
  for (const stream of [true, false]) {
    await withKit({}, async (kit) => {
      kit.prompts.push(async (agent) => {
        await agent.thought("plan")
        await agent.text("Reading.")
        await agent.tools([["Read", { path: "/a" }]])
        await agent.thought("more")
        await agent.tools([["Read", { path: "/b" }]])
        await agent.text("Done.")
        return { stopReason: "end_turn", usage: RAW }
      })
      const responses = await runTurn(kit, baseBody({ tools: READ_TOOL }), stream)
      assert.equal(responses.length, 3)
      for (const parsed of responses.slice(0, -1)) {
        assert.equal(parsed.stopReason, "tool_use")
        // the window is still told, for the client's context meter
        assert.ok(parsed.usage.input_tokens + parsed.usage.cache_read_input_tokens > 0)
        // old code: no mark, the whole window booked
        assert.deepEqual(plain(parsed.usage.magpie_estimated), counts(parsed.usage), `stream ${stream}`)
      }
      // old code: each step's window and output booked on top of the last
      assert.deepEqual(booked(responses.map((parsed) => parsed.usage)), COUNTED, `stream ${stream}`)
    })
  }
})

test("#1917: a lone model call is still exact, with no mark", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.text("hello")
      return { stopReason: "end_turn", usage: RAW }
    })
    const [reply] = await runTurn(kit, baseBody(), true)
    assert.deepEqual(counts(reply.usage), COUNTED)
    assert.equal(reply.usage.magpie_estimated, undefined)
    assert.equal(reply.usage.magpie_deferred, undefined)
  })
})

async function abandonAfterToolStep(kit, cancelledUsage) {
  kit.prompts.push(async (agent) => {
    await agent.tool("Read", { path: "/a" })
    await agent.text("partial answer")
    await agent.waitCancel()
    return { stopReason: "cancelled", ...(cancelledUsage ? { usage: cancelledUsage } : {}) }
  })
  kit.prompts.push(async (agent) => {
    await agent.text("next answer")
    return { stopReason: "end_turn", usage: { inputTokens: 1_200, cachedReadTokens: 200, outputTokens: 7 } }
  })
  const body = baseBody({ tools: READ_TOOL })
  const first = await readSse(await kit.request(body))
  assert.equal(first.stopReason, "tool_use")
  // the client takes the tool result's response and goes away mid-answer
  const controller = new AbortController()
  const continued = continueWithToolResults(body, first, () => "contents")
  const response = await kit.request(continued, { signal: controller.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let seen = ""
  while (!seen.includes("text_delta")) {
    const { value, done } = await reader.read()
    if (done) break
    seen += decoder.decode(value, { stream: true })
  }
  controller.abort()
  await reader.read().then(() => {}, () => {})
  for (let i = 0; i < 200 && !kit.turns[0]?.finalized; i++) await sleep(5)
  assert.ok(kit.turns[0].finalized)
  const next = {
    ...continued,
    messages: [...continued.messages, { role: "assistant", content: [{ type: "text", text: "partial answer" }] }, { role: "user", content: "go on" }],
  }
  const [reply] = await runTurn(kit, next, true)
  assert.equal(kit.acpSpawns.length, 1, "the same agy answers the next turn")
  return { first, reply }
}

test("#1917: a turn its client left books agy's count with the next response", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    const { first, reply } = await abandonAfterToolStep(kit, RAW)
    assert.deepEqual(plain(first.usage.magpie_estimated), counts(first.usage))
    // the next turn's own call is told and booked exactly
    assert.deepEqual(counts(reply.usage), { input_tokens: 1_000, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 7 })
    assert.equal(reply.usage.magpie_estimated, undefined)
    // and the left turn, as agy counted it, goes with it untold
    assert.deepEqual(plain(reply.usage.magpie_deferred), COUNTED)
    assert.deepEqual(booked([first.usage, reply.usage]), {
      input_tokens: 11_000, cache_read_input_tokens: 30_200, cache_creation_input_tokens: 0, output_tokens: 5_007,
    })
  })
})

test("#1917: with no count from agy, a left turn's tool step is booked as it told", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    const { first, reply } = await abandonAfterToolStep(kit, null)
    assert.deepEqual(plain(reply.usage.magpie_deferred), counts(first.usage))
    assert.deepEqual(booked([first.usage, reply.usage]), Object.fromEntries(FIELDS.map((key) => [key, first.usage[key] + reply.usage[key]])))
  })
})

// the plugin's log rows ([agy-bridge] lines on stderr)
function captureRows() {
  const rows = []
  const original = process.stderr.write
  process.stderr.write = function write(chunk, ...rest) {
    const text = String(chunk)
    if (text.startsWith("[agy-bridge] ")) {
      rows.push(JSON.parse(text.slice("[agy-bridge] ".length)))
      return true
    }
    return original.call(this, chunk, ...rest)
  }
  return { rows, restore: () => { process.stderr.write = original } }
}

// The next response on an agy can be another conversation's, or another
// gateway key's: AGY_BRIDGE_OWED_CARRY=0 books a left turn on no later
// response, and its count is only in the plugin's model_usage row.
test("#1917: with AGY_BRIDGE_OWED_CARRY=0 the next response books nothing of a left turn", { timeout: TEST_TIMEOUT }, async () => {
  for (const carry of [undefined, "0"]) {
    const log = captureRows()
    try {
      await withKit({ env: { AGY_BRIDGE_OWED_CARRY: carry } }, async (kit) => {
        const { first, reply } = await abandonAfterToolStep(kit, RAW)
        assert.deepEqual(counts(reply.usage), { input_tokens: 1_000, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 7 })
        if (carry === undefined) {
          // the default: the left turn goes with the next response
          assert.deepEqual(plain(reply.usage.magpie_deferred), COUNTED)
          return
        }
        // old code: the left turn, as agy counted it, as magpie_deferred
        assert.equal(reply.usage.magpie_deferred, undefined)
        assert.deepEqual(booked([first.usage, reply.usage]), counts(reply.usage))
        const row = log.rows.find((item) => item.action === "model_usage" && item.owed)
        assert.ok(row, "no model_usage row for the left turn")
        assert.equal(row.carried, false)
        assert.deepEqual([row.input_tokens, row.cache_read_tokens, row.cache_write_tokens, row.output_tokens], [10_000, 30_000, 0, 5_000])
      })
    } finally {
      log.restore()
    }
  }
})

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

test("#1917: an agy taken for a new conversation reads its new session's store again", { timeout: TEST_TIMEOUT, skip: !openSqlite }, async () => {
  await withKit({ sessionClose: true, sessionResume: true }, async (kit) => {
    const convDir = path.join(kit.home, ".gemini", "antigravity-cli", "conversations")
    fs.mkdirSync(convDir, { recursive: true })
    kit.prompts.push(async (agent) => {
      await agent.text("done")
      return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
    })
    kit.prompts.push(async (agent) => {
      const db = openSqlite(path.join(convDir, `${agent.sessionId}.db`))
      try {
        db.run("CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
        db.run("INSERT INTO gen_metadata VALUES (1, ?)", genBlob({ input: 1800, read: 18_200, output: 32 }))
      } finally {
        db.close()
      }
      await agent.tool("Read", { path: "/a" })
      await agent.text("done")
      return { stopReason: "end_turn", usage: { inputTokens: 3_900, cachedReadTokens: 38_100, outputTokens: 82, totalTokens: 42_082 } }
    })
    const opening = (user, extra = {}) => baseBody({ metadata: { user_id: user }, messages: [{ role: "user", content: `task of ${user}` }], ...extra })
    await runTurn(kit, opening("a"), true)
    const [proc] = [...kit.module.__agyTestAllProcs]
    // a's turn left a generation unread in a's store (settleUsage)
    proc.stepUsageTrusted = false
    kit.clock.advance(60_000)
    const [step] = await runTurn(kit, opening("b", { tools: READ_TOOL }), true)
    assert.equal(kit.acpSpawns.length, 1, "b took a's agy")
    // old code: b's tool step estimated from its window, as every later
    // conversation on this agy was
    assert.equal(step.stopReason, "tool_use")
    assert.deepEqual(counts(step.usage), {
      input_tokens: 1800, cache_read_input_tokens: 18_200, cache_creation_input_tokens: 0, output_tokens: 32,
    })
    assert.equal(step.usage.magpie_estimated, undefined)
  })
})
