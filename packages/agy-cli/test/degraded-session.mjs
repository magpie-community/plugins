// plugins#1360: when agy opens a degraded ACP session with no model catalog
// (empty/model-less configOptions, empty availableModels, or no currentModelId)
// and rejects session/set_model with "Unknown model ID", the bridge must close
// the degraded session and answer a retryable 502 (code: "degraded_session")
// instead of blaming the account with HTTP 400. A healthy session whose catalog
// simply lacks the requested model stays 400, an account Google refused stays
// 403, and a session whose session/set_model succeeds is unaffected.
//
// bun test ./degraded-session.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { BASE_MODEL_ROWS, baseBody, createBridgeKit, modelsOutput, sleep } from "./testkit.mjs"

const ROWS = [
  ...BASE_MODEL_ROWS,
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
  ["gemini-4-neon-medium", "Gemini 4 Neon (Medium)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
  ["gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen (XHigh)"],
]

const UNKNOWN = (params) => ({ code: -32603, message: `Unknown model ID: ${params.modelId}` })

const REFUSED_LISTING = {
  code: 1,
  stderr: "Error: Eligibility check failed: PERMISSION_DENIED (code 403): You do not have a valid license of this product. (#3501). Please log out (/logout) and log back in (/login).\n",
}

function catalog(models, { current = models[0], levels = ["low", "medium", "high", "xhigh"], thought = "high" } = {}) {
  return [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: current,
      options: models.map(value => ({ value, name: value })) },
    { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: thought,
      options: levels.map(value => ({ value, name: value })) },
  ]
}

async function withKit(options, fn) {
  const kit = await createBridgeKit({
    modelsBehavior: { stdout: modelsOutput(ROWS) },
    agentVersion: "1.5.30",
    setModelError: UNKNOWN,
    ...options,
  })
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

async function ready(kit) {
  await kit.models()
  const warming = kit.plugin.provider.warming?.()
  if (warming) await warming
  for (let i = 0; i < 50 && kit.children.size; i++) await sleep(10)
}

function turn(model, effort) {
  return baseBody({
    model: `agy-cli/${model}`,
    tools: [],
    stream: false,
    thinking: { type: "adaptive" },
    output_config: { effort },
    messages: [{ role: "user", content: "hi" }],
  })
}

function bridgeSpawns(kit) {
  return kit.acpSpawns.map((spawn, index) => ({ spawn, index })).filter(item => item.spawn.env?.AGY_BRIDGE_TOKEN)
}

async function send(kit, model, effort) {
  await ready(kit)
  const listed = await kit.models()
  assert.ok(listed[model], `catalog has no ${model}: ${Object.keys(listed).join(", ")}`)
  const response = await kit.request(turn(model, effort))
  const body = await response.json()
  return { response, body }
}

test("plugins#1360 degraded session with no model catalog closes the session and answers a retryable 502", async () => {
  const cases = [
    ["empty configOptions", { sessionConfig: [] }, "gemini-4-neon", "high", "gemini-4-neon-high"],
    ["configOptions without a model select", {
      sessionConfig: [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "ask", options: [{ value: "ask", name: "Ask" }] }],
    }, "gemini-4-hydrogen", "xhigh", "gemini-4-hydrogen-xhigh"],
    ["model select with empty options", {
      sessionConfig: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "", options: [] }],
    }, "gemini-4-neon", "medium", "gemini-4-neon-medium"],
    ["empty availableModels", { offeredModels: [] }, "gemini-4-neon", "high", "gemini-4-neon-high"],
    ["missing currentModelId and no catalog (agy 1.5.30)", { initialAgyModel: null }, "gemini-4-neon", "high", "gemini-4-neon-high"],
  ]
  for (const [label, opts, model, effort, resolved] of cases) {
    await withKit(opts, async (kit) => {
      const { response, body } = await send(kit, model, effort)
      assert.equal(response.status, 502, `${label}: ${response.status} ${body.error?.message}`)
      assert.equal(body.error.type, "api_error", label)
      assert.equal(body.error.code, "degraded_session", label)
      assert.match(body.error.message, new RegExp(resolved), label)
      assert.match(body.error.message, /without a model catalog/, label)
      assert.match(body.error.message, /send the request again/, label)
      assert.doesNotMatch(body.error.message, /unavailable to this agy account/, label)
      assert.notEqual(response.headers.get("x-should-retry"), "false", label)
      const bridges = bridgeSpawns(kit)
      assert.equal(bridges.length, 1, label)
      assert.equal(bridges[0].spawn.child.closed, true, `${label}: degraded session still running`)
      assert.equal(kit.module.__agyTestAllProcs.size, 0, label)
      assert.equal(kit.module.__agyTestPool.size, 0, label)
    })
  }
})

