import { test, expect, mock, afterEach } from "bun:test"
import {
  _internal as I,
  OpenDesignAuthPlugin,
} from "./index.mjs"
import { MODELS } from "./models.mjs"
import { IMAGE_MODELS } from "./image.mjs"
import { RATES } from "./rates.mjs"
import { VIDEO_MODELS } from "./video.mjs"

// bun test runs every package's files in one process: a fetch left
// stubbed here answers every test file after this one
const realFetch = globalThis.fetch
afterEach(() => {
  mock.restore()
  globalThis.fetch = realFetch
})

// ---- the sign-in it keeps ----------------------------------------------------

test("authOf keeps both keys and the account they belong to", () => {
  expect(I.authOf({ id: "u1", email: "ada@example.com" }, { controlKey: "vela_ctrl_a", runtimeKey: "sk-amr-b" }))
    .toEqual({ type: "success", refresh: "", expires: 0, access: "sk-amr-b", control: "vela_ctrl_a", accountId: "ada@example.com", email: "ada@example.com", uid: "u1" })
})

test("authOf is nothing without both keys", () => {
  expect(I.authOf({}, { runtimeKey: "sk-amr-b" })).toBe(null)
  expect(I.authOf({}, { controlKey: "vela_ctrl_a" })).toBe(null)
  expect(I.authOf(null, {})).toBe(null)
})

test("a control key is not taken as a runtime key", () => {
  expect(I.runtimeKeyOf({ key: "vela_ctrl_a" })).toBe("")
  expect(I.runtimeKeyOf({ access: "sk-amr-b" })).toBe("sk-amr-b")
  expect(I.controlKeyOf({ key: "vela_ctrl_a" })).toBe("vela_ctrl_a")
  expect(I.controlKeyOf({ metadata: { control: "vela_ctrl_c" } })).toBe("vela_ctrl_c")
  expect(I.controlKeyOf({ access: "sk-amr-b" })).toBe("")
})

test("the poll takes the approval's keys, and says so when the code runs out", async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push(String(url))
    const n = calls.length
    const body = n < 2
      ? { status: "pending", controlKey: null, runtimeKey: null, user: null }
      : { status: "approved", controlKey: "vela_ctrl_a", runtimeKey: "sk-amr-b", user: { id: "u1", email: "ada@example.com" } }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
  }
  const got = await I.waitForDevice({ deviceId: "d1", deviceSecret: "s1", interval: 0, until: Date.now() + 5000 }, { sleep: async () => {} })
  expect(got).toMatchObject({ access: "sk-amr-b", control: "vela_ctrl_a", accountId: "ada@example.com", uid: "u1" })
  expect(calls[0]).toBe("https://amr-api.open-design.ai/api/v1/cli/device-authorizations/d1/token")

  globalThis.fetch = async () => new Response(JSON.stringify({ status: "expired" }), { status: 200 })
  await expect(I.waitForDevice({ deviceId: "d2", deviceSecret: "s2", interval: 0, until: Date.now() + 5000 }, { sleep: async () => {} }))
    .rejects.toThrow(/expired/)

  globalThis.fetch = async () => new Response(JSON.stringify({ error: "invalid_device_secret" }), { status: 401 })
  await expect(I.waitForDevice({ deviceId: "d3", deviceSecret: "s3", interval: 0, until: Date.now() + 5000 }, { sleep: async () => {} }))
    .rejects.toThrow(/no longer valid/)
})

// ---- what the dashboard shows ------------------------------------------------

// one reading of /workspaces/{id}/billing/preflight, as the control plane
// answers it
const PREFLIGHT = {
  balanceUsd: "1.5000",
  funding: "wallet",
  codingPlan: {
    eligible: true,
    tier: "go",
    // out of order on purpose: the plugin's own sort is what puts the 5-hour
    // window first, as the vendor's card shows them
    windows: [
      { durationSeconds: 604800, usedCredits: "16251", limitCredits: "150000", resetsAt: "2026-10-18T06:36:14.000Z" },
      { durationSeconds: 18000, usedCredits: "16251", limitCredits: "50000", resetsAt: "2026-10-11T11:36:14.000Z" },
    ],
  },
}

test("the plan's windows become magpie's, shortest first", () => {
  expect(I.allowances(PREFLIGHT.codingPlan)).toEqual([
    { name: "5 hours", used: 32.5, span: 18000, resetsAt: "2026-10-11T11:36:14.000Z", display: "16.3k / 50k credits", amount: 16251, limit: 50000, unit: "credits" },
    { name: "7 days", used: 10.8, span: 604800, resetsAt: "2026-10-18T06:36:14.000Z", display: "16.3k / 150k credits", amount: 16251, limit: 150000, unit: "credits" },
  ])
})

test("a window tells its exact count in credits, a zero and a decimal kept (plugins#2221)", () => {
  const ws = (w) => I.allowances({ windows: [{ durationSeconds: 18000, resetsAt: "2026-10-11T11:36:14.000Z", ...w }] })
  // the card's "16.3k" is rounded; the count is the vendor's own figure
  expect(ws({ usedCredits: "16251", limitCredits: "50000" })[0]).toMatchObject({ amount: 16251, limit: 50000, unit: "credits", used: 32.5 })
  // nothing used yet is a count of 0, not a count left out
  expect(ws({ usedCredits: "0", limitCredits: "50000" })[0]).toMatchObject({ amount: 0, limit: 50000, unit: "credits", used: 0 })
  expect(ws({ usedCredits: "12.5", limitCredits: "50000.25" })[0]).toMatchObject({ amount: 12.5, limit: 50000.25, unit: "credits" })
  expect(ws({ usedCredits: 7, limitCredits: 100 })[0]).toMatchObject({ amount: 7, limit: 100, unit: "credits" })
})

