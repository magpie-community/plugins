import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { OpencodeAcpBridgePlugin, resetBridgeStateForTests } from "../index.mjs"
import { activeSessions, workerPool } from "../lib/acp-session.mjs"
import { findOpencodeCli, probeAcpCatalog, probeAuth, removeDirSafe } from "../lib/opencode-cli.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"
import { waitFor } from "./helpers/test-utils.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MOCK_CLI = path.join(__dirname, "fixtures", "mock-opencode-acp.mjs")
const isLive = process.argv.includes("--live")

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function summarizeLatencies(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  return {
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] ?? 0,
    avg: sorted.length ? Math.round(sum / sorted.length) : 0,
    sum,
  }
}

function readJsonLines(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

async function timedFetch(client, url, init) {
  const started = Date.now()
  const resp = await client.fetch(url, init)
  const text = await resp.text()
  const ms = Date.now() - started
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: resp.status, ms, text, json }
}

async function runMockStress() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-stress-mock-"))
  const logFile = path.join(tmpDir, "mock-acp.jsonl")
  const cacheFile = path.join(tmpDir, "catalog-cache.json")
  const previousStateDir = process.env.OPENCODE_ACP_STATE_DIR
  const previousAccountsDir = process.env.OPENCODE_ACP_ACCOUNTS_DIR
  process.env.OPENCODE_ACP_STATE_DIR = path.join(tmpDir, "state")
  process.env.OPENCODE_ACP_ACCOUNTS_DIR = path.join(tmpDir, "accounts")
  process.env.OPENCODE_ACP_BIN = MOCK_CLI
  process.env.OPENCODE_ACP_CATALOG_CACHE = cacheFile
  process.env.MOCK_ACP_LOG = logFile

  try {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()

    console.log("=== Mock Concurrency Stress Test ===")

    // Scenario 1: 5-model concurrent probe burst x 3 waves (identical empty headers + "hi")
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    const models = [
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-carbon",
      "gemini-3.5-flash-lite",
      "gemini-flash-lite-latest",
    ]
    process.env.MOCK_ACP_START_DELAY_MS = "150"
    const waveSummaries = []
    try {
      for (let wave = 1; wave <= 3; wave++) {
        const order = wave % 2 === 0 ? [...models].reverse() : models
        const t0 = Date.now()
        const results = await Promise.all(order.map(model =>
          timedFetch(client, "http://google-ai-plan.local/v1/messages", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model,
              stream: false,
              messages: [{ role: "user", content: "hi" }],
            }),
          }).then(res => ({ model, ...res })),
        ))
        const wallMs = Date.now() - t0
        for (const r of results) {
          assert.equal(r.status, 200, `wave ${wave} ${r.model} failed: ${r.status} ${r.text}`)
        }
        const stats = summarizeLatencies(results.map(r => r.ms))
        waveSummaries.push({ wave, wallMs, ...stats, active: activeSessions.size })
      }
    } finally {
      delete process.env.MOCK_ACP_START_DELAY_MS
    }
    await waitFor(() => activeSessions.size <= 3, { timeoutMs: 5000, label: "probe waves to trim to <= 3 default cap" })
    assert.equal(activeSessions.size, 3, "repeat multi-model probe waves must respect the default cap")
    let starting = 0
    let peak = 0
    for (const event of readJsonLines(logFile)) {
      if (event.event === "session_new") peak = Math.max(peak, ++starting)
      if (event.event === "session_new_ready") starting--
    }
    assert.equal(starting, 0)
    assert.equal(peak, 3, "the queue must cap session startup, including cold starts")
    assert.equal(workerPool.size, 1)
    for (const w of waveSummaries) {
      console.log(
        `[1] Probe Wave ${w.wave} (5 models): 5/5 OK | peak starts=${peak} | wall=${w.wallMs}ms | p50=${w.p50}ms p95=${w.p95}ms max=${w.max}ms | activeSessions=${w.active}`,
      )
    }
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0)

    // Scenario 2: Pool saturation (3 concurrent sessions) + overflow burst (12 concurrent sessions)
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    const tSat0 = Date.now()
    const sat3 = await Promise.all(Array.from({ length: 3 }, (_, idx) =>
      timedFetch(client, "http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": `stress-sat-${idx}` },
        body: JSON.stringify({
          model: models[idx % models.length],
          stream: false,
          messages: [{ role: "user", content: `Saturation session ${idx}` }],
        }),
      }),
    ))
    const satWallMs = Date.now() - tSat0
    for (const r of sat3) assert.equal(r.status, 200)
    assert.equal(activeSessions.size, 3)
    const satStats = summarizeLatencies(sat3.map(r => r.ms))
    console.log(
      `[2a] Pool Saturation (3 concurrent): 3/3 OK | wall=${satWallMs}ms | p50=${satStats.p50}ms p95=${satStats.p95}ms max=${satStats.max}ms | activeSessions=${activeSessions.size}`,
    )

    const tOver0 = Date.now()
    const over12 = await Promise.all(Array.from({ length: 12 }, (_, idx) =>
      timedFetch(client, "http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": `stress-over-${idx}` },
        body: JSON.stringify({
          model: models[idx % models.length],
          stream: false,
          messages: [{ role: "user", content: `Overflow session ${idx}` }],
        }),
      }),
    ))
    const overWallMs = Date.now() - tOver0
    for (const r of over12) assert.equal(r.status, 200)
    await waitFor(() => activeSessions.size <= 3, { timeoutMs: 8000, label: "overflow idle sessions to trim to <= 3" })
    assert.ok(activeSessions.size <= 3, `expected activeSessions <= 3 after overflow, got ${activeSessions.size}`)
    const overStats = summarizeLatencies(over12.map(r => r.ms))
    console.log(
      `[2b] Overflow Burst (+12 concurrent over 3 cap): 12/12 OK | wall=${overWallMs}ms | p50=${overStats.p50}ms p95=${overStats.p95}ms max=${overStats.max}ms | activeSessions=${activeSessions.size}`,
    )
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0)

    // Scenario 3: Mixed contention storm (distinct models + duplicate model collisions + mid-start aborts)
    process.env.MOCK_ACP_START_DELAY_MS = "250"
    const abortControllers = [new AbortController(), new AbortController()]
    const abortTimers = abortControllers.map(ac => setTimeout(() => ac.abort(), 70))
    let stormResults
    const tStorm0 = Date.now()
    try {
      const primaryAndForks = [
        { tag: "distinct-neon", model: "gemini-4-neon" },
        { tag: "distinct-hydrogen", model: "gemini-4-hydrogen" },
        { tag: "distinct-carbon", model: "gemini-4-carbon" },
        { tag: "dup-neon", model: "gemini-4-neon" },
        { tag: "dup-carbon", model: "gemini-4-carbon" },
        { tag: "abort-flash-lite", model: "gemini-3.5-flash-lite", signal: abortControllers[0].signal },
        { tag: "abort-flash-latest", model: "gemini-flash-lite-latest", signal: abortControllers[1].signal },
      ]
      stormResults = await Promise.all(primaryAndForks.map(item =>
        timedFetch(client, "http://google-ai-plan.local/v1/messages", {
          method: "POST",
          signal: item.signal,
          body: JSON.stringify({
            model: item.model,
            stream: false,
            messages: [{ role: "user", content: "storm probe" }],
          }),
        }).then(res => ({ tag: item.tag, model: item.model, ...res })),
      ))
    } finally {
      for (const timer of abortTimers) clearTimeout(timer)
      delete process.env.MOCK_ACP_START_DELAY_MS
    }
    const stormWallMs = Date.now() - tStorm0
    const statusByTag = Object.fromEntries(stormResults.map(r => [r.tag, r.status]))
    assert.equal(statusByTag["distinct-neon"], 200)
    assert.equal(statusByTag["distinct-hydrogen"], 200)
    assert.equal(statusByTag["distinct-carbon"], 200)
    assert.equal(statusByTag["dup-neon"], 503)
    assert.equal(statusByTag["dup-carbon"], 503)
    assert.equal(statusByTag["abort-flash-lite"], 499)
    assert.equal(statusByTag["abort-flash-latest"], 499)
    assert.equal(activeSessions.size, 3, "aborted startups must leave zero leaked sessions")
    // Immediate recovery for previously aborted models
    const recovery = await Promise.all(["gemini-3.5-flash-lite", "gemini-flash-lite-latest"].map(model =>
      timedFetch(client, "http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model,
          stream: false,
          messages: [{ role: "user", content: "storm probe" }],
        }),
      }),
    ))
    for (const r of recovery) assert.equal(r.status, 200)
    console.log(
      `[3] Contention & Abort Storm (7 mixed + 2 recovery): 3x200 distinct, 2x503 dup-busy, 2x499 abort, 2x200 recovery | wall=${stormWallMs}ms | activeSessions=${activeSessions.size}`,
    )
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0)

    // Scenario 4: Sustained multi-turn concurrent traffic (8 sessions x 3 turns = 24 requests, verifying 100% warm reuse)
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    const prevMaxProcs = process.env.OPENCODE_ACP_MAX_PROCS
    process.env.OPENCODE_ACP_MAX_PROCS = "8"
    const tMulti0 = Date.now()
    const turnLatencies = { turn1: [], turn2: [], turn3: [] }
    try {
      await Promise.all(Array.from({ length: 8 }, async (_, idx) => {
        const headers = { "x-magpie-session": `stress-multi-${idx}` }
        const msg1 = { role: "user", content: `Session ${idx} turn 1` }
        const r1 = await timedFetch(client, "http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [msg1] }),
        })
        assert.equal(r1.status, 200)
        turnLatencies.turn1.push(r1.ms)

        const msg2 = { role: "user", content: `Session ${idx} turn 2` }
        const r2 = await timedFetch(client, "http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: "gemini-4-carbon",
            stream: false,
            messages: [msg1, { role: "assistant", content: r1.json.content }, msg2],
          }),
        })
        assert.equal(r2.status, 200)
        turnLatencies.turn2.push(r2.ms)

        const msg3 = { role: "user", content: `Session ${idx} turn 3` }
        const r3 = await timedFetch(client, "http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: true,
            messages: [
              msg1,
              { role: "assistant", content: r1.json.content },
              msg2,
              { role: "assistant", content: r2.json.content },
              msg3,
            ],
          }),
        })
        assert.equal(r3.status, 200)
        assert.match(r3.text, /event: message_stop/)
        turnLatencies.turn3.push(r3.ms)
      }))
    } finally {
      if (prevMaxProcs === undefined) delete process.env.OPENCODE_ACP_MAX_PROCS
      else process.env.OPENCODE_ACP_MAX_PROCS = prevMaxProcs
    }
    const multiWallMs = Date.now() - tMulti0
    const spawnedSessions = readJsonLines(logFile).filter(e => e.event === "session_new").length
    assert.equal(spawnedSessions, 8, "24 turns across 8 sessions should reuse warm sessions with only 8 session_new calls")
    const t1 = summarizeLatencies(turnLatencies.turn1)
    const t2 = summarizeLatencies(turnLatencies.turn2)
    const t3 = summarizeLatencies(turnLatencies.turn3)
    console.log(
      `[4] Multi-turn Concurrent (8 sessions x 3 turns = 24 reqs, model switch + SSE): 24/24 OK | session_new=${spawnedSessions} (100% warm reuse) | wall=${multiWallMs}ms | T1 p50=${t1.p50}ms T2 p50=${t2.p50}ms T3 p50=${t3.p50}ms`,
    )

    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0, "all mock ACP sessions must be reaped after stress test")
    console.log("Mock stress test PASSED (0 leaked sessions).")
  } finally {
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    if (previousStateDir === undefined) delete process.env.OPENCODE_ACP_STATE_DIR
    else process.env.OPENCODE_ACP_STATE_DIR = previousStateDir
    if (previousAccountsDir === undefined) delete process.env.OPENCODE_ACP_ACCOUNTS_DIR
    else process.env.OPENCODE_ACP_ACCOUNTS_DIR = previousAccountsDir
    await removeDirSafe(tmpDir)
  }
}

