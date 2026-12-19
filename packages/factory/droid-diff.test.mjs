// The plugin's model table held to what droid offers. droid has no endpoint
// that lists models, and since droid 1.35.0 its registry is compiled into
// the binary as bytecode only, so each release's is read by running
// scripts/droid-models.mjs inside that release's own process, offline
// (scripts/droid-check.sh). The dumps in testdata are that output, byte for
// byte, of droid's darwin-arm64 binaries from downloads.factory.ai:
//   droid-1.38.0-models.json  releases/1.38.0/darwin/arm64/droid, SHA-256
//     09481f7917683d67ce021cee756aed724e7a5663163caca61c810be64b86be55 (LATEST
//     on 2026-12-20)
//   droid-1.34.0-models.json  releases/1.34.0/darwin/arm64/droid, SHA-256
//     2f35ce4fa976f35735499eb94be7fd4ac45d4b96ba514b8c475ab38336268abb (the
//     last release with its source in plain text, whose picker the dump's
//     equals)
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { _internal } from "./index.mjs"
import { diff, LEFT_OUT, report, wireOf } from "./scripts/droid-diff.mjs"
import { entry, pickerIds } from "./scripts/droid-models.mjs"

const dump = (v) => JSON.parse(readFileSync(new URL(`./testdata/droid-${v}-models.json`, import.meta.url), "utf8"))
const D1380 = dump("1.38.0")
const D1340 = dump("1.34.0")

// the check's time: droid 1.38.0 was LATEST on 2026-12-20
const AT = { now: Date.parse("2026-12-20T12:00:00Z") }

const lines = (found) => found.map((f) => `${f.id} ${f.kind}: ${f.text}`)

test("the model table is droid 1.38.0's", () => {
  expect(lines(diff(D1380, _internal, AT))).toEqual([
    "gemini-helium new: new in droid's picker: Gemini Helium",
    "inkling-2-small new: new in droid's picker: Inkling 2 Small",
    "mistral-5-flash new: new in droid's picker: Mistral 5 Flash",
    "mistral-5-nano new: new in droid's picker: Mistral 5 Nano",
    "glm-5.4 new: new in droid's picker: GLM-5.4",
  ])
})

test("a model droid changes is reported, field by field", () => {
  const d = structuredClone(D1380)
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
  // Gemini 4 Neon's 30% (2026-11-30 to 12-07) is droid 1.38.0's and was never
  // in PROMOTIONS: while it ran the check said so, and once it ended it
  // doesn't matter
  const changed = (found) => lines(found.filter((f) => f.kind === "changed"))
  const during = changed(diff(D1380, _internal, { now: Date.parse("2026-12-01T00:00:00Z") }))
  expect(during).toEqual(["gemini-4-neon changed: promotions none, droid's 30% 2026-11-30T23:00:00.000Z to 2026-12-07T08:00:00.000Z"])
  // one droid ends before the plugin's does
  const d = structuredClone(D1380)
  d.models["gemini-3.8-flash"].promotions[0].to = "2026-12-10T00:00:00.000Z"
  expect(changed(diff(d, _internal, AT))).toEqual(["gemini-3.8-flash changed: promotions 50% 2026-08-17T21:10:19.000Z to 2027-01-01T08:00:00.000Z, droid's none"])
})

test("a model droid drops, or one left out it no longer has, is reported", () => {
  const d = structuredClone(D1380)
  d.picker = d.picker.filter((id) => id !== "gpt-5.4" && id !== "glm-4.7")
  const found = lines(diff(d, _internal, AT))
  expect(found).toContain("glm-4.7 gone: left out for a reason, and not in droid's picker")
  expect(found).toContain("gpt-5.4 gone: offered, and not in droid's picker")
})

test("every reason a picker model is left out names a model droid 1.38.0 has", () => {
  for (const id of Object.keys(LEFT_OUT)) {
    expect(D1380.picker).toContain(id)
    expect(_internal.MODELS.some((r) => r.id === id)).toBe(false)
  }
  // and the reason is droid's own where droid states it
  for (const [id, why] of Object.entries(LEFT_OUT)) {
    const e = D1380.models[id]
    if (why === "unreleased") expect(e.unreleased).toBe(true)
    if (why === "opt-in") expect(e.optIn).toContain("high_cost")
    if (why === "tier") expect(e.serviceTier).toBe("ultrafast")
    if (why === "wire") expect(e.apiEndpoint).toBe("responses")
  }
})

test("the wire is read from droid's provider fields", () => {
  const wire = (id) => wireOf(D1380.models[id])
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
  const found = diff(D1380, _internal, AT)
  expect(found.length).toBe(5)
  const text = report(found, "1.38.0")
  expect(text).toStartWith("droid 1.38.0's /model picker differs")
  for (const f of found) expect(text).toContain(`\`${f.id}\``)
  const json = JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)[1])
  expect(Object.keys(json)).toEqual(found.filter((f) => f.entry).map((f) => f.id))
  expect(report([], "1.38.0")).toBe("droid 1.38.0: the factory plugin offers every model droid's /model picker does, as droid has it.\n")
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
  for (const d of [D1380, D1340]) {
    expect(d.picker.length).toBeGreaterThan(90)
    for (const id of d.picker) expect(d.models[id]?.name).toBeString()
  }
  expect(D1380.picker.length).toBe(104)
  expect(D1340.picker.length).toBe(99)
})
