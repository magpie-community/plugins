// plugins#1015: an enterprise's own models are not always in /v3/config's
// models. WorkBuddy's desktop client reads them from the console's
// GET /console/enterprises/{enterpriseId}/config/models and merges them
// with the plan's; the plugin asks that list for an enterprise account too
// and appends its "custom:<name>|<name>" entries.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const plan = {
  code: 0,
  data: {
    agents: [{ name: "cli", models: ["auto", "glm-5.3-flash"] }],
    models: [
      { id: "auto", name: "Auto", maxInputTokens: 256000, maxOutputTokens: 32000 },
      { id: "glm-5.3-flash", name: "GLM-5.3-Flash", maxInputTokens: 1000000, maxOutputTokens: 131072, credits: "x0.08" },
    ],
  },
}

// the enterprise endpoint's answer, as read on 2026-12-15 (fields trimmed)
const enterprise = {
  code: 0,
  msg: "OK",
  data: [
    {
      id: "custom:deepseek/deepseek-flash|ds4.1-flash",
      name: "ds4.1-flash",
      vendor: "",
      maxInputTokens: 1000000,
      maxOutputTokens: 384000,
      supportsToolCall: true,
      supportsImages: true,
      disabledMultiModel: false,
      tags: ["chat"],
      supportsReasoning: true,
      onlyReasoning: true,
      reasoning: { defaultEffort: "medium", supportedEfforts: ["low", "medium", "high", "xhigh", "max"], canDisableThinking: false },
      thinkingLevelMap: { high: "high", low: "low", max: "max", medium: "medium", minimal: null, off: null, xhigh: "xhigh" },
    },
  ],
}

const serves = (sent, { console: consoleAnswer = enterprise } = {}) => async (url, init) => {
  const u = String(url)
  sent.push({ url: u, headers: new Headers(init?.headers) })
  if (u.endsWith("/v3/config")) return Response.json(plan)
  if (u.endsWith("/config/models")) {
    if (typeof consoleAnswer === "function") return consoleAnswer()
    return Response.json(consoleAnswer)
  }
  return new Response("not found", { status: 404 })
}

for (const site of ["workbuddy", "workbuddy-ai"]) {
  test(`${site}: an enterprise's custom: models from the console's list are appended after the plan's`, async () => {
    const sent = []
    globalThis.fetch = serves(sent)
    const out = await _internal.liveModels(_internal.SITES[site], { access: "a", uid: "u", enterpriseId: "ent-1" })

    expect(sent.map((s) => new URL(s.url).pathname)).toEqual([
      "/v3/config",
      "/console/enterprises/ent-1/config/models",
    ])
    expect(sent[1].headers.get("Authorization")).toBe("Bearer a")
    expect(sent[1].headers.get("X-User-Id")).toBe("u")
    expect(sent[1].headers.get("X-Enterprise-Id")).toBe("ent-1")
    expect(sent[1].headers.get("X-Tenant-Id")).toBe("ent-1")

    expect(out.map((m) => m.id)).toEqual(["auto", "glm-5.3-flash", "custom:deepseek/deepseek-flash|ds4.1-flash"])
    const m = out[2]
    expect(m.name).toBe("ds4.1-flash")
    expect(m.context).toBe(1000000)
    expect(m.output).toBe(384000)
    expect(m.images).toBe(true)
    expect(m.efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(m.effort).toBe("medium")
    expect(m.free).toBeUndefined()
    expect(m.rate).toBeUndefined()
  })
}

test("a personal account never asks the console's enterprise list", async () => {
  const sent = []
  globalThis.fetch = serves(sent)
  const out = await _internal.liveModels(_internal.SITES.workbuddy, { access: "a", uid: "u" })
  expect(sent.map((s) => new URL(s.url).pathname)).toEqual(["/v3/config"])
  expect(out.map((m) => m.id)).toEqual(["auto", "glm-5.3-flash"])
})

test("an enterprise list that fails keeps the plan's models", async () => {
  for (const answer of [
    () => new Response("oops", { status: 500 }),
    () => { throw new TypeError("network down") },
    () => Response.json({ code: 11166, msg: "nope" }),
    () => Response.json({ code: 0, data: {} }),
  ]) {
    const sent = []
    globalThis.fetch = serves(sent, { console: answer })
    const out = await _internal.liveModels(_internal.SITES.workbuddy, { access: "a", uid: "u", enterpriseId: "ent-1" })
    expect(out.map((m) => m.id)).toEqual(["auto", "glm-5.3-flash"])
  }
})

test("an enterprise model the plan already lists is listed once, where the plan put it", async () => {
  const queued = structuredClone(plan)
  queued.data.agents[0].models.push("custom:deepseek/deepseek-flash|ds4.1-flash")
  queued.data.models.push(enterprise.data[0])
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers) })
    if (String(url).endsWith("/v3/config")) return Response.json(queued)
    return Response.json(enterprise)
  }
  const out = await _internal.liveModels(_internal.SITES.workbuddy, { access: "a", uid: "u", enterpriseId: "ent-1" })
  expect(out.map((m) => m.id)).toEqual(["auto", "glm-5.3-flash", "custom:deepseek/deepseek-flash|ds4.1-flash"])
})
