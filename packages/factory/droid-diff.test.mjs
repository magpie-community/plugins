// The plugin's model table held to what droid offers. droid has no endpoint
// that lists models, and since droid 1.35.0 its registry is compiled into
// the binary as bytecode only, so each release's is read by running
// scripts/droid-models.mjs inside that release's own process, offline
// (scripts/droid-check.sh). The dumps in testdata are that output, byte for
// byte, of droid's darwin-arm64 binaries from downloads.factory.ai:
//   droid-1.39.0-models.json  releases/1.39.0/darwin/arm64/droid, SHA-256
//     fc92a36af363aa77051a0693c3a986177e62c2a24c8406aded58f6aa14951ef4 (the
//     newest on npm, droid's latest, on 2026-12-23)
//   droid-1.38.0-models.json  releases/1.38.0/darwin/arm64/droid, SHA-256
//     09481f7917683d67ce021cee756aed724e7a5663163caca61c810be64b86be55 (LATEST
//     on 2026-12-20)
//   droid-1.34.0-models.json  releases/1.34.0/darwin/arm64/droid, SHA-256
//     2f35ce4fa976f35735499eb94be7fd4ac45d4b96ba514b8c475ab38336268abb (the
//     last release with its source in plain text, whose picker the dump's
//     equals)
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { FactoryAuthPlugin, _internal } from "./index.mjs"
import { diff, LEFT_OUT, report, wireOf } from "./scripts/droid-diff.mjs"
import { entry, pickerIds } from "./scripts/droid-models.mjs"

const dump = (v) => JSON.parse(readFileSync(new URL(`./testdata/droid-${v}-models.json`, import.meta.url), "utf8"))
const D1390 = dump("1.39.0")
const D1380 = dump("1.38.0")
const D1340 = dump("1.34.0")

const NEW_1380 = ["gemini-helium", "inkling-2-small", "mistral-5-flash", "mistral-5-nano", "glm-5.4"]
const NEW_1390 = ["claude-opus-5-6", "claude-sonnet-5-6", "deepseek-v4.1-flash-1214"]

async function models() {
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async () => {} } } })
  const cfg = { provider: {} }
  await hooks.config(cfg)
  return cfg.provider.factory.models
}

// the check's time: droid 1.39.0 was npm's latest on 2026-12-23
const AT = { now: Date.parse("2026-12-23T00:00:00Z") }

const lines = (found) => found.map((f) => `${f.id} ${f.kind}: ${f.text}`)

test("the model table is droid 1.39.0's", () => {
  expect(diff(D1390, _internal, AT)).toEqual([])
})

test("an older droid's dump is told apart: 1.38.0 has none of 1.39.0's new models, 1.34.0 none of 1.38.0's either", () => {
  const gone = (ids) => ids.map((id) => `${id} gone: offered, and not in droid's picker`)
  expect(lines(diff(D1380, _internal, AT))).toEqual(gone(NEW_1390))
  expect(lines(diff(D1340, _internal, AT))).toEqual(gone([...NEW_1380, ...NEW_1390]))
})

test("the table before droid 1.39.0's models reports each of them", () => {
  const before = _internal.MODELS.filter((r) => !NEW_1390.includes(r.id))
  expect(lines(diff(D1390, { ..._internal, MODELS: before }, AT))).toEqual([
    "claude-opus-5-6 new: new in droid's picker: Opus 5.6",
    "claude-sonnet-5-6 new: new in droid's picker: Sonnet 5.6",
    "deepseek-v4.1-flash-1214 new: new in droid's picker: DeepSeek V4.1 Flash 1214",
  ])
})

