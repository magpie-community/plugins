import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { CursorAuthPlugin, _internal } from "./index.mjs"
import { nest, readWire, string } from "./native-test-wire.mjs"

const { modelsOf, request, usable } = _internal
const originalFetch = globalThis.fetch
afterEach(() => (globalThis.fetch = originalFetch))

const modes = ["intelligence", "balanced", "cost"]
const labels = { intelligence: "Intelligence", balanced: "Balance", cost: "Cost" }
const auto = {
  name: "auto-smart",
  clientDisplayName: "Auto",
  contextTokenLimit: 200000,
  parameterDefinitions: [{ id: "optimize_for", parameterType: { enumParameter: { values: modes.map((value) => ({ value })) } } }],
  variants: modes.map((value) => ({
    parameterValues: [{ id: "optimize_for", value }],
    displayName: "Auto " + labels[value],
    variantStringRepresentation: `auto-smart[optimize_for=${value}]`,
    legacySlug: "auto-smart",
    isDefaultNonMaxConfig: value === "balanced",
    isDefaultMaxConfig: value === "balanced",
  })),
}
const params = (result) => Object.fromEntries(result.params.map((parameter) => [parameter.id, parameter.value]))

test("Auto exposes each catalog optimization mode while retaining its default entry", () => {
  const raw = modelsOf([auto], new Set(["auto-smart"]))
  expect(raw.map((entry) => [entry.id, entry.name, entry.context])).toEqual([
    ["auto-smart", "Auto", 200000],
    ["auto-smart-intelligence", "Auto Intelligence", 200000],
    ["auto-smart-balanced", "Auto Balance", 200000],
    ["auto-smart-cost", "Auto Cost", 200000],
  ])
  expect(new Set(raw.map((entry) => entry.id)).size).toBe(raw.length)
})

test("each explicit Auto mode sends auto-smart and its chosen parameter, not the shared slug's default", () => {
  const raw = modelsOf([auto], new Set(["auto-smart"]))
  for (const mode of modes)
    for (const effort of ["", "low", "high", "ultra", "none"])
      for (const fast of [false, true]) {
        const result = request(raw, "auto-smart-" + mode, effort, fast)
        expect(result.id).toBe("auto-smart")
        expect(params(result)).toEqual({ optimize_for: mode })
        expect(result.maxMode).toBe(false)
      }
})

test("each Auto mode reaches the Agent Run wire as an official RequestedModel parameter", () => {
  const raw = modelsOf([auto], new Set(["auto-smart"]))
  const conversation = _internal.conversation({ messages: [{ role: "user", content: "fixture" }] }, [])
  for (const mode of modes) {
    const selected = request(raw, "auto-smart-" + mode, "high", false)
    const run = _internal.buildRun(conversation.msgs, conversation.last, [], selected.id, "auto-mode-fixture", selected)
    const requested = nest(nest(run.first, 1), 9)
    const parameters = readWire(requested).filter((field) => field.no === 3).map((field) => [string(field.data, 1), string(field.data, 2)])
    expect(string(requested, 1)).toBe("auto-smart")
    expect(parameters).toEqual([["optimize_for", mode]])
  }
})

test("unsuffixed Auto follows the catalog's default rather than hardcoding Balance", () => {
  const picker = { ...auto, variants: auto.variants.map((variant) => ({ ...variant, isDefaultNonMaxConfig: params({ params: variant.parameterValues }).optimize_for === "cost" })) }
  const raw = modelsOf([picker], null)
  expect(params(request(raw, "auto-smart", "", false))).toEqual({ optimize_for: "cost" })
  expect(params(request(raw, "auto-smart-intelligence", "", false))).toEqual({ optimize_for: "intelligence" })
})

test("legacy Auto without optimization parameters remains unchanged", () => {
  const legacy = { name: "default", clientDisplayName: "Auto", variants: [{ parameterValues: [], legacySlug: "default", isDefaultNonMaxConfig: true }] }
  const raw = modelsOf([legacy], null)
  expect(raw.map((entry) => entry.id)).toEqual(["auto"])
  expect(request(raw, "auto", "high", true)).toEqual({ id: "default", params: [], maxMode: false })
})

test("optimization entries require both a declared enum value and a served variant", () => {
  const picker = {
    ...auto,
    variants: auto.variants.map((variant) => ({ ...variant, legacySlug: "auto-" + variant.parameterValues[0].value })),
  }
  const raw = modelsOf([picker], new Set(["auto-balanced", "auto-cost"]))
  expect(raw.map((entry) => entry.id)).toEqual(["auto-smart", "auto-smart-balanced", "auto-smart-cost"])
  expect(request(raw, "auto-smart-cost", "", false).id).toBe("auto-cost")
  const missingVariants = modelsOf([{ ...auto, variants: auto.variants.filter((variant) => variant.parameterValues[0].value !== "cost") }], null)
  expect(missingVariants.some((entry) => entry.id === "auto-smart-cost")).toBe(false)
  const undeclared = modelsOf([{ ...auto, parameterDefinitions: [] }], null)
  expect(undeclared.map((entry) => entry.id)).toEqual(["auto-smart"])
})

test("optimization entries preserve context selection and Max Mode", () => {
  const picker = {
    ...auto,
    parameterDefinitions: [...auto.parameterDefinitions, { id: "context", parameterType: { enumParameter: { values: ["200k", "1m"].map((value) => ({ value })) } } }],
    variants: auto.variants.flatMap((variant) => ["200k", "1m"].map((context) => ({ ...variant, parameterValues: [...variant.parameterValues, { id: "context", value: context }], isMaxMode: context === "1m" }))),
  }
  const raw = modelsOf([picker], null)
  for (const context of ["200k", "1m"])
    for (const mode of modes) {
      const id = `auto-smart@${context}-${mode}`
      const entry = raw.find((model) => model.id === id)
      const result = request(raw, id, "high", false)
      expect(entry.name).toBe(`Auto ${labels[mode]} @ ${context}`)
      expect(entry.context).toBe(context === "1m" ? 1000000 : 200000)
      expect(params(result)).toEqual({ optimize_for: mode, context })
      expect(result.maxMode).toBe(context === "1m")
    }
})

test("provider models expose selectable Auto modes without pretending they are reasoning levels", async () => {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/agent.v1.AgentService/GetUsableModels")) return Response.json({ models: [{ modelId: "auto-smart", displayName: "Auto" }] })
    if (String(url).endsWith("/aiserver.v1.AiService/AvailableModels")) return Response.json({ models: [auto] })
    throw new Error("unexpected catalog request: " + url)
  }
  const auth = { type: "oauth", access: "auto-mode-fixture", refresh: "", expires: Date.now() + 7200000 }
  const hooks = await CursorAuthPlugin()
  const models = await hooks.provider.models({ models: {} }, { auth })
  expect(Object.keys(models)).toEqual(["auto-smart", "auto-smart-intelligence", "auto-smart-balanced", "auto-smart-cost"])
  for (const mode of modes) {
    const model = models["auto-smart-" + mode]
    expect(model.name).toBe("Auto " + labels[mode])
    expect(model.capabilities.reasoning).toBe(false)
    expect(model.variants).toEqual({})
  }
  const raw = await usable(auth.access)
  expect(params(request(raw, "auto-smart-intelligence", "", false))).toEqual({ optimize_for: "intelligence" })
})