test("a figure that isn't a count leaves the window its share and display alone (plugins#2221)", () => {
  const ws = (w) => I.allowances({ windows: [{ durationSeconds: 18000, ...w }] })
  // Number("") and Number(null) are 0: neither may read as nothing used
  for (const usedCredits of ["", null, "lots", "-5", -5, "1e3", "0x10"]) {
    for (const w of ws({ usedCredits, limitCredits: "50000" })) {
      expect(w).not.toHaveProperty("amount")
      expect(w).not.toHaveProperty("limit")
      expect(w).not.toHaveProperty("unit")
      expect(w.display).toEndWith(" / 50k credits")
    }
  }
  // a limit of nothing, or not a number, has no share either: left out as before
  expect(ws({ usedCredits: "3", limitCredits: "0" })).toEqual([])
  expect(ws({ usedCredits: "3", limitCredits: "many" })).toEqual([])
  expect(I.creditCount("16251")).toBe(16251)
  expect(I.creditCount(" 0 ")).toBe(0)
  expect(I.creditCount(Number.NaN)).toBe(null)
  expect(I.creditCount(Infinity)).toBe(null)
})

test("a window with nothing to divide is left out", () => {
  expect(I.allowances({ windows: [{ durationSeconds: 18000, usedCredits: "3", limitCredits: "0" }] })).toEqual([])
  expect(I.allowances(null)).toEqual([])
})

test("window names follow the vendor's own card", () => {
  expect(I.windowName(18000)).toBe("5 hours")
  expect(I.windowName(604800)).toBe("7 days")
  expect(I.windowName(3600)).toBe("1 hour")
  expect(I.windowName(86400)).toBe("1 day")
  expect(I.windowName(900)).toBe("15 minutes")
  expect(I.windowName(0)).toBe("Allowance")
})

test("credits are shown short", () => {
  expect(I.credits("16251")).toBe("16.3k")
  expect(I.credits("9999")).toBe("9999")
  expect(I.credits("477")).toBe("477")
  expect(I.credits("150000")).toBe("150k")
  expect(I.credits("2340000")).toBe("2.3M")
  expect(I.credits(undefined)).toBe("")
})

test("the plan reads as the dashboard names it", () => {
  expect(I.thePlan({ membershipTier: "go" }, "")).toBe("Design Plan Go")
  expect(I.thePlan(null, "pro")).toBe("Design Plan Pro")
  expect(I.thePlan(null, "")).toBe("Open Design")
})

test("the wallet shows as dollars", () => {
  expect(I.money("1.5000")).toBe("$1.50")
  expect(I.money(undefined)).toBe("")
})

// ---- the account's models ----------------------------------------------------

// one reading of amr-link's /v1/models
const CATALOG = {
  data: [
    {
      id: "gpt-6-luna",
      architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] },
      metadata: { cost: "low", capability: "standard", context_limit: 1050000, context_budget: 304000 },
    },
    {
      id: "deepseek-v4-pro",
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      metadata: { cost: "high", capability: "advanced", context_limit: 1048000, context_budget: 232000 },
    },
    { id: "brand-new-9", architecture: { input_modalities: ["text", "image"] }, metadata: { cost: "medium", capability: "advanced" } },
  ],
}

// what magpie's plugin host reads off a model provider.models gives back
// (internal/plugin/host.js, providers()): its thinking from
// capabilities.reasoning, its levels from the variants' names
const asMagpieReads = (m) => ({
  reasoning: !!m.capabilities?.reasoning,
  variants: Object.keys(m.variants ?? {}),
  image: !!m.capabilities?.input?.image,
})

test("the account's list is the vendor's own, live", () => {
  const models = I.modelsOf(CATALOG)
  expect(Object.keys(models)).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9"])
  expect(models["gpt-6-luna"]).toEqual({
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    api: { id: "gpt-6-luna", url: "https://amr-link.open-design.ai/v1", npm: "@ai-sdk/openai-compatible" },
    also: ["@ai-sdk/openai", "@ai-sdk/anthropic"],
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 1050000, output: 304000 },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: true,
      toolcall: true,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
    rate: "x4",
  })
  expect(models["deepseek-v4-pro"]).toMatchObject({ rate: "x1", limit: { context: 1048000, output: 232000 } })
  // a model the seed doesn't know is named by its id, and a catalog entry
  // without limits still gets a workable entry
  expect(models["brand-new-9"]).toMatchObject({
    id: "brand-new-9",
    name: "brand-new-9",
    rate: "x1",
    limit: { context: 200000, output: 32000 },
  })
})

// #137 (sryimnoob123): amr-link took reasoning_effort low and high (max too,
// plugins#141) on all 11
// models, and every one but GPT-6 Luna thought at it, "standard" or not
test("a signed-in account's models reason at the levels amr-link took (#137)", () => {
  const models = I.modelsOf(CATALOG)
  expect(asMagpieReads(models["deepseek-v4-pro"])).toEqual({ reasoning: true, variants: ["low", "high", "max"], image: false })
  expect(models["deepseek-v4-pro"].variants).toEqual({ low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } })
  // took the level and never thought at it
  expect(asMagpieReads(models["gpt-6-luna"])).toEqual({ reasoning: false, variants: [], image: true })
  // "advanced" but never measured: it reasons, at no level said for it
  expect(asMagpieReads(models["brand-new-9"])).toEqual({ reasoning: true, variants: [], image: true })
  // the catalog calls these "standard"; they thought at both levels
  const standard = I.modelsOf({
    data: ["claude-haiku-5.5", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "mimo-v2.6-flash"].map((id) => ({ id, metadata: { capability: "standard" } })),
  })
  for (const m of Object.values(standard)) expect(asMagpieReads(m)).toMatchObject({ reasoning: true, variants: ["low", "high", "max"] })
})

