import { after, afterEach, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"
import { inAccount } from "../lib/accounts.mjs"
import { QuotaCooldowns } from "../lib/quota.mjs"
import {
  BridgeError,
  makeAnthropicSseController,
} from "../lib/anthropic.mjs"
import {
  activeSessions,
  classifyAcpError,
  isStandbyEnabled,
  OpencodeAcpSession,
  reapAllSessionsSync,
  standbyPool,
  stopAllStandby,
  stopAllWorkers,
  stopStandbyForAccount,
  warmStandby,
  workerPool,
} from "../lib/acp-session.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import {
  collectSseResponse,
  MOCK_ACP_PATH,
  waitFor,
  withEnv,
} from "./helpers/test-utils.mjs"

function rawControlSend(port, payloadStr) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: "127.0.0.1", port })
    let out = ""
    socket.setEncoding("utf8")
    socket.on("connect", () => {
      socket.write(payloadStr)
    })
    socket.on("data", chunk => {
      out += chunk
    })
    socket.on("error", () => {
      resolve(out)
    })
    socket.on("close", () => {
      resolve(out)
    })
  })
}

it("isolates quota deadlines, ignores unknown resets and never shortens concurrent limits", () => {
  const quota = new QuotaCooldowns()
  const record = (message, now = 0) => quota.record("a", "neon", classifyAcpError(message), now)
  record("quota exhausted")
  record("429 retry-after: 999999999")
  record("503 overloaded")
  quota.check("a", "neon", 0)
  record("429 retry-after: 10")
  record("429 retry-after: 2", 500)
  quota.check("a", "carbon", 1000)
  assert.throws(() => quota.check("a", "neon", 1500), { statusCode: 429, retryAfter: 9 })
  record("429 retry-after: 310")
  record("monthly allowance exhausted; resets in 5m", 2000)
  quota.check("b", "neon", 2000)
  assert.throws(() => quota.check("a", "carbon", 301999), { retryAfter: 1 })
  assert.equal(quota.usage("a", 301999).windows[0].resetsAt, new Date(302000).toISOString())
  assert.equal(quota.usage("a", 302000).windows[0].used, undefined)
  quota.check("a", "carbon", 302000)
  assert.throws(() => quota.check("a", "neon", 302000), { retryAfter: 8 })
  quota.check("a", "neon", 310000)
})