test("droid 1.39.0's new models are offered as droid has them", async () => {
  const got = await models()
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async () => {} } } })
  const listed = await hooks.provider.models({ id: "factory" }, {})
  const api = {
    anthropic: { npm: "@ai-sdk/anthropic", api: "https://api.factory.ai/api/llm/a/v1" },
    chat: { npm: "@ai-sdk/openai-compatible", api: "https://api.factory.ai/api/llm/o/v1" },
  }
  for (const id of NEW_1390) {
    const e = D1390.models[id]
    const row = _internal.MODELS.find((r) => r.id === id)
    // each behind a feature flag of Factory's
    expect(e.featureFlag).toBeString()
    expect(e.unreleased).toBeUndefined()
    expect(e.optIn).toBeUndefined()
    expect(got[id].provider).toEqual(api[wireOf(e)])
    expect(listed[id].api).toEqual({ id, url: api[wireOf(e)].api, npm: api[wireOf(e)].npm })
    for (const m of [got[id], listed[id]]) {
      expect(m.name).toBe(e.name)
      expect(m.rate).toBe(e.rate)
      expect(m.rateWas).toBe(0)
      // droid's "off" is none, which stops DeepSeek's thinking
      expect(Object.keys(m.variants)).toEqual(e.efforts.map((x) => (x === "off" ? "none" : x)))
      expect(m.limit.output).toBe(e.output)
    }
    expect(got[id].attachment).toBe(e.images)
    expect(listed[id].capabilities.input.image).toBe(e.images)
    expect(row.upstream).toBe(e.apiProviders[0])
    // Droid Core's windows count the core pool
    expect(_internal.CORE.includes(id)).toBe(e.billingPool === "core")
    expect(_internal.NO_SAMPLING.has(id)).toBe(e.noSampling === true)
  }
  // limits as the one before it in its line
  for (const [id, was] of [["claude-opus-5-6", "claude-opus-5-5"], ["claude-sonnet-5-6", "claude-sonnet-5-5"], ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1017"]])
    expect(got[id].limit).toEqual(got[was].limit)
  // droid has no Fast Mode for the two Claude models
  for (const id of ["claude-opus-5-6-fast", "claude-sonnet-5-6-fast"]) {
    expect(D1390.models[id]).toBeUndefined()
    expect(got[id]).toBeUndefined()
  }
  // after droid 1.38.0's, in droid's picker order, before the Fast Mode
  // models, so magpie's first 24 stay as they were (#119)
  const ids = Object.keys(got)
  const at = ids.indexOf("glm-5.4") + 1
  expect(ids.slice(at, at + 4)).toEqual([...NEW_1390, "claude-opus-5-5-fast"])
  expect(NEW_1390).toEqual(D1390.picker.filter((id) => NEW_1390.includes(id)))
})

test("droid 1.38.0's new models are offered as droid has them", async () => {
  const got = await models()
  const hooks = await FactoryAuthPlugin({ client: { auth: { set: async () => {} } } })
  const listed = await hooks.provider.models({ id: "factory" }, {})
  const npm = { chat: "@ai-sdk/openai-compatible", gemini: "@ai-sdk/google" }
  for (const id of NEW_1380) {
    const e = D1380.models[id]
    const row = _internal.MODELS.find((r) => r.id === id)
    // each behind a feature flag of Factory's
    expect(e.featureFlag).toBeString()
    expect(e.unreleased).toBeUndefined()
    expect(e.optIn).toBeUndefined()
    for (const m of [got[id], listed[id]]) {
      expect(m.name).toBe(e.name)
      expect(m.rate).toBe(e.rate)
      expect(m.provider?.npm ?? m.api?.npm).toBe(npm[wireOf(e)])
      expect(Object.keys(m.variants)).toEqual(e.efforts.filter((x) => x !== "off"))
      expect(m.limit.output).toBe(e.output)
    }
    expect(got[id].attachment).toBe(e.images)
    expect(row.upstream).toBe(e.apiProviders[0])
    // Droid Core's windows count the core pool
    expect(_internal.CORE.includes(id)).toBe(e.billingPool === "core")
  }
  // limits as their line's: Inkling's and GLM-5.3's input and output
  // together, Mistral Large 4's input, Gemini 4 Neon's together
  const limit = (id) => got[id].limit.context
  expect(limit("inkling-2-small")).toBe(limit("inkling"))
  expect(limit("glm-5.4")).toBe(limit("glm-5.3"))
  expect(limit("mistral-5-flash")).toBe(limit("mistral-large-4"))
  expect(limit("mistral-5-nano")).toBe(limit("mistral-large-4"))
  expect(limit("gemini-helium")).toBe(limit("gemini-4-neon"))
  // Gemini Helium is asked each effort as droid asks it, with no sampling
  // parameters
  expect(got["gemini-helium"].variants.xhigh).toEqual({ thinkingConfig: { includeThoughts: true, thinkingLevel: "xhigh" } })
  expect(got["gemini-helium"].variants.minimal).toEqual({ thinkingConfig: { includeThoughts: true, thinkingLevel: "minimal" } })
  expect(_internal.NO_SAMPLING.has("gemini-helium")).toBe(true)
  // after the non-Fast models, in droid's picker order, so magpie's first 24
  // stay as they were (#119); the Fast Mode models still come last
  const ids = Object.keys(got)
  expect(ids.slice(ids.indexOf("gpt-6.3-astra") + 1, ids.indexOf("gpt-6.3-astra") + 6)).toEqual(NEW_1380)
  expect(NEW_1380).toEqual(D1380.picker.filter((id) => NEW_1380.includes(id)))
  expect(ids.at(-1)).toBe("gpt-6.3-astra-fast")
  expect(ids.slice(0, 24)).not.toContain("gemini-helium")
})