async function runLiveStress() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-stress-live-"))
  process.env.OPENCODE_ACP_CATALOG_CACHE = path.join(tmpDir, "live-catalog.json")

  try {
    console.log("=== Live Multi-Model Concurrent Stress Test (Real opencode acp) ===")
    const cliPath = findOpencodeCli()
    assert.ok(cliPath, "opencode CLI not found")
    const auth = await probeAuth(cliPath)
    assert.equal(auth.signedIn, true, "opencode CLI is not signed in")
    const catalogModels = await probeAcpCatalog(cliPath)
    assert.ok(catalogModels.length > 0, "no google-ai-plan models discovered")
    const modelIds = catalogModels.map(m => m.id)
    console.log(`Discovered ${modelIds.length} models: ${modelIds.join(", ")}`)

    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()

    // Wave 1: Cold-start 5-model concurrent probe (mimicking Magpie UI "Test models")
    const runWave = async (label, ids) => {
      const t0 = Date.now()
      const results = await Promise.all(ids.map(model =>
        timedFetch(client, "http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            max_tokens: 16,
            thinking: { type: "disabled" },
            messages: [{ role: "user", content: "Reply with OK only." }],
          }),
        }).then(res => ({ model, ...res })),
      ))
      const wallMs = Date.now() - t0
      const okCount = results.filter(r => r.status === 200).length
      const busyCount = results.filter(r => r.status === 503).length
      const stats = summarizeLatencies(results.map(r => r.ms))
      console.log(
        `[${label}] ${okCount}/${ids.length} OK (503=${busyCount}) | wall=${wallMs}ms | sum=${stats.sum}ms | speedup=${(stats.sum / Math.max(1, wallMs)).toFixed(2)}x | min=${stats.min}ms p50=${stats.p50}ms max=${stats.max}ms | activeSessions=${activeSessions.size}`,
      )
      for (const r of results) {
        const snippet = r.status === 200
          ? (r.json?.content?.filter(b => b.type === "text").map(b => b.text).join("").trim() || "").slice(0, 40)
          : (r.json?.error?.message || r.text).slice(0, 80)
        console.log(`   - ${r.model}: HTTP ${r.status} in ${r.ms}ms | ${snippet}`)
      }
      assert.equal(busyCount, 0, `${label} must not return any 503 busy`)
      assert.equal(okCount, ids.length, `${label} expected all ${ids.length} models to return 200`)
      return { wallMs, results }
    }

    await runWave("Wave 1 - Cold Parallel Probe", modelIds)
    await waitFor(() => activeSessions.size <= Math.min(modelIds.length, 3), { timeoutMs: 5000 })
    assert.ok(activeSessions.size <= Math.min(modelIds.length, 3))

    // Wave 2: Repeat concurrent burst in reverse order -> verify no idle slot leak
    await runWave("Wave 2 - Repeat Parallel Probe", [...modelIds].reverse())
    await waitFor(() => activeSessions.size <= Math.min(modelIds.length, 3), { timeoutMs: 5000 })
    assert.ok(activeSessions.size <= Math.min(modelIds.length, 3), "repeat burst must not leak extra idle sessions")

    // Wave 3: Warm multi-turn follow-up latency on one model vs cold start
    const warmModel = modelIds.find(m => m.includes("flash-lite")) || modelIds[0]
    const headers = { "Content-Type": "application/json", "x-magpie-session": `live-warm-${Date.now()}` }
    const m1 = { role: "user", content: "Remember code BLUE-42 and reply OK." }
    const rCold = await timedFetch(client, "http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: warmModel, stream: false, thinking: { type: "disabled" }, messages: [m1] }),
    })
    assert.equal(rCold.status, 200)
    const rWarm = await timedFetch(client, "http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: warmModel,
        stream: false,
        thinking: { type: "disabled" },
        messages: [
          m1,
          { role: "assistant", content: rCold.json.content },
          { role: "user", content: "What code did I ask you to remember?" },
        ],
      }),
    })
    assert.equal(rWarm.status, 200)
    const warmText = rWarm.json?.content?.filter(b => b.type === "text").map(b => b.text).join("").trim() || ""
    assert.match(warmText, /BLUE-42/)
    console.log(
      `[Wave 3 - Warm Session Reuse (${warmModel})] coldTurn=${rCold.ms}ms -> warmTurn=${rWarm.ms}ms | reply=${warmText.slice(0, 40)}`,
    )

    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0, "all live ACP sessions must be reaped")
    console.log("Live stress test PASSED (0 leaked sessions).")
  } finally {
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    await removeDirSafe(tmpDir)
  }
}

if (isLive) {
  await runLiveStress()
} else {
  await runMockStress()
}