// magpie fits a requested effort to the names in variants. Without none,
// a client turning thinking off gets low on V4.1 Flash.
test("a signed-in account can turn thinking off on all four V4.1 Flash ids", () => {
  const ids = ["deepseek-v4.1-flash", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-eco", "deepseek-v4.1-flash-eco-1214"]
  const models = I.modelsOf({ data: ids.map((id) => ({ id, metadata: { capability: "advanced" } })) })
  for (const id of ids) {
    expect(asMagpieReads(models[id])).toMatchObject({ reasoning: true, variants: ["none", "low", "high", "max"] })
    expect(models[id].variants.none).toEqual({ reasoningEffort: "none" })
  }
})

test("the seed's models carry the measured levels as the config's variants", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const cfg = {}
  await hooks.config(cfg)
  const models = cfg.provider.opendesign.models
  const levels = Object.fromEntries(Object.entries(models).filter(([id]) => !VIDEO_MODELS[id] && !IMAGE_MODELS[id]).map(([id, m]) => [id, m.reasoning ? Object.keys(m.variants ?? {}) : null]))
  expect(levels).toEqual({
    "claude-haiku-5.5": ["low", "high", "max"],
    "deepseek-v4-flash": ["low", "high", "max"],
    "deepseek-v4-flash-vision-exp": ["low", "high", "max"],
    "deepseek-v4-pro": ["low", "high", "max"],
    "deepseek-v4.1-flash": ["none", "low", "high", "max"],
    "deepseek-v4.1-flash-1214": ["none", "low", "high", "max"],
    "deepseek-v4.1-flash-eco": ["none", "low", "high", "max"],
    "deepseek-v4.1-flash-eco-1214": ["none", "low", "high", "max"],
    "glm-5.3-flash": ["low", "high", "max"],
    "glm-5.3-flashx": ["low", "high", "max"],
    "gpt-6-luna": null,
    "kimi-k2.7-code": ["low", "high", "max"],
    "mimo-v2.6-flash": ["low", "high", "max"],
    "mimo-v2.6-pro": ["low", "high", "max"],
  })
  expect(models["claude-haiku-5.5"].variants.high).toEqual({ reasoningEffort: "high" })
})

test("the seed gives the eco schedule the model V4.1 Flash is", () => {
  const { "deepseek-v4.1-flash": flash, "deepseek-v4.1-flash-eco": eco } = MODELS
  expect(eco).toEqual({ ...flash, name: "DeepSeek V4.1 Flash Eco" })
  expect(Object.keys(MODELS)).toContain("deepseek-v4.1-flash-eco")
})

// the plan's deduction multipliers, "额度扣除倍率", published at
// https://open-design.ai/zh/model-credits/ (read 2026-12-24)
test("the plan's multipliers are the vendor's own table, not the catalog's cost words", () => {
  expect(RATES).toEqual({
    "claude-haiku-5.5": 4,
    "deepseek-v4-flash": 1,
    "deepseek-v4-flash-vision-exp": 1,
    "deepseek-v4-pro": 1,
    "deepseek-v4.1-flash": 0.42,
    "deepseek-v4.1-flash-1214": 0.42,
    "deepseek-v4.1-flash-eco": 0.27,
    "deepseek-v4.1-flash-eco-1214": 0.27,
    "glm-5.3-flash": 1,
    "gpt-6-luna": 4,
    "hy4-flash": 1,
    "hy4-preview": 1,
    "hy4.1-flash": 1,
    "kimi-k2.7-code": 1,
    "kimi-k3.2-flash": 0.6,
    "mimo-v2.6-flash": 4,
    "mimo-v2.6-pro": 4,
    "minimax-m3.1-flash": 1,
    "minimax-m4": 1,
  })
  // each model the table names is rated by it; a model it doesn't name keeps
  // the catalog's word (GLM-5.3 FlashX and brand-new-9 below); the
  // unsuffixed DeepSeek V4.1 Flash is the 1214 version the table names
  const WORD = {
    "claude-haiku-5.5": ["low", "x4"],
    "gpt-6-luna": ["low", "x4"],
    "glm-5.3-flash": ["low", "x1"],
    "glm-5.3-flashx": ["medium", "x1"],
    "deepseek-v4-pro": ["high", "x1"],
    "deepseek-v4-flash": ["low", "x1"],
    "deepseek-v4.1-flash": ["low", "x0.42"],
    "deepseek-v4.1-flash-1214": ["medium", "x0.42"],
    "deepseek-v4.1-flash-eco": ["low", "x0.27"],
    "deepseek-v4.1-flash-eco-1214": ["low", "x0.27"],
    "hy4-flash": ["low", "x1"],
    "hy4.1-flash": ["low", "x1"],
    "mimo-v2.6-flash": ["low", "x4"],
    "mimo-v2.6-pro": ["medium", "x4"],
    "kimi-k3.2-flash": ["low", "x0.6"],
    "minimax-m4": ["low", "x1"],
    "brand-new-9": ["high", "x2"],
  }
  const models = I.modelsOf({ data: Object.entries(WORD).map(([id, [cost]]) => ({ id, metadata: { cost } })) })
  for (const [id, [, rate]] of Object.entries(WORD)) expect([id, models[id].rate]).toEqual([id, rate])
})