test("a model droid changes is reported, field by field", () => {
  const d = structuredClone(D1390)
  const m = d.models["claude-opus-5-5"]
  m.rate = 1.2
  m.output = 64000
  m.efforts = ["low", "high"]
  m.apiProviders = ["bedrock_anthropic"]
  const found = diff(d, _internal, AT).filter((f) => f.id === "claude-opus-5-5")
  expect(lines(found)).toEqual([
    "claude-opus-5-5 changed: output 128000, droid's 64000; efforts low medium high xhigh max, droid's low high; rate 1.6, droid's 1.2; upstream anthropic, droid's bedrock_anthropic",
  ])
})

test("a promotion droid runs, or one it ended early, is reported until the plugin has it", () => {
  // Gemini 4 Neon's 30% (2026-11-30 to 12-07) is droid 1.39.0's and was never
  // in PROMOTIONS: while it ran the check said so, and once it ended it
  // doesn't matter
  const changed = (found) => lines(found.filter((f) => f.kind === "changed"))
  const during = changed(diff(D1390, _internal, { now: Date.parse("2026-12-01T00:00:00Z") }))
  expect(during).toEqual(["gemini-4-neon changed: promotions none, droid's 30% 2026-11-30T23:00:00.000Z to 2026-12-07T08:00:00.000Z"])
  // one droid ends before the plugin's does
  const d = structuredClone(D1390)
  d.models["gemini-3.8-flash"].promotions[0].to = "2026-12-10T00:00:00.000Z"
  expect(changed(diff(d, _internal, AT))).toEqual(["gemini-3.8-flash changed: promotions 50% 2026-08-17T21:10:19.000Z to 2027-01-01T08:00:00.000Z, droid's none"])
})

test("a model droid drops, or one left out it no longer has, is reported", () => {
  const d = structuredClone(D1390)
  d.picker = d.picker.filter((id) => id !== "gpt-5.4" && id !== "glm-4.7")
  const found = lines(diff(d, _internal, AT))
  expect(found).toContain("glm-4.7 gone: left out for a reason, and not in droid's picker")
  expect(found).toContain("gpt-5.4 gone: offered, and not in droid's picker")
})

