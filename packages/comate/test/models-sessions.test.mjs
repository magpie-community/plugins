import test from "node:test"
import assert from "node:assert/strict"
import { askedEffort, profileOf, resolveThinking, toMagpieModel } from "../src/models.mjs"
import {
  buildDelta,
  chainHashes,
  createSessionStore,
  extendHash,
  findContinuation,
  replyMessage,
  sessionScope,
} from "../src/sessions.mjs"

test("toMagpieModel preserves context window, ratio, vision, and effort variants", () => {
  const raw = {
    modelId: "glm-5.3_abc123",
    displayName: "GLM-5.3",
    maxContextWindow: 1000,
    ratio: "0.5x",
    supportImage: true,
    supportThinking: true,
    thinkingConfig: { switchable: true },
    effortConfig: { levels: [{ value: "low" }, { value: "high" }], defaultLevel: "high" },
  }
  const model = toMagpieModel(raw)
  assert.equal(model.id, "glm-5.3_abc123")
  assert.equal(model.name, "GLM-5.3")
  assert.equal(model.ratio, "0.5x")
  assert.equal(model.limit.context, 1_000_000)
  assert.equal(model.attachment, true)
  assert.equal(model.reasoning, true)
  assert.equal(model.rate, 0.5)
  assert.deepEqual(Object.keys(model.variants), ["none", "low", "high"])

  const p = profileOf(raw)
  assert.deepEqual(resolveThinking(p, "medium"), { thinkingEnabled: true, effort: "low" })
  assert.deepEqual(resolveThinking(p, "none"), { thinkingEnabled: false, effort: "high" })
  assert.equal(askedEffort({ thinking: { type: "enabled", budget_tokens: 4096 } }), "medium")
})

test("session store continues matching prefix and builds XML/native deltas", () => {
  const store = createSessionStore({ ttlMs: 60_000, max: 2 })
  const scope = sessionScope("lic-1", "sys prompt", [{ name: "bash" }])
  const turn1 = [{ role: "user", content: "list files" }]
  const h1 = chainHashes(scope, turn1)
  const reply1 = replyMessage("", [{ id: "call_1", name: "bash" }])
  const key1 = extendHash(h1[h1.length - 1], reply1)

  store.set(key1, {
    session: { conversationId: "c1", taskId: "t1" },
    pendingNative: { call_1: { name: "use_mcp_tool", params: { tool_name: "bash" } } },
    carryResults: [],
  })

  const turn2 = [
    { role: "user", content: "list files" },
    { role: "assistant", content: "", tool_calls: [{ id: "call_1", function: { name: "bash", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_1", content: "a.txt\nb.txt" },
  ]
  const h2 = chainHashes(scope, turn2)
  const cont = findContinuation(store, h2, turn2)
  assert.ok(cont)
  assert.equal(cont.entry.session.taskId, "t1")
  assert.equal(store.size, 0) // one-shot claim prevents duplicate replay

  const delta = buildDelta(cont.delta, cont.entry.pendingNative)
  assert.equal(delta.isUserQuery, false)
  assert.equal(delta.toolUseResults.length, 1)
  assert.equal(delta.toolUseResults[0].name, "use_mcp_tool")
  assert.equal(delta.toolUseResults[0].message, "a.txt\nb.txt")
})