test("a kept model's rate is re-declared, so a charge an earlier version wrote can't linger", async () => {
  const kept = {
    provider: {
      opendesign: {
        models: {
          "gpt-6-luna": { id: "gpt-6-luna", name: "GPT-6 Luna", rate: "x0.5" },
          "kimi-k3.2-flash": { id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", rate: "x0.75" },
          "brand-new-9": { id: "brand-new-9", name: "brand-new-9", rate: "x1" },
        },
      },
    },
  }
  await (await OpenDesignAuthPlugin({})).config(kept)
  const models = kept.provider.opendesign.models
  expect(models["gpt-6-luna"].rate).toBe("x4")
  expect(models["kimi-k3.2-flash"].rate).toBe("x0.6")
  // a kept name is still kept
  expect(models["gpt-6-luna"].name).toBe("GPT-6 Luna")
  // a model the table doesn't name keeps the rate it had
  expect(models["brand-new-9"].rate).toBe("x1")
})

// #827 (Gitleonan): amr-link's catalog publishes more output than its API
// takes for two models, and asking for the published number is a 400 that
// names no field. The catalog entries are the reporter's numbers; the caps
// are what they measured on 2026-11-09 (131072 and 65536 taken, one more
// refused).
test("a model's output is capped where amr-link takes less than its catalog says (#827)", async () => {
  const models = I.modelsOf({
    data: [
      { id: "glm-5.3-flash", architecture: { input_modalities: ["text", "image", "video"] }, metadata: { cost: "low", capability: "advanced", context_limit: 1048000, context_budget: 232000 } },
      { id: "gemini-3.8-flash", architecture: { input_modalities: ["text"] }, metadata: { cost: "low", capability: "standard", context_limit: 1048576, context_budget: 264000 } },
      // a catalog that says less than the cap is taken as it says
      { id: "deepseek-v4.1-flash", metadata: { context_limit: 1048000, context_budget: 232000 } },
    ],
  })
  expect(models["glm-5.3-flash"].limit).toEqual({ context: 1048000, output: 131072 })
  expect(models["gemini-3.8-flash"].limit).toEqual({ context: 1048576, output: 65536 })
  expect(models["deepseek-v4.1-flash"].limit.output).toBe(232000)
  expect(I.modelsOf({ data: [{ id: "glm-5.3-flash", metadata: { context_budget: 100000 } }] })["glm-5.3-flash"].limit.output).toBe(100000)

  // the seed, and a copy an earlier version kept with the catalog's number
  const cfg = { provider: { opendesign: { models: { "gemini-3.8-flash": { id: "gemini-3.8-flash", name: "gemini-3.8-flash", limit: { context: 1048576, output: 264000 } } } } } }
  await (await OpenDesignAuthPlugin({})).config(cfg)
  const served = cfg.provider.opendesign.models
  expect(served["glm-5.3-flash"].limit.output).toBe(131072)
  expect(served["gemini-3.8-flash"].limit).toEqual({ context: 1048576, output: 65536 })
  expect(served["deepseek-v4.1-flash"].limit.output).toBe(232000)
})

// #829 (exposir): the signed-in catalog's DeepSeek V4.1 Flash Eco entry
// left image out, so it was served text-only and magpie sent another model's
// description of the image instead, while amr-link took the image itself
test("a kind the seed declares stays when the catalog leaves it out (#829)", () => {
  const models = I.modelsOf({
    data: [
      // listed, text only
      { id: "deepseek-v4.1-flash-eco", architecture: { input_modalities: ["text"] }, metadata: { cost: "low", capability: "advanced", context_limit: 1048000, context_budget: 232000 } },
      // its 1214 release, listed text only too (xiancrong on X)
      { id: "deepseek-v4.1-flash-eco-1214", architecture: { input_modalities: ["text"] } },
      // no architecture at all, nor limits or words
      { id: "glm-5.3-flashx" },
      // the catalog's own kinds add to the seed's
      { id: "kimi-k2.7-code", architecture: { input_modalities: ["text", "image", "video"] } },
      // a model the seed says takes text only stays text only
      { id: "deepseek-v4-pro", architecture: { input_modalities: ["text"] } },
      // a model the seed doesn't know is the catalog's alone
      { id: "brand-new-9", architecture: { input_modalities: ["text"] } },
    ],
  })
  const input = (id) => Object.entries(models[id].capabilities.input).filter(([, on]) => on).map(([k]) => k)
  expect(asMagpieReads(models["deepseek-v4.1-flash-eco"]).image).toBe(true)
  expect(input("deepseek-v4.1-flash-eco")).toEqual(["text", "image"])
  expect(input("deepseek-v4.1-flash-eco-1214")).toEqual(["text", "image"])
  expect(input("glm-5.3-flashx")).toEqual(["text", "image", "video"])
  expect(input("kimi-k2.7-code")).toEqual(["text", "image", "video"])
  expect(input("deepseek-v4-pro")).toEqual(["text"])
  expect(input("brand-new-9")).toEqual(["text"])
  // the limits and words the catalog leaves out are the seed's, not 200K/32K
  expect(models["glm-5.3-flashx"].limit).toEqual({ context: 1000000, output: 232000 })
  expect(models["glm-5.3-flashx"].rate).toBe("x1")
  expect(models["brand-new-9"].limit).toEqual({ context: 200000, output: 32000 })
})

test("an empty catalog is no models", () => {
  expect(I.modelsOf({ data: [] })).toEqual({})
  expect(I.modelsOf(null)).toEqual({})
})

test("each model is asked on the API amr-link thinks on (plugins#141)", async () => {
  expect(I.modelsOf(CATALOG)["deepseek-v4-pro"].api.npm).toBe("@ai-sdk/openai")
  expect(I.modelsOf(CATALOG)["gpt-6-luna"].api.npm).toBe("@ai-sdk/openai-compatible")
  // a model kept from 0.1.5, which put every model on the Responses API,
  // is moved to its own wire
  const kept = { "glm-5.3-flash": { id: "glm-5.3-flash", name: "GLM", provider: { npm: "@ai-sdk/openai" }, api: { npm: "@ai-sdk/openai" } } }
  const cfg = { provider: { opendesign: { npm: "@ai-sdk/openai", models: kept } } }
  await (await OpenDesignAuthPlugin({})).config(cfg)
  const p = cfg.provider.opendesign
  expect(p.npm).toBe("@ai-sdk/openai-compatible")
  expect(p.models["glm-5.3-flash"].provider.npm).toBe("@ai-sdk/anthropic")
  expect(p.models["glm-5.3-flash"].api.npm).toBe("@ai-sdk/anthropic")
  expect(p.models["glm-5.3-flash"].name).toBe("GLM")
  expect(p.models["claude-haiku-5.5"].provider.npm).toBe("@ai-sdk/openai")
  expect(p.models["kimi-k2.7-code"].provider.npm).toBe("@ai-sdk/openai-compatible")
})

test("each model says the two other APIs amr-link serves it on (plugins#888)", async () => {
  // magpie relays a client's request on any of them as it was sent: an
  // Anthropic request to a chat model went upstream as chat completions
  // (gaubeebangeel on X)
  const models = I.modelsOf(CATALOG)
  expect(models["gpt-6-luna"].also).toEqual(["@ai-sdk/openai", "@ai-sdk/anthropic"])
  expect(models["deepseek-v4-pro"].also).toEqual(["@ai-sdk/openai-compatible", "@ai-sdk/anthropic"])
  const cfg = {}
  await (await OpenDesignAuthPlugin({})).config(cfg)
  expect(cfg.provider.opendesign.models["glm-5.3-flash"].also).toEqual(["@ai-sdk/openai-compatible", "@ai-sdk/openai"])
  expect(cfg.provider.opendesign.models["deepseek-v4.1-flash"].also).toEqual(["@ai-sdk/openai", "@ai-sdk/anthropic"])
})

// ---- what magpie is given ----------------------------------------------------

test("the plugin declares the provider and answers its methods", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const cfg = {}
  await hooks.config(cfg)
  expect(cfg.provider.opendesign).toMatchObject({
    name: "Open Design",
    npm: "@ai-sdk/openai-compatible",
    api: "https://amr-link.open-design.ai/v1",
  })
  // the seed models.mjs carries, which a signed-in account's list replaces
  expect(Object.keys(cfg.provider.opendesign.models)).toHaveLength(29)
  expect(cfg.provider.opendesign.models["deepseek-v4.1-flash"]).toEqual({
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    api: { npm: "@ai-sdk/openai-compatible" },
    provider: { npm: "@ai-sdk/openai-compatible" },
    also: ["@ai-sdk/openai", "@ai-sdk/anthropic"],
    attachment: true,
    tool_call: true,
    reasoning: true,
    variants: { none: { reasoningEffort: "none" }, low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
    rate: "x0.42",
    limit: { context: 1048000, output: 232000 },
    modalities: { input: ["text", "image"], output: ["text"] },
  })
  // the eco schedule is the same model: same limits, same levels, its own 0.27×
  expect(cfg.provider.opendesign.models["deepseek-v4.1-flash-eco"]).toEqual({
    ...cfg.provider.opendesign.models["deepseek-v4.1-flash"],
    id: "deepseek-v4.1-flash-eco",
    name: "DeepSeek V4.1 Flash Eco",
    rate: "x0.27",
  })
  expect(hooks.auth.provider).toBe("opendesign")
  expect(hooks.auth.methods.map((m) => m.type)).toEqual(["oauth", "api", "oauth"])
  expect(hooks.provider.id).toBe("opendesign")
})

test("the loader hands the runtime key to the model plane", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const o = await hooks.auth.loader(async () => ({ access: "sk-amr-b", control: "vela_ctrl_a" }))
  expect(o).toMatchObject({ baseURL: "https://amr-link.open-design.ai/v1", apiKey: "sk-amr-b" })
  expect(typeof o.fetch).toBe("function")
  expect(await hooks.auth.loader(async () => null)).toEqual({})
})

