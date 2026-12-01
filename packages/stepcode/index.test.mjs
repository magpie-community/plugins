import { describe, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { createPlugin, parsePlanUsage, parseCampaignGrants, readPlanWindow, rowFromCatalogEntry, knownRows, baseOf, profileOf, CLIENT_HEADERS } = _internal

// StepFun 文档（platform.stepfun.com/docs/zh/step-plan/usage）给出的响应示例，
// 逐字照抄：一个在用的 Token Plan，积分桶剩 983000000 / 1600000000。
const PLAN_USAGE = {
  schema_version: 1,
  observed_at_ms: 1767196800000,
  scope: "personal_account",
  account: { id: "123456789012345678" },
  plan: {
    state: "known",
    family: "token",
    name: "Token-Plus-月付-官方原价",
    subscription: { id: "123456", expires_at_ms: 1769875200000 },
  },
  quota: {
    state: "known",
    allowed: true,
    reason: null,
    windows: [],
    credit_buckets: [
      {
        type: "subscription",
        total: "1600000000",
        remaining: "983000000",
        used_percent: 38.5625,
        resets_at_ms: null,
        expires_at_ms: 1769875200000,
      },
    ],
  },
}

// 2026-11-29 真实响应：账号没有生效的 Step Plan，family none、无积分桶、
// allowed false、原因 no_active_subscription。账号 id 换成文档里的示例值。
const NO_PLAN_USAGE = {
  schema_version: 1,
  observed_at_ms: 1795946718044,
  scope: "personal_account",
  account: { id: "123456789012345678" },
  plan: { state: "known", family: "none", name: null, subscription: null },
  quota: { state: "known", allowed: false, reason: "no_active_subscription", windows: [], credit_buckets: [] },
}

// 2026-12-01 真实目录响应，两把可用的模型。
const CATALOG = {
  object: "list",
  data: [
    {
      id: "step-3.5-flash-2603",
      object: "model",
      created: 1774708867,
      owned_by: "stepai",
      model_type: "大语言模型",
      max_input_tokens: 262144,
      enable_vision_input: false,
      enable_reason: true,
      supported_protocols: ["chat", "messages"],
      reasoning_effort_support_list: ["low", "medium", "high"],
    },
    {
      id: "step-3.5-flash",
      object: "model",
      created: 1769580037,
      owned_by: "stepai",
      model_type: "大语言模型",
      max_input_tokens: 262144,
      enable_vision_input: false,
      enable_reason: true,
      supported_protocols: ["chat", "messages"],
      reasoning_effort_support_list: ["low", "medium", "high"],
    },
  ],
}

const iso = (ms) => new Date(ms).toISOString()

describe("parsePlanUsage", () => {
  test("reads the plan, its end and one Credits window", () => {
    const usage = parsePlanUsage(PLAN_USAGE)
    expect(usage.plan).toBe("Token-Plus-月付-官方原价")
    expect(usage.until).toBe(iso(1769875200000))
    expect(usage.error).toBeUndefined()
    expect(usage.windows).toHaveLength(1)
    const credits = usage.windows[0]
    expect(credits.name).toBe("Credits")
    expect(credits.amount).toBe(617000000)
    expect(credits.limit).toBe(1600000000)
    expect(credits.unit).toBe("credits")
    expect(credits.used).toBeCloseTo(38.5625, 4)
    expect(credits.runsOutAt).toBe(iso(1769875200000))
    expect(credits.runsOut).toBe(983000000)
    expect(credits.resetsAt).toBeUndefined()
  })

  test("a plan without a subscription says so", () => {
    const usage = parsePlanUsage(NO_PLAN_USAGE)
    expect(usage.plan).toBe("Step Plan")
    expect(usage.windows).toEqual([])
    expect(usage.error).toBe("账号当前没有生效的 Step Plan 订阅")
  })

  test("a refused plan marks its windows spent", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      plan: { ...PLAN_USAGE.plan, name: "Token-Plus" },
      quota: { ...PLAN_USAGE.quota, allowed: false, reason: "quota_exhausted" },
    })
    expect(usage.windows[0].used).toBe(100)
    expect(usage.error).toBeUndefined()
  })

  test("a refused plan without windows carries the reason", () => {
    const usage = parsePlanUsage({
      ...NO_PLAN_USAGE,
      plan: { state: "known", family: "token", name: "Token-Plus", subscription: null },
      quota: { state: "known", allowed: false, reason: "quota_exhausted", windows: [], credit_buckets: [] },
    })
    expect(usage.error).toBe("StepFun 现在拒绝这个 Step Plan 的调用：quota_exhausted")
  })

  test("refills ending soonest give the runs-out time", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      quota: {
        ...PLAN_USAGE.quota,
        credit_buckets: [
          { type: "subscription", total: "100", remaining: "50", used_percent: 50, resets_at_ms: null, expires_at_ms: 1769875200000 },
          { type: "booster", total: "20", remaining: "20", used_percent: 0, resets_at_ms: null, expires_at_ms: 1768000000000 },
        ],
      },
    })
    expect(usage.windows[0].limit).toBe(120)
    expect(usage.windows[0].amount).toBe(50)
    expect(usage.windows[0].runsOutAt).toBe(iso(1768000000000))
    expect(usage.windows[0].runsOut).toBe(20)
  })
})