test("every reason a picker model is left out names a model droid 1.39.0 has", () => {
  for (const id of Object.keys(LEFT_OUT)) {
    expect(D1390.picker).toContain(id)
    expect(_internal.MODELS.some((r) => r.id === id)).toBe(false)
  }
  // and the reason is droid's own where droid states it
  for (const [id, why] of Object.entries(LEFT_OUT)) {
    const e = D1390.models[id]
    if (why === "unreleased") expect(e.unreleased).toBe(true)
    if (why === "opt-in") expect(e.optIn).toContain("high_cost")
    if (why === "tier") expect(e.serviceTier).toBe("ultrafast")
    if (why === "wire") expect(e.apiEndpoint).toBe("responses")
  }
})

test("the wire is read from droid's provider fields", () => {
  const wire = (id) => wireOf(D1390.models[id])
  expect(wire("claude-opus-5-5")).toBe("anthropic")
  expect(wire("minimax-m2.7")).toBe("anthropic")
  expect(wire("gpt-6.3-astra")).toBe("responses")
  expect(wire("grok-4.7")).toBe("responses")
  expect(wire("glm-5.3")).toBe("chat")
  expect(wire("gemini-4-neon")).toBe("gemini")
  // Responses on Google
  expect(wire("muse-spark-1.3")).toBe("responses")
})

test("the report names each difference and carries droid's entries", () => {
  const before = _internal.MODELS.filter((r) => !NEW_1390.includes(r.id))
  const found = diff(D1390, { ..._internal, MODELS: before }, AT)
  expect(found.length).toBe(3)
  const text = report(found, "1.39.0")
  expect(text).toStartWith("droid 1.39.0's /model picker differs")
  for (const f of found) expect(text).toContain(`\`${f.id}\``)
  const json = JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)[1])
  expect(Object.keys(json)).toEqual(found.filter((f) => f.entry).map((f) => f.id))
  expect(report([], "1.39.0")).toBe("droid 1.39.0: the factory plugin offers every model droid's /model picker does, as droid has it.\n")
})

test("the reader takes both forms of droid's opt-in terms and flattens the picker in droid's order", () => {
  const base = { name: "X", provider: "openai", apiProviders: ["openai"], cost: { tokenMultiplier: 2 } }
  expect(entry({ ...base, explicitOptInRequirement: { kind: "high_cost" } }).optIn).toEqual(["high_cost"])
  expect(entry({ ...base, explicitOptInRequirements: [{ kind: "high_cost" }, { kind: "data_retention" }] }).optIn).toEqual(["high_cost", "data_retention"])
  expect(entry(base).optIn).toBeUndefined()
  expect(entry(base).promotions).toBeUndefined()
  const promo = { discount: 0.5, startsAt: new Date("2026-10-13T16:00:00Z"), label: "50% off" }
  expect(entry({ ...base, cost: { tokenMultiplier: 2, promotions: [promo] } }).promotions).toEqual([{ discount: 0.5, from: "2026-10-13T16:00:00.000Z", to: null }])
  const e = entry({
    ...base,
    images: false,
    contextLimits: () => ({ maxInputTokens: 922000, maxOutputTokens: 128000 }),
    apiRequest: ({ effort }) => ({ openai: { service_tier: effort === "high" ? "ultrafast" : "x" } }),
  })
  expect(e).toMatchObject({ input: 922000, output: 128000, images: false, rate: 2, serviceTier: "ultrafast" })
  // a getter that throws is left out, not a failed read of the whole table
  expect(entry({ ...base, contextLimits: () => { throw new Error("x") } }).input).toBeUndefined()
  expect(pickerIds([{ generations: [{ id: "a", variants: ["a-fast"] }, { id: "b" }] }, { generations: [{ id: "c" }] }])).toEqual(["a", "a-fast", "b", "c"])
})

test("the dumps are droid's whole picker, each model with a registry entry", () => {
  for (const d of [D1390, D1380, D1340]) {
    expect(d.picker.length).toBeGreaterThan(90)
    for (const id of d.picker) expect(d.models[id]?.name).toBeString()
  }
  expect(D1390.picker.length).toBe(107)
  expect(D1380.picker.length).toBe(104)
  expect(D1340.picker.length).toBe(99)
})