// keyblues (plugins#888): amr-link serves every model on chat completions,
// Responses and Anthropic's messages. The host signs a request with the
// header of the package the model is declared on, so a model asked on
// another API than its own must be signed for the API it is asked on.
test("a model asked on any of the three APIs is signed as that API takes the key (plugins#888)", async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    const h = new Headers(init?.headers)
    seen.push({ url: url instanceof Request ? url.url : String(url), auth: h.get("authorization"), xkey: h.get("x-api-key"), version: h.get("anthropic-version"), body: init?.body })
    return new Response("{}", { status: 200 })
  }
  const hooks = await OpenDesignAuthPlugin({})
  const { fetch: send } = await hooks.auth.loader(async () => ({ access: "sk-amr-b", control: "vela_ctrl_a" }))
  const base = "https://amr-link.open-design.ai/v1"
  // kimi-k2.7-code is declared on chat completions, so the host sent the
  // Bearer header: asked on Anthropic's messages it goes with x-api-key
  await send(base + "/messages", { method: "POST", headers: { authorization: "Bearer sk-amr-b", "content-type": "application/json" }, body: '{"model":"kimi-k2.7-code"}' })
  await send(base + "/messages/count_tokens", { method: "POST", headers: { authorization: "Bearer sk-amr-b" }, body: "{}" })
  // glm-5.3-flash is declared on Anthropic's messages: asked on chat
  // completions or Responses it goes with the Bearer
  await send(base + "/chat/completions", { method: "POST", headers: { "x-api-key": "sk-amr-b", "anthropic-version": "2023-06-01" }, body: '{"model":"glm-5.3-flash"}' })
  await send(new Request(base + "/responses", { method: "POST", headers: { "x-api-key": "sk-amr-b" }, body: "{}" }))
  expect(seen.map(({ url, auth, xkey }) => [url.replace(base, ""), auth, xkey])).toEqual([
    ["/messages", null, "sk-amr-b"],
    ["/messages/count_tokens", null, "sk-amr-b"],
    ["/chat/completions", "Bearer sk-amr-b", null],
    ["/responses", "Bearer sk-amr-b", null],
  ])
  // Anthropic's messages carry a version, the client's own when it sent one
  expect(seen[0].version).toBe("2023-06-01")
  expect(seen[0].body).toBe('{"model":"kimi-k2.7-code"}')
  // the declared API's own requests go as they did
  await send(base + "/messages", { method: "POST", headers: { "x-api-key": "sk-amr-b", "anthropic-version": "2024-01-01" }, body: "{}" })
  expect([seen[4].auth, seen[4].xkey, seen[4].version]).toEqual([null, "sk-amr-b", "2024-01-01"])
})

