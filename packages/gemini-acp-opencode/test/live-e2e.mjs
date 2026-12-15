import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { OpencodeAcpBridgePlugin, resetBridgeStateForTests } from "../index.mjs"
import { activeSessions } from "../lib/acp-session.mjs"
import { findOpencodeCli, probeAcpCatalog, probeAuth, removeDirSafe } from "../lib/opencode-cli.mjs"
import { resetSessionLedgerForTests } from "../lib/session-ledger.mjs"

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-live-e2e-"))
process.env.OPENCODE_ACP_CATALOG_CACHE = path.join(tmpDir, "live-catalog.json")

try {
  console.log("1. Checking local opencode CLI & Google AI plan authentication...")
  const cliPath = findOpencodeCli()
  assert.ok(cliPath, "opencode CLI must be installed for live E2E test")
  console.log(`   Found CLI: ${cliPath}`)

  const auth = await probeAuth(cliPath)
  assert.equal(auth.signedIn, true, `opencode must be signed in (got: ${JSON.stringify(auth)})`)
  console.log(`   Signed in: yes (${auth.entries.length} stored credential(s))`)

  console.log("2. Probing live ACP model catalog...")
  const models = await probeAcpCatalog(cliPath)
  assert.ok(models.length > 0, "expected at least one Google AI plan model from opencode acp")
  console.log(`   Discovered models: ${models.map(m => m.id).join(", ")}`)

  const testModel = models.find(m => m.id === "gemini-flash-lite-latest")
    || models.find(m => m.id.includes("flash"))
    || models[0]
  console.log(`   Using live model: ${testModel.id}`)

  const plugin = await OpencodeAcpBridgePlugin()
  const client = await plugin.auth.loader()
  const headers = {
    "Content-Type": "application/json",
    "x-magpie-session": `live-e2e-${Date.now()}`,
  }

  const tools = [
    {
      name: "get_secret_code",
      description: "Returns a deterministic verification code for a given city. Must be called when asked for a city's secret code.",
      input_schema: {
        type: "object",
        properties: {
          city: { type: "string", description: "City name" },
        },
        required: ["city"],
      },
    },
  ]

  console.log("3. Testing live MCP tool call + tool_result continuation...")
  const prompt1 = {
    role: "user",
    content: "Call the get_secret_code tool for city \"Tokyo\" and then reply with the exact code it returns.",
  }
  const r1 = await client.fetch("http://google-ai-plan.local/v1/messages", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: `google-ai-plan/${testModel.id}`,
      stream: false,
      thinking: { type: "disabled" },
      tools,
      messages: [prompt1],
    }),
  })
  assert.equal(r1.status, 200, `Turn 1 step 1 failed with HTTP ${r1.status}`)
  const m1 = await r1.json()
  assert.equal(m1.stop_reason, "tool_use", `Expected stop_reason=tool_use, got ${m1.stop_reason}: ${JSON.stringify(m1.content)}`)
  const toolUse = m1.content.find(b => b.type === "tool_use")
  assert.ok(toolUse, "Expected tool_use block")
  assert.equal(toolUse.name, "get_secret_code")
  console.log(`   Received tool_use: ${toolUse.name}(${JSON.stringify(toolUse.input)})`)

  const historyAfterTool = [
    prompt1,
    { role: "assistant", content: m1.content },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: "TOKYO-7749-OK",
        },
      ],
    },
  ]
  const r2 = await client.fetch("http://google-ai-plan.local/v1/messages", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: `google-ai-plan/${testModel.id}`,
      stream: false,
      thinking: { type: "disabled" },
      tools,
      messages: historyAfterTool,
    }),
  })
  assert.equal(r2.status, 200, `Turn 1 step 2 failed with HTTP ${r2.status}`)
  const m2 = await r2.json()
  assert.equal(m2.stop_reason, "end_turn")
  const text2 = m2.content.filter(b => b.type === "text").map(b => b.text).join("")
  assert.match(text2, /TOKYO-7749-OK/)
  console.log(`   Tool continuation succeeded: ${text2.trim()}`)

  console.log("4. Testing idle session reuse on Turn 2 (streaming SSE)...")
  const r3 = await client.fetch("http://google-ai-plan.local/v1/messages", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: `google-ai-plan/${testModel.id}`,
      stream: true,
      thinking: { type: "disabled" },
      tools,
      messages: [
        ...historyAfterTool,
        { role: "assistant", content: m2.content },
        { role: "user", content: "Repeat the exact secret code you just told me and nothing else." },
      ],
    }),
  })
  assert.equal(r3.status, 200)
  const rawSse = await r3.text()
  assert.match(rawSse, /event: message_start/)
  assert.match(rawSse, /TOKYO-7749-OK/)
  assert.match(rawSse, /event: message_stop/)
  console.log("   Streaming Turn 2 idle reuse verified!")

  await resetBridgeStateForTests()
  await resetSessionLedgerForTests()
  assert.equal(activeSessions.size, 0, "Expected 0 active ACP sessions after reset")
  console.log("5. Live E2E suite passed cleanly!")
} finally {
  await resetBridgeStateForTests()
  await resetSessionLedgerForTests()
  await removeDirSafe(tmpDir)
}
