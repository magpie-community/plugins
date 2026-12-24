// Run with node --expose-gc. Track actual reachability rather than assuming
// that the operating system immediately reclaims V8's reserved heap pages.
import assert from "node:assert/strict"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { OpencodeAcpBridgePlugin, resetBridgeStateForTests } from "../index.mjs"
import { activeSessions, workerPool } from "../lib/acp-session.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"
import { MOCK_ACP_PATH, withEnv, withTempDir } from "./helpers/test-utils.mjs"

const refs = []
const tools = [{ name: "Read" }, { name: "Grep" }]
const url = "http://google-ai-plan.local/v1/messages"

async function send(client, scope, paused, large) {
  const text = (paused ? "[TEST:PARALLEL_TOOLS]" : "[TEST:WHOAMI]") + " " + scope
  // Synthetic payload with a PNG signature. Only the mock worker sees it.
  const data = "iVBORw0KGgoA" + "AQID".repeat(large ? 1024 * 1024 : 1)
  const content = [{ type: "text", text }, { type: "image", source: { type: "base64", media_type: "image/png", data } }]
  const init = {
    method: "POST", headers: { "x-magpie-session": scope },
    body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content }], tools }),
  }
  if (large) refs.push(new WeakRef(init))
  const response = await client.fetch(url, init)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).stop_reason, paused ? "tool_use" : "end_turn")
}

async function checkHeap(label, expected) {
  assert.equal(refs.length, expected)
  for (let attempt = 0; attempt < 10; attempt++) {
    await delay(20) // WeakRef targets stay alive until the end of the current job.
    globalThis.gc()
    if (refs.every(ref => !ref.deref())) break
  }
  assert.equal(refs.filter(ref => ref.deref()).length, 0, label + " retained a request or RPC payload")
  refs.length = 0
  const { heapUsed, rss } = process.memoryUsage()
  console.log(label, "bridge heap", (heapUsed / 1048576).toFixed(1), "MiB, RSS", (rss / 1048576).toFixed(1), "MiB")
}

await withTempDir("oc-attachments-", dir => withEnv({
  OPENCODE_ACP_BIN: MOCK_ACP_PATH, OPENCODE_ACP_STANDBY: 0,
  OPENCODE_ACP_STATE_DIR: path.join(dir, "state"), OPENCODE_ACP_ACCOUNTS_DIR: path.join(dir, "accounts"),
  OPENCODE_ACP_CATALOG_CACHE: path.join(dir, "catalog.json"), OPENCODE_ACP_IDLE_TTL_MS: 300000,
  OPENCODE_ACP_MAX_PROCS: 3, OPENCODE_ACP_MAX_TOTAL_PROCS: 3,
  OPENCODE_ACP_MCP_TRANSPORT: "http", MOCK_ACP_HTTP_MCP: 1, MOCK_ACP_LOG: undefined,
}, async () => {
  try {
    const client = await (await OpencodeAcpBridgePlugin()).auth.loader()
    for (let i = 0; i < 3; i++) await send(client, "small-" + i, false, false)
    await checkHeap("Baseline", 0)
    const [worker] = workerPool.values()
    const sendRaw = worker.sendRaw.bind(worker)
    worker.sendRaw = (message, options) => {
      if (message.method === "session/prompt") refs.push(new WeakRef(message.params))
      return sendRaw(message, options)
    }
    for (const paused of [false, true]) {
      const label = paused ? "Waiting for tools" : "Idle"
      for (let i = 0; i < 3; i++) await send(client, label + i, paused, true)
      assert.equal(activeSessions.size, 3)
      assert.equal(worker.sessions.size, 3)
      assert.equal(worker.rpcWaiters.size, paused ? 3 : 0)
      await checkHeap(label, 6)
    }
  } finally {
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0)
    assert.equal(workerPool.size, 0)
    assert.equal(getHttpMcpStats().listening, false)
  }
}))