test("the account's models are read at its own key", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push([String(url), new Headers(init.headers).get("authorization")])
    if (String(url).endsWith("/api/v1/media/models")) return new Response(JSON.stringify({ data: [
      { model: "magi-2", kind: "video", capabilities: { max_input_images: 5 } },
      { model: "seedream-5.0-flash", kind: "image", capabilities: {} },
      { model: "elevenlabs-v3", kind: "audio", capabilities: {} },
    ] }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify(CATALOG), { status: 200, headers: { "content-type": "application/json" } })
  }
  const given = { models: {} }
  const models = await hooks.provider.models(given, { auth: { access: "sk-amr-b", control: "vela_ctrl_a" } })
  expect(seen).toEqual([
    ["https://amr-link.open-design.ai/v1/models", "Bearer sk-amr-b"],
    ["https://amr-link.open-design.ai/api/v1/media/models", "Bearer sk-amr-b"],
  ])
  expect(Object.keys(models)).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9", "magi-2"])
  expect(models["magi-2"].capabilities).toMatchObject({ toolcall: false, output: { text: false, video: true } })

  // a vendor that refuses the key marks the account, and says so in the log
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "invalid_api_key" } }), { status: 401 })
  const said = []
  const write = console.error
  console.error = (...a) => said.push(a.join(" "))
  try {
    await expect(hooks.provider.models(given, { auth: { access: "sk-amr-b" } })).rejects.toThrow(/invalid_api_key/)
  } finally {
    console.error = write
  }
  expect(said.join("\n")).toMatch(/Open Design.*sign in again/)
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })
    : new Response(JSON.stringify(CATALOG), { status: 200 })
  expect(Object.keys(await hooks.provider.models(given, { auth: { access: "sk-amr-b" } }))).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9"])
  // a vendor hiccup keeps the list magpie had
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response(JSON.stringify({ data: [{ id: "magi-2", kind: "video" }] }), { status: 200 })
    : new Response("{}", { status: 500 })
  const kept = { models: { "deepseek-v4-pro": { id: "deepseek-v4-pro", capabilities: { output: { text: true } } }, "old-video": { id: "old-video", capabilities: { output: { video: true } } } } }
  expect(Object.keys(await hooks.provider.models(kept, { auth: { access: "sk-amr-b" } }))).toEqual(["deepseek-v4-pro", "magi-2"])
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 500 })
    : new Response(JSON.stringify(CATALOG), { status: 200 })
  // a fresh account has no successful catalog yet, so a first media failure
  // still falls back to the seed image rows
  const fallback = await hooks.provider.models(given, { auth: { access: "sk-amr-c" } })
  expect(Object.keys(fallback)).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9", ...Object.keys(VIDEO_MODELS), ...Object.keys(IMAGE_MODELS)])
  // nothing signed in: the list it was given
  expect(await hooks.provider.models(given, { auth: null })).toBe(given.models)
})

test("a video model amr-link also lists among its chat models is served as a video model only", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const withVideo = { data: [
    ...CATALOG.data,
    { id: "wan-2.7", architecture: { input_modalities: ["text", "image"], output_modalities: ["video"] }, metadata: { capability: "advanced" } },
    { id: "new-video-9", architecture: { input_modalities: ["text"], output_modalities: ["video"] }, metadata: {} },
  ] }
  const media = { ok: { models: [{ model: "wan-2.7", kind: "video", capabilities: { max_input_images: 1 } }] } }
  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response(JSON.stringify(media.ok), { status: 200 })
    : new Response(JSON.stringify(withVideo), { status: 200 })
  const models = await hooks.provider.models({ models: {} }, { auth: { access: "sk-amr-b" } })
  expect(Object.keys(models)).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9", "wan-2.7"])
  expect(models["wan-2.7"].capabilities).toMatchObject({ toolcall: false, reasoning: false, output: { text: false, video: true } })

  globalThis.fetch = async (url) => String(url).endsWith("/api/v1/media/models")
    ? new Response("{}", { status: 502 })
    : new Response(JSON.stringify(withVideo), { status: 200 })
  const fallback = await hooks.provider.models({ models: {} }, { auth: { access: "sk-amr-c" } })
  expect(Object.keys(fallback)).toEqual(["gpt-6-luna", "deepseek-v4-pro", "brand-new-9", ...Object.keys(VIDEO_MODELS), "new-video-9", ...Object.keys(IMAGE_MODELS)])
  expect(fallback["new-video-9"].capabilities.output).toMatchObject({ text: false, video: true })
})