describe("readPlanWindow", () => {
  test("a five-hour window carries its span", () => {
    const window = readPlanWindow({ type: "five_hour", used_percent: 20, resets_at_ms: 1767200000000 })
    expect(window.name).toBe("5 hours")
    expect(window.span).toBe(5 * 3600)
    expect(window.used).toBe(20)
    expect(window.resetsAt).toBe(iso(1767200000000))
  })

  test("a weekly window carries its span", () => {
    const window = readPlanWindow({ name: "weekly", used_percent: 40, resets_at_ms: 1767600000000 })
    expect(window.name).toBe("7 days")
    expect(window.span).toBe(7 * 24 * 3600)
    expect(window.used).toBe(40)
  })

  test("a window told as remaining of a total", () => {
    const window = readPlanWindow({ name: "promo", total: 10, remaining: 7 })
    expect(window.name).toBe("promo")
    expect(window.used).toBeCloseTo(30, 6)
    expect(window.span).toBeUndefined()
  })

  test("a window with nothing to read is left out", () => {
    expect(readPlanWindow({ name: "unknown" })).toBeUndefined()
    expect(readPlanWindow(null)).toBeUndefined()
  })
})

describe("models", () => {
  test("a catalog row becomes an OpenCode model", () => {
    const row = rowFromCatalogEntry(CATALOG.data[0])
    expect(row.id).toBe("step-3.5-flash-2603")
    expect(row.limit.context).toBe(262144)
    expect(row.limit.output).toBe(0)
    expect(row.reasoning).toBe(true)
    expect(row.capabilities.input.image).toBe(false)
    expect(row.modalities.input).toEqual(["text"])
  })

  test("a vision row lists images", () => {
    const row = rowFromCatalogEntry({ id: "step-5-preview", max_input_tokens: 1000000, max_output_tokens: 65536, enable_reason: true, enable_vision_input: true })
    expect(row.modalities.input).toEqual(["text", "image"])
    expect(row.capabilities.attachment).toBe(true)
    expect(row.limit.context).toBe(1000000)
    expect(row.limit.output).toBe(65536)
  })

  test("the known table carries the client's models, step-5 first", () => {
    const rows = knownRows()
    expect(Object.keys(rows)[0]).toBe("step-5")
    expect(Object.keys(rows)).toHaveLength(10)
    expect(rows["step-5"].limit.context).toBe(1024000)
    expect(rows["step-5"].limit.output).toBe(64000)
    expect(rows["step-5"].modalities.input).toEqual(["text", "image"])
    expect(rows["step-3.5-flash"].limit.output).toBe(262144)
  })
})

