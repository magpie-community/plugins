import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { buildModels, makePlugin } from "../provider.mjs"
import { modelOf } from "../opencode2.mjs"

function model(protocol, capabilities) {
  const endpoint = { messages: "anthropic/v1", "generate-content": "google/v1beta" }[protocol] ?? "openai/v1"
  return buildModels([{
    id: "sample", type: "chat", capabilities,
    api: { [protocol]: { base_url: `https://opencode.ai/inference/go/${endpoint}` } },
    cost: { text: { input: { price: 1 }, output: { price: 2 } } },
    limit: { context: 8192, output: 1024 },
  }], "go").sample
}

test("Magpie sees explicit sampling restrictions without mistaking missing fields for a refusal", () => {
  for (const [capabilities, expected] of [
    [{ temperature: false, top_p: true }, false],
    [{ temperature: true, top_p: false }, false],
    [{ temperature: true }, true],
    [{ top_p: false }, false],
    [{ top_p: true }, undefined],
    [{ temperature: "false", top_p: 0 }, undefined],
    [{}, undefined],
  ]) {
    const m = model("chat-completions", capabilities)
    assert.equal(m.temperature, expected)
    assert.equal(Object.hasOwn(m, "temperature"), expected !== undefined)
    assert.equal(m.capabilities.temperature, expected)
  }
})

test("variants use each protocol's SDK settings and survive the OpenCode 2 adapter", () => {
  for (const [protocol, settings] of [
    ["chat-completions", { reasoningEffort: "high" }],
    ["responses", { reasoningEffort: "high" }],
    ["messages", { effort: "high" }],
    ["generate-content", { thinkingConfig: { thinkingLevel: "high", includeThoughts: true } }],
  ]) {
    const m = model(protocol, { reasoning: { supported: true, effort: ["high"] } })
    assert.deepEqual(m.variants, { high: settings })
    assert.deepEqual(modelOf(m.providerID, {}, m.id, m).variants, [{ id: "high", settings }])
  }
})

test("only advertised, supported SDK levels become variants", () => {
  const effort = ["__proto__", "none", "minimal", "unknown", "low", "low", "xhigh", "max", null, ["medium"], 1]
  const variants = (protocol) => Object.keys(model(protocol, { reasoning: { supported: true, effort } }).variants)
  assert.deepEqual(variants("responses"), ["none", "minimal", "low", "xhigh", "max"])
  assert.deepEqual(variants("messages"), ["low", "xhigh", "max"])
  assert.deepEqual(variants("generate-content"), ["minimal", "low", "xhigh"])
  for (const reasoning of [{ supported: true }, { supported: true, effort: "low" }, { supported: false, effort }, { effort }]) {
    assert.deepEqual(model("chat-completions", { reasoning }).variants, {})
  }
})

test("both bundled provider configs carry the same sampling and effort metadata as discovery", async () => {
  for (const mode of ["go", "console"]) {
    const plugin = makePlugin(mode)
    const cfg = {}
    await plugin.config(cfg)
    const rows = JSON.parse(readFileSync(new URL(`../catalog/${mode}.json`, import.meta.url))).data
    const listed = buildModels(rows, mode)
    const configured = cfg.provider[plugin.provider.id].models
    for (const m of Object.values(listed)) {
      assert.equal(configured[m.id].temperature, m.temperature)
      assert.deepEqual(configured[m.id].variants ?? {}, m.variants)
    }
    assert.ok(Object.values(configured).some((m) => m.temperature === false))
    assert.ok(Object.values(configured).some((m) => Object.keys(m.variants ?? {}).length > 0))
  }
})