test("usage reads the plan, the wallet and the windows at the control key", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const seen = []
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    seen.push([u, new Headers(init.headers).get("authorization")])
    if (u.endsWith("/api/v1/workspaces/current")) return new Response(JSON.stringify({ activeWorkspaceId: "ws1", personalMembershipTier: "go" }), { status: 200 })
    if (u.includes("/billing/preflight")) return new Response(JSON.stringify(PREFLIGHT), { status: 200 })
    if (u.includes("/billing/summary")) {
      return new Response(JSON.stringify({
        membershipTier: "go",
        subscriptionStatus: "active",
        subscriptionCancelAtPeriodEnd: false,
        subscriptionCurrentPeriodEnd: "2026-11-11T06:36:14.000Z",
        balanceUsd: "1.5000",
      }), { status: 200 })
    }
    return new Response("{}", { status: 404 })
  }
  const auth = { access: "sk-amr-b", control: "vela_ctrl_a", email: "ada@example.com" }
  expect(await hooks.auth.usage(async () => auth)).toEqual({
    plan: "Design Plan Go",
    user: "ada@example.com",
    balance: "$1.50",
    until: "2026-11-11T06:36:14.000Z",
    renew: "auto",
    windows: [
      { name: "5 hours", used: 32.5, span: 18000, resetsAt: "2026-10-11T11:36:14.000Z", display: "16.3k / 50k credits", amount: 16251, limit: 50000, unit: "credits" },
      { name: "7 days", used: 10.8, span: 604800, resetsAt: "2026-10-18T06:36:14.000Z", display: "16.3k / 150k credits", amount: 16251, limit: 150000, unit: "credits" },
    ],
    signIn: "kept",
  })
  expect(seen.every(([, key]) => key === "Bearer vela_ctrl_a")).toBe(true)
})

test("usage says a refused sign-in marks the account, and that an API key has none", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  globalThis.fetch = async (url) => (String(url).endsWith("/workspaces/current")
    ? new Response(JSON.stringify({ activeWorkspaceId: "ws1" }), { status: 200 })
    : new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401 }))
  expect(await hooks.auth.usage(async () => ({ access: "sk-amr-b", control: "vela_ctrl_a" })))
    .toMatchObject({ signIn: "expired", windows: [] })

  expect(await hooks.auth.usage(async () => ({ access: "sk-amr-b" })))
    .toMatchObject({ signIn: "kept", windows: [], error: expect.stringMatching(/API key/) })
})

test("the API key method takes the key as it is", async () => {
  const hooks = await OpenDesignAuthPlugin({})
  const m = hooks.auth.methods.find((x) => x.type === "api")
  expect(m.type).toBe("api")
  // magpie's own prompt saves what the user pasted; the plugin adds nothing
  expect(m.authorize).toBeUndefined()
})

test("everything the manifest ships is on disk", async () => {
  // `files` naming a file that isn't there ships a package missing it, which
  // is how 0.1.2 went out without refresh-models.mjs. The manifest is found
  // by walking up, so this file works in `test/` and at a package root alike.
  const { existsSync } = await import("node:fs")
  const { dirname, join } = await import("node:path")
  const { fileURLToPath } = await import("node:url")
  let root = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(root, "package.json"))) {
    const up = dirname(root)
    if (up === root) throw new Error("no package.json above this test")
    root = up
  }
  const pkg = await Bun.file(join(root, "package.json")).json()
  for (const f of pkg.files) expect(existsSync(join(root, f))).toBe(true)
  // the plugin's own imports are among them (npm ships package.json itself,
  // whatever `files` says)
  const src = await Bun.file(join(root, pkg.main ?? "index.mjs")).text()
  const imports = [...src.matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== "package.json")
  expect(imports.length).toBeGreaterThan(0)
  for (const spec of imports) expect(pkg.files).toContain(spec)
})

// ---- the thinking block amr-link streams --------------------------------------

// OpenDesign 499 (plugins#1607): amr-link opens a thinking turn on
// Anthropic's messages with a `redacted_thinking` block and streams
// `signature_delta` into it, which Claude Code reads as a malformed stream
// and aborts. amr-link's block alone is renamed to the standard `thinking`
// (its `thinking` field tells it apart from Anthropic's); its signature
// stays, as a signature_delta on a thinking block is the normal stream.
const sseText = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")

const readAll = async (stream) => {
  const decoder = new TextDecoder()
  let out = ""
  for await (const chunk of stream) out += decoder.decode(chunk, { stream: true })
  return out + decoder.decode()
}

const eventsOf = (text) =>
  text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)))