describe("parseCampaignGrants", () => {
  // 2026-12-01 本机账号的真实回复，token 与账号信息不在其中。
  const body = {
    status: 1,
    desc: "ok",
    server_time: "1796136696",
    total: { credit_total: "200000000", credit_used: "5909", credit_residual: "199994091" },
    grants: [
      {
        series_code: "2026-1204",
        name: "200M 活动第一天",
        status: 2,
        credit_total: "200000000",
        credit_used: "5909",
        credit_residual: "199994091",
        expire_at: "1796176800",
        usable_now: true,
        next_usable_at: "0",
        usage_rule_desc: "工作日 00:00-23:59、周末 00:00-23:59 可用",
      },
    ],
  }

  test("a campaign credit becomes a Credits window", () => {
    const usage = parseCampaignGrants(body)
    expect(usage.plan).toBe("StepCode 活动额度")
    const window = usage.windows[0]
    expect(window.name).toBe("活动额度")
    expect(window.limit).toBe(200000000)
    expect(window.amount).toBe(5909)
    expect(window.unit).toBe("credits")
    expect(window.used).toBeCloseTo(0.0029545, 6)
    expect(window.runsOutAt).toBe(new Date(1796176800 * 1000).toISOString())
    expect(window.runsOut).toBe(199994091)
  })

  test("no campaign means no window", () => {
    expect(parseCampaignGrants({ status: 1, total: { credit_total: "0", credit_used: "0", credit_residual: "0" }, grants: [] })).toBeUndefined()
    expect(parseCampaignGrants(undefined)).toBeUndefined()
  })
})

describe("站点与用途", () => {
  test("profile names decide the base URL", () => {
    expect(baseOf({ metadata: { profile: "step_plan" } })).toBe("https://api.stepfun.com/step_plan/v1")
    expect(baseOf({ metadata: { profile: "step_plan_oversea" } })).toBe("https://api.stepfun.ai/step_plan/v1")
    expect(baseOf({ metadata: { profile: "platform_cn" } })).toBe("https://api.stepfun.com/v1")
    expect(baseOf({ metadata: { profile: "platform_oversea" } })).toBe("https://api.stepfun.ai/v1")
  })

  test("an unknown profile falls back to the Chinese plan", () => {
    expect(profileOf({ metadata: { profile: "nope" } }).site).toBe("cn")
    expect(baseOf({})).toBe("https://api.stepfun.com/step_plan/v1")
  })
})

describe("plugin", () => {
  test("declares the provider and its sign-in methods", async () => {
    const plugin = await createPlugin()
    expect(plugin.auth.provider).toBe("stepcode")
    expect(plugin.auth.methods.map((m) => m.type)).toEqual(["oauth", "oauth", "api"])
    expect(plugin.auth.methods[0].label).toContain("国内站")
    expect(plugin.auth.methods[1].label).toContain("国际站")
    expect(plugin.auth.methods[2].prompts.map((p) => p.key)).toEqual(["site", "plan", "key"])
  })

  test("the config hook adds the provider once", async () => {
    const plugin = await createPlugin()
    const cfg = {}
    await plugin.config(cfg)
    expect(cfg.provider.stepcode.name).toBe("StepCode")
    expect(cfg.provider.stepcode.npm).toBe("@ai-sdk/openai-compatible")
    expect(Object.keys(cfg.provider.stepcode.models)).toHaveLength(10)
    const kept = cfg.provider.stepcode
    await plugin.config(cfg)
    expect(cfg.provider.stepcode).toBe(kept)
  })

  test("the loader signs requests for the profile's endpoint", async () => {
    const plugin = await createPlugin()
    const loader = plugin.auth.loader
    const plan = await loader(async () => ({ type: "api", key: "sk-plan", metadata: { profile: "step_plan" } }))
    expect(plan).toEqual({ baseURL: "https://api.stepfun.com/step_plan/v1", apiKey: "sk-plan", headers: CLIENT_HEADERS })
    const payg = await loader(async () => ({ type: "api", key: "sk-payg", metadata: { profile: "platform_oversea" } }))
    expect(payg).toEqual({ baseURL: "https://api.stepfun.ai/v1", apiKey: "sk-payg", headers: CLIENT_HEADERS })
    expect(await loader(async () => undefined)).toEqual({})
  })

  test("the client header the campaign credits need goes on every request", () => {
    expect(CLIENT_HEADERS["x-step-client"]).toBe("stepcode-desktop")
    expect(CLIENT_HEADERS["x-step-client-version"]).toBe("1.0.1")
  })
})
