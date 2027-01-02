// Local mock only. Exercise real child processes, MCP routes, tool round
// trips and cancellations without touching OpenCode credentials or a model.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { OpencodeAcpBridgePlugin, resetBridgeStateForTests } from "../index.mjs"
import { newProfile } from "../lib/accounts.mjs"
import { activeSessions, workerPool } from "../lib/acp-session.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"
import { MOCK_ACP_PATH, readJsonl, waitFor, withEnv, withTempDir } from "./helpers/test-utils.mjs"

const tools = [{ name: "Read" }, { name: "Grep" }]
const url = "http://google-ai-plan.local/v1/messages"
const user = content => ({ role: "user", content })
// With --soak, keep the same two MCP connections across eight hours.
// Each gap is below the default five-minute idle timeout.
const interval = process.argv.includes("--soak") ? 8 * 3600_000 / 499 : 0

async function createClient(plugin, email) {
  const { id, dir } = newProfile()
  const store = path.join(dir, "data", "opencode")
  fs.mkdirSync(store, { recursive: true })
  fs.writeFileSync(path.join(store, "mock-auth.json"), JSON.stringify([{ id, value: { metadata: { email } } }]))
  const client = await plugin.auth.loader({ metadata: { profileId: id, email } })
  return { email, client, messages: [] }
}

async function advance({ client, email, messages }, turn) {
  const model = turn % 2 ? "gemini-4-neon" : "gemini-4-carbon"
  const request = async () => {
    const response = await client.fetch(url, {
      method: "POST", headers: { "x-magpie-session": "same-scope" },
      body: JSON.stringify({ stream: false, model, messages, tools }),
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    messages.push({ role: "assistant", content: result.content })
    return result
  }
  if (turn % 20 === 0) {
    messages.push(user("[TEST:PARALLEL_TOOLS]"))
    const calls = await request()
    assert.equal(calls.stop_reason, "tool_use")
    const replies = calls.content.filter(b => b.type === "tool_use")
      .map(b => ({ type: "tool_result", tool_use_id: b.id, content: "completed" }))
    assert.equal(replies.length, 2)
    messages.push(user(replies))
    assert.equal((await request()).stop_reason, "end_turn")
  } else {
    messages.push(user("[TEST:WHOAMI] " + turn))
    const result = await request()
    const text = result.content.find(b => b.type === "text").text
    assert.ok(text.includes("email=" + email + " "))
    assert.ok(text.includes("model=google-ai-plan/" + model))
  }
}

function checkPool(workers) {
  assert.equal(activeSessions.size, 2)
  assert.equal(getHttpMcpStats().routes, 2)
  assert.equal(workerPool.size, 2)
  for (const worker of workers) {
    assert.equal(workerPool.get(worker.key), worker)
    assert.equal(worker.holders.size, 1)
    assert.equal(worker.sessions.size, 1)
    assert.equal(worker.rpcWaiters.size, 0)
  }
}

async function run(log) {
  const plugin = await OpencodeAcpBridgePlugin()
  const clients = await Promise.all(["one", "two"].map(id => createClient(plugin, id + "@example.invalid")))
  const workers = []
  const started = performance.now()
  for (let turn = 1; turn <= 500; turn++) {
    if (interval && turn > 1) await delay(Math.max(0, started + (turn - 1) * interval - performance.now()))
    await Promise.all(clients.map(acct => advance(acct, turn)))
    if (turn === 1) workers.push(...workerPool.values())
    checkPool(workers)
    if (turn % 100 === 0 || (interval && (turn === 1 || turn % 10 === 0))) {
      globalThis.gc?.()
      const { rss, heapUsed } = process.memoryUsage()
      const elapsed = Math.round((performance.now() - started) / 1000)
      console.log(`${elapsed}s · ${turn} turns per account · bridge RSS ${Math.round(rss / 1048576)} MiB · heap ${Math.round(heapUsed / 1048576)} MiB`)
    }
  }
  assert.equal(readJsonl(log).filter(e => e.event === "session_new").length, 2)
  for (let i = 0; i < 100; i++) {
    const { client } = clients[i % 2]
    const resp = await client.fetch(url, {
      method: "POST", headers: { "x-magpie-session": "cancel-" + i },
      body: JSON.stringify({ model: "gemini-4-neon", stream: true, tools, messages: [user("[TEST:SLOW_HOLD]")] }),
    })
    assert.equal(resp.status, 200)
    await resp.body.cancel()
    await waitFor(() => activeSessions.size === 2, { label: "cancelled session cleanup" })
    checkPool(workers)
  }
  await Promise.all(clients.map(acct => advance(acct, 501)))
  checkPool(workers)
  const events = readJsonl(log)
  assert.equal(events.filter(e => e.event === "acp_initialize").length, 2)
  assert.equal(events.filter(e => e.event === "session_new").length, 102)
  assert.equal(events.filter(e => e.event === "session_delete").length, 100)
  assert.equal(events.filter(e => e.event === "parallel_tool_results").length, 50)
}

await withTempDir("oc-endurance-", dir => {
  const log = path.join(dir, "mock.jsonl")
  return withEnv({
    OPENCODE_ACP_BIN: MOCK_ACP_PATH, OPENCODE_ACP_STANDBY: 0,
    OPENCODE_ACP_STATE_DIR: path.join(dir, "state"), OPENCODE_ACP_ACCOUNTS_DIR: path.join(dir, "accounts"),
    OPENCODE_ACP_MAX_PROCS: 2, OPENCODE_ACP_MAX_TOTAL_PROCS: 3,
    OPENCODE_ACP_CATALOG_CACHE: path.join(dir, "catalog.json"), OPENCODE_ACP_MCP_TRANSPORT: "http",
    OPENCODE_ACP_IDLE_TTL_MS: 300000, MOCK_ACP_HTTP_MCP: 1, MOCK_ACP_LOG: log,
  }, async () => {
    try {
      await run(log)
    } finally {
      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      assert.equal(activeSessions.size, 0)
      assert.equal(workerPool.size, 0)
      assert.equal(getHttpMcpStats().routes, 0)
      assert.equal(getHttpMcpStats().listening, false)
    }
    console.log("Passed 2 × 500 turns, 50 tool rounds, 100 cancellations and recovery on both accounts.")
  })
})
