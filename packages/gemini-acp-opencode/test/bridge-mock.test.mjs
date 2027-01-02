import { after, afterEach, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import pluginDefault, {
  conversationKey,
  OpencodeAcpBridgePlugin,
  PROVIDER_ID,
  PROVIDER_NAME,
  resetBridgeStateForTests,
  resolveModelSpec,
} from "../index.mjs"
import { activeSessions, standbyPool, workerPool } from "../lib/acp-session.mjs"
import { getHttpMcpStats } from "../lib/mcp-http.mjs"
import { isKeptProfileId } from "../lib/accounts.mjs"
import { listCachedAccountCatalogs, removeDirSafe } from "../lib/opencode-cli.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MOCK_CLI = path.join(__dirname, "fixtures", "mock-opencode-acp.mjs")

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

async function readSseEvents(response) {
  const text = await response.text()
  const events = []
  let currentEvent = ""
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim()
    } else if (line.startsWith("data:")) {
      const raw = line.slice(5).trim()
      if (!raw) continue
      events.push({ event: currentEvent, data: JSON.parse(raw) })
    }
  }
  return events
}

describe("OpencodeAcpBridgePlugin mock ACP integration", () => {
  let tmpDir
  let logFile
  let cacheFile
  let defaultAccountsDir
  let prevBin
  let prevCache
  let prevLog
  let prevSignedOut
  let prevAuthStderrFail
  let prevCatalogFail

  const previousStateDir = process.env.OPENCODE_ACP_STATE_DIR
  const previousAccountsDir = process.env.OPENCODE_ACP_ACCOUNTS_DIR
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-bridge-test-"))
    logFile = path.join(tmpDir, "mock-acp.jsonl")
    cacheFile = path.join(tmpDir, "catalog-cache.json")
    defaultAccountsDir = path.join(tmpDir, "accounts")
    prevBin = process.env.OPENCODE_ACP_BIN
    prevCache = process.env.OPENCODE_ACP_CATALOG_CACHE
    prevLog = process.env.MOCK_ACP_LOG
    prevSignedOut = process.env.MOCK_ACP_SIGNED_OUT
    prevAuthStderrFail = process.env.MOCK_ACP_AUTH_STDERR_FAIL
    prevCatalogFail = process.env.MOCK_ACP_CATALOG_FAIL

    process.env.OPENCODE_ACP_STATE_DIR = path.join(tmpDir, "state")
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
    process.env.OPENCODE_ACP_BIN = MOCK_CLI
    process.env.OPENCODE_ACP_CATALOG_CACHE = cacheFile
    process.env.MOCK_ACP_LOG = logFile
    delete process.env.MOCK_ACP_SIGNED_OUT
    delete process.env.MOCK_ACP_AUTH_STDERR_FAIL
    delete process.env.MOCK_ACP_CATALOG_FAIL
  })

  afterEach(async () => {
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
    process.env.OPENCODE_ACP_BIN = MOCK_CLI
    delete process.env.MOCK_ACP_SIGNED_OUT
    delete process.env.MOCK_ACP_AUTH_STDERR_FAIL
    delete process.env.MOCK_ACP_CATALOG_FAIL
    delete process.env.MOCK_OAUTH_START_FAIL
    delete process.env.MOCK_OAUTH_NO_INTEGRATION
    delete process.env.OPENCODE_ACP_IDLE_TTL_MS
    delete process.env.OPENCODE_ACP_STANDBY
    delete process.env.OPENCODE_ACP_MAX_PROCS
    delete process.env.OPENCODE_ACP_MAX_TOTAL_PROCS
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile)
    await removeDirSafe(defaultAccountsDir)
    assert.equal(standbyPool.size, 0, "all standby sessions should be cleaned up after each test")
    assert.equal(activeSessions.size, 0, "all ACP sessions should be cleaned up after each test")
  })

  after(async () => {
    if (previousStateDir === undefined) delete process.env.OPENCODE_ACP_STATE_DIR
    else process.env.OPENCODE_ACP_STATE_DIR = previousStateDir
    if (previousAccountsDir === undefined) delete process.env.OPENCODE_ACP_ACCOUNTS_DIR
    else process.env.OPENCODE_ACP_ACCOUNTS_DIR = previousAccountsDir
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    if (prevBin === undefined) delete process.env.OPENCODE_ACP_BIN
    else process.env.OPENCODE_ACP_BIN = prevBin
    if (prevCache === undefined) delete process.env.OPENCODE_ACP_CATALOG_CACHE
    else process.env.OPENCODE_ACP_CATALOG_CACHE = prevCache
    if (prevLog === undefined) delete process.env.MOCK_ACP_LOG
    else process.env.MOCK_ACP_LOG = prevLog
    if (prevSignedOut === undefined) delete process.env.MOCK_ACP_SIGNED_OUT
    else process.env.MOCK_ACP_SIGNED_OUT = prevSignedOut
    if (prevAuthStderrFail === undefined) delete process.env.MOCK_ACP_AUTH_STDERR_FAIL
    else process.env.MOCK_ACP_AUTH_STDERR_FAIL = prevAuthStderrFail
    if (prevCatalogFail === undefined) delete process.env.MOCK_ACP_CATALOG_FAIL
    else process.env.MOCK_ACP_CATALOG_FAIL = prevCatalogFail
    await removeDirSafe(tmpDir)
  })

  it("handles auth discovery, signed-out failure, model catalog refresh, config hook, and resolveModelSpec", { timeout: 30_000 }, async () => {
    assert.equal(PROVIDER_ID, "google-ai-plan")
    assert.equal(PROVIDER_NAME, "Google AI Plan (OpenCode)")
    assert.equal(pluginDefault.id, PROVIDER_ID)
    const plugin = await OpencodeAcpBridgePlugin()
    assert.equal(plugin.auth.provider, PROVIDER_ID)
    assert.equal(plugin.auth.icon, undefined)
    const pkgJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"))
    assert.equal(pkgJson.magpie.icon, undefined)
    assert.equal(pkgJson.magpie.maxConcurrency, 3)
    assert.equal(plugin.auth.cli.installed(), true)
    const loaderClient = await plugin.auth.loader()
    assert.equal(loaderClient.baseURL, "google-ai-plan://local")
    assert.equal(loaderClient.apiKey, "google-ai-plan")
    assert.equal(standbyPool.size, 0)

    // Verify config() hook populates default provider metadata while preserving overrides
    const cfg = {}
    await plugin.config(cfg)
    assert.equal(cfg.provider[PROVIDER_ID].name, PROVIDER_NAME)
    assert.equal(cfg.provider[PROVIDER_ID].npm, "@ai-sdk/anthropic")
    const customCfg = { provider: { [PROVIDER_ID]: { name: "Custom Label", extra: 1 } } }
    await plugin.config(customCfg)
    assert.equal(customCfg.provider[PROVIDER_ID].name, "Custom Label")
    assert.equal(customCfg.provider[PROVIDER_ID].extra, 1)

    // Signed-out path falls back directly to browser OAuth (with prompt=select_account)
    process.env.MOCK_ACP_SIGNED_OUT = "1"
    process.env.MOCK_OAUTH_PENDING_POLLS = "0"
    const failedAuth = await plugin.auth.methods[0].authorize()
    assert.equal(failedAuth.method, "auto")
    assert.equal(new URL(failedAuth.url).searchParams.get("prompt"), "select_account")
    const failedCb = await failedAuth.callback()
    assert.equal(failedCb.type, "failed")
    assert.match(failedCb.error, /no Google AI plan credentials/i)
    delete process.env.MOCK_OAUTH_PENDING_POLLS

    // Signed-out OAuth start failure propagates cleanly
    process.env.MOCK_OAUTH_START_FAIL = "1"
    const startFailAuth = await plugin.auth.methods[0].authorize()
    const startFailCb = await startFailAuth.callback()
    assert.equal(startFailCb.type, "failed")
    assert.match(startFailCb.error, /Simulated OAuth start failure/i)
    delete process.env.MOCK_OAUTH_START_FAIL

    // Signed-out with explicit auth CLI stderr error
    process.env.MOCK_ACP_AUTH_STDERR_FAIL = "1"
    const stderrAuth = await plugin.auth.methods[0].authorize()
    const stderrCb = await stderrAuth.callback()
    assert.equal(stderrCb.type, "failed")
    assert.match(stderrCb.error, /keyring locked/)
    delete process.env.MOCK_ACP_AUTH_STDERR_FAIL

    // Signed-in success path
    delete process.env.MOCK_ACP_SIGNED_OUT
    const okAuth = await plugin.auth.methods[0].authorize()
    assert.equal(okAuth.method, "auto")
    const cb = await okAuth.callback()
    assert.equal(cb.type, "success")
    assert.equal(cb.key, "google-ai-plan")
    assert.equal(cb.metadata?.email, "test-user@example.com")

    const models = await plugin.provider.models({}, { refresh: true })
    assert.ok(models["gemini-helium"])
    assert.equal(models["gemini-helium"].name, "Gemini Helium")
    assert.deepEqual(Object.keys(models["gemini-helium"].variants), ["minimal", "low", "medium", "high", "xhigh"])
    assert.ok(models["gemini-4-neon"])
    assert.equal(models["gemini-4-neon"].api.url, "google-ai-plan://local")
    assert.ok(models["gemini-4-carbon"])
    assert.ok(models["gemini-3.5-flash-lite"])
    assert.ok(models["gemini-no-effort"])
    assert.equal(models["gpt-5"], undefined)
    assert.equal(models[Symbol.for("magpie.fellBack")], undefined)
    assert.deepEqual(Object.keys(models["gemini-4-neon"].variants), ["low", "medium", "high", "xhigh"])
    assert.deepEqual(Object.keys(models["gemini-4-carbon"].variants), ["low", "medium", "high"])
    assert.equal(models["gemini-no-effort"].variants, undefined)
    assert.equal(models["gemini-no-effort"].reasoning, undefined)

    const spec = resolveModelSpec(
      { models: [{ id: "gemini-4-neon", acpId: "google-ai-plan/gemini-4-neon" }] },
      "google-ai-plan/gemini-4-neon-low[1m]",
    )
    assert.equal(spec.model.id, "gemini-4-neon")
    assert.equal(spec.suffixEffort, "low")

    // Unknown custom model ID synthesizes google-ai-plan/<id>, and empty ID falls back to catalog[0]
    const customSpec = resolveModelSpec(null, "google-ai-plan/gemini-experimental")
    assert.equal(customSpec.model.id, "gemini-experimental")
    assert.equal(customSpec.model.acpId, "google-ai-plan/gemini-experimental")
    const emptySpec = resolveModelSpec(null, "")
    assert.equal(emptySpec.model.id, "gemini-helium")
  })

  it("handles missing opencode CLI, catalog fallback markers, background warming(), and disk catalog cache reuse", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    // Isolate PATH + OPENCODE_ACP_BIN so findOpencodeCli() returns null if no global install in standard dirs,
    // or test catalog probe failure fallback directly via MOCK_ACP_CATALOG_FAIL
    process.env.MOCK_ACP_CATALOG_FAIL = "1"
    const fallbackModels = await plugin.provider.models({}, { refresh: false })
    assert.equal(fallbackModels[Symbol.for("magpie.fellBack")], true)
    assert.ok(fallbackModels["gemini-4-neon"])
    const warm = plugin.provider.warming()
    if (warm) await warm

    // Explicit refresh failure populates fellBackWhy with the error message
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    const refreshFailed = await plugin.provider.models({}, { refresh: true })
    assert.equal(refreshFailed[Symbol.for("magpie.fellBack")], true)
    assert.match(refreshFailed[Symbol.for("magpie.fellBackWhy")], /Catalog probe failed/)

    // Disk cache hit loads models without marking fellBack
    delete process.env.MOCK_ACP_CATALOG_FAIL
    await plugin.provider.models({}, { refresh: true })
    assert.equal(fs.existsSync(cacheFile), true)

    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    process.env.MOCK_ACP_CATALOG_FAIL = "1"
    const fromDisk = await plugin.provider.models({}, { refresh: false })
    assert.equal(fromDisk[Symbol.for("magpie.fellBack")], undefined)
    assert.ok(fromDisk["gemini-3.5-flash-lite"])

    // Verify count_tokens still works regardless of catalog state
    const countResp = await client.fetch(new URL("http://google-ai-plan.local/v1/messages/count-tokens"), {
      method: "POST",
      body: Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "ping" }] })),
    })
    assert.equal(countResp.status, 200)
  })

  it("serves /v1/messages/count_tokens locally and validates malformed JSON / body / Request & tuple-header inputs", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    const bad = await client.fetch("http://google-ai-plan.local/v1/messages/count_tokens", {
      method: "POST",
      body: JSON.stringify({ invalid: true }),
    })
    assert.equal(bad.status, 400)

    const badJsonCount = await client.fetch("http://google-ai-plan.local/v1/messages/count_tokens", {
      method: "POST",
      body: "{corrupt",
    })
    assert.equal(badJsonCount.status, 400)

    const good = await client.fetch("http://google-ai-plan.local/v1/messages/count_tokens?beta=true", {
      method: "POST",
      body: JSON.stringify({
        system: "Be brief.",
        messages: [{ role: "user", content: "Hello world!" }],
      }),
    })
    assert.equal(good.status, 200)
    const data = await good.json()
    assert.ok(Number.isInteger(data.input_tokens) && data.input_tokens > 0)
    assert.equal(readJsonLines(logFile).length, 0)

    // Invalid /v1/messages payloads -> 400
    const badMsgJson = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: "{bad-json",
    })
    assert.equal(badMsgJson.status, 400)

    const emptyMsgs = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", messages: [] }),
    })
    assert.equal(emptyMsgs.status, 400)

    // Request object input + tuple headers + Uint8Array body
    const reqObj = new Request("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: new Headers({ "x-magpie-session": "req-obj-sess" }),
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "From Request object" }],
      }),
    })
    const rReq = await client.fetch(reqObj, {
      headers: [["x-magpie-subagent", "sub-tuple"], ["x-magpie-effort", "medium"]],
    })
    assert.equal(rReq.status, 200)
    const mReq = await rReq.json()
    assert.match(mReq.content.find(b => b.type === "text")?.text || "", /effort=medium/)

    const rBytes = await client.fetch(new URL("http://google-ai-plan.local/v1/messages"), {
      method: "POST",
      headers: { "x-magpie-session": "uint8-sess" },
      body: new TextEncoder().encode(
        JSON.stringify({
          model: "gemini-3.5-flash-lite",
          stream: false,
          thinking: { type: "disabled" },
          messages: [{ role: "user", content: "From Uint8Array" }],
        }),
      ),
    })
    assert.equal(rBytes.status, 200)
    const mBytes = await rBytes.json()
    assert.match(mBytes.content.find(b => b.type === "text")?.text || "", /effort=minimal/)
  })

  it("reuses idle sessions across turns, strips thinking in prefix matching, syncs updated tools, and resets default effort", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models(undefined, { refresh: true })
    const client = await plugin.auth.loader()
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    const headers = {
      "Content-Type": "application/json",
      "x-magpie-session": "sess-reuse-1",
      "x-magpie-work-dir": "C:\\project",
    }

    // Turn 1: explicit low effort, tool [Alpha]
    const turn1Messages = [{ role: "user", content: "First question" }]
    const r1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { ...headers, "x-magpie-effort": "low" },
      body: JSON.stringify({
        model: "google-ai-plan/gemini-4-neon",
        stream: false,
        system: "Main coding agent prompt",
        tools: [{ name: "Alpha", description: "Tool A", input_schema: { type: "object", properties: {} } }],
        messages: turn1Messages,
      }),
    })
    assert.equal(r1.status, 200)
    const m1 = await r1.json()
    assert.equal(m1.stop_reason, "end_turn")
    const text1 = m1.content.find(b => b.type === "text")?.text || ""
    assert.match(text1, /effort=low/)
    assert.match(text1, /tools=\[Alpha\]/)
    assert.ok(m1.content.some(b => b.type === "thinking"))

    // Auxiliary request (e.g., title generator with different system prompt) must NOT evict main session
    const auxResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "google-ai-plan/gemini-4-carbon",
        stream: false,
        system: "Generate a 3-word title.",
        messages: turn1Messages,
      }),
    })
    assert.equal(auxResp.status, 200)
    assert.notEqual(
      conversationKey({ messages: turn1Messages }, "sess-reuse-1", "C:\\project", "Main coding agent prompt"),
      conversationKey({ messages: turn1Messages }, "sess-reuse-1", "C:\\project", "Generate a 3-word title."),
    )

    // Turn 2 on main session: client strips `thinking` block from assistant history, omits effort (should reset to high!), and changes tools to [Alpha, Beta]
    const strippedAssistantContent = m1.content.filter(b => b.type !== "thinking")
    const turn2Messages = [
      ...turn1Messages,
      { role: "assistant", content: strippedAssistantContent },
      { role: "user", content: "Second question" },
    ]
    const r2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "google-ai-plan/gemini-4-neon",
        stream: false,
        system: "Main coding agent prompt",
        tools: [
          { name: "Alpha", description: "Tool A", input_schema: { type: "object", properties: {} } },
          { name: "Beta", description: "Tool B", input_schema: { type: "object", properties: {} } },
        ],
        messages: turn2Messages,
      }),
    })
    assert.equal(r2.status, 200)
    const m2 = await r2.json()
    const text2 = m2.content.find(b => b.type === "text")?.text || ""
    assert.match(text2, /effort=high/, "omitting effort on reused session must reset effort back to model default (high)")
    assert.match(text2, /tools=\[Alpha,Beta\]/, "updated tools must synchronize before second prompt runs")

    const logs = readJsonLines(logFile)
    const createdSessions = logs.filter(e => e.event === "session_new")
    assert.equal(createdSessions.length, 2, "expected 1 main session + 1 auxiliary title session")
    const mainSessionId = createdSessions[0].sessionId
    const mainPrompts = logs.filter(e => e.event === "session_prompt" && e.sessionId === mainSessionId)
    assert.equal(mainPrompts.length, 2, "main session should have handled both turns without respawning")
  })

  it("bridges parallel MCP tool calls with multimodal tool_result blocks, error flags, and extra user context blocks", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const headers = {
      "Content-Type": "application/json",
      "x-magpie-session": "sess-parallel-tools",
    }
    const tools = [
      { name: "Read", input_schema: { type: "object", properties: { path: { type: "string" } } } },
      { name: "Grep", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
    ]

    const userMsg = { role: "user", content: "Please run [TEST:PARALLEL_TOOLS]" }
    const step1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: [userMsg] }),
    })
    assert.equal(step1.status, 200)
    const msg1 = await step1.json()
    assert.equal(msg1.stop_reason, "tool_use")
    const toolUses = msg1.content.filter(b => b.type === "tool_use")
    assert.equal(toolUses.length, 2)
    const readCall = toolUses.find(t => t.name === "Read")
    const grepCall = toolUses.find(t => t.name === "Grep")
    assert.ok(readCall && grepCall)

    // Deliver multimodal image result for Read, error result for Grep, plus an extra user text block
    const step2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        tools,
        messages: [
          userMsg,
          { role: "assistant", content: msg1.content },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: readCall.id,
                content: [
                  { type: "text", text: "png-loaded" },
                  { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
                ],
              },
              {
                type: "tool_result",
                tool_use_id: grepCall.id,
                is_error: true,
                content: "grep-failed",
              },
              {
                type: "text",
                text: "[extra-context-reminder]",
              },
            ],
          },
        ],
      }),
    })
    assert.equal(step2.status, 200)
    const msg2 = await step2.json()
    assert.equal(msg2.stop_reason, "end_turn")
    const finalText = msg2.content.find(b => b.type === "text")?.text || ""
    assert.match(finalText, /TOOLS_DONE image=true bError=true/)
    assert.match(finalText, /png-loaded/)
    assert.match(finalText, /\[extra-context-reminder\]/)
  })

  it("rejects partial tool results without disturbing the waiting calls and replaces abandoned turns", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const tools = [
      { name: "Read", input_schema: { type: "object", properties: { path: { type: "string" } } } },
      { name: "Grep", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
    ]

    // 1. Omitted parallel tool_result: deliver ONLY Read's tool_result and omit Grep's
    const headersOmit = { "x-magpie-session": "sess-omit-parallel" }
    const initMsg = { role: "user", content: "Run [TEST:PARALLEL_TOOLS]" }
    const r1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: headersOmit,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: [initMsg] }),
    })
    const m1 = await r1.json()
    const readCall = m1.content.find(b => b.type === "tool_use" && b.name === "Read")
    assert.ok(readCall)

    const r2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: headersOmit,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        tools,
        messages: [
          initMsg,
          { role: "assistant", content: m1.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: readCall.id, content: "only-read-sent" }],
          },
        ],
      }),
    })
    assert.equal(r2.status, 409)
    assert.equal((await r2.json()).error.code, "tool_result_mismatch")
    const retry = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: headersOmit,
      body: JSON.stringify({
        model: "gemini-4-neon", stream: false, tools,
        messages: [initMsg, { role: "assistant", content: m1.content }, {
          role: "user",
          content: m1.content.filter((block) => block.type === "tool_use")
            .map((block) => ({ type: "tool_result", tool_use_id: block.id, content: "matched" })),
        }],
      }),
    })
    assert.equal(retry.status, 200)
    assert.equal((await retry.json()).stop_reason, "end_turn")

    // 2. Stale waiting tool_use turn replaced cleanly when user abandons tool call and sends a plain prompt
    const headersStale = { "x-magpie-session": "sess-stale-tool" }
    const s1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: headersStale,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: [initMsg] }),
    })
    const sm1 = await s1.json()
    assert.equal(sm1.stop_reason, "tool_use")

    // Send a plain user message with the same first user message (same convKey) instead of tool_result
    const s2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: headersStale,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        tools,
        messages: [initMsg, { role: "assistant", content: "Aborted tools" }, { role: "user", content: "Plain follow-up" }],
      }),
    })
    assert.equal(s2.status, 200)
    const sm2 = await s2.json()
    assert.match(sm2.content.find(b => b.type === "text")?.text || "", /Plain follow-up/)
  })

  it("queues staggered parallel MCP tool calls arriving after the first tool_use batch already flushed", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const headers = {
      "Content-Type": "application/json",
      "x-magpie-session": "sess-staggered-1",
    }
    const tools = [
      { name: "FirstTool", input_schema: { type: "object", properties: { step: { type: "integer" } } } },
      { name: "SecondTool", input_schema: { type: "object", properties: { step: { type: "integer" } } } },
    ]

    const msg0 = { role: "user", content: "Run [TEST:STAGGERED_TOOLS]" }
    const r1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: [msg0] }),
    })
    const m1 = await r1.json()
    assert.equal(m1.stop_reason, "tool_use")
    const firstUse = m1.content.find(b => b.type === "tool_use")
    assert.equal(firstUse.name, "FirstTool")

    // Wait 80ms so SecondTool arrives while turn.sse is detached (waiting on FirstTool)
    await new Promise(r => setTimeout(r, 80))

    const historyAfter1 = [
      msg0,
      { role: "assistant", content: m1.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: firstUse.id, content: "first-ok" }],
      },
    ]
    const r2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: historyAfter1 }),
    })
    const m2 = await r2.json()
    assert.equal(m2.stop_reason, "tool_use")
    const secondUse = m2.content.find(b => b.type === "tool_use")
    assert.equal(secondUse.name, "SecondTool")

    const historyAfter2 = [
      ...historyAfter1,
      { role: "assistant", content: m2.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: secondUse.id, content: "second-ok" }],
      },
    ]
    const r3 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: historyAfter2 }),
    })
    const m3 = await r3.json()
    assert.equal(m3.stop_reason, "end_turn")
    const finalText = m3.content.find(b => b.type === "text")?.text || ""
    assert.match(finalText, /STAGGERED_DONE r1=first-ok r2=second-ok/)
  })

  it("enforces bridge tool permission sandboxing across naming/option variants and handles assistant prefill requests", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    // 1. Permission check across bridge_, bridge:, non-bridge bash, and empty options
    const permResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-perm" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        tools: [
          { name: "AllowedTool", input_schema: { type: "object", properties: {} } },
        ],
        messages: [{ role: "user", content: "[TEST:PERMISSION_CHECK]" }],
      }),
    })
    const permMsg = await permResp.json()
    const permText = permMsg.content.find(b => b.type === "text")?.text || ""
    assert.match(permText, /PERM allowed=allow bash=deny colon=always empty=cancelled/)

    // 2. Assistant prefill after an existing turn must fall back to replay with prefill instructions
    const r1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-prefill" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "Return JSON object" }],
      }),
    })
    const m1 = await r1.json()
    const r2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-prefill" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [
          { role: "user", content: "Return JSON object" },
          { role: "assistant", content: m1.content },
          { role: "user", content: "Now output raw JSON" },
          { role: "assistant", content: "{\"ok\":" },
        ],
      }),
    })
    assert.equal(r2.status, 200)
    const m2 = await r2.json()
    const prefillEcho = m2.content.find(b => b.type === "text")?.text || ""
    assert.match(prefillEcho, /Continue the assistant response directly/)
  })

  it("handles ACP 402 unknown resets, clears on success and propagates structured burst timing", async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const send = content => client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content }] }),
    })
    const monthly = await send("[TEST:ACP_MONTHLY]")
    assert.equal(monthly.status, 429)
    assert.equal(monthly.headers.has("Retry-After"), false)
    assert.deepEqual((await plugin.auth.usage()).windows.map(w => w.display), ["Used up", "Unknown"])
    assert.equal((await send("[TEST:MAX_TOKENS]")).status, 200)
    assert.equal((await plugin.auth.usage()).windows[0].display, "No allowance reported")
    const burst = await send("[TEST:ACP_BURST]")
    assert.equal(burst.status, 429)
    assert.equal(burst.headers.get("Retry-After"), "13")
  })

  it("restores an identified account's quota gate and usage card after bridge restart", async () => {
    const profileId = "abcdef1234567890"
    fs.mkdirSync(path.join(defaultAccountsDir, profileId), { recursive: true })
    const auth = async () => ({ metadata: { profileId, email: "persistent@example.test" } })
    const send = async (plugin, content) => (await plugin.auth.loader(auth)).fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content }] }),
    })
    const first = await OpencodeAcpBridgePlugin()
    assert.equal((await send(first, "[TEST:MONTHLY_MID_STREAM]")).status, 429)
    const card = await first.auth.usage(auth)
    assert.equal(card.windows[0].used, 100)
    await resetBridgeStateForTests()
    const restarted = await OpencodeAcpBridgePlugin()
    assert.equal((await send(restarted, "ordinary prompt")).status, 429)
    await resetBridgeStateForTests()
    assert.deepEqual(await restarted.auth.usage(auth), card)
  })

  for (const stream of [true, false]) {
    it(`blocks other models after a mid-turn monthly limit (stream=${stream})`, async () => {
      const plugin = await OpencodeAcpBridgePlugin()
      const client = await plugin.auth.loader()
      const send = (model, content) => client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model, stream, messages: [{ role: "user", content }] }),
      })
      const first = await send("gemini-4-neon", "[TEST:MONTHLY_MID_STREAM]")
      if (stream) {
        assert.equal(first.status, 200)
        const events = await readSseEvents(first)
        assert.equal(events.find(e => e.event === "error")?.data.error.type, "rate_limit_error")
      } else {
        assert.equal(first.status, 429)
        assert.equal(first.headers.get("Retry-After"), "7800")
      }
      const card = await plugin.auth.usage(async () => ({ type: "oauth" }))
      assert.equal(card.windows.length, 1)
      assert.equal(card.windows[0].used, 100)
      assert.ok(Date.parse(card.windows[0].resetsAt) > Date.now())
      const other = await plugin.auth.usage(async () => ({ metadata: { email: "another@example.test" } }))
      assert.equal(other.windows[0].display, "No allowance reported")
      assert.equal(other.windows[0].used, undefined)
      const unavailable = await plugin.auth.usage(async () => { throw new Error("private credential error") })
      assert.deepEqual(unavailable.windows, [])
      assert.doesNotMatch(unavailable.error, /private credential/)
      const next = await send("gemini-4-carbon", "another model")
      assert.equal(next.status, 429)
      assert.match((await next.json()).error.message, /monthly account allowance exhausted/)
    })
  }

  it("propagates pre-stream HTTP errors, opencode/retry notices, max_tokens stop_reason, and pre/mid-stream process crashes", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    // 401 Auth expired before stream start
    const r401 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-401" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [{ role: "user", content: "[TEST:ERROR_401]" }],
      }),
    })
    assert.equal(r401.status, 401)
    assert.equal(r401.headers.get("X-Magpie-Sign-In"), "expired")
    assert.equal(r401.headers.get("X-Magpie-No-Retry"), null)
    const b401 = await r401.json()
    assert.equal(b401.error.type, "authentication_error")

    // 429 Quota error wrapped in JSON-RPC -32603 error.data
    const r429 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-429" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [{ role: "user", content: "[TEST:ERROR_429_RPC_DATA]" }],
      }),
    })
    assert.equal(r429.status, 429)
    const b429 = await r429.json()
    assert.equal(b429.error.type, "rate_limit_error")
    assert.match(b429.error.message, /RESOURCE_EXHAUSTED/)

    // 429 enriched via session_info_update _meta["opencode/retry"]
    const rRetry = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-retry-meta" },
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        messages: [{ role: "user", content: "[TEST:RETRY_NOTICE_ERROR]" }],
      }),
    })
    assert.equal(rRetry.status, 429)
    const bRetry = await rRetry.json()
    assert.equal(bRetry.error.type, "rate_limit_error")
    assert.match(bRetry.error.message, /429 Too Many Requests/)

    assert.equal(rRetry.headers.get("Retry-After"), "12")
    const { windows } = await plugin.auth.usage()
    assert.equal(windows.length, 2)
    assert.deepEqual(windows[1].models, ["gemini-4-carbon"])
    assert.equal(windows[1].display, "Rate limit")
    assert.equal(windows[1].used, undefined)
    assert.ok(Date.parse(windows[1].resetsAt) > Date.now())
    const blocked = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({ model: "google-ai-plan/gemini-4-carbon", messages: [{ role: "user", content: "new request" }] }),
    })
    assert.equal(blocked.status, 429)
    assert.match((await blocked.json()).error.message, /model rate limit reached/)
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0)
    assert.equal(blocked.headers.has("X-Magpie-No-Retry"), false)

    // 400 Invalid request
    const r400 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-400" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "[TEST:ERROR_400]" }],
      }),
    })
    assert.equal(r400.status, 400)
    assert.equal(r400.headers.get("X-Magpie-No-Retry"), "true")

    // max_tokens stop_reason propagation
    const rMax = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-max-tok" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "[TEST:MAX_TOKENS]" }],
      }),
    })
    assert.equal(rMax.status, 200)
    const bMax = await rMax.json()
    assert.equal(bMax.stop_reason, "max_tokens")

    // Mid-stream 503 error (streaming SSE & non-streaming JSON)
    const rMidStream = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-mid-sse" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [{ role: "user", content: "[TEST:ERROR_MID_STREAM]" }],
      }),
    })
    assert.equal(rMidStream.status, 200)
    const sseEvents = await readSseEvents(rMidStream)
    const errEvent = sseEvents.find(e => e.event === "error")
    assert.ok(errEvent, "mid-stream failure must emit SSE error event")
    assert.equal(errEvent.data.error.type, "overloaded_error")

    const rMidJson = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-mid-json" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "[TEST:ERROR_MID_STREAM]" }],
      }),
    })
    assert.equal(rMidJson.status, 503)

    // Pre-stream child crash returns 502 without disclosing other sessions' stderr.
    const rCrashPre = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-crash-recover" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "[TEST:CRASH_PRE_STREAM]" }],
      }),
    })
    assert.equal(rCrashPre.status, 502)
    const bCrashPre = await rCrashPre.json()
    assert.equal(bCrashPre.error.code, "worker_exited")
    assert.match(bCrashPre.error.message, /worker exited/)
    assert.doesNotMatch(bCrashPre.error.message, /Simulated fatal pre-stream crash/)

    const rRecovered = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-crash-recover" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [
          { role: "user", content: "[TEST:CRASH_PRE_STREAM]" },
          { role: "assistant", content: "retry" },
          { role: "user", content: "Healthy after crash" },
        ],
      }),
    })
    assert.equal(rRecovered.status, 200)

    // Mid-stream child crash emits SSE api_error event
    const rCrashMid = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "err-crash-mid" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [{ role: "user", content: "[TEST:CRASH_MID_STREAM]" }],
      }),
    })
    assert.equal(rCrashMid.status, 200)
    const crashMidEvents = await readSseEvents(rCrashMid)
    const crashErr = crashMidEvents.find(e => e.event === "error")
    assert.ok(crashErr)
    assert.equal(crashErr.data.error.type, "api_error")
    assert.equal(crashErr.data.error.code, "worker_exited")
    assert.match(crashErr.data.error.message, /worker exited/)
    assert.doesNotMatch(crashErr.data.error.message, /Simulated mid-stream crash/)
  })

  it("rejects concurrent active streams on the same conversation with 503 busy and cancels cleanly on AbortSignal", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const ac = new AbortController()
    const sharedFirstMsg = { role: "user", content: "[TEST:SLOW_CANCEL]" }

    const resp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-cancel" },
      signal: ac.signal,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [sharedFirstMsg],
      }),
    })
    assert.equal(resp.status, 200)
    const reader = resp.body.getReader()
    const firstChunk = await reader.read()
    assert.equal(firstChunk.done, false)

    // While resp stream is still open on the same convKey, a concurrent request must be rejected with 503 busy
    const busyResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-cancel" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [sharedFirstMsg, { role: "assistant", content: "..." }, { role: "user", content: "Concurrent!" }],
      }),
    })
    assert.equal(busyResp.status, 503)
    const busyBody = await busyResp.json()
    assert.equal(busyBody.error.code, "busy")

    // Abort client request
    ac.abort()
    while (true) {
      const next = await reader.read()
      if (next.done) break
    }

    await new Promise(r => setTimeout(r, 40))
    const logs = readJsonLines(logFile)
    assert.ok(logs.some(e => e.event === "session_cancel"), "aborting fetch must send session/cancel to opencode acp")
  })

  it("caps sessionPool at default per-account (3) and total (6) limits via LRU eviction without evicting warm reused sessions at capacity", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    // Wait for initial catalog warm probe to complete and reset log file before counting pool session lifecycle events
    await plugin.provider.models({}, { refresh: true })
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

    // Populate pool to full per-account default capacity (3 distinct idle sessions)
    const firstReplies = new Map()
    for (let i = 0; i < 3; i++) {
      const resp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": `pool-slot-${i}` },
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: `Init slot ${i}` }],
        }),
      })
      assert.equal(resp.status, 200)
      firstReplies.set(i, await resp.json())
      // Ensure strictly increasing lastUsedAt timestamps across slots
      await new Promise(r => setTimeout(r, 4))
    }
    assert.equal(activeSessions.size, 3)

    // Reuse slot 0 while pool is at MAX_POOL_SIZE (3): must reuse in-place without evicting or spawning!
    const createdBeforeReuse = readJsonLines(logFile).filter(e => e.event === "session_new").length
    assert.equal(createdBeforeReuse, 3)

    const reuse0 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "pool-slot-0" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [
          { role: "user", content: "Init slot 0" },
          { role: "assistant", content: firstReplies.get(0).content },
          { role: "user", content: "Follow-up on slot 0 at full pool" },
        ],
      }),
    })
    assert.equal(reuse0.status, 200)
    assert.equal(activeSessions.size, 3)
    const createdAfterReuse = readJsonLines(logFile).filter(e => e.event === "session_new").length
    assert.equal(createdAfterReuse, 3, "reusing warm session at MAX_POOL_SIZE must not evict or respawn")

    // Now open a 4th session -> oldest idle session (slot 1, since slot 0 was just touched) is evicted
    const slot3 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "pool-slot-3" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "Init slot 3" }],
      }),
    })
    assert.equal(slot3.status, 200)
    assert.equal(activeSessions.size, 3, "pool must remain capped at 3 active sessions")
    const logs = readJsonLines(logFile)
    assert.equal(logs.filter(e => e.event === "session_delete").length, 1, "exactly 1 LRU idle session should be evicted")

    // Concurrent burst at capacity: 3 new sessions evict 3 oldest idle slots and stay capped at 3
    const burstResps = await Promise.all([4, 5, 6].map(idx =>
      client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": `pool-slot-${idx}` },
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: `Init slot ${idx}` }],
        }),
      }),
    ))
    for (const r of burstResps) assert.equal(r.status, 200)
    assert.equal(activeSessions.size, 3, "concurrent starts at capacity must keep pool capped at 3")
    assert.equal(readJsonLines(logFile).filter(e => e.event === "session_delete").length, 4)

    // Over-capacity simultaneous burst (8 > 3): excess idle sessions trim back down to <= 3 after turns finish
    const overBurst = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": `pool-over-${i}` },
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: `Overflow slot ${i}` }],
        }),
      }),
    ))
    for (const r of overBurst) assert.equal(r.status, 200)
    const deadline = Date.now() + 5000
    while (activeSessions.size > 3 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 30))
    }
    assert.equal(activeSessions.size, 3, `over-capacity burst must trim idle sessions back to 3 (got ${activeSessions.size})`)

    // Global total cap (default 6 across accounts): 3 isolated accounts x 3 sessions each must cap total activeSessions at 6
    const imported = await plugin.auth.import([
      JSON.stringify([
        { id: "cred_g1", integrationID: "google-ai-plan", label: "g1@example.com", active: true, value: { type: "oauth", metadata: { email: "g1@example.com", sub: "sub-g1" } } },
        { id: "cred_g2", integrationID: "google-ai-plan", label: "g2@example.com", active: false, value: { type: "oauth", metadata: { email: "g2@example.com", sub: "sub-g2" } } },
        { id: "cred_g3", integrationID: "google-ai-plan", label: "g3@example.com", active: false, value: { type: "oauth", metadata: { email: "g3@example.com", sub: "sub-g3" } } },
      ]),
    ])
    assert.equal(imported.length, 3)
    assert.ok(imported.every(item => item.type === "success"))
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    for (let acctIdx = 0; acctIdx < imported.length; acctIdx++) {
      const acctClient = await plugin.auth.loader(async () => imported[acctIdx])
      for (let slot = 0; slot < 3; slot++) {
        const r = await acctClient.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "x-magpie-session": `global-acct-${acctIdx}-slot-${slot}` },
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: `Global cap acct ${acctIdx} slot ${slot}` }],
          }),
        })
        assert.equal(r.status, 200)
      }
    }
    const totalDeadline = Date.now() + 5000
    while (activeSessions.size > 6 && Date.now() < totalDeadline) {
      await new Promise(r => setTimeout(r, 30))
    }
    assert.equal(activeSessions.size, 6, "global sessionPool across all accounts must cap at default 6 active sessions")
  })

  it("runs concurrent multi-model probes in parallel without 503 busy and avoids idle slot leaks on repeat bursts", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

    const probeModels = [
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-carbon",
      "gemini-3.5-flash-lite",
      "gemini-flash-lite-latest",
    ]
    const probePayload = model => ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: "user", content: "hi" }],
      }),
    })

    // Burst 1: only the first three models may start before one is ready.
    process.env.MOCK_ACP_START_DELAY_MS = "180"
    try {
      const resps = await Promise.all(
        probeModels.map(m => client.fetch("http://google-ai-plan.local/v1/messages", probePayload(m))),
      )
      for (let i = 0; i < probeModels.length; i++) {
        assert.equal(resps[i].status, 200, `probe ${probeModels[i]} should succeed`)
        const body = await resps[i].json()
        const text = body.content.find(b => b.type === "text")?.text || ""
        assert.match(text, new RegExp(`model=google-ai-plan/${probeModels[i].replace(/\./g, "\\.")}`))
      }
    } finally {
      delete process.env.MOCK_ACP_START_DELAY_MS
    }

    const burst1TrimDeadline = Date.now() + 5000
    while (activeSessions.size > 3 && Date.now() < burst1TrimDeadline) {
      await new Promise(r => setTimeout(r, 25))
    }
    assert.equal(activeSessions.size, 3)
    const logs = readJsonLines(logFile)
    const starts = logs.filter(e => e.event === "session_new")
    const readies = logs.filter(e => e.event === "session_new_ready")
    assert.equal(starts.length, 5)
    assert.equal(readies.length, 5)
    const earliestReadyAt = Math.min(...readies.map(e => e.at))
    const startedBeforeFirstReady = starts.filter(e => e.at < earliestReadyAt).length
    assert.equal(startedBeforeFirstReady, 3, "the other two models must wait for a slot")

    // Burst 2 in reversed order so a previously forked model claims the primary slot first
    const reversed = [...probeModels].reverse()
    const resps2 = await Promise.all(
      reversed.map(m => client.fetch("http://google-ai-plan.local/v1/messages", probePayload(m))),
    )
    for (let i = 0; i < reversed.length; i++) {
      assert.equal(resps2[i].status, 200, `repeat probe ${reversed[i]} should succeed`)
      const body = await resps2[i].json()
      const text = body.content.find(b => b.type === "text")?.text || ""
      assert.match(text, new RegExp(`model=google-ai-plan/${reversed[i].replace(/\./g, "\\.")}`))
    }
    const burst2TrimDeadline = Date.now() + 5000
    while (activeSessions.size > 3 && Date.now() < burst2TrimDeadline) {
      await new Promise(r => setTimeout(r, 25))
    }
    assert.equal(activeSessions.size, 3, "repeat multi-model probe burst must trim back to default 3-process cap without leaking")
  })

  it("rejects duplicate same-model concurrent openings and non-fresh concurrent turns with 503 busy", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    // 1. Two concurrent fresh openings for the exact same model while starting: one succeeds, one gets 503 busy
    process.env.MOCK_ACP_START_DELAY_MS = "180"
    try {
      const [a, b] = await Promise.all([
        client.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: "duplicate probe" }],
          }),
        }),
        client.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: "duplicate probe" }],
          }),
        }),
      ])
      const statuses = [a.status, b.status].sort((x, y) => x - y)
      assert.deepEqual(statuses, [200, 503])
      const busyResp = a.status === 503 ? a : b
      const busyBody = await busyResp.json()
      assert.equal(busyBody.error.code, "busy")
    } finally {
      delete process.env.MOCK_ACP_START_DELAY_MS
    }

    // 2. Primary stream (gemini-4-neon) + forked stream (gemini-4-carbon) both active on same opening
    const acPrimary = new AbortController()
    const acForked = new AbortController()
    const sharedOpening = { role: "user", content: "[TEST:SLOW_CANCEL]" }

    const primaryResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      signal: acPrimary.signal,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        messages: [sharedOpening],
      }),
    })
    assert.equal(primaryResp.status, 200)
    const primaryReader = primaryResp.body.getReader()
    assert.equal((await primaryReader.read()).done, false)

    const forkedResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      signal: acForked.signal,
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: true,
        messages: [sharedOpening],
      }),
    })
    assert.equal(forkedResp.status, 200)
    const forkedReader = forkedResp.body.getReader()
    assert.equal((await forkedReader.read()).done, false)

    // Duplicate fresh opening on primary model -> 503 busy
    const dupPrimary = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [sharedOpening],
      }),
    })
    assert.equal(dupPrimary.status, 503)
    assert.equal((await dupPrimary.json()).error.code, "busy")

    // Duplicate fresh opening on forked model -> 503 busy
    const dupForked = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        messages: [sharedOpening],
      }),
    })
    assert.equal(dupForked.status, 503)
    assert.equal((await dupForked.json()).error.code, "busy")

    // Non-fresh follow-up on a different model while primary is actively streaming -> 503 busy
    const nonFreshOtherModel = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-3.5-flash-lite",
        stream: false,
        messages: [
          sharedOpening,
          { role: "assistant", content: "partial" },
          { role: "user", content: "follow-up while active" },
        ],
      }),
    })
    assert.equal(nonFreshOtherModel.status, 503)
    assert.equal((await nonFreshOtherModel.json()).error.code, "busy")

    // Cleanly abort both streams
    acPrimary.abort()
    acForked.abort()
    while (!(await primaryReader.read()).done) {}
    while (!(await forkedReader.read()).done) {}
  })

  it("reuses warm session on mid-conversation model switch and routes tool_use/follow-ups on forked sessions", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

    // Part A: single conversation switching models mid-thread reuses 1 warm session
    const switchHeaders = {
      "Content-Type": "application/json",
      "x-magpie-session": "sess-model-switch",
    }
    const t1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: switchHeaders,
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "Turn 1 on neon" }],
      }),
    })
    assert.equal(t1.status, 200)
    const m1 = await t1.json()
    const t2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: switchHeaders,
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        messages: [
          { role: "user", content: "Turn 1 on neon" },
          { role: "assistant", content: m1.content },
          { role: "user", content: "Turn 2 switched to carbon" },
        ],
      }),
    })
    assert.equal(t2.status, 200)
    const m2 = await t2.json()
    assert.match(m2.content.find(b => b.type === "text")?.text || "", /model=google-ai-plan\/gemini-4-carbon/)
    assert.equal(
      readJsonLines(logFile).filter(e => e.event === "session_new").length,
      1,
      "mid-conversation model switch must reuse the warm session without respawning",
    )

    // Part B: two concurrent tool_use openings on different models fork and both continue + follow up cleanly
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
    const tools = [
      { name: "Read", description: "Read file", input_schema: { type: "object", properties: { path: { type: "string" } } } },
      { name: "Grep", description: "Search", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
    ]
    const toolOpening = { role: "user", content: "[TEST:PARALLEL_TOOLS]" }
    const [pNeon, pCarbon] = await Promise.all([
      client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: [toolOpening] }),
      }),
      client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-carbon", stream: false, tools, messages: [toolOpening] }),
      }),
    ])
    assert.equal(pNeon.status, 200)
    assert.equal(pCarbon.status, 200)
    const neonToolMsg = await pNeon.json()
    const carbonToolMsg = await pCarbon.json()
    assert.equal(neonToolMsg.stop_reason, "tool_use")
    assert.equal(carbonToolMsg.stop_reason, "tool_use")
    const neonCalls = neonToolMsg.content.filter(b => b.type === "tool_use")
    const carbonCalls = carbonToolMsg.content.filter(b => b.type === "tool_use")
    assert.equal(neonCalls.length, 2)
    assert.equal(carbonCalls.length, 2)

    // Continue the forked session (carbon) first while primary (neon) is still waiting on its tool_use calls
    const carbonRes = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        tools,
        messages: [
          toolOpening,
          { role: "assistant", content: carbonToolMsg.content },
          {
            role: "user",
            content: carbonCalls.map(c => ({ type: "tool_result", tool_use_id: c.id, content: `carbon-${c.name}` })),
          },
        ],
      }),
    })
    assert.equal(carbonRes.status, 200)
    const carbonDone = await carbonRes.json()
    assert.match(carbonDone.content.find(b => b.type === "text")?.text || "", /TOOLS_DONE.*carbon-Read/)

    // Now continue the primary session (neon)
    const neonRes = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        tools,
        messages: [
          toolOpening,
          { role: "assistant", content: neonToolMsg.content },
          {
            role: "user",
            content: neonCalls.map(c => ({ type: "tool_result", tool_use_id: c.id, content: `neon-${c.name}` })),
          },
        ],
      }),
    })
    assert.equal(neonRes.status, 200)
    const neonDone = await neonRes.json()
    assert.match(neonDone.content.find(b => b.type === "text")?.text || "", /TOOLS_DONE.*neon-Read/)

    // Follow-up turn on the forked carbon session reuses it in-place (no 3rd session spawned)
    const carbonFollowUp = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        tools,
        messages: [
          toolOpening,
          { role: "assistant", content: carbonToolMsg.content },
          {
            role: "user",
            content: carbonCalls.map(c => ({ type: "tool_result", tool_use_id: c.id, content: `carbon-${c.name}` })),
          },
          { role: "assistant", content: carbonDone.content },
          { role: "user", content: "Follow-up on forked carbon" },
        ],
      }),
    })
    assert.equal(carbonFollowUp.status, 200)
    const carbonFollowBody = await carbonFollowUp.json()
    assert.match(carbonFollowBody.content.find(b => b.type === "text")?.text || "", /model=google-ai-plan\/gemini-4-carbon/)
    assert.equal(
      readJsonLines(logFile).filter(e => e.event === "session_new").length,
      2,
      "forked follow-up should reuse the warm forked session without spawning a 3rd process",
    )
  })

  it("cleans up startingSlots and stops child processes on startup abort or configureModelAndEffort failure", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()

    // 1. configureModelAndEffort failure after proc.start()
    process.env.MOCK_ACP_FAIL_SET_MODEL = "gemini-4-carbon"
    try {
      const failResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-4-carbon",
          stream: false,
          messages: [{ role: "user", content: "fail configure" }],
        }),
      })
      assert.equal(failResp.status, 502)
    } finally {
      delete process.env.MOCK_ACP_FAIL_SET_MODEL
    }
    assert.equal(activeSessions.size, 0, "failed configureModelAndEffort must stop spawned session")

    // Retry same model immediately -> must not be stuck as busy in startingSlots
    const retryAfterFail = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-carbon",
        stream: false,
        messages: [{ role: "user", content: "fail configure" }],
      }),
    })
    assert.equal(retryAfterFail.status, 200)
    await resetBridgeStateForTests()
    await resetSessionLedgerForTests()
    assert.equal(activeSessions.size, 0)

    // 2. AbortSignal triggered during proc.start()
    const ac = new AbortController()
    process.env.MOCK_ACP_START_DELAY_MS = "400"
    let abortResp
    try {
      const timer = setTimeout(() => ac.abort(), 80)
      try {
        abortResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          signal: ac.signal,
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: "abort during start" }],
          }),
        })
      } finally {
        clearTimeout(timer)
      }
    } finally {
      delete process.env.MOCK_ACP_START_DELAY_MS
    }
    assert.equal(abortResp.status, 499)
    assert.equal((await abortResp.json()).error.code, "request_aborted")
    assert.equal(activeSessions.size, 0, "aborted startup must clean up child process and activeSessions")

    // Follow-up request for same model must immediately succeed (startingSlots cleared)
    const afterAbort = await client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [{ role: "user", content: "abort during start" }],
      }),
    })
    assert.equal(afterAbort.status, 200)
  })

  it("supports multi-account browser OAuth, concurrent isolated sessions, per-account catalogs, and fair pool caps", { timeout: 30_000 }, async () => {
    const accountsRoot = path.join(tmpDir, "multi-accounts")
    const defaultAuthFile = path.join(tmpDir, "default-auth.json")
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = accountsRoot
    process.env.MOCK_ACP_AUTH_FILE = defaultAuthFile

    fs.writeFileSync(defaultAuthFile, JSON.stringify([
      {
        id: "cred_alice",
        integrationID: "google-ai-plan",
        label: "alice@example.com",
        active: true,
        value: {
          type: "oauth",
          metadata: {
            email: "alice@example.com",
            sub: "sub-alice",
            mockModels: [
              { value: "google-ai-plan/gemini-4-neon", name: "Google AI Plan / Gemini 4 Neon" },
              { value: "google-ai-plan/gemini-4-hydrogen", name: "Google AI Plan / Gemini 4 Hydrogen" },
            ],
          },
        },
      },
    ]))

    try {
      const plugin = await OpencodeAcpBridgePlugin()
      assert.equal(typeof plugin.auth.same, "function")
      assert.equal(plugin.auth.methods.length, 2)

      // Account 1 via Method 1 (default local OpenCode)
      const a1Flow = await plugin.auth.methods[0].authorize()
      const a1Auth = await a1Flow.callback()
      assert.equal(a1Auth.type, "success")
      assert.equal(a1Auth.key, "google-ai-plan")
      assert.equal(a1Auth.accountId, "alice@example.com")
      assert.equal(a1Auth.metadata.sub, "sub-alice")
      assert.equal(a1Auth.metadata.profileId, undefined)

      // Account 2 via Method 2 (browser OAuth in isolated XDG profile with distinct model catalog)
      process.env.MOCK_OAUTH_EMAIL = "bob@example.com"
      process.env.MOCK_OAUTH_SUB = "sub-bob"
      process.env.MOCK_OAUTH_PENDING_POLLS = "0"
      process.env.MOCK_OAUTH_MODELS = JSON.stringify([
        { value: "google-ai-plan/gemini-4-carbon", name: "Google AI Plan / Gemini 4 Carbon" },
        { value: "google-ai-plan/gemini-3.5-flash-lite", name: "Google AI Plan / Gemini 3.5 Flash Lite" },
      ])
      const a2Flow = await plugin.auth.methods[1].authorize()
      assert.equal(a2Flow.method, "auto")
      assert.match(a2Flow.url, /^https:\/\/accounts\.google\.com\//)
      const a2Auth = await a2Flow.callback()
      assert.equal(a2Auth.type, "success")
      assert.equal(a2Auth.accountId, "bob@example.com")
      assert.equal(a2Auth.metadata.sub, "sub-bob")
      assert.ok(a2Auth.metadata.profileId)
      assert.equal(a2Auth.key, `google-ai-plan:${a2Auth.metadata.profileId}`)

      // Deduplication hook distinguishes accounts and matches same sub
      assert.equal(plugin.auth.same(a1Auth, a2Auth), false)
      assert.equal(plugin.auth.same(a2Auth, { metadata: { sub: "sub-bob", email: "bob2@example.com" } }), true)

      // Per-account model catalogs stay strictly isolated
      const m1 = await plugin.provider.models(undefined, { auth: a1Auth, refresh: false })
      const m2 = await plugin.provider.models(undefined, { auth: a2Auth, refresh: false })
      assert.ok(m1["gemini-4-hydrogen"])
      assert.equal(m1["gemini-4-carbon"], undefined)
      assert.ok(m2["gemini-4-carbon"])
      assert.equal(m2["gemini-4-hydrogen"], undefined)
      assert.equal(fs.existsSync(path.join(accountsRoot, a2Auth.metadata.profileId, "catalog.json")), true)

      const beforeUnavailable = readJsonLines(logFile).filter((entry) => entry.event === "session_new").length
      const limitedClient = await plugin.auth.loader(async () => a2Auth)
      const unavailable = await limitedClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-hydrogen-low", messages: [{ role: "user", content: "hello" }] }),
      })
      assert.equal(unavailable.status, 400)
      assert.equal((await unavailable.json()).error.code, "model_unavailable")
      assert.equal(unavailable.headers.get("X-Magpie-No-Retry"), null)
      assert.equal(readJsonLines(logFile).filter((entry) => entry.event === "session_new").length, beforeUnavailable)
      const unnamed = await plugin.auth.loader()
      const clash = await unnamed.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-hydrogen", messages: [{ role: "user", content: "hello" }] }),
      })
      assert.equal(clash.status, 401)
      assert.equal(clash.headers.get("X-Magpie-Sign-In"), "expired")
      assert.equal(clash.headers.get("X-Magpie-No-Retry"), null)

      // Concurrent identical prompts/session headers across Account 1 & Account 2 run in separate ACP processes
      const c1 = await plugin.auth.loader(async () => a1Auth)
      const c2 = await plugin.auth.loader(async () => a2Auth)
      const reqBody = JSON.stringify({
        model: "gemini-4-hydrogen",
        stream: false,
        messages: [{ role: "user", content: "[TEST:WHOAMI] same prompt" }],
      })
      const [res1, res2] = await Promise.all([
        c1.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "x-magpie-session": "shared-sess-id" },
          body: reqBody,
        }),
        c2.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "x-magpie-session": "shared-sess-id" },
          body: JSON.stringify({ ...JSON.parse(reqBody), model: "gemini-4-carbon" }),
        }),
      ])
      assert.equal(res1.status, 200)
      assert.equal(res2.status, 200)
      const text1 = (await res1.json()).content.find(b => b.type === "text")?.text || ""
      const text2 = (await res2.json()).content.find(b => b.type === "text")?.text || ""
      assert.match(text1, /email=alice@example\.com/)
      assert.match(text1, /profile=kept[0-9a-f]{16}/)
      assert.match(text2, /email=bob@example\.com/)
      assert.match(text2, new RegExp(`profile=${a2Auth.metadata.profileId}`))
      assert.equal(activeSessions.size, 2, "each account must hold its own isolated ACP session")

      // Account 2 bursting 6 sessions trims Account 2's pool to its 3-slot cap while keeping Account 1's warm session intact
      const burst = []
      for (let i = 0; i < 6; i++) {
        burst.push(
          c2.fetch("http://google-ai-plan.local/v1/messages", {
            method: "POST",
            headers: { "x-magpie-session": `b2-burst-${i}` },
            body: JSON.stringify({
              model: "gemini-4-carbon",
              stream: false,
              messages: [{ role: "user", content: `[TEST:WHOAMI] burst ${i}` }],
            }),
          }),
        )
      }
      const burstRes = await Promise.all(burst)
      assert.ok(burstRes.every(r => r.status === 200))
      const acct2TrimDeadline = Date.now() + 5000
      while (activeSessions.size > 4 && Date.now() < acct2TrimDeadline) {
        await new Promise(r => setTimeout(r, 25))
      }
      assert.equal(activeSessions.size, 4, "Account 1 keeps its 1 warm session alongside Account 2's 3-slot pool")

      // Multi-turn continuation on Account 1 still reuses its warm session without spawning a new one
      const beforeNewCount = readJsonLines(logFile).filter(e => e.event === "session_new" && e.accountEmail === "alice@example.com").length
      const follow1 = await c1.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "x-magpie-session": "shared-sess-id" },
        body: JSON.stringify({
          model: "gemini-4-hydrogen",
          stream: false,
          messages: [
            { role: "user", content: "[TEST:WHOAMI] same prompt" },
            { role: "assistant", content: text1 },
            { role: "user", content: "[TEST:WHOAMI] second turn" },
          ],
        }),
      })
      assert.equal(follow1.status, 200)
      const afterNewCount = readJsonLines(logFile).filter(e => e.event === "session_new" && e.accountEmail === "alice@example.com").length
      assert.equal(afterNewCount, beforeNewCount, "Account 1 warm session must survive Account 2 burst")
    } finally {
      process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
      delete process.env.MOCK_ACP_AUTH_FILE
      delete process.env.MOCK_OAUTH_EMAIL
      delete process.env.MOCK_OAUTH_SUB
      delete process.env.MOCK_OAUTH_PENDING_POLLS
      delete process.env.MOCK_OAUTH_MODELS
    }
  })

  it("auto-isolates second local account, backs up default account against CLI drift, falls back to failover-safe 401 without backup, and imports exported accounts", { timeout: 30_000 }, async () => {
    const accountsRoot = path.join(tmpDir, "multi-drift-accounts")
    const defaultAuthFile = path.join(tmpDir, "default-drift-auth.json")
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = accountsRoot
    process.env.MOCK_ACP_AUTH_FILE = defaultAuthFile

    const credAlice = {
      id: "cred_alice",
      integrationID: "google-ai-plan",
      label: "alice@example.com",
      active: true,
      value: { type: "oauth", metadata: { email: "alice@example.com", sub: "sub-alice" } },
    }
    const credBob = {
      id: "cred_bob",
      integrationID: "google-ai-plan",
      label: "bob@example.com",
      active: true,
      value: { type: "oauth", metadata: { email: "bob@example.com", sub: "sub-bob" } },
    }

    try {
      fs.writeFileSync(defaultAuthFile, JSON.stringify([credAlice]))
      const plugin = await OpencodeAcpBridgePlugin()

      // Register Alice on default profile
      const aliceAuth = await (await plugin.auth.methods[0].authorize()).callback()
      assert.equal(aliceAuth.type, "success")
      assert.equal(aliceAuth.key, "google-ai-plan")
      const keptDirs = fs.readdirSync(accountsRoot).filter(name => isKeptProfileId(name))
      assert.equal(keptDirs.length, 1, "default sign-in must create a kept backup profile")
      assert.equal(listCachedAccountCatalogs().has(`profile:${keptDirs[0]}`), false)

      // Switch local default opencode CLI to Bob
      fs.writeFileSync(defaultAuthFile, JSON.stringify([credBob]))

      // Clicking Method 1 while Alice already owns default must auto-isolate Bob into a dedicated profile!
      const bobIsolated = await (await plugin.auth.methods[0].authorize()).callback()
      assert.equal(bobIsolated.type, "success")
      assert.equal(bobIsolated.accountId, "bob@example.com")
      assert.ok(bobIsolated.metadata.profileId, "second local account must be materialized in isolated profile")
      assert.equal(bobIsolated.key, `google-ai-plan:${bobIsolated.metadata.profileId}`)

      // Alice stays resilient via her kept backup even after default opencode CLI switched to Bob
      const aliceClient = await plugin.auth.loader(async () => aliceAuth)
      const backupRes = await aliceClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "[TEST:WHOAMI]" }],
        }),
      })
      assert.equal(backupRes.status, 200)
      assert.match((await backupRes.json()).content.find(b => b.type === "text")?.text || "", /email=alice@example\.com/)
      const aliceBackupModels = await plugin.provider.models(undefined, { auth: aliceAuth, refresh: true })
      assert.ok(aliceBackupModels["gemini-4-neon"])
      assert.equal(listCachedAccountCatalogs().has(`profile:${keptDirs[0]}`), false, "kept backup catalog must stay excluded from cached account catalogs")

      // Once Alice's kept backup is absent, drift to Bob triggers failover-safe 401 (no X-Magpie-No-Retry)
      await removeDirSafe(path.join(accountsRoot, keptDirs[0]))
      const driftedRes = await aliceClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "[TEST:WHOAMI]" }],
        }),
      })
      assert.equal(driftedRes.status, 401)
      assert.equal(driftedRes.headers.get("X-Magpie-Sign-In"), "expired")
      assert.equal(driftedRes.headers.get("X-Magpie-No-Retry"), null)
      assert.match((await driftedRes.json()).error.message, /bob@example\.com/)
      await assert.rejects(() => plugin.provider.models(undefined, { auth: aliceAuth }), /bob@example\.com/)

      // Meanwhile Bob's isolated profile runs cleanly even if default CLI is signed out!
      fs.writeFileSync(defaultAuthFile, JSON.stringify([]))
      const bobClient = await plugin.auth.loader(async () => bobIsolated)
      const bobOk = await bobClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "[TEST:WHOAMI]" }],
        }),
      })
      assert.equal(bobOk.status, 200)
      assert.match((await bobOk.json()).content.find(b => b.type === "text")?.text || "", /email=bob@example\.com/)

      // Missing isolated profile directory fails cleanly with 401 (fetch) and throws (models)
      const missingAuth = { key: "google-ai-plan:deadbeef12345678", metadata: { email: "gone@example.com", profileId: "deadbeef12345678" } }
      const missingClient = await plugin.auth.loader(async () => missingAuth)
      const missingRes = await missingClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "hi" }] }),
      })
      assert.equal(missingRes.status, 401)
      assert.equal(missingRes.headers.get("X-Magpie-Sign-In"), "expired")
      assert.equal(missingRes.headers.get("X-Magpie-No-Retry"), null)
      await assert.rejects(() => plugin.provider.models(undefined, { auth: missingAuth }), /profile directory is missing/i)

      // Batch import via auth.import (deduplicates, skips non-google-ai-plan, isolates each, cleans up failed)
      const exportPayload = JSON.stringify([
        { id: "cred_openai", integrationID: "openai", label: "x", active: true, value: { type: "api", key: "sk" } },
        { id: "cred_c1", integrationID: "google-ai-plan", label: "carol@example.com", active: true, value: { type: "oauth", metadata: { email: "carol@example.com", sub: "sub-carol" } } },
        { id: "cred_c1_dup", integrationID: "google-ai-plan", label: "carol@example.com", active: false, value: { type: "oauth", metadata: { email: "carol@example.com", sub: "sub-carol" } } },
        { id: "cred_bad", integrationID: "google-ai-plan", label: "bad@example.com", active: false, value: { type: "oauth", metadata: { email: "bad@example.com", sub: "sub-bad", mockImportFail: true } } },
      ])
      const imported = await plugin.auth.import([exportPayload])
      assert.equal(Array.isArray(imported), true)
      assert.equal(imported.length, 2)
      assert.equal(imported[0].type, "success")
      assert.equal(imported[0].accountId, "carol@example.com")
      assert.ok(imported[0].metadata.profileId)
      assert.equal(imported[1].type, "failed")
      assert.equal(imported[1].accountId, "bad@example.com")

      // Empty / invalid import payload fails cleanly
      const badImport = await plugin.auth.import("not-json")
      assert.equal(badImport.type, "failed")

      // Browser OAuth failure cleans up its temporary profile directory
      const dirsBefore = new Set(fs.readdirSync(accountsRoot))
      process.env.MOCK_OAUTH_OUTCOME = "failed"
      process.env.MOCK_OAUTH_PENDING_POLLS = "0"
      const failFlow = await plugin.auth.methods[1].authorize()
      const failRes = await failFlow.callback()
      assert.equal(failRes.type, "failed")
      const dirsAfter = new Set(fs.readdirSync(accountsRoot))
      assert.deepEqual([...dirsAfter], [...dirsBefore], "failed OAuth must drop its temporary profile dir")
    } finally {
      process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
      delete process.env.MOCK_ACP_AUTH_FILE
      delete process.env.MOCK_OAUTH_OUTCOME
      delete process.env.MOCK_OAUTH_PENDING_POLLS
    }
  })

  it("supports direct Method 0 browser OAuth, cancellation cleanup, in-place re-import, and stale profile retirement", { timeout: 30_000 }, async () => {
    const accountsRoot = path.join(tmpDir, "login-polish-accounts")
    const defaultAuthFile = path.join(tmpDir, "login-polish-default-auth.json")
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = accountsRoot
    process.env.MOCK_ACP_AUTH_FILE = defaultAuthFile

    try {
      fs.writeFileSync(defaultAuthFile, "[]")
      const plugin = await OpencodeAcpBridgePlugin()

      // 1. Unsigned-in Method 0 opens browser OAuth directly into default profile and saves a kept backup
      process.env.MOCK_OAUTH_EMAIL = "direct@example.com"
      process.env.MOCK_OAUTH_SUB = "sub-direct"
      process.env.MOCK_OAUTH_PENDING_POLLS = "0"
      const directFlow = await plugin.auth.methods[0].authorize()
      assert.equal(directFlow.method, "auto")
      assert.equal(new URL(directFlow.url).searchParams.get("prompt"), "select_account")
      const directAuth = await directFlow.callback()
      assert.equal(directAuth.type, "success")
      assert.equal(directAuth.key, "google-ai-plan")
      assert.equal(directAuth.accountId, "direct@example.com")
      assert.equal(fs.readdirSync(accountsRoot).some(name => isKeptProfileId(name)), true)

      // Default CLI sign-out still serves direct@example.com via its kept backup
      fs.writeFileSync(defaultAuthFile, "[]")
      const directClient = await plugin.auth.loader(async () => directAuth)
      const directRes = await directClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "[TEST:WHOAMI]" }] }),
      })
      assert.equal(directRes.status, 200)
      assert.match((await directRes.json()).content.find(b => b.type === "text")?.text || "", /email=direct@example\.com/)

      // 2. Startup and mid-flow cancellation leave zero stray profile dirs
      const dirsBeforeCancel = new Set(fs.readdirSync(accountsRoot))
      const preAbort = new AbortController()
      preAbort.abort()
      const m0Aborted = await (await plugin.auth.methods[0].authorize({}, { signal: preAbort.signal })).callback()
      assert.equal(m0Aborted.type, "failed")
      assert.match(m0Aborted.error, /cancelled/i)

      const impPreAborted = await plugin.auth.import(["[]"], { signal: preAbort.signal })
      assert.equal(impPreAborted.type, "failed")
      assert.match(impPreAborted.error, /cancelled/i)

      process.env.MOCK_OAUTH_NO_INTEGRATION = "1"
      const m1StartAc = new AbortController()
      setTimeout(() => m1StartAc.abort(), 120)
      const m1StartAborted = await (await plugin.auth.methods[1].authorize({}, { signal: m1StartAc.signal })).callback()
      assert.equal(m1StartAborted.type, "failed")
      assert.match(m1StartAborted.error, /cancelled/i)
      delete process.env.MOCK_OAUTH_NO_INTEGRATION

      process.env.MOCK_OAUTH_OUTCOME = "hang"
      const m1Flow = await plugin.auth.methods[1].authorize()
      assert.equal(new URL(m1Flow.url).searchParams.get("prompt"), "select_account")
      const m1CbAc = new AbortController()
      setTimeout(() => m1CbAc.abort(), 80)
      const m1CbAborted = await m1Flow.callback("", { signal: m1CbAc.signal })
      assert.equal(m1CbAborted.type, "failed")
      assert.match(m1CbAborted.error, /cancelled/i)
      delete process.env.MOCK_OAUTH_OUTCOME
      assert.deepEqual(new Set(fs.readdirSync(accountsRoot)), dirsBeforeCancel, "cancelled flows must leave no stray dirs")

      // 3. Repeated auth.import reuses existing isolated profile in-place (no duplicate dirs)
      const daveExport = JSON.stringify([
        { id: "cred_dave_1", integrationID: "google-ai-plan", label: "dave@example.com", active: true, value: { type: "oauth", metadata: { email: "dave@example.com", sub: "sub-dave" } } },
      ])
      const imp1 = await plugin.auth.import([daveExport])
      assert.equal(imp1.length, 1)
      assert.equal(imp1[0].type, "success")
      const daveProfile1 = imp1[0].metadata.profileId
      const dirsAfterImp1 = fs.readdirSync(accountsRoot).filter(n => !isKeptProfileId(n))
      assert.deepEqual(dirsAfterImp1, [daveProfile1])

      const daveExportRefresh = JSON.stringify([
        { id: "cred_dave_2", integrationID: "google-ai-plan", label: "dave@example.com", active: true, value: { type: "oauth", metadata: { email: "dave@example.com", sub: "sub-dave" } } },
      ])
      const imp2 = await plugin.auth.import([daveExportRefresh])
      assert.equal(imp2.length, 1)
      assert.equal(imp2[0].type, "success")
      assert.equal(imp2[0].metadata.profileId, daveProfile1, "re-importing same account must reuse existing profileId in-place")
      assert.deepEqual(fs.readdirSync(accountsRoot).filter(n => !isKeptProfileId(n)), [daveProfile1])

      // 4. Browser OAuth re-login of same account retires the superseded isolated profile directory
      process.env.MOCK_OAUTH_EMAIL = "dave@example.com"
      process.env.MOCK_OAUTH_SUB = "sub-dave"
      process.env.MOCK_OAUTH_PENDING_POLLS = "0"
      const reLoginFlow = await plugin.auth.methods[1].authorize()
      const reLoginAuth = await reLoginFlow.callback()
      assert.equal(reLoginAuth.type, "success")
      const daveProfile2 = reLoginAuth.metadata.profileId
      assert.notEqual(daveProfile2, daveProfile1)
      assert.equal(fs.existsSync(path.join(accountsRoot, daveProfile1)), false, "superseded profile dir must be removed after browser OAuth re-login")
      assert.deepEqual(fs.readdirSync(accountsRoot).filter(n => !isKeptProfileId(n)), [daveProfile2])

      // 5. Re-isolating second local CLI account via Method 0 also reuses its existing isolated profile in-place
      fs.writeFileSync(defaultAuthFile, daveExportRefresh)
      const reIsoAuth = await (await plugin.auth.methods[0].authorize()).callback()
      assert.equal(reIsoAuth.type, "success")
      assert.equal(reIsoAuth.metadata.profileId, daveProfile2)
      assert.deepEqual(fs.readdirSync(accountsRoot).filter(n => !isKeptProfileId(n)), [daveProfile2])
    } finally {
      process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
      delete process.env.MOCK_ACP_AUTH_FILE
      delete process.env.MOCK_OAUTH_EMAIL
      delete process.env.MOCK_OAUTH_SUB
      delete process.env.MOCK_OAUTH_PENDING_POLLS
      delete process.env.MOCK_OAUTH_NO_INTEGRATION
      delete process.env.MOCK_OAUTH_OUTCOME
    }
  })

  it("keeps one warm session through system layout changes, suggestions, masking, and image omission", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()
    const startCount = readJsonLines(logFile).filter((entry) => entry.event === "session_new").length
    const send = (messages, options = {}) => client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "magpie-" + "f".repeat(24) },
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages, ...options }),
    })
    const opener = { role: "user", content: [
      { type: "text", text: "Send the report to alice@example.com" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
    ] }
    const first = await send([{ role: "system", content: "Report assistant" }, opener])
    assert.equal(first.status, 200)
    const assistant = { role: "assistant", content: (await first.json()).content }
    const changedAssistant = structuredClone(assistant)
    for (const block of changedAssistant.content) {
      if (block.type === "text") block.text = block.text.replace("alice@example.com", "{{EMAIL_abcd2345}}")
    }
    const masked = { role: "user", content: [
      { type: "text", text: "Send the report to {{EMAIL_abcd2345}}" },
      { type: "text", text: "[1.2 MB image left out here: screenshot]" },
    ] }
    const suggestion = { role: "user", content: "[SUGGESTION MODE: Reply with ONLY the suggestion.]" }
    const sse = await send([masked, changedAssistant, suggestion], { system: "Report assistant", stream: true })
    const events = await readSseEvents(sse)
    assert.equal(events.find((event) => event.event === "message_delta").data.delta.stop_reason, "end_turn")
    const empty = await send([masked, changedAssistant, suggestion], { system: "Report assistant" })
    assert.deepEqual((await empty.json()).content, [])
    const next = await send([masked, changedAssistant, { role: "user", content: "Send it now" }], {
      system: "Report assistant", output_config: { format: { type: "json_object" } },
    })
    assert.equal(next.status, 200)
    assert.match((await next.json()).content.find((block) => block.type === "text").text, /Respond with a single JSON object/)
    const logs = readJsonLines(logFile)
    assert.equal(logs.filter((entry) => entry.event === "session_new").length - startCount, 1)
    assert.equal(logs.filter((entry) => entry.event === "session_prompt").length, 2)
  })

  it("answers a subagent summary during streaming and accepts an immediate retry after abort", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    const client = await plugin.auth.loader()
    const signal = new AbortController()
    const opening = { role: "user", content: "[TEST:SLOW_CANCEL]" }
    const send = (messages, stream, abortSignal) => client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      signal: abortSignal,
      headers: { "x-magpie-session": "summary-conv", "x-magpie-subagent": "worker-1" },
      body: JSON.stringify({ model: "gemini-4-neon", stream, messages }),
    })
    const stream = await send([opening], true, signal.signal)
    assert.equal(stream.status, 200)
    const reader = stream.body.getReader()
    assert.equal((await reader.read()).done, false)
    const summary = await send([opening, { role: "assistant", content: "Working" }, {
      role: "user", content: "Describe your latest action in 3-5 words",
    }], false)
    assert.equal(summary.status, 200)
    signal.abort()
    const retry = await send([opening, { role: "assistant", content: "Working" }, { role: "user", content: "Retry" }], false)
    assert.equal(retry.status, 200)
    assert.match((await retry.json()).content.find((block) => block.type === "text").text, /Retry/)
    await reader.cancel()
  })

  it("rejects incomplete history, recovers rewritten tool IDs, and reclaims a moved-on tool round", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()
    const tools = [{ name: "Read" }, { name: "Grep" }]
    const send = (scope, messages) => client.fetch("http://google-ai-plan.local/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": scope },
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages }),
    })
    const outcome = (id) => ({ type: "tool_result", tool_use_id: id, content: "ok" })
    const user = (content) => ({ role: "user", content })
    const assistant = (content) => ({ role: "assistant", content })
    const incomplete = await send("incomplete", [user([outcome("unknown")])])
    assert.equal(incomplete.status, 400)
    assert.equal(incomplete.headers.get("X-Magpie-No-Retry"), "true")
    assert.equal((await incomplete.json()).error.code, "tool_history_incomplete")
    assert.equal(readJsonLines(logFile).filter((entry) => entry.event === "session_prompt").length, 0)

    const opening = user("[TEST:PARALLEL_TOOLS]")
    const initial = await send("rename", [opening])
    const round = (await initial.json()).content
    const rewritten = round.map((block, index) => block.type === "tool_use" ? { ...block, id: "renamed_" + index } : block)
    const renamed = await send("rename", [opening, assistant(rewritten), user(rewritten.filter((block) => block.type === "tool_use").map((block) => outcome(block.id)))])
    assert.equal(renamed.status, 200)
    assert.equal((await renamed.json()).stop_reason, "end_turn")

    const old = await send("moved", [opening])
    const oldRound = (await old.json()).content
    const oldPid = readJsonLines(logFile).filter((entry) => entry.event === "session_prompt").at(-1).pid
    const moved = await send("moved", [
      opening, assistant(oldRound), user(oldRound.filter((block) => block.type === "tool_use").map((block) => outcome(block.id))),
      assistant([{ type: "tool_use", id: "call_provider", name: "Read", input: {} }]), user([outcome("call_provider")]),
    ])
    assert.equal(moved.status, 200)
    assert.equal((await moved.json()).stop_reason, "end_turn")
    assert.ok(readJsonLines(logFile).some((entry) => entry.event === "session_delete" && entry.pid === oldPid))
  })

  it("applies tool choices, environment effort and thinking controls, and dynamic account caps", { timeout: 30_000 }, async () => {
    const env = ["OPENCODE_ACP_MAX_PROCS", "OPENCODE_ACP_THINKING", "OPENCODE_ACP_EFFORT"]
    const previous = env.map((name) => process.env[name])
    process.env.OPENCODE_ACP_MAX_PROCS = "1"
    process.env.OPENCODE_ACP_THINKING = "off"
    process.env.OPENCODE_ACP_EFFORT = "medium"
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      const client = await plugin.auth.loader()
      const send = (tool_choice, name) => client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon-high", stream: false, tool_choice,
          tools: [{ name: "Read" }, { name: "Grep" }], messages: [{ role: "user", content: name }],
        }),
      })
      for (const [choice, tools, directive] of [
        ["none", "[]", null],
        [{ type: "tool", name: "Read" }, "[Read]", 'MUST call the "Read" tool'],
        [{ type: "any" }, "[Read,Grep]", "MUST call one of the available tools"],
      ]) {
        const response = await send(choice, JSON.stringify(choice))
        assert.equal(response.status, 200)
        const content = (await response.json()).content
        assert.ok(content.every((block) => block.type === "text"))
        assert.ok(content[0].text.includes("effort=medium tools=" + tools))
        if (directive) assert.ok(content[0].text.includes(directive))
        else assert.ok(!content[0].text.includes("Tool choice requirement"))
        assert.equal(activeSessions.size, 1)
      }
      const invalid = await send({ type: "tool", name: "Other" }, "bad choice")
      assert.equal(invalid.status, 400)
      assert.equal(invalid.headers.get("X-Magpie-No-Retry"), "true")
    } finally {
      env.forEach((name, index) => previous[index] === undefined ? delete process.env[name] : (process.env[name] = previous[index]))
    }
  })

  it("injects lightweight env, skips MCP for pure-text turns, rebuilds when tools arrive, and avoids hot-path auth list blocking", { timeout: 30_000 }, async () => {
    const prevWatcher = process.env.OPENCODE_DISABLE_FILEWATCHER
    const prevAuthCache = process.env.OPENCODE_ACP_AUTH_CACHE_MS
    const accountsRoot = path.join(tmpDir, "perf-accounts")
    const defaultAuthFile = path.join(tmpDir, "perf-default-auth.json")
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = accountsRoot
    process.env.MOCK_ACP_AUTH_FILE = defaultAuthFile
    process.env.OPENCODE_DISABLE_FILEWATCHER = "0"

    const credAlice = {
      id: "cred_perf_alice",
      integrationID: "google-ai-plan",
      label: "perf-alice@example.com",
      active: true,
      value: { type: "oauth", metadata: { email: "perf-alice@example.com", sub: "sub-perf-alice" } },
    }
    const credBob = {
      id: "cred_perf_bob",
      integrationID: "google-ai-plan",
      label: "perf-bob@example.com",
      active: true,
      value: { type: "oauth", metadata: { email: "perf-bob@example.com", sub: "sub-perf-bob" } },
    }

    try {
      fs.writeFileSync(defaultAuthFile, JSON.stringify([credAlice]))
      const plugin = await OpencodeAcpBridgePlugin()
      const aliceAuth = await (await plugin.auth.methods[0].authorize()).callback()
      assert.equal(aliceAuth.type, "success")
      assert.equal(aliceAuth.key, "google-ai-plan")

      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)
      const client = await plugin.auth.loader(async () => aliceAuth)
      const headers = { "Content-Type": "application/json", "x-magpie-session": "sess-lazy-mcp" }

      // 1. Pure-text turn 1 -> skips MCP (mcpCount === 0), injects lightweight env while respecting external override, zero auth_list on kept hot path
      const t1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "Pure text turn 1" }] }),
      })
      assert.equal(t1.status, 200)
      const m1 = await t1.json()
      let logs = readJsonLines(logFile)
      let news = logs.filter(e => e.event === "session_new")
      assert.equal(news.length, 1)
      assert.equal(news[0].mcpCount, 0, "pure-text turn must not mount mcp-server.mjs")
      assert.equal(news[0].lightEnv.OPENCODE_DISABLE_FILEWATCHER, "0", "explicit env override must win")
      assert.equal(news[0].lightEnv.OPENCODE_DISABLE_MODELS_FETCH, "1")
      assert.equal(news[0].lightEnv.OPENCODE_DISABLE_AUTOUPDATE, "1")
      assert.equal(news[0].lightEnv.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS, "1")
      assert.equal(logs.filter(e => e.event === "auth_list").length, 0, "kept backup default account must not run auth list on hot path")

      // 2. Pure-text turn 2 -> reuses warm no-MCP session (still 1 session_new)
      const t2Messages = [
        { role: "user", content: "Pure text turn 1" },
        { role: "assistant", content: m1.content },
        { role: "user", content: "Pure text turn 2" },
      ]
      const t2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: t2Messages }),
      })
      assert.equal(t2.status, 200)
      const m2 = await t2.json()
      assert.equal(readJsonLines(logFile).filter(e => e.event === "session_new").length, 1)

      // 3. Turn 3 introduces tools -> rebuilds with MCP (mcpCount === 1), stops old no-MCP session, executes tool calls cleanly
      const tools = [
        { name: "Read", description: "Read file", input_schema: { type: "object", properties: { path: { type: "string" } } } },
        { name: "Grep", description: "Search files", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
      ]
      const t3Messages = [
        ...t2Messages,
        { role: "assistant", content: m2.content },
        { role: "user", content: "[TEST:PARALLEL_TOOLS] Now call tools" },
      ]
      const t3 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: t3Messages }),
      })
      assert.equal(t3.status, 200)
      const m3 = await t3.json()
      assert.equal(m3.stop_reason, "tool_use")
      const toolCalls = m3.content.filter(b => b.type === "tool_use")
      assert.equal(toolCalls.length, 2)

      // Complete tool round
      const t3bMessages = [
        ...t3Messages,
        { role: "assistant", content: m3.content },
        { role: "user", content: toolCalls.map(c => ({ type: "tool_result", tool_use_id: c.id, content: `result:${c.name}` })) },
      ]
      const t3b = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, tools, messages: t3bMessages }),
      })
      assert.equal(t3b.status, 200)
      const m3b = await t3b.json()
      assert.equal(m3b.stop_reason, "end_turn")
      news = readJsonLines(logFile).filter(e => e.event === "session_new")
      assert.equal(news.length, 2, "adding tools to a no-MCP session must rebuild once with MCP enabled")
      assert.equal(news[1].mcpCount, 1)
      assert.equal(activeSessions.size, 1, "superseded no-MCP session must be closed on upgrade")

      // 4. Turn 4 drops tools back to [] -> reuses warm MCP session via updateTools([]) without respawning
      const t4Messages = [
        ...t3bMessages,
        { role: "assistant", content: m3b.content },
        { role: "user", content: "Back to pure text" },
      ]
      const t4 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: t4Messages }),
      })
      assert.equal(t4.status, 200)
      assert.match((await t4.json()).content.find(b => b.type === "text")?.text || "", /tools=\[\]/)
      assert.equal(readJsonLines(logFile).filter(e => e.event === "session_new").length, 2)

      // 5. Legacy default account without kept backup uses stale-while-revalidate when cache TTL expires
      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      await removeDirSafe(accountsRoot)
      process.env.OPENCODE_ACP_AUTH_CACHE_MS = "15"
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

      const legacyAuth = { key: "google-ai-plan", metadata: { email: "perf-alice@example.com", sub: "sub-perf-alice" } }
      const legacyClient = await plugin.auth.loader(async () => legacyAuth)
      const leg1 = await legacyClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-legacy-swr" },
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "first legacy" }] }),
      })
      assert.equal(leg1.status, 200)

      // Switch CLI to Bob and wait past the 15ms cache TTL
      fs.writeFileSync(defaultAuthFile, JSON.stringify([credBob]))
      await new Promise(r => setTimeout(r, 40))

      // Next hot-path request serves immediately using stale cache while refreshing in background
      const leg2 = await legacyClient.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-legacy-swr-2" },
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "stale fast path" }] }),
      })
      assert.equal(leg2.status, 200)

      // Wait for background refresh to observe Bob, then subsequent request returns failover-safe 401
      const deadline = Date.now() + 3000
      let driftedStatus = 200
      while (Date.now() < deadline) {
        const probeRes = await legacyClient.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-magpie-session": "sess-legacy-swr-3" },
          body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "after refresh" }] }),
        })
        driftedStatus = probeRes.status
        if (driftedStatus === 401) break
        await new Promise(r => setTimeout(r, 60))
      }
      assert.equal(driftedStatus, 401, "background auth cache refresh must detect CLI drift for subsequent requests")
    } finally {
      process.env.OPENCODE_ACP_ACCOUNTS_DIR = defaultAccountsDir
      delete process.env.MOCK_ACP_AUTH_FILE
      if (prevWatcher === undefined) delete process.env.OPENCODE_DISABLE_FILEWATCHER
      else process.env.OPENCODE_DISABLE_FILEWATCHER = prevWatcher
      if (prevAuthCache === undefined) delete process.env.OPENCODE_ACP_AUTH_CACHE_MS
      else process.env.OPENCODE_ACP_AUTH_CACHE_MS = prevAuthCache
    }
  })

  it("skips eager standby in auth.loader, replenishes opt-in standby after first turn, and overlaps stop with spawn on MCP upgrade", { timeout: 30_000 }, async () => {
    const prevStandby = process.env.OPENCODE_ACP_STANDBY
    process.env.OPENCODE_ACP_STANDBY = "1"
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

      const client = await plugin.auth.loader()
      assert.equal(standbyPool.size, 0, "auth.loader must not eagerly spawn a standby process before requests")
      assert.equal(activeSessions.size, 0)

      const headers = { "Content-Type": "application/json", "x-magpie-session": "sess-standby-e2e" }
      const t1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "First turn via warm standby" }],
        }),
      })
      assert.equal(t1.status, 200)
      const m1 = await t1.json()
      assert.equal(activeSessions.size, 1)
      const firstSession = [...activeSessions][0]
      const firstPid = firstSession.child?.pid
      const firstSessionId = firstSession.sessionId
      assert.ok(firstPid && firstSessionId, "first turn cold-started session must have a live child PID and sessionId")
      assert.equal(standbyPool.size, 1, "spawning under pool cap must replenish a new standby")
      const nextStandby = [...standbyPool.values()][0]
      await nextStandby.readyPromise
      const nextStandbyPid = nextStandby.child?.pid
      const nextStandbySessionId = nextStandby.sessionId
      assert.equal(nextStandbyPid, firstPid, "same-account standby must share the account worker process")
      assert.notEqual(nextStandbySessionId, firstSessionId, "replenished standby must have its own sessionId")

      // Turn 2 adds tools -> upgrades text-only session to MCP-enabled session using replenished standby while stopping old session in parallel
      const tools = [{ name: "Read", description: "Read file", input_schema: { type: "object", properties: { path: { type: "string" } } } }]
      const t2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          tools,
          messages: [
            { role: "user", content: "First turn via warm standby" },
            { role: "assistant", content: m1.content },
            { role: "user", content: "Upgrade to MCP" },
          ],
        }),
      })
      assert.equal(t2.status, 200)
      assert.equal(activeSessions.size, 1)
      assert.equal([...activeSessions][0].child?.pid, nextStandbyPid, "MCP upgrade should share the account worker PID")
      assert.notEqual([...activeSessions][0].sessionId, firstSessionId, "MCP upgrade should create a fresh MCP session")
      const logs = readJsonLines(logFile)
      assert.ok(logs.some(e => e.event === "session_delete" && e.sessionId === firstSessionId), "old session must be deleted before upgrade returns")

      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      assert.equal(standbyPool.size, 0, "resetBridgeStateForTests must clear all standby processes")
      assert.equal(activeSessions.size, 0)
    } finally {
      if (prevStandby === undefined) delete process.env.OPENCODE_ACP_STANDBY
      else process.env.OPENCODE_ACP_STANDBY = prevStandby
    }
  })

  it("adopts Tier 1 profile-matched standby with MCP tools across conversations and runs streaming without blocking on evicted stopTasks", { timeout: 30_000 }, async () => {
    const prevStandby = process.env.OPENCODE_ACP_STANDBY
    process.env.OPENCODE_ACP_STANDBY = "1"
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

      const client = await plugin.auth.loader()
      const tools = [
        { name: "Read", description: "Read file", input_schema: { type: "object", properties: { path: { type: "string" } } } },
        { name: "Grep", description: "Search", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
      ]

      // Conversation 1 spawns with tools and replenishes a profile-matched standby (same system + tools + model)
      const c1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-tier1-a" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "Shared agent instructions",
          stream: false,
          tools,
          messages: [{ role: "user", content: "Conv A hello" }],
        }),
      })
      assert.equal(c1.status, 200)
      assert.equal(standbyPool.size, 1)
      const warmed = [...standbyPool.values()][0]
      await warmed.readyPromise
      const warmedPid = warmed.child?.pid
      const warmedSessionId = warmed.sessionId
      assert.ok(warmedPid && warmedSessionId, "replenished standby must have pre-created sessionId")

      const newBeforeC2 = readJsonLines(logFile).filter(e => e.event === "session_new" && e.pid === warmedPid).length
      assert.equal(newBeforeC2, 2, "shared worker already ran session/new for conversation 1 and the warmed standby")

      // Conversation 2 (different x-magpie-session, same system + tools) hits Tier 1 -> 0 extra session/new RPC, working parallel MCP tool calls!
      const c2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-tier1-b" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "Shared agent instructions",
          stream: false,
          tools,
          messages: [{ role: "user", content: "[TEST:PARALLEL_TOOLS]" }],
        }),
      })
      assert.equal(c2.status, 200)
      const m2 = await c2.json()
      assert.equal(m2.stop_reason, "tool_use")
      const toolUses = m2.content.filter(b => b.type === "tool_use")
      assert.equal(toolUses.length, 2)

      const adoptedC2 = [...activeSessions].find(s => s.sessionId === warmedSessionId)
      assert.ok(adoptedC2, "Tier 1 hit must adopt the standby sessionId directly")
      assert.equal(adoptedC2.child?.pid, warmedPid, "Tier 1 hit must remain on the shared account worker PID")

      const logsAfterC2 = readJsonLines(logFile)
      assert.equal(
        logsAfterC2.filter(e => e.event === "session_new" && e.sessionId === warmedSessionId).length,
        1,
        "Tier 1 hit must not issue a second session/new RPC for the adopted standby session",
      )
      assert.ok(
        logsAfterC2.some(e => e.event === "session_prompt" && e.sessionId === warmedSessionId && String(e.promptText || "").includes("[TEST:PARALLEL_TOOLS]")),
        "Tier 1 hit must execute the prompt directly on the adopted standby sessionId",
      )

      // Complete tool_result continuation over persistent mux MCP channel
      const c2Done = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-tier1-b" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "Shared agent instructions",
          stream: false,
          tools,
          messages: [
            { role: "user", content: "[TEST:PARALLEL_TOOLS]" },
            { role: "assistant", content: m2.content },
            {
              role: "user",
              content: toolUses.map(tu => ({
                type: "tool_result",
                tool_use_id: tu.id,
                content: `mux-ok-${tu.name}`,
              })),
            },
          ],
        }),
      })
      assert.equal(c2Done.status, 200)
      const m2Done = await c2Done.json()
      assert.equal(m2Done.stop_reason, "end_turn")
      assert.ok(m2Done.content.some(b => b.type === "text" && b.text.includes("mux-ok-Read") && b.text.includes("mux-ok-Grep")))

      // Streaming turn replacing sess-tier1-a returns SSE cleanly without stalling
      const streamResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-tier1-a" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "Shared agent instructions",
          stream: true,
          tools,
          messages: [{ role: "user", content: "Fresh streaming opening replacing idle slot" }],
        }),
      })
      assert.equal(streamResp.status, 200)
      const sseText = await streamResp.text()
      assert.ok(sseText.includes("event: message_stop"))

      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      assert.equal(standbyPool.size, 0)
      assert.equal(activeSessions.size, 0)
    } finally {
      if (prevStandby === undefined) delete process.env.OPENCODE_ACP_STANDBY
      else process.env.OPENCODE_ACP_STANDBY = prevStandby
    }
  })

  it("proactively reaps idle ACP sessions after OPENCODE_ACP_IDLE_TTL_MS without waiting for another HTTP request", { timeout: 30_000 }, async () => {
    const prevIdleTtl = process.env.OPENCODE_ACP_IDLE_TTL_MS
    process.env.OPENCODE_ACP_IDLE_TTL_MS = "80"
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

      const client = await plugin.auth.loader()
      const resp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-proactive-idle" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "Single request before going idle" }],
        }),
      })
      assert.equal(resp.status, 200)
      assert.equal(activeSessions.size, 1)
      const idlePid = [...activeSessions][0].child?.pid
      assert.ok(idlePid)

      // Send NO further HTTP requests; proactive idle timer must automatically stop and exit the session
      const deadline = Date.now() + 3000
      while (activeSessions.size > 0 && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 25))
      }
      assert.equal(activeSessions.size, 0, "idle ACP session must be proactively stopped once OPENCODE_ACP_IDLE_TTL_MS elapses")
      const deleteDeadline = Date.now() + 2000
      while (
        !readJsonLines(logFile).some(e => e.event === "session_delete" && e.pid === idlePid)
        && Date.now() < deleteDeadline
      ) {
        await new Promise(r => setTimeout(r, 25))
      }
      const logs = readJsonLines(logFile)
      assert.ok(
        logs.some(e => e.event === "session_delete" && e.pid === idlePid),
        "proactive idle reaper must delete and stop the underlying ACP session",
      )
    } finally {
      if (prevIdleTtl === undefined) delete process.env.OPENCODE_ACP_IDLE_TTL_MS
      else process.env.OPENCODE_ACP_IDLE_TTL_MS = prevIdleTtl
    }
  })

  it("keeps standby disabled by default and never exceeds per-account or total pool caps when OPENCODE_ACP_STANDBY=1", { timeout: 30_000 }, async () => {
    const prevStandby = process.env.OPENCODE_ACP_STANDBY
    delete process.env.OPENCODE_ACP_STANDBY
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      const client = await plugin.auth.loader()
      assert.equal(standbyPool.size, 0, "standby must be disabled on auth.loader by default")

      const defaultResp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "sess-no-standby" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          stream: false,
          messages: [{ role: "user", content: "Turn with default standby=off" }],
        }),
      })
      assert.equal(defaultResp.status, 200)
      assert.equal(activeSessions.size, 1)
      assert.equal(standbyPool.size, 0, "no speculative standby process should spawn when OPENCODE_ACP_STANDBY is unset")

      // Enable opt-in standby and fill the default 3-slot per-account pool: activeSessions + standbyPool must stay <= 3
      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      process.env.OPENCODE_ACP_STANDBY = "1"
      const optInClient = await plugin.auth.loader()
      assert.equal(standbyPool.size, 0)

      for (let i = 0; i < 3; i++) {
        const r = await optInClient.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-magpie-session": `sess-standby-cap-${i}` },
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: `Standby cap slot ${i}` }],
          }),
        })
        assert.equal(r.status, 200)
        assert.ok(
          activeSessions.size + standbyPool.size <= 3,
          `activeSessions (${activeSessions.size}) + standbyPool (${standbyPool.size}) must never exceed per-account cap 3`,
        )
      }
      assert.equal(activeSessions.size, 3)
      assert.equal(standbyPool.size, 0, "at full 3-slot account capacity, standby must not push processes above 3")
    } finally {
      if (prevStandby === undefined) delete process.env.OPENCODE_ACP_STANDBY
      else process.env.OPENCODE_ACP_STANDBY = prevStandby
    }
  })

  it("runs concurrent isolated conversations, parallel/staggered tools, updateTools, and Tier 1 standby over in-process HTTP MCP inside one shared worker", { timeout: 30_000 }, async () => {
    const prevHttp = process.env.MOCK_ACP_HTTP_MCP
    const prevStandby = process.env.OPENCODE_ACP_STANDBY
    process.env.MOCK_ACP_HTTP_MCP = "1"
    process.env.OPENCODE_ACP_STANDBY = "1"
    try {
      const plugin = await OpencodeAcpBridgePlugin()
      await plugin.provider.models({}, { refresh: true })
      if (fs.existsSync(logFile)) fs.unlinkSync(logFile)

      const client = await plugin.auth.loader()
      const toolsV1 = [
        { name: "Read", description: "Read file", input_schema: { type: "object", properties: { path: { type: "string" } } } },
        { name: "Grep", description: "Search", input_schema: { type: "object", properties: { pattern: { type: "string" } } } },
      ]
      const toolsV2 = [
        ...toolsV1,
        { name: "Bash", description: "Run shell", input_schema: { type: "object", properties: { cmd: { type: "string" } } } },
      ]

      // 2 concurrent conversations with distinct system prompts share 1 worker PID while staying fully isolated
      const [sysRespA, sysRespB] = await Promise.all([
        client.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-magpie-session": "http-iso-a" },
          body: JSON.stringify({
            model: "gemini-4-neon",
            system: "PROMPT_ONE_ONLY",
            stream: false,
            tools: toolsV1,
            messages: [{ role: "user", content: "[TEST:ECHO_SYSTEM]" }],
          }),
        }),
        client.fetch("http://google-ai-plan.local/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-magpie-session": "http-iso-b" },
          body: JSON.stringify({
            model: "gemini-4-neon",
            system: "PROMPT_TWO_ONLY",
            stream: false,
            tools: toolsV1,
            messages: [{ role: "user", content: "[TEST:ECHO_SYSTEM]" }],
          }),
        }),
      ])
      assert.equal(sysRespA.status, 200)
      assert.equal(sysRespB.status, 200)
      const txtA = (await sysRespA.json()).content.filter(b => b.type === "text").map(b => b.text).join("")
      const txtB = (await sysRespB.json()).content.filter(b => b.type === "text").map(b => b.text).join("")
      assert.ok(txtA.includes("SYS=PROMPT_ONE_ONLY"), `expected PROMPT_ONE_ONLY, got: ${txtA}`)
      assert.ok(txtB.includes("SYS=PROMPT_TWO_ONLY"), `expected PROMPT_TWO_ONLY, got: ${txtB}`)
      assert.equal(workerPool.size, 1, "both concurrent conversations + standby must share 1 worker process")
      assert.equal(activeSessions.size, 2)
      const sharedPid = [...activeSessions][0].child?.pid
      assert.ok([...activeSessions].every(s => s.child?.pid === sharedPid))
      assert.ok([...activeSessions].every(s => s.httpMcpRoute && !s.controlServer))

      // Parallel tool call + tool_result continuation + updateTools over HTTP MCP
      const p1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "http-iso-a" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "PROMPT_ONE_ONLY",
          stream: false,
          tools: toolsV2,
          messages: [
            { role: "user", content: "[TEST:ECHO_SYSTEM]" },
            { role: "assistant", content: [{ type: "text", text: txtA }] },
            { role: "user", content: "[TEST:PARALLEL_TOOLS]" },
          ],
        }),
      })
      assert.equal(p1.status, 200)
      const m1 = await p1.json()
      assert.equal(m1.stop_reason, "tool_use")
      const toolUses = m1.content.filter(b => b.type === "tool_use")
      assert.equal(toolUses.length, 2)

      const p2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": "http-iso-a" },
        body: JSON.stringify({
          model: "gemini-4-neon",
          system: "PROMPT_ONE_ONLY",
          stream: false,
          tools: toolsV2,
          messages: [
            { role: "user", content: "[TEST:ECHO_SYSTEM]" },
            { role: "assistant", content: [{ type: "text", text: txtA }] },
            { role: "user", content: "[TEST:PARALLEL_TOOLS]" },
            { role: "assistant", content: m1.content },
            {
              role: "user",
              content: toolUses.map(tu => ({
                type: "tool_result",
                tool_use_id: tu.id,
                content: `http-ok-${tu.name}`,
              })),
            },
          ],
        }),
      })
      assert.equal(p2.status, 200)
      const m2 = await p2.json()
      assert.equal(m2.stop_reason, "end_turn")
      assert.ok(m2.content.some(b => b.type === "text" && b.text.includes("http-ok-Read") && b.text.includes("http-ok-Grep")))

      const logs = readJsonLines(logFile)
      assert.ok(logs.some(e => e.event === "session_new" && e.mcpTransport === "http"), "session/new must mount HTTP MCP")
      assert.ok(logs.every(e => e.event !== "session_new" || e.mcpTransport !== "stdio"), "no stdio MCP child should spawn when HTTP MCP is supported")
      assert.ok(logs.some(e => e.event === "mcp_tools_list_changed"), "updateTools must deliver notifications/tools/list_changed over HTTP SSE")

      await resetBridgeStateForTests()
      await resetSessionLedgerForTests()
      assert.equal(workerPool.size, 0, "teardown must exit shared worker")
      assert.equal(getHttpMcpStats().routes, 0, "teardown must close all HTTP MCP routes")
      assert.equal(getHttpMcpStats().listening, false, "teardown must stop shared HTTP MCP server")
    } finally {
      if (prevHttp === undefined) delete process.env.MOCK_ACP_HTTP_MCP
      else process.env.MOCK_ACP_HTTP_MCP = prevHttp
      if (prevStandby === undefined) delete process.env.OPENCODE_ACP_STANDBY
      else process.env.OPENCODE_ACP_STANDBY = prevStandby
    }
  })

  it("passes minimal and xhigh thinking efforts through for Gemini Helium with adaptive thinking", { timeout: 30_000 }, async () => {
    const plugin = await OpencodeAcpBridgePlugin()
    await plugin.provider.models({}, { refresh: true })
    const client = await plugin.auth.loader()

    const observed = []
    for (const effort of ["minimal", "xhigh"]) {
      const resp = await client.fetch("http://google-ai-plan.local/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-magpie-session": `helium-${effort}` },
        body: JSON.stringify({
          model: "gemini-helium",
          stream: false,
          thinking: { type: "adaptive" },
          output_config: { effort },
          messages: [{ role: "user", content: `Helium ${effort} check` }],
        }),
      })
      assert.equal(resp.status, 200)
      const data = await resp.json()
      const text = data.content.filter(b => b.type === "text").map(b => b.text).join("")
      assert.ok(text.includes(`effort=${effort}`), `expected effort=${effort} in response, got: ${text}`)
      observed.push(effort)
    }
    assert.deepEqual(observed, ["minimal", "xhigh"])

    const logs = readJsonLines(logFile)
    assert.ok(logs.some(e => e.event === "set_config_option" && e.configId === "model" && e.value === "google-ai-plan/gemini-helium"))
    assert.ok(logs.some(e => e.event === "set_config_option" && e.configId === "effort" && e.value === "minimal"))
    assert.ok(logs.some(e => e.event === "set_config_option" && e.configId === "effort" && e.value === "xhigh"))
  })

})