describe("lib/acp-session.mjs unit & session lifecycle", () => {
  const previousStateDir = process.env.OPENCODE_ACP_STATE_DIR
  let stateDir
  before(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-acp-state-"))
    process.env.OPENCODE_ACP_STATE_DIR = stateDir
  })
  after(async () => {
    await resetSessionLedgerForTests()
    if (previousStateDir === undefined) delete process.env.OPENCODE_ACP_STATE_DIR
    else process.env.OPENCODE_ACP_STATE_DIR = previousStateDir
    fs.rmSync(stateDir, { recursive: true, force: true })
  })
  afterEach(async () => {
    for (const s of [...activeSessions]) {
      await s.stop()
    }
    await stopAllStandby()
    assert.equal(activeSessions.size, 0)
    assert.equal(standbyPool.size, 0)
  })

  it("shares quota deadlines across readers, ignores malformed markers and prunes only expired limits", () => {
    const a = "a".repeat(64)
    const b = "b".repeat(64)
    const dir = path.join(stateDir, "quota", a)
    const reader = new QuotaCooldowns()
    assert.equal(reader.usage(a, 0).windows.length, 1)
    const limit = classifyAcpError("429 retry-after: 15 private@example.test")
    new QuotaCooldowns().record(a, "gemini-4-neon", limit, 0)
    new QuotaCooldowns().record(a, "gemini-4-neon", classifyAcpError("429 retry-after: 5"), 0)
    new QuotaCooldowns().record(a, "carbon", classifyAcpError("Monthly allowance exhausted; resets in 5m"), 0)
    const files = fs.readdirSync(dir)
    assert.equal(files.length, 3)
    for (const name of files) {
      assert.doesNotMatch(name, /private/)
      assert.equal(fs.statSync(path.join(dir, name)).size, 0)
    }
    fs.writeFileSync(path.join(dir, "broken.limit"), "invalid")
    fs.writeFileSync(path.join(dir, "99999999999999-monthly.limit"), "")
    assert.equal(reader.usage(b, 1).windows[0].used, undefined)
    assert.equal(reader.usage(a, 1).windows[0].used, 100)
    const restarted = new QuotaCooldowns()
    restarted.refresh(a, 11000)
    assert.throws(() => restarted.check(a, "carbon", 11000), { retryAfter: 289 })
    assert.equal(restarted.usage(a, 11000).windows[1].resetsAt, new Date(15000).toISOString())
    assert.equal(reader.usage(a, 300000).windows.length, 1)
    assert.deepEqual(fs.readdirSync(dir).sort(), ["99999999999999-monthly.limit", "broken.limit"])
  })

  it("keeps anonymous and unwritable quota state in memory only", () => {
    const blocked = "c".repeat(64)
    fs.mkdirSync(path.join(stateDir, "quota"), { recursive: true })
    fs.writeFileSync(path.join(stateDir, "quota", blocked), "not a directory")
    for (const key of [blocked, "default"]) {
      const quota = new QuotaCooldowns()
      quota.record(key, "neon", classifyAcpError("429 retry-after: 10"), 0)
      assert.equal(quota.usage(key, 1).windows.length, 2)
      assert.equal(new QuotaCooldowns().usage(key, 1).windows.length, 1)
    }
  })

  it("classifies structured 402 failures and validates retryAfterMs before rounding", () => {
    const classify = (message, retryAfterMs, status = 402) => classifyAcpError({ message, rpcData: { status, retryAfterMs } })
    const monthly = "You've reached your monthly Google AI Ultra allowance in third-party apps."
    assert.equal(classify(monthly, 299999).retryAfter, undefined)
    assert.equal(classify(monthly, 300001).retryAfter, 301)
    assert.equal(classify(monthly + " It resets in 2h.", 15000).retryAfter, 7200)
    assert.equal(classify(monthly + " It resets in 2h.", 3600000).retryAfter, 3600)
    assert.equal(classify(monthly + " Retry in 30s. It resets in 1h 15 mins.", 30000).retryAfter, 4500)
    assert.equal(classify(monthly + " Retry-After: 7. Retry-After: 1200").retryAfter, 1200)
    assert.equal(classify("retry-after: 32 days", null, 429).retryAfter, undefined)
    assert.equal(classify("retry-after: 500 ms", null, 429).retryAfter, undefined)
    assert.equal(classify("Slow down", 1250, 429).retryAfter, 2)
    for (const ms of [NaN, Infinity, -1, 0, "5000", 32 * 86400000]) {
      assert.equal(classify("retry-after: 13", ms, 429).retryAfter, 13)
    }
    assert.equal(classify("Payment required", 900000).statusCode, 402)
    assert.equal(classify("This model or feature isn't available on the Google AI plan.", 900000).statusCode, 400)
    assert.equal(classify("Your Google account doesn't have an eligible Google AI plan.", 900000).statusCode, 403)
  })

  it("displays unknown monthly resets across readers without blocking or guessing a deadline", () => {
    const account = "d".repeat(64)
    const reader = new QuotaCooldowns()
    const error = classifyAcpError("Monthly allowance exhausted. Retry-After: 30")
    new QuotaCooldowns().record(account, "neon", error, 100)
    const card = reader.usage(account, 101).windows
    assert.deepEqual(card, [
      { name: "Monthly", display: "Used up", aside: true },
      { name: "Reset time", display: "Unknown", aside: true },
    ])
    reader.check(account, "neon", 101)
    reader.clearObservation(account, 99)
    assert.deepEqual(reader.usage(account, 102).windows, card)
    assert.deepEqual(reader.usage(account, 100 + 86400000).windows, [
      { name: "Monthly", display: "No allowance reported", aside: true },
    ])
  })

  it("does not resurrect unknown reset notices after a different host observed a deadline or success", () => {
    const account = "e".repeat(64)
    const unknown = classifyAcpError("Monthly allowance exhausted")
    const known = classifyAcpError("Monthly allowance exhausted. Resets in 5 minutes")
    const reader = new QuotaCooldowns()
    new QuotaCooldowns().record(account, "neon", unknown, 100)
    new QuotaCooldowns().record(account, "neon", known, 200)
    new QuotaCooldowns().record(account, "carbon", unknown, 300)
    assert.equal(reader.usage(account, 400).windows[0].used, 100)
    assert.equal(reader.usage(account, 300200).windows[0].display, "No allowance reported")
    new QuotaCooldowns().record(account, "carbon", unknown, 300201)
    assert.equal(reader.usage(account, 300202).windows[0].display, "Used up")
    new QuotaCooldowns().clearObservation(account, 300203)
    assert.equal(reader.usage(account, 300204).windows[0].display, "No allowance reported")
  })

  it("classifies ACP errors accurately into BridgeError HTTP status codes and retry headers", () => {
    const existing = new BridgeError(418, "teapot", "teapot_code")
    assert.equal(classifyAcpError(existing), existing)

    const empty = classifyAcpError("")
    assert.equal(empty.statusCode, 502)
    assert.equal(empty.code, "acp_error")

    for (const msg of [
      "not logged in",
      "Authentication required",
      "OAuth invalid_grant",
      "expired token",
      "Please sign in first",
      "Your Google AI Ultra plan sign-in expired. Run /connect to sign in with Google again.",
    ]) {
      const err = classifyAcpError(msg)
      assert.equal(err.statusCode, 401, `expected 401 for: ${msg}`)
      assert.equal(err.code, "auth_expired")
      assert.equal(err.noRetry, false)
      assert.equal(err.headers["X-Magpie-Sign-In"], "expired")
    }

    for (const msg of [
      "Account is disabled",
      "PERMISSION_DENIED: forbidden",
      "region not supported",
      "Your Google account doesn't have an eligible Google AI Ultra plan.",
      "Gemini API access isn't available in your region.",
    ]) {
      const err = classifyAcpError(msg)
      assert.equal(err.statusCode, 403, `expected 403 for: ${msg}`)
      assert.equal(err.code, "permission_error")
      assert.equal(err.noRetry, false)
      assert.match(err.message, /^google-ai-plan: /)
    }

    for (const msg of [
      "RESOURCE_EXHAUSTED",
      "HTTP 429",
      "Too Many Requests",
      "quota exceeded",
      "You've reached your monthly Google AI Ultra allowance in third-party apps. It resets in 2h 0m.",
      "Google is limiting requests right now. Retrying shortly.",
    ]) {
      const err = classifyAcpError(msg)
      assert.equal(err.statusCode, 429, `expected 429 for: ${msg}`)
      assert.equal(err.code, "rate_limit_error")
      assert.equal(err.noRetry, false)
      assert.match(err.message, /^google-ai-plan: /)
    }
    assert.equal(classifyAcpError("429 Too Many Requests: retry-after: 45").retryAfter, 45)
    assert.equal(classifyAcpError("429 retry after 2 minutes").retryAfter, 120)
    assert.equal(classifyAcpError("quota exhausted, resets after 2m").retryAfter, 120)
    assert.equal(classifyAcpError("quota exhausted, resets in 1h").retryAfter, 3600)
    assert.equal(classifyAcpError("quota exhausted, resets after 15s").retryAfter, 15)
    assert.equal(
      classifyAcpError("You've reached your monthly Google AI Ultra allowance in third-party apps. It resets in 2h 0m.").retryAfter,
      7200,
    )
    assert.equal(
      classifyAcpError("Monthly Google AI Ultra allowance reached (resets in 3d 4h).").retryAfter,
      3 * 86400 + 4 * 3600,
    )

    for (const msg of ["server overloaded", "503 Service Unavailable", "HTTP 529", "at capacity"]) {
      const err = classifyAcpError(msg)
      assert.equal(err.statusCode, 503, `expected 503 for: ${msg}`)
      assert.equal(err.code, "overloaded_error")
      assert.match(err.message, /^google-ai-plan: /)
    }

    for (const msg of [
      "INVALID_ARGUMENT: bad field",
      "prompt is too long",
      "context length exceeded",
      "This model or feature isn't available on the Google AI Ultra plan.",
    ]) {
      const err = classifyAcpError(msg)
      assert.equal(err.statusCode, 400, `expected 400 for: ${msg}`)
      assert.equal(err.code, "invalid_request_error")
      assert.equal(err.noRetry, true)
      assert.match(err.message, /^google-ai-plan: /)
    }

    const fallback = classifyAcpError(new Error("unexpected socket hangup"))
    assert.equal(fallback.statusCode, 502)
    assert.match(fallback.message, /^google-ai-plan: /)
    assert.equal(fallback.code, "acp_error")
  })

  it("handles missing sessionId on startup and synchronously reaps active sessions via reapAllSessionsSync", { timeout: 30_000 }, async () => {
    await withEnv({ MOCK_ACP_NO_SESSION_ID: "1" }, async () => {
      const badSession = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "missing-sess-id",
        workDir: "",
        instructions: "",
      })
      await assert.rejects(() => badSession.start(), /did not return a sessionId/)
      await badSession.stop()
      // Second stop() call is an idempotent no-op
      await badSession.stop()
    })

    const s1 = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "reap-1",
      workDir: "",
      instructions: "Reap test 1",
    })
    const s2 = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "reap-2",
      workDir: "",
      instructions: "Reap test 2",
    })
    await Promise.all([s1.start(), s2.start()])
    const dir1 = s1.workspaceDir
    const dir2 = s2.workspaceDir
    assert.equal(fs.existsSync(dir1), true)
    assert.equal(fs.existsSync(dir2), true)
    assert.equal(activeSessions.size, 2)

    reapAllSessionsSync()
    assert.equal(activeSessions.size, 0)
    assert.equal(fs.existsSync(dir1), false)
    assert.equal(fs.existsSync(dir2), false)

    // Calling stopSync again after reaping is safe
    s1.stopSync()
  })

  it("enforces localhost TCP control server authentication, malformed/unknown command rejection, and updateTools synchronization", { timeout: 30_000 }, async () => {
    const session = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "ctrl-sec",
      workDir: "",
      instructions: "",
      tools: [{ name: "InitialTool", description: "Init", inputSchema: { type: "object", properties: {} } }],
    })
    await session.start()
    assert.equal(session.mcpEnabled, true)
    assert.ok(session.controlPort > 0)

    // 1. Malformed JSON -> destroyed with no data
    const malformedOut = await rawControlSend(session.controlPort, "{not-json\n")
    assert.equal(malformedOut, "")

    // 2. Forged token -> destroyed with no data
    const unauthorizedOut = await rawControlSend(
      session.controlPort,
      JSON.stringify({ token: "wrong-token", kind: "list" }) + "\n",
    )
    assert.equal(unauthorizedOut, "")

    // 3. Unknown request kind -> destroyed with no data
    const unknownKindOut = await rawControlSend(
      session.controlPort,
      JSON.stringify({ token: session.controlToken, kind: "bogus" }) + "\n",
    )
    assert.equal(unknownKindOut, "")

    // 4. Valid list -> returns current tools
    const listOut = await rawControlSend(
      session.controlPort,
      JSON.stringify({ token: session.controlToken, kind: "list" }) + "\n",
    )
    const parsedList = JSON.parse(listOut.trim())
    assert.deepEqual(parsedList.result.tools.map(t => t.name), ["InitialTool"])

    // 5. Valid tool call when no turn is active -> -32000 No active turn
    const noTurnCallOut = await rawControlSend(
      session.controlPort,
      JSON.stringify({ token: session.controlToken, kind: "call", name: "InitialTool", arguments: {} }) + "\n",
    )
    const parsedCall = JSON.parse(noTurnCallOut.trim())
    assert.equal(parsedCall.error.code, -32000)
    assert.match(parsedCall.error.message, /No active turn/)

    // 6. updateTools returns false when tools have not changed
    const unchanged = await session.updateTools([
      { name: "InitialTool", description: "Init", inputSchema: { type: "object", properties: {} } },
    ])
    assert.equal(unchanged, false)

    // 7. updateTools with an unresponsive passive watcher still resolves cleanly after waitMs timeout
    // Close existing MCP watchers by simulating a passive watch socket after clearing watchSockets
    for (const s of [...session.watchSockets]) s.destroy()
    await waitFor(() => session.watchSockets.size === 0, { label: "clear watch sockets" })

    const passiveWatcher = net.createConnection({ host: "127.0.0.1", port: session.controlPort })
    let watchNotice = ""
    passiveWatcher.setEncoding("utf8")
    passiveWatcher.on("data", chunk => { watchNotice += chunk })
    await new Promise(resolve => passiveWatcher.once("connect", resolve))
    passiveWatcher.write(JSON.stringify({ token: session.controlToken, kind: "watch" }) + "\n")
    await waitFor(() => session.watchSockets.size === 1, { label: "passive watch registered" })

    const changed = await session.updateTools(
      [{ name: "UpdatedTool", description: "New", inputSchema: { type: "object", properties: {} } }],
      { waitMs: 50 },
    )
    assert.equal(changed, true)
    assert.match(watchNotice, /tools_changed/)
    passiveWatcher.destroy()
  })

  it("configures model and effort across minimal, low, empty efforts, and defaultEffort resets", { timeout: 30_000 }, async () => {
    const session = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "cfg-efforts",
      workDir: "",
      instructions: "",
    })
    await session.start()
    assert.equal(session.mcpEnabled, false)
    assert.equal(session.controlPort, 0)
    assert.equal(session.controlServer, null)
    assert.equal(await session.updateTools([]), false)
    await assert.rejects(
      () => session.updateTools([{ name: "LateTool", inputSchema: { type: "object", properties: {} } }]),
      /without MCP tools support/i,
    )

    // Flash-lite supports minimal -> thinkingEnabled: false picks "minimal"
    await session.configureModelAndEffort("gemini-3.5-flash-lite", { thinkingEnabled: false, effort: null })
    assert.equal(session.currentModel, "google-ai-plan/gemini-3.5-flash-lite")
    assert.equal(session.currentEffort, "minimal")

    // Gemini Helium supports minimal..xhigh -> preserves minimal, xhigh, and maps disabled thinking to minimal
    await session.configureModelAndEffort("gemini-helium", { thinkingEnabled: true, effort: "minimal" })
    assert.equal(session.currentModel, "google-ai-plan/gemini-helium")
    assert.equal(session.currentEffort, "minimal")
    await session.configureModelAndEffort("gemini-helium", { thinkingEnabled: true, effort: "xhigh" })
    assert.equal(session.currentEffort, "xhigh")
    await session.configureModelAndEffort("gemini-helium", { thinkingEnabled: false, effort: null })
    assert.equal(session.currentEffort, "minimal")

    // Carbon supports [low, medium, high] (no minimal) -> thinkingEnabled: false picks "low"
    await session.configureModelAndEffort("google-ai-plan/gemini-4-carbon", { thinkingEnabled: false, effort: null })
    assert.equal(session.currentModel, "google-ai-plan/gemini-4-carbon")
    assert.equal(session.currentEffort, "low")

    // Explicit xhigh on Carbon clamps to closest supported effort ("high")
    await session.configureModelAndEffort("gemini-4-carbon", { thinkingEnabled: true, effort: "xhigh" })
    assert.equal(session.currentEffort, "high")

    // Set explicit "low", then omit effort -> resets back to defaultEffort ("high")
    await session.configureModelAndEffort("gemini-4-carbon", { thinkingEnabled: true, effort: "low" })
    assert.equal(session.currentEffort, "low")
    await session.configureModelAndEffort("gemini-4-carbon", { thinkingEnabled: true, effort: null })
    assert.equal(session.currentEffort, "high")

    // Model with no effort options at all
    await session.configureModelAndEffort("gemini-no-effort", { thinkingEnabled: true, effort: "high" })
    assert.equal(session.currentModel, "google-ai-plan/gemini-no-effort")
    assert.deepEqual(session.supportedEfforts(), [])
  })

  it("maintains clean expectedMessages hygiene across empty state, unknown client RPCs, pre-aborted signals, failed turns, and mid-turn stop()", { timeout: 30_000 }, async () => {
    const session = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "turn-hygiene",
      workDir: "",
      instructions: "",
    })
    await session.start()

    // Fresh session with empty expectedMessages must NOT match an empty history array
    assert.equal(session.matchesIdlePrefix([]), false)
    assert.equal(session.matchesWaitingToolResults([]), false)

    // 1. Unknown client->bridge JSON-RPC request receives -32601 and completes turn cleanly
    const baseMsgs1 = [{ role: "user", content: "[TEST:UNKNOWN_CLIENT_RPC]" }]
    const sse1 = makeAnthropicSseController({
      model: "gemini-4-neon",
      inputTokens: 10,
      onFirstEvent: () => session.notifyStreamStarted(turn1),
    })
    const turn1 = session.startTurn([{ type: "text", text: "[TEST:UNKNOWN_CLIENT_RPC]" }], baseMsgs1, sse1)
    const ready1 = await turn1.stepReady
    assert.equal(ready1.ok, true)
    const parsed1 = await collectSseResponse(new Response(sse1.stream))
    assert.match(parsed1.text, /CLIENT_RPC_ERR code=-32601/)
    assert.equal(session.expectedMessages.length, 2)

    // Matching history now succeeds
    const validHistory = [
      ...baseMsgs1,
      { role: "assistant", content: [{ type: "text", text: parsed1.text }] },
    ]
    assert.equal(session.matchesIdlePrefix(validHistory), true)

    // 2. Failed turn resets expectedMessages to [] so dirty session cannot be falsely reused
    const sseErr = makeAnthropicSseController({
      model: "gemini-4-neon",
      inputTokens: 10,
      onFirstEvent: () => session.notifyStreamStarted(turnErr),
    })
    const turnErr = session.startTurn([{ type: "text", text: "[TEST:ERROR_400]" }], validHistory, sseErr)
    const readyErr = await turnErr.stepReady
    assert.equal(readyErr.ok, false)
    assert.equal(readyErr.error.statusCode, 400)
    assert.deepEqual(session.expectedMessages, [])
    assert.equal(session.matchesIdlePrefix([]), false)
    assert.equal(session.matchesIdlePrefix(validHistory), false)

    // 3. Pre-aborted AbortSignal cancels turn immediately
    const preAborted = new AbortController()
    preAborted.abort()
    const sseAbort = makeAnthropicSseController({
      model: "gemini-4-neon",
      inputTokens: 10,
    })
    const turnAbort = session.startTurn(
      [{ type: "text", text: "[TEST:SLOW_HOLD]" }],
      [{ role: "user", content: "hold" }],
      sseAbort,
      { signal: preAborted.signal },
    )
    await turnAbort.stepReady
    await waitFor(() => session.turn === null, { label: "pre-aborted turn cleared" })
    assert.deepEqual(session.expectedMessages, [])

    // 4. Calling session.stop() while a streaming turn is actively in flight emits overloaded_error and cleans up
    const sseStop = makeAnthropicSseController({
      model: "gemini-4-neon",
      inputTokens: 10,
      onFirstEvent: () => session.notifyStreamStarted(turnStop),
    })
    const turnStop = session.startTurn(
      [{ type: "text", text: "[TEST:SLOW_HOLD]" }],
      [{ role: "user", content: "[TEST:SLOW_HOLD]" }],
      sseStop,
    )
    const readyStop = await turnStop.stepReady
    assert.equal(readyStop.ok, true)
    await session.stop()
    const parsedStop = await collectSseResponse(new Response(sseStop.stream))
    assert.equal(parsedStop.errors[0]?.type, "overloaded_error")
    assert.match(parsedStop.errors[0]?.message || "", /Session closed/)
  })

  it("invalidates a cancelled session while keeping a responsive child alive", { timeout: 30_000 }, async () => {
    const proc = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "cancel-contract" })
    await proc.start()
    const sse = makeAnthropicSseController({ model: "gemini-4-neon" })
    const turn = proc.startTurn([{ type: "text", text: "[TEST:SLOW_CANCEL]" }], [{ role: "user", content: "slow" }], sse)
    await turn.stepReady
    const cancelled = proc.cancelTurn(turn)
    assert.equal(turn.cancelRequested, true)
    assert.equal(proc.historyInvalid, true)
    assert.deepEqual(proc.expectedMessages, [])
    await cancelled
    assert.equal(proc.turn, null)
    assert.equal(proc.dead, false)
    assert.equal(turn.done, true)
    assert.equal(sse.isClosed(), true)
    assert.equal(proc.matchesIdlePrefix([]), false)
  })

  it("stops a child that acknowledges cancel without settling the prompt", { timeout: 30_000 }, async () => {
    await withEnv({ MOCK_ACP_WEDGED_CANCEL: "1" }, async () => {
      const proc = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "wedged-cancel" })
      await proc.start()
      const sse = makeAnthropicSseController({ model: "gemini-4-neon" })
      const turn = proc.startTurn([{ type: "text", text: "[TEST:SLOW_CANCEL]" }], [{ role: "user", content: "slow" }], sse)
      await turn.stepReady
      await proc.cancelTurn(turn)
      assert.equal(proc.dead, true)
      assert.equal(proc.turn, null)
      assert.equal(proc.historyInvalid, true)
      assert.equal(activeSessions.has(proc), false)
    })
  })

  it("batches Windows process-tree cleanup before releasing isolated workspaces", () => {
    const first = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "reap-first" })
    const second = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "reap-second" })
    const calls = []
    const dirs = [first, second].map((proc, index) => {
      proc.child = { pid: 12340 + index }
      proc.workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-win-reap-"))
      return proc.workspaceDir
    })
    reapAllSessionsSync({
      platform: "win32",
      spawn(file, args) {
        assert.ok(dirs.every((dir) => fs.existsSync(dir)))
        calls.push([file, args])
      },
    })
    assert.deepEqual(calls, [["taskkill", ["/T", "/F", "/PID", "12340", "/PID", "12341"]]])
    assert.ok(dirs.every((dir) => !fs.existsSync(dir)))
    assert.equal(activeSessions.size, 0)
  })

  it("manages warm standby adoption, account isolation, crash fallback, TTL expiry, and synchronous reaping", { timeout: 30_000 }, async () => {
    // Default enablement: speculative standby defaults to off everywhere unless explicitly opted in via OPENCODE_ACP_STANDBY
    await withEnv({ OPENCODE_ACP_STANDBY: null }, () => {
      assert.equal(isStandbyEnabled(MOCK_ACP_PATH), false)
      assert.equal(isStandbyEnabled("/usr/local/bin/opencode"), false)
      assert.equal(isStandbyEnabled("C:\\Program Files\\opencode\\opencode.exe"), false)
      assert.equal(isStandbyEnabled(""), false)
    })
    for (const val of ["0", "false", "off", "no"]) {
      await withEnv({ OPENCODE_ACP_STANDBY: val }, () => {
        assert.equal(isStandbyEnabled("/usr/local/bin/opencode"), false)
      })
    }
    for (const val of ["1", "true", "on", "yes"]) {
      await withEnv({ OPENCODE_ACP_STANDBY: val }, () => {
        assert.equal(isStandbyEnabled(MOCK_ACP_PATH), true)
        assert.equal(isStandbyEnabled("/usr/local/bin/opencode"), true)
        assert.equal(isStandbyEnabled(""), false)
      })
    }

    await withEnv({ OPENCODE_ACP_STANDBY: "1" }, async () => {
      const findStandby = accountKey => [...standbyPool.values()].find(e => e.accountKey === accountKey)

      // 1a. Tier 2 adoption: same (instructions, workDir) standby without MCP upgraded to MCP reuses child PID and workspaceDir
      const ready1 = warmStandby(MOCK_ACP_PATH, null)
      assert.ok(ready1)
      assert.equal(standbyPool.size, 1)
      assert.equal(await ready1, true)
      const entry = findStandby("default")
      assert.ok(entry && entry.ready && entry.child?.pid)
      const warmPid = entry.child.pid
      const standbyDir = entry.workspaceDir
      assert.ok(standbyDir && fs.existsSync(standbyDir))

      const tools = [{ name: "Read", description: "Read file", inputSchema: { type: "object", properties: {} } }]
      const adopted = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "standby-adopt", tools })
      await adopted.start()
      assert.equal(standbyPool.size, 0)
      assert.equal(adopted.child.pid, warmPid, "adopted session must reuse standby child PID")
      assert.equal(adopted.workspaceDir, standbyDir, "Tier 2 adoption must reuse matching workspaceDir")
      assert.equal(adopted.standbyWorkspaceDir, null)

      // updateTools fast-path: same reference or identical JSON skips redundant control/update work
      await adopted.updateTools(tools)
      await adopted.updateTools(structuredClone(tools))

      await adopted.stop()
      assert.equal(fs.existsSync(standbyDir), false, "reused standby workspace must be removed after session stops")

      // 1b. Tier 1 adoption: profile-matched standby with MCP adopts child PID, workspaceDir, sessionId, and controlPort directly
      const tier1Profile = {
        instructions: "Tier 1 system prompt",
        workDir: "",
        model: "google-ai-plan/gemini-4-neon",
        effort: "medium",
        thinkingEnabled: true,
        mcpEnabled: true,
        tools,
      }
      assert.equal(await warmStandby(MOCK_ACP_PATH, null, tier1Profile), true)
      const tier1Entry = findStandby("default")
      assert.ok(tier1Entry && tier1Entry.ready && tier1Entry.sessionId && tier1Entry.controlHost?.port)
      const tier1Pid = tier1Entry.child.pid
      const tier1Dir = tier1Entry.workspaceDir
      const tier1SessionId = tier1Entry.sessionId
      const tier1ControlPort = tier1Entry.controlHost.port

      const updatedTools = [
        ...tools,
        { name: "Write", description: "Write file", inputSchema: { type: "object", properties: {} } },
      ]
      const tier1Proc = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "standby-tier1",
        instructions: tier1Profile.instructions,
        workDir: tier1Profile.workDir,
        tools: updatedTools,
        initialModel: tier1Profile.model,
      })
      await tier1Proc.start()
      assert.equal(tier1Proc.child.pid, tier1Pid, "Tier 1 must reuse standby child PID")
      assert.equal(tier1Proc.workspaceDir, tier1Dir, "Tier 1 must reuse standby workspaceDir")
      assert.equal(tier1Proc.sessionId, tier1SessionId, "Tier 1 must reuse pre-created sessionId")
      assert.equal(tier1Proc.controlPort, tier1ControlPort, "Tier 1 must reuse pre-started MCP control port")
      assert.deepEqual(tier1Proc.tools.map(t => t.name), ["Read", "Write"])
      await tier1Proc.stop()
      assert.equal(fs.existsSync(tier1Dir), false, "Tier 1 workspace must be removed on stop")

      // 1c. Tier 3 adoption: different instructions keeps standby child PID, creates fresh workspaceDir, and cleans both dirs on stop
      assert.equal(await warmStandby(MOCK_ACP_PATH, null, { instructions: "Prompt A" }), true)
      const tier3Entry = findStandby("default")
      const tier3Pid = tier3Entry.child.pid
      const tier3OldDir = tier3Entry.workspaceDir
      const tier3Proc = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "standby-tier3",
        instructions: "Prompt B",
      })
      await tier3Proc.start()
      assert.equal(tier3Proc.child.pid, tier3Pid, "Tier 3 must reuse standby child PID")
      assert.notEqual(tier3Proc.workspaceDir, tier3OldDir, "Tier 3 must allocate a fresh workspaceDir")
      assert.equal(tier3Proc.standbyWorkspaceDir, tier3OldDir, "Tier 3 must track old standby workspaceDir for cleanup")
      const tier3NewDir = tier3Proc.workspaceDir
      await tier3Proc.stop()
      assert.equal(fs.existsSync(tier3OldDir), false, "Tier 3 old standby workspace must be removed on stop")
      assert.equal(fs.existsSync(tier3NewDir), false, "Tier 3 new workspace must be removed on stop")

      // 2. Account isolation: standby warmed for profile A is not adopted by default account, and stopStandbyForAccount clears only A
      const profDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-standby-acct-"))
      try {
        const acctA = { profileId: "acct0001", dir: profDir }
        assert.equal(await warmStandby(MOCK_ACP_PATH, acctA), true)
        const entryA = findStandby("profile:acct0001")
        assert.ok(entryA?.child?.pid)
        const pidA = entryA.child.pid

        // Default account starts cold without stealing profile:acct0001's standby
        const defProc = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "standby-default" })
        await defProc.start()
        assert.notEqual(defProc.child.pid, pidA)
        assert.ok(findStandby("profile:acct0001"))
        await defProc.stop()

        // Profile A adopts its own standby
        await inAccount(acctA, async () => {
          const procA = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "standby-acctA" })
          await procA.start()
          assert.equal(procA.child.pid, pidA)
          await procA.stop()
        })

        // stopStandbyForAccount stops only that account's standby
        await Promise.all([
          warmStandby(MOCK_ACP_PATH, acctA),
          warmStandby(MOCK_ACP_PATH, null),
        ])
        await stopStandbyForAccount("profile:acct0001")
        assert.equal(findStandby("profile:acct0001"), undefined)
        const entryDef = findStandby("default")
        assert.ok(entryDef?.child?.pid)

        // 3. Crashed standby falls back seamlessly to cold start
        entryDef.child.kill("SIGKILL")
        await waitFor(() => entryDef.dead, 2000)
        const fallbackProc = new OpencodeAcpSession({ cliPath: MOCK_ACP_PATH, convKey: "standby-fallback" })
        await fallbackProc.start()
        assert.equal(fallbackProc.dead, false)
        await fallbackProc.stop()

        // 4. TTL expiry cleans up idle standby automatically
        await withEnv({ OPENCODE_ACP_STANDBY_TTL_MS: "60" }, async () => {
          assert.equal(await warmStandby(MOCK_ACP_PATH, null), true)
          const expiring = findStandby("default")
          assert.ok(expiring)
          await waitFor(() => standbyPool.size === 0 && expiring.dead, 2000)
          assert.equal(standbyPool.size, 0)
        })

        // 5. reapAllSessionsSync reaps standby processes and cleans standby workspace dirs
        assert.equal(await warmStandby(MOCK_ACP_PATH, null), true)
        const toReap = findStandby("default")
        assert.ok(toReap)
        const reapDir = toReap.workspaceDir
        reapAllSessionsSync()
        assert.equal(standbyPool.size, 0)
        assert.equal(toReap.dead, true)
        assert.equal(fs.existsSync(reapDir), false)
      } finally {
        fs.rmSync(profDir, { recursive: true, force: true })
      }
    })
  })

  it("supports persistent multiplexed MCP control channel (hello, list, list_done, call, cancel) and configurable batch window", { timeout: 30_000 }, async () => {
    await withEnv({ OPENCODE_ACP_TOOL_BATCH_MS: "5" }, async () => {
      const tools = [{ name: "Ping", description: "Ping tool", inputSchema: { type: "object", properties: {} } }]
      const session = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "mux-control",
        tools,
        enableMcp: true,
      })
      await session.start()
      const muxSock = net.createConnection(session.controlPort, "127.0.0.1")
      muxSock.setEncoding("utf8")
      const incoming = []
      const waiters = []
      let buf = ""
      muxSock.on("data", chunk => {
        buf += chunk
        let nl
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          const msg = JSON.parse(line)
          if (waiters.length > 0) waiters.shift()(msg)
          else incoming.push(msg)
        }
      })
      const nextMsg = () => incoming.length > 0
        ? Promise.resolve(incoming.shift())
        : new Promise(resolve => waiters.push(resolve))

      try {
        await new Promise((resolve, reject) => {
          muxSock.once("connect", resolve)
          muxSock.once("error", reject)
        })
        muxSock.write(JSON.stringify({ token: session.controlToken, kind: "watch", mux: true }) + "\n")
        const hello = await nextMsg()
        assert.deepEqual(hello, { event: "hello", mux: true })

        // Multiplexed tools/list over the persistent watch socket
        muxSock.write(JSON.stringify({ id: 1, kind: "list" }) + "\n")
        const listRes = await nextMsg()
        assert.equal(listRes.id, 1)
        assert.deepEqual(listRes.result.tools.map(t => t.name), ["Ping"])

        // Deterministic list_done resolves updateTools promptly
        const nextTools = [
          ...tools,
          { name: "Pong", description: "Pong tool", inputSchema: { type: "object", properties: {} } },
        ]
        const updatePromise = session.updateTools(nextTools, { waitMs: 1000 })
        const changed = await nextMsg()
        assert.deepEqual(changed, { event: "tools_changed" })
        muxSock.write(JSON.stringify({ id: 2, kind: "list" }) + "\n")
        const listRes2 = await nextMsg()
        assert.deepEqual(listRes2.result.tools.map(t => t.name), ["Ping", "Pong"])
        muxSock.write(JSON.stringify({ kind: "list_done" }) + "\n")
        assert.equal(await updatePromise, true)

        // Multiplexed call with no active turn returns structured error on same socket
        muxSock.write(JSON.stringify({ id: 3, kind: "call", name: "Ping", arguments: {} }) + "\n")
        const noTurn = await nextMsg()
        assert.equal(noTurn.id, 3)
        assert.equal(noTurn.error.code, -32000)

        // Multiplexed cancel removes an in-flight waiting call cleanly without closing the mux socket
        const sse = makeAnthropicSseController({ model: "gemini-4-neon", inputTokens: 1, mode: "json" })
        const turn = session.startTurn([{ type: "text", text: "[[SLEEP:300]]" }], [{ role: "user", content: "wait" }], sse)
        muxSock.write(JSON.stringify({ id: 4, kind: "call", name: "Ping", arguments: { x: 1 } }) + "\n")
        await waitFor(() => turn.waitingCalls.size === 1, 1000)
        muxSock.write(JSON.stringify({ id: 4, kind: "cancel" }) + "\n")
        await waitFor(() => turn.waitingCalls.size === 0, 1000)
        assert.equal(muxSock.destroyed, false, "cancel must keep persistent mux socket open")
        await session.cancelTurn(turn)
      } finally {
        muxSock.destroy()
        await session.stop()
      }
    })
  })

  it("discards shared worker stderr and clears toolsListResponse caches on updateTools and stop", { timeout: 30_000 }, async () => {
    const toolsA = [{ name: "ToolA", description: "Tool A", inputSchema: { type: "object", properties: {} } }]
    const toolsB = [{ name: "ToolB", description: "Tool B", inputSchema: { type: "object", properties: {} } }]
    const session = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "mem-trim",
      tools: toolsA,
      enableMcp: true,
    })
    await session.start()

    const queryListOnce = () =>
      new Promise((resolve, reject) => {
        const sock = net.createConnection(session.controlPort, "127.0.0.1")
        sock.setEncoding("utf8")
        let data = ""
        sock.on("error", reject)
        sock.on("connect", () => {
          sock.write(JSON.stringify({ token: session.controlToken, kind: "list" }) + "\n")
        })
        sock.on("data", chunk => {
          data += chunk
          if (data.includes("\n")) {
            sock.destroy()
            resolve(JSON.parse(data.trim()))
          }
        })
      })

    try {
      await queryListOnce()
      assert.ok(typeof session.toolsListResponse === "string" && session.toolsListResponse.includes("ToolA"))

      await session.updateTools(toolsB, { waitMs: 0 })
      assert.equal(session.toolsListResponse, null, "updateTools must clear cached toolsListResponse")
      assert.equal(session.controlHost?.toolsListResponse, null, "updateTools must clear controlHost toolsListResponse")

      await queryListOnce()
      assert.ok(typeof session.toolsListResponse === "string" && session.toolsListResponse.includes("ToolB"))

      assert.ok(!session.worker.child.stderr)
    } finally {
      await session.stop()
    }
    assert.equal(session.toolsListResponse, null, "stop() must clear toolsListResponse")
    assert.equal(session.toolsJson, null, "stop() must clear toolsJson")
  })

  it("multiplexes concurrent same-account sessions inside one shared AcpProcess with isolated system prompts, separates distinct accounts, and cleans up worker on last release", { timeout: 30_000 }, async () => {
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-mux-acct-"))
    const acctOther = { profileId: "acctmux2", dir: profDir }
    const s1 = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "mux-a",
      instructions: "SYSTEM_ALPHA",
      enableMcp: false,
    })
    const s2 = new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "mux-b",
      instructions: "SYSTEM_BETA",
      enableMcp: false,
    })
    const sOther = await inAccount(acctOther, () => new OpencodeAcpSession({
      cliPath: MOCK_ACP_PATH,
      convKey: "mux-other",
      instructions: "SYSTEM_OTHER",
      enableMcp: false,
    }))

    try {
      await Promise.all([
        s1.start(),
        s2.start(),
        inAccount(acctOther, () => sOther.start()),
      ])

      assert.equal(s1.child?.pid, s2.child?.pid, "same-account sessions must share one opencode acp worker process")
      assert.notEqual(s1.sessionId, s2.sessionId, "shared worker must issue distinct sessionIds")
      assert.notEqual(s1.child?.pid, sOther.child?.pid, "different accounts must use isolated worker processes")
      assert.equal(workerPool.size, 2)

      const workerDirShared = s1.worker.workerDir
      assert.ok(workerDirShared && fs.existsSync(workerDirShared))

      const runEcho = async session => {
        const sse = makeAnthropicSseController({ model: "gemini-4-neon", inputTokens: 1 })
        const turn = session.startTurn([{ type: "text", text: "[TEST:ECHO_SYSTEM]" }], [{ role: "user", content: "[TEST:ECHO_SYSTEM]" }], sse)
        const [parsed] = await Promise.all([
          collectSseResponse(new Response(sse.stream)),
          turn.promptPromise,
        ])
        return parsed.text
      }

      const [out1, out2, outOther] = await Promise.all([runEcho(s1), runEcho(s2), runEcho(sOther)])
      assert.ok(out1.includes("SYS=SYSTEM_ALPHA") && out1.includes(`SESSION=${s1.sessionId}`))
      assert.ok(out2.includes("SYS=SYSTEM_BETA") && out2.includes(`SESSION=${s2.sessionId}`))
      assert.ok(outOther.includes("SYS=SYSTEM_OTHER") && outOther.includes(`SESSION=${sOther.sessionId}`))

      // Stopping s1 must keep s2 alive on the same shared worker
      await s1.stop()
      assert.equal(s2.dead, false)
      assert.equal(workerPool.size, 2)
      const out2After = await runEcho(s2)
      assert.ok(out2After.includes("SYS=SYSTEM_BETA"))

      // Stopping s2 (last holder for default account) must dispose the shared worker and remove its workerDir
      await s2.stop()
      assert.equal(workerPool.size, 1)
      assert.equal(fs.existsSync(workerDirShared), false, "disposed worker must delete its neutral workerDir")

      await sOther.stop()
      assert.equal(workerPool.size, 0)
    } finally {
      await Promise.allSettled([s1.stop(), s2.stop(), sOther.stop(), stopAllWorkers()])
      fs.rmSync(profDir, { recursive: true, force: true })
    }
  })

  it("auto-selects in-process HTTP MCP when agentCapabilities.mcpCapabilities.http is true and honors OPENCODE_ACP_MCP_TRANSPORT=stdio fallback", { timeout: 30_000 }, async () => {
    const toolsA = [{ name: "Read", description: "Read file", inputSchema: { type: "object", properties: { path: { type: "string" } } } }]
    const toolsB = [
      ...toolsA,
      { name: "Grep", description: "Search", inputSchema: { type: "object", properties: { pattern: { type: "string" } } } },
    ]

    await withEnv({ MOCK_ACP_HTTP_MCP: "1", OPENCODE_ACP_MCP_TRANSPORT: null }, async () => {
      const sHttp = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "http-mcp-auto",
        tools: toolsA,
        enableMcp: true,
      })
      try {
        await sHttp.start()
        assert.equal(sHttp.worker?.supportsHttpMcp, true)
        assert.ok(sHttp.httpMcpRoute, "HTTP MCP route must be mounted when worker supports HTTP MCP")
        assert.equal(sHttp.controlServer, null, "TCP stdio controlServer must not be created when using HTTP MCP")
        assert.equal(getHttpMcpStats().routes, 1)

        // Dynamic updateTools over HTTP MCP SSE notifications/tools/list_changed
        const synced = await sHttp.updateTools(toolsB, { waitMs: 1500 })
        assert.equal(synced, true, "updateTools must synchronize over HTTP MCP SSE")

        const sse = makeAnthropicSseController({ model: "gemini-4-neon", inputTokens: 1 })
        const turn = sHttp.startTurn([{ type: "text", text: "hello http mcp" }], [{ role: "user", content: "hello http mcp" }], sse)
        const [parsed] = await Promise.all([
          collectSseResponse(new Response(sse.stream)),
          turn.promptPromise,
        ])
        assert.ok(parsed.text.includes("tools=[Read,Grep]"), `expected updated tools over HTTP MCP, got: ${parsed.text}`)
      } finally {
        await sHttp.stop()
      }
      assert.equal(getHttpMcpStats().routes, 0)
      assert.equal(getHttpMcpStats().listening, false)
    })

    // Forced stdio fallback even when worker advertises HTTP MCP
    await withEnv({ MOCK_ACP_HTTP_MCP: "1", OPENCODE_ACP_MCP_TRANSPORT: "stdio" }, async () => {
      const sStdio = new OpencodeAcpSession({
        cliPath: MOCK_ACP_PATH,
        convKey: "http-mcp-fallback",
        tools: toolsA,
        enableMcp: true,
      })
      try {
        await sStdio.start()
        assert.equal(sStdio.worker?.supportsHttpMcp, true)
        assert.equal(sStdio.httpMcpRoute, null, "OPENCODE_ACP_MCP_TRANSPORT=stdio must force stdio transport")
        assert.ok(sStdio.controlServer, "stdio fallback must mount TCP controlServer")
      } finally {
        await sStdio.stop()
      }
    })
  })

})