test("amr-link's redacted_thinking block is renamed to thinking and its signature kept (plugins#1607)", async () => {
  const upstream = [
    { type: "message_start", message: { id: "m1", model: "deepseek-v4.1-flash" } },
    { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "u-0" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "let me see" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "u-0" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hi" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ]
  const out = eventsOf(await readAll(I.plainThinkingSse(new Response(sseText(upstream)).body)))
  expect(out.map((e) => e.type)).toEqual([
    "message_start",
    "content_block_start",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "content_block_start",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ])
  // the block is a plain thinking one: no data id, no redacted marker
  expect(out[1].content_block).toEqual({ type: "thinking", thinking: "", signature: "" })
  expect(out[2].delta).toEqual({ type: "thinking_delta", thinking: "let me see" })
  // the signature the model's id rode in as goes through untouched
  expect(out[3].delta).toEqual({ type: "signature_delta", signature: "u-0" })
  // the text block is untouched
  expect(out[5].content_block).toEqual({ type: "text", text: "" })
  // every event the rewrite doesn't touch, its framing included, is what upstream sent
  const text = await readAll(I.plainThinkingSse(new Response(sseText(upstream)).body))
  for (const ev of upstream.filter((e) => e.content_block?.type !== "redacted_thinking")) {
    expect(text).toContain(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
  }
})

test("Anthropic's own redacted_thinking block comes out byte for byte", async () => {
  const upstream = [
    { type: "message_start", message: { id: "m2", model: "claude-haiku-5.5" } },
    { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "EmwK..." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" },
  ]
  const source = sseText(upstream)
  const text = await readAll(I.plainThinkingSse(new Response(source).body))
  expect(text).toBe(source)
})

test("a signature_delta on a block that was never redacted is left alone", async () => {
  const upstream = [
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 },
  ]
  const out = eventsOf(await readAll(I.plainThinkingSse(new Response(sseText(upstream)).body)))
  expect(out.map((e) => e.delta?.type ?? e.type)).toEqual(["content_block_start", "signature_delta", "content_block_stop"])
})

test("two amr-link thinking blocks around a tool_use keep both signatures", async () => {
  const upstream = [
    { type: "message_start", message: { id: "m3", model: "deepseek-v4.1-flash" } },
    { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "a-0" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "a-0" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "Bash", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":"ls"}' } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "b-0" } },
    { type: "content_block_delta", index: 2, delta: { type: "signature_delta", signature: "b-0" } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
    { type: "message_stop" },
  ]
  const out = eventsOf(await readAll(I.plainThinkingSse(new Response(sseText(upstream)).body)))
  const sigs = out.filter((e) => e.delta?.type === "signature_delta").map((e) => [e.index, e.delta.signature])
  expect(sigs).toEqual([[0, "a-0"], [2, "b-0"]])
  const starts = out.filter((e) => e.type === "content_block_start").map((e) => [e.index, e.content_block.type])
  expect(starts).toEqual([[0, "thinking"], [1, "tool_use"], [2, "thinking"]])
  // the tool_use block itself is upstream's
  expect(out[4].content_block).toEqual({ type: "tool_use", id: "tu_1", name: "Bash", input: {} })
})

test("an event split across chunks is held until its newline arrives", async () => {
  const upstream = sseText([
    { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "u-0" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "u-0" } },
    { type: "content_block_stop", index: 0 },
  ])
  // three-byte chunks: every line is cut mid-way, including the JSON
  const pieces = []
  for (let i = 0; i < upstream.length; i += 3) pieces.push(upstream.slice(i, i + 3))
  const source = new ReadableStream({
    start(c) {
      for (const p of pieces) c.enqueue(new TextEncoder().encode(p))
      c.close()
    },
  })
  const text = await readAll(I.plainThinkingSse(source))
  const out = eventsOf(text)
  expect(out.map((e) => e.delta?.type ?? e.type)).toEqual(["content_block_start", "signature_delta", "content_block_stop"])
  expect(out[0].content_block).toEqual({ type: "thinking", thinking: "", signature: "" })
})

test("only a streaming messages response is rewritten", async () => {
  const body = sseText([{ type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "u-0" } }])
  const seen = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : String(url)).pathname
    // only the messages endpoint streams; count_tokens and the chat API answer JSON
    const ct = path.endsWith("/messages") ? "text/event-stream" : "application/json"
    const res = new Response(body, { status: 200, headers: { "content-type": ct, "content-length": String(body.length) } })
    seen.push({ path, res })
    return res
  }
  const hooks = await OpenDesignAuthPlugin({})
  const { fetch: send } = await hooks.auth.loader(async () => ({ access: "sk-amr-b", control: "vela_ctrl_a" }))
  const base = "https://amr-link.open-design.ai/v1"
  // the messages stream is the one rewritten
  const streamed = await send(base + "/messages", { method: "POST", body: "{}" })
  expect(streamed).not.toBe(seen[0].res)
  expect(streamed.headers.get("content-length")).toBeNull()
  expect(eventsOf(await streamed.text())[0].content_block).toEqual({ type: "thinking", thinking: "", signature: "" })
  // a JSON response on another API is handed back as it came
  const json = await send(base + "/chat/completions", { method: "POST", body: "{}" })
  expect(json).toBe(seen[1].res)
  // count_tokens is not a stream either, whatever it says
  const counted = await send(base + "/messages/count_tokens", { method: "POST", body: "{}" })
  expect(counted).toBe(seen[2].res)
})

test("a CRLF stream keeps its line endings", async () => {
  const crlf = (events) => events.map((e) => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join("")
  const upstream = crlf([
    { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", thinking: "", signature: "", data: "u-0" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "u-0" } },
    { type: "content_block_stop", index: 0 },
  ])
  const text = await readAll(I.plainThinkingSse(new Response(upstream).body))
  expect(text).toBe(
    "event: content_block_start\r\ndata: " + JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }) + "\r\n\r\n" +
      "event: content_block_delta\r\ndata: " + JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "u-0" } }) + "\r\n\r\n" +
      "event: content_block_stop\r\ndata: " + JSON.stringify({ type: "content_block_stop", index: 0 }) + "\r\n\r\n",
  )
})

test("a key the vendor reflects back is cut, and cut before the body is shortened", () => {
  expect(I.scrub("bad key vela_ctrl_abc123 here")).toBe("bad key vela_ctrl_… here")
  expect(I.scrub("sk-amr-XYZ-99")).toBe("sk-amr-…")
  // the cut runs before the 300-character shortening, or half a key would
  // survive as a string that no longer matches the pattern
  const long = "x".repeat(400) + " vela_ctrl_secret"
  expect(I.said({ error: { message: long } }, "fallback")).not.toContain("secret")
  expect(I.said({ error: { message: "vela_ctrl_leaked" } }, "fallback")).toBe("vela_ctrl_…")
})