test("plugins#1360 a retry after a degraded session opens a new process and selects through configOptions", async () => {
  await withKit({ sessionConfig: [] }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2 } }
    }
    const first = await send(kit, "gemini-4-neon", "medium")
    assert.equal(first.response.status, 502, first.body.error?.message)
    assert.equal(kit.module.__agyTestAllProcs.size, 0)

    kit.sessionConfig = catalog(["gemini-4-neon", "gemini-4-hydrogen"], { current: "gemini-4-hydrogen", thought: "low" })
    kit.setModelError = null
    const response = await kit.request(turn("gemini-4-neon", "medium"))
    assert.equal(response.status, 200, await response.clone().text())
    const message = await response.json()
    assert.match(message.content?.map(block => block.text).join(""), /ok/)
    const bridges = bridgeSpawns(kit)
    assert.equal(bridges.length, 2, "the closed session was reused")
    assert.equal(bridges[0].spawn.child.closed, true)
    assert.equal(bridges[1].spawn.child.closed, false)
    assert.deepEqual(kit.setConfigs, [
      { configId: "model", value: "gemini-4-neon" },
      { configId: "thought_level", value: "medium" },
    ])
  })
})

test("plugins#1360 a healthy catalog that lacks the requested model still answers 400", async () => {
  await withKit({
    sessionConfig: catalog(["gemini-4-hydrogen"], { current: "gemini-4-hydrogen" }),
  }, async (kit) => {
    const { response, body } = await send(kit, "gemini-4-neon", "high")
    assert.equal(response.status, 400, `${response.status} ${body.error?.message}`)
    assert.match(body.error.message, /unavailable to this agy account/)
  })
})

test("plugins#3137 a session that lists the model but not its levels answers a retryable 502, and the next one works", async () => {
  await withKit({
    sessionConfig: catalog(["gemini-4-neon", "gemini-4-hydrogen"], { current: "gemini-4-hydrogen", levels: [] }),
  }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2 } }
    }
    const { response, body } = await send(kit, "gemini-4-neon", "high")
    assert.equal(response.status, 502, `${response.status} ${body.error?.message}`)
    assert.equal(body.error.code, "degraded_session")
    assert.match(body.error.message, /lists gemini-4-neon in this session but did not take gemini-4-neon-high/)
    assert.doesNotMatch(body.error.message, /unavailable|unknown model/i)
    assert.notEqual(response.headers.get("x-should-retry"), "false")
    assert.deepEqual(kit.setModels, ["gemini-4-neon-high"])
    assert.equal(bridgeSpawns(kit)[0].spawn.child.closed, true, "the session is still running")
    assert.equal(kit.module.__agyTestAllProcs.size, 0)

    kit.sessionConfig = catalog(["gemini-4-neon", "gemini-4-hydrogen"], { current: "gemini-4-hydrogen", thought: "low" })
    const again = await kit.request(turn("gemini-4-neon", "high"))
    assert.equal(again.status, 200, await again.clone().text())
    assert.equal(bridgeSpawns(kit).length, 2, "the closed session was reused")
  })
})

test("plugins#3137 a session that lists only another level of the model still answers 400", async () => {
  await withKit({
    sessionConfig: catalog(["gemini-4-neon-medium"], { levels: [] }),
  }, async (kit) => {
    const { response, body } = await send(kit, "gemini-4-neon", "high")
    assert.equal(response.status, 400, `${response.status} ${body.error?.message}`)
    assert.match(body.error.message, /unavailable to this agy account/)
  })
})

test("plugins#1360 a Google-refused account still answers 403, not 502", async () => {
  await withKit({
    modelsBehavior: REFUSED_LISTING,
    initialAgyModel: null,
    sessionConfig: [],
  }, async (kit) => {
    const response = await kit.request(baseBody({
      model: "agy-cli/gemini-4-argon",
      tools: [],
      stream: false,
      messages: [{ role: "user", content: "hi" }],
    }))
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.equal(body.error.type, "permission_error")
    assert.match(body.error.message, /#3501/)
  })
})

test("plugins#1360 healthy session without configOptions still succeeds via session/set_model", async () => {
  await withKit({ setModelError: null }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2 } }
    }
    const { response, body } = await send(kit, "gemini-4-neon", "high")
    assert.equal(response.status, 200, body.error?.message)
    assert.deepEqual(kit.setModels, ["gemini-4-neon-high"])
  })
})
