import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { _internal } from "./index.mjs"
import { fieldsOf } from "./opencode2.mjs"

const { createPlugin, parsePlanUsage, parseCampaignGrants, readPlanWindow, rowFromCatalogEntry, knownRows, baseOf, profileOf, profileIdOf, CLIENT_HEADERS } = _internal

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

  test("the known table carries the client's models, step-5 first, no audio", () => {
    const rows = knownRows()
    expect(Object.keys(rows)[0]).toBe("step-5")
    expect(Object.keys(rows)).toHaveLength(8)
    expect(rows["step-audio-r1.5"]).toBeUndefined()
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
    expect(plugin.auth.methods.map((m) => m.type)).toEqual(["oauth", "oauth", "api", "oauth"])
    expect(plugin.auth.methods[0].label).toContain("国内站")
    expect(plugin.auth.methods[1].label).toContain("国际站")
    expect(plugin.auth.methods[2].prompts.map((p) => p.key)).toEqual(["key", "profile"])
    expect(plugin.auth.methods[2].prompts[1].options.map((o) => o.value)).toEqual([
      "step_plan",
      "platform_cn",
      "step_plan_oversea",
      "platform_oversea",
    ])
  })

  test("the OpenCode 2.x bridge carries both sign-in fields", async () => {
    const plugin = await createPlugin()
    const fields = fieldsOf(plugin.auth.methods[2].prompts)
    expect(fields.map((field) => field.key)).toEqual(["key", "profile"])
    expect(fields[1].options.map((option) => option.value)).toEqual([
      "step_plan",
      "platform_cn",
      "step_plan_oversea",
      "platform_oversea",
    ])
  })

  test("the config hook adds the provider once", async () => {
    const plugin = await createPlugin()
    const cfg = {}
    await plugin.config(cfg)
    expect(cfg.provider.stepcode.name).toBe("StepCode")
    expect(cfg.provider.stepcode.npm).toBe("@ai-sdk/openai-compatible")
    expect(Object.keys(cfg.provider.stepcode.models)).toHaveLength(8)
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

  test("the chat.headers hook puts StepCode over the gateway's user agent", async () => {
    // 网关先给请求设上 magpie/<version>，loader 的 headers 会被它盖掉，
    // 只有 chat.headers 钩子写在最后一步。
    const plugin = await createPlugin()
    const output = { headers: { "user-agent": "magpie/0.1.5263", "x-step-client": "stepcode-desktop" } }
    await plugin["chat.headers"]({ model: { providerID: "stepcode" } }, output)
    expect(output.headers["user-agent"]).toBe("StepCode/1.0.1")
    expect(output.headers["x-step-client"]).toBe("stepcode-desktop")
  })

  test("another provider's request keeps its user agent", async () => {
    const plugin = await createPlugin()
    const output = { headers: { "user-agent": "magpie/0.1.5263" } }
    await plugin["chat.headers"]({ model: { providerID: "other" } }, output)
    expect(output.headers["user-agent"]).toBe("magpie/0.1.5263")
  })

  test("the user agent names StepCode, not magpie", () => {
    expect(CLIENT_HEADERS["user-agent"]).toBe("StepCode/1.0.1")
    expect(CLIENT_HEADERS["user-agent"].toLowerCase()).not.toContain("magpie")
  })
})

// ---- 驱动钩子的测试 ----
//
// fetchImpl 是注入的替身，按 URL 回固定的 HTTP 回复：这些测试走的是插件自己的
// 登录、读取与解析路径，不访问 StepFun。

function reply(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body)
    },
    async json() {
      return typeof body === "string" ? JSON.parse(body) : body
    },
  }
}

function noFile(file) {
  throw Object.assign(new Error(`ENOENT: ${file}`), { code: "ENOENT" })
}

function filesIn(map) {
  return (file) => (map.has(file) ? map.get(file) : noFile(file))
}

function localFiles({ auth, login }) {
  const map = new Map()
  if (auth !== undefined) map.set(join("home", ".stepcode", "auth.json"), typeof auth === "string" ? auth : JSON.stringify(auth))
  if (login !== undefined) map.set(join("home", ".stepcode", "step-login.json"), typeof login === "string" ? login : JSON.stringify(login))
  return filesIn(map)
}

const LOCAL_LOGIN = { accessToken: "old-access", refreshToken: "old-refresh", deviceId: "dev", appId: "10300" }

const GRANTS_BODY = {
  status: 1,
  desc: "ok",
  total: { credit_total: "200000000", credit_used: "1000", credit_residual: "199999000" },
  grants: [
    { series_code: "2026-1204", name: "200M 活动第一天", status: 2, credit_total: "200000000", credit_used: "1000", credit_residual: "199999000", expire_at: "1796176800", usable_now: true, usage_rule_desc: "全天可用" },
  ],
}

describe("粘贴 API Key", () => {
  const methodOf = async (fetchImpl, auth) =>
    (await createPlugin({ homedir: "home", readFileImpl: auth === undefined ? filesIn(new Map()) : localFiles({ auth }), fetchImpl })).auth.methods[2]

  test("the method opens on the key field", async () => {
    const method = await methodOf(async () => reply(401, {}))
    const prompt = await method.ask({})
    expect(prompt).toMatchObject({ type: "password", key: "key", message: "StepFun API Key" })
  })

  test("an active plan key is detected on either site without a second question", async () => {
    for (const [profile, usageUrl] of [
      ["step_plan", "https://api.stepfun.com/step_plan/v1/usage"],
      ["step_plan_oversea", "https://api.stepfun.ai/step_plan/v1/usage"],
    ]) {
      const method = await methodOf(async (url) => (url === usageUrl ? reply(200, PLAN_USAGE) : reply(401, {})))
      expect(await method.ask({ key: "sk-plan" })).toBeNull()
      const result = await method.authorize({ key: "sk-plan" })
      expect(result.type).toBe("success")
      expect(result.metadata.profile).toBe(profile)
    }
  })

  test("a campaign key that looks like both asks once, then uses the choice", async () => {
    const seen = []
    const method = await methodOf(async (url) => {
      seen.push(url)
      if (url === "https://api.stepfun.com/step_plan/v1/usage") return reply(200, NO_PLAN_USAGE)
      if (url === "https://api.stepfun.com/v1/accounts") return reply(200, { object: "account", type: "prepaid", balance: 0 })
      return reply(401, {})
    })
    const prompt = await method.ask({ key: "sk-campaign" })
    expect(prompt).toMatchObject({ type: "select", key: "profile" })
    expect(prompt.options.map((option) => option.value)).toEqual(["step_plan", "platform_cn"])
    expect((await method.authorize({ key: "sk-campaign" })).type).toBe("failed")
    const result = await method.authorize({ key: "sk-campaign", profile: "step_plan" })
    expect(result.type).toBe("success")
    expect(result.metadata.profile).toBe("step_plan")
    expect(seen).toEqual([
      "https://api.stepfun.com/step_plan/v1/usage",
      "https://api.stepfun.com/v1/accounts",
      "https://api.stepfun.com/step_plan/v1/usage",
      "https://api.stepfun.com/v1/accounts",
    ])
  })

  test("OpenCode can answer the static profile prompt for a Platform key", async () => {
    const method = await methodOf(async (url) => {
      if (url === "https://api.stepfun.com/step_plan/v1/usage") return reply(200, NO_PLAN_USAGE)
      if (url === "https://api.stepfun.com/v1/accounts") return reply(200, { object: "account", type: "prepaid", balance: 0 })
      return reply(401, {})
    })
    expect(method.prompts.map((prompt) => prompt.key)).toEqual(["key", "profile"])
    const result = await method.authorize({ key: "sk-platform", profile: "platform_cn" })
    expect(result.type).toBe("success")
    expect(result.metadata.profile).toBe("platform_cn")
  })

  test("a key only the pay-as-you-go endpoint accepts still asks once", async () => {
    const method = await methodOf(async (url) => {
      if (url === "https://api.stepfun.com/v1/accounts") return reply(200, { object: "account", type: "prepaid", balance: 0 })
      return reply(401, {})
    })
    expect(await method.ask({ key: "sk-payg" })).toBeNull()
    const result = await method.authorize({ key: "sk-payg" })
    expect(result.type).toBe("success")
    expect(result.metadata.profile).toBe("platform_cn")
  })

  test("the profile StepCode saved for the same key wins", async () => {
    const seen = []
    const method = await methodOf(
      async (url) => {
        seen.push(url)
        return url === "https://api.stepfun.com/v1/accounts"
          ? reply(200, { object: "account", type: "prepaid", balance: 0 })
          : reply(401, {})
      },
      { step: { access: "sk-local", profile: "platform_cn" } },
    )
    expect(await method.ask({ key: "sk-local" })).toBeNull()
    const result = await method.authorize({ key: "sk-local" })
    expect(result.type).toBe("success")
    expect(result.metadata.profile).toBe("platform_cn")
    expect(seen).toEqual(["https://api.stepfun.com/v1/accounts"])
  })

  test("a key no site accepts fails the sign-in", async () => {
    const method = await methodOf(async () => reply(401, { error: { message: "bad key" } }))
    expect(await method.ask({ key: "sk-bad" })).toBeNull()
    const result = await method.authorize({ key: "sk-bad" })
    expect(result.type).toBe("failed")
  })

  test("profileIdOf covers the four names", () => {
    expect(profileIdOf("cn", true)).toBe("step_plan")
    expect(profileIdOf("global", true)).toBe("step_plan_oversea")
    expect(profileIdOf("cn", false)).toBe("platform_cn")
    expect(profileIdOf("global", false)).toBe("platform_oversea")
  })
})

describe("本机 StepCode 登录", () => {
  test("a saved login signs in without a browser", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan", uid: "uid-1" } } }),
      fetchImpl: async () => reply(200, {}),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toBe("")
    const result = await flow.callback()
    expect(result).toMatchObject({ type: "success", key: "sk-local", metadata: { profile: "step_plan", method: "local", uid: "uid-1" } })
  })

  test("no file falls through to the browser flow", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) =>
        url.endsWith("/init") ? reply(200, { status: 0, flow_id: "flow-1", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }) : reply(200, {}),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toContain("https://platform.stepfun.com/cli-login-remote?flow_id=flow-1")
    expect(flow.method).toBe("auto")
  })

  test("a malformed auth.json is no local login", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: "{not json" }),
      fetchImpl: async (url) =>
        url.endsWith("/init") ? reply(200, { status: 0, flow_id: "flow-2", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }) : reply(200, {}),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toContain("flow-2")
  })

  test("a login for another site is skipped", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan_oversea" } } }),
      fetchImpl: async (url) =>
        url.endsWith("/init") ? reply(200, { status: 0, flow_id: "flow-3", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }) : reply(200, {}),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toContain("flow-3")
  })

  test("a 503 from the key check falls through to the browser flow", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan" } } }),
      fetchImpl: async (url) => (url.includes("/usage") && !url.includes("cli-login") ? reply(503, {}) : reply(200, { status: 0, flow_id: "flow-4", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 })),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toContain("flow-4")
  })

  test("a malformed step-login.json only costs the campaign card", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan" } }, login: "{broken" }),
      fetchImpl: async (url) => (url.endsWith("/usage") ? reply(200, NO_PLAN_USAGE) : reply(401, { error: "no session" })),
    })
    const usage = await plugin.auth.usage(async () => ({ type: "api", key: "sk-local", metadata: { profile: "step_plan", method: "local" } }), {}, {})
    expect(usage.plan).toBe("Step Plan")
    expect(usage.error).toContain("没有生效")
  })
})

describe("指定 StepCode 目录的多账号登录", () => {
  test("a copied directory signs in as its own account and keeps its Oasis session", async () => {
    const dir = join("home", "stepcode-b")
    const seen = []
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(
        new Map([
          [join(dir, "auth.json"), JSON.stringify({ step: { access: "sk-b", profile: "step_plan", uid: "uid-b" } })],
          [join(dir, "step-login.json"), JSON.stringify(LOCAL_LOGIN)],
        ]),
      ),
      fetchImpl: async (url) => {
        seen.push(url)
        return reply(200, {})
      },
    })
    const flow = await plugin.auth.methods[3].authorize({ dir: "~/stepcode-b" })
    const result = await flow.callback()
    expect(result).toMatchObject({
      type: "success",
      key: "sk-b",
      accountId: "uid-b",
      metadata: { profile: "step_plan", method: "dir", uid: "uid-b", dir, login: LOCAL_LOGIN },
    })
    expect(seen).toEqual(["https://api.stepfun.com/step_plan/v1/usage"])
  })

  test("a copied directory without step-login.json still signs in, without a campaign session", async () => {
    const dir = join("home", "stepcode-b")
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map([[join(dir, "auth.json"), JSON.stringify({ step: { access: "sk-b", profile: "step_plan", uid: "uid-b" } })]])),
      fetchImpl: async () => reply(200, {}),
    })
    const flow = await plugin.auth.methods[3].authorize({ dir })
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.metadata.method).toBe("dir")
    expect(result.metadata.login).toBeUndefined()
  })

  test("a missing or rejected auth.json fails the directory sign-in", async () => {
    const dir = join("home", "stepcode-b")
    const missing = await createPlugin({ homedir: "home", readFileImpl: filesIn(new Map()), fetchImpl: async () => reply(200, {}) })
    const missingFlow = await missing.auth.methods[3].authorize({ dir })
    expect((await missingFlow.callback()).type).toBe("failed")

    const rejected = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map([[join(dir, "auth.json"), JSON.stringify({ step: { access: "sk-bad", profile: "step_plan" } })]])),
      fetchImpl: async () => reply(401, { error: { message: "bad key" } }),
    })
    const rejectedFlow = await rejected.auth.methods[3].authorize({ dir })
    expect((await rejectedFlow.callback()).type).toBe("failed")
  })

  test("the directory's own profile selects the overseas site", async () => {
    const dir = join("home", "stepcode-b")
    const seen = []
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map([[join(dir, "auth.json"), JSON.stringify({ step: { access: "sk-b", profile: "step_plan_oversea", uid: "uid-b" } })]])),
      fetchImpl: async (url) => {
        seen.push(url)
        return reply(200, {})
      },
    })
    const flow = await plugin.auth.methods[3].authorize({ dir })
    const result = await flow.callback()
    expect(result.metadata.profile).toBe("step_plan_oversea")
    expect(seen).toEqual(["https://api.stepfun.ai/step_plan/v1/usage"])
  })

  test("a directory account refreshes and persists its own campaign session", async () => {
    const saved = []
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      client: { auth: { set: async (input) => saved.push(input) } },
      fetchImpl: async (url, init) => {
        if (url.includes("PassportService/RefreshToken")) {
          return reply(200, { accessToken: { raw: "new-access" }, refreshToken: { raw: "new-refresh" } })
        }
        if (url.includes("ListMyCreditGrants")) {
          const token = init.headers["Oasis-Token"] ?? ""
          return token.startsWith("new-access") ? reply(200, GRANTS_BODY) : reply(401, { error: "expired" })
        }
        return reply(200, NO_PLAN_USAGE)
      },
    })
    const auth = {
      type: "api",
      key: "sk-b",
      metadata: { profile: "step_plan", method: "dir", dir: join("home", "stepcode-b"), login: LOCAL_LOGIN },
    }
    const usage = await plugin.auth.usage(async () => auth, {}, {})
    expect(usage.plan).toBe("StepCode 活动额度")
    expect(saved).toHaveLength(1)
    expect(saved[0].body.metadata.login).toEqual({ accessToken: "new-access", refreshToken: "new-refresh", deviceId: "dev", appId: "10300" })
    expect(saved[0].body.metadata.dir).toBe(join("home", "stepcode-b"))
  })
})

describe("浏览器登录的 cli-login", () => {
  test("pending, then ready", async () => {
    let polls = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      sleepImpl: async () => {},
      fetchImpl: async (url, init) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-a", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 })
        polls += 1
        if (polls === 1) return reply(200, { status: 0, state: "pending" })
        return reply(200, { status: 0, state: "ready", uid: "uid-9", credential: { api_key: "sk-ready", login: { access_token: "a", refresh_token: "r", device_id: "d", app_id: "10300" } } })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    const result = await flow.callback()
    expect(result).toMatchObject({
      type: "success",
      key: "sk-ready",
      metadata: { profile: "step_plan", method: "browser", uid: "uid-9", login: { accessToken: "a", refreshToken: "r", deviceId: "d", appId: "10300" } },
    })
  })

  test("a denied approval ends at once", async () => {
    let polls = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-b", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 })
        polls += 1
        return reply(200, { status: 0, state: "failed", reason: "denied" })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    await expect(flow.callback()).rejects.toThrow("拒绝")
    expect(polls).toBe(1)
  })

  test("ready without an api_key ends at once", async () => {
    let polls = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-c", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 })
        polls += 1
        return reply(200, { status: 0, state: "ready", credential: {} })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    await expect(flow.callback()).rejects.toThrow("api_key")
    expect(polls).toBe(1)
  })

  test("an expired flow ends before polling", async () => {
    let polls = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-d", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) - 5 })
        polls += 1
        return reply(200, { status: 0, state: "pending" })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    await expect(flow.callback()).rejects.toThrow("过期")
    expect(polls).toBe(0)
  })
})

describe("用量与模型读取", () => {
  const planAuth = (method = "browser") => ({
    type: "api",
    key: "sk-1",
    metadata: { profile: "step_plan", method, ...(method === "browser" ? { login: LOCAL_LOGIN } : {}) },
  })

  test("no subscription falls back to the campaign card", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) => (url.includes("ListMyCreditGrants") ? reply(200, GRANTS_BODY) : reply(200, NO_PLAN_USAGE)),
    })
    const usage = await plugin.auth.usage(async () => planAuth(), {}, {})
    expect(usage.plan).toBe("StepCode 活动额度")
    expect(usage.windows[0].limit).toBe(200000000)
    expect(usage.windows[0].runsOut).toBe(199999000)
  })

  test("the campaign card's lapse moves on once the soonest grant is spent", async () => {
    // the soonest grant's credits spent between two reads: the server's
    // own credit_residual says so, and the card names the next grant
    let spent = false
    const grant = (code, residual, expireAt) => ({
      series_code: code, status: 2, credit_total: "1000", credit_used: String(1000 - residual),
      credit_residual: String(residual), expire_at: expireAt, usable_now: true, usage_rule_desc: "全天可用",
    })
    const body = () => ({
      status: 1,
      desc: "ok",
      total: { credit_total: "2000", credit_used: spent ? "1000" : "0", credit_residual: spent ? "1000" : "2000" },
      grants: [grant("2026-1204", spent ? 0 : 1000, "1796176800"), grant("2026-1205", 1000, "1796263200")],
    })
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) => (url.includes("ListMyCreditGrants") ? reply(200, body()) : reply(200, NO_PLAN_USAGE)),
    })
    const before = await plugin.auth.usage(async () => planAuth(), {}, {})
    expect(before.windows[0].runsOutAt).toBe(new Date(1796176800 * 1000).toISOString())
    expect(before.windows[0].runsOut).toBe(1000)
    spent = true
    const after = await plugin.auth.usage(async () => planAuth(), {}, {})
    expect(after.windows[0].runsOutAt).toBe(new Date(1796263200 * 1000).toISOString())
    expect(after.windows[0].runsOut).toBe(1000)
  })

  test("a subscription keeps its card and gains the campaign card beside it", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) => (url.includes("ListMyCreditGrants") ? reply(200, GRANTS_BODY) : reply(200, PLAN_USAGE)),
    })
    const usage = await plugin.auth.usage(async () => planAuth(), {}, {})
    expect(usage.plan).toBe("Token-Plus-月付-官方原价")
    expect(usage.windows).toHaveLength(2)
    expect(usage.windows[0].name).toBe("Credits")
    expect(usage.windows[1].name).toBe("活动额度")
    expect(usage.windows[1].limit).toBe(200000000)
    expect(usage.windows[1].runsOut).toBe(199999000)
  })

  test("a campaign read that fails leaves the subscription card alone", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) => (url.includes("ListMyCreditGrants") ? reply(500, { error: "boom" }) : reply(200, PLAN_USAGE)),
    })
    const usage = await plugin.auth.usage(async () => planAuth(), {}, {})
    expect(usage.plan).toBe("Token-Plus-月付-官方原价")
    expect(usage.windows).toHaveLength(1)
    expect(usage.error).toBeUndefined()
  })

  test("a local session is never refreshed by the plugin", async () => {
    let passport = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan" } }, login: LOCAL_LOGIN }),
      fetchImpl: async (url) => {
        if (url.includes("PassportService/RefreshToken")) passport += 1
        if (url.includes("ListMyCreditGrants")) return reply(401, { error: "expired" })
        return reply(200, NO_PLAN_USAGE)
      },
    })
    const usage = await plugin.auth.usage(async () => planAuth("local"), {}, {})
    expect(usage.error).toContain("没有生效")
    expect(passport).toBe(0)
  })

  test("a browser session is refreshed once and then reused", async () => {
    let passport = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url, init) => {
        if (url.includes("PassportService/RefreshToken")) {
          passport += 1
          return reply(200, { accessToken: { raw: "new-access" }, refreshToken: { raw: "new-refresh" } })
        }
        if (url.includes("ListMyCreditGrants")) {
          const token = init.headers["Oasis-Token"] ?? ""
          return token.startsWith("new-access") ? reply(200, GRANTS_BODY) : reply(401, { error: "expired" })
        }
        return reply(200, NO_PLAN_USAGE)
      },
    })
    const auth = planAuth()
    const first = await plugin.auth.usage(async () => auth, {}, {})
    expect(first.plan).toBe("StepCode 活动额度")
    const second = await plugin.auth.usage(async () => auth, {}, {})
    expect(second.plan).toBe("StepCode 活动额度")
    expect(passport).toBe(1)
  })

  test("the pay-as-you-go balance is a currency string", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async () => reply(200, { balance: 26.5 }),
    })
    const cn = await plugin.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "platform_cn" } }), {}, {})
    expect(cn.balance).toBe("¥26.50")
    const global = await plugin.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "platform_oversea" } }), {}, {})
    expect(global.balance).toBe("$26.50")
  })

  test("the catalog keeps its first row, drops other model types, and gains the client's models", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async () =>
        reply(200, {
          data: [
            { id: "step-3.5-flash", model_type: "大语言模型", max_input_tokens: 100, enable_reason: true },
            { id: "step-3.5-flash", model_type: "大语言模型", max_input_tokens: 999, enable_reason: true },
            { id: "step-audio-r1.5", model_type: "语音模型", max_input_tokens: 1 },
          ],
        }),
    })
    const rows = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk", metadata: { profile: "step_plan" } } })
    expect(rows["step-3.5-flash"].limit.context).toBe(100)
    expect(rows["step-audio-r1.5"]).toBeUndefined()
    expect(rows["step-5"].limit.context).toBe(1024000)
    expect(Object.keys(rows)).toHaveLength(8)
  })
})

// ---- 每一条都必须在该修复被撤掉时失败 ----

describe("流程编号与请求的固定要求", () => {
  test("a flow id with & is refused", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      fetchImpl: async () => reply(200, { status: 0, flow_id: "flow-1&evil=1", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }),
    })
    await expect(plugin.auth.methods[0].authorize(undefined, {})).rejects.toThrow("流程编号")
  })

  test("a flow id with / is refused", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      fetchImpl: async () => reply(200, { status: 0, flow_id: "flow/../x", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }),
    })
    await expect(plugin.auth.methods[0].authorize(undefined, {})).rejects.toThrow("流程编号")
  })

  test("an empty flow id is refused", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      fetchImpl: async () => reply(200, { status: 0, flow_id: "", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }),
    })
    await expect(plugin.auth.methods[0].authorize(undefined, {})).rejects.toThrow("流程编号")
  })

  test("the authorize URL carries the flow id as one encoded value", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      fetchImpl: async () => reply(200, { status: 0, flow_id: "flow-1", poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 600 }),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toBe("https://platform.stepfun.com/cli-login-remote?flow_id=flow-1")
    expect(new URL(flow.url).searchParams.get("flow_id")).toBe("flow-1")
  })

  test("every request refuses a redirect", async () => {
    const inits = []
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url, init) => {
        inits.push(init)
        if (url.includes("ListMyCreditGrants")) return reply(200, GRANTS_BODY)
        if (url.endsWith("/usage")) return reply(200, NO_PLAN_USAGE)
        return reply(200, {})
      },
    })
    await plugin.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: LOCAL_LOGIN } }), {}, {})
    expect(inits.length).toBeGreaterThan(0)
    for (const init of inits) expect(init.redirect).toBe("error")
  })
})

describe("用量解析的边界", () => {
  test("a bucket with more remaining than total is clamped", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      quota: { ...PLAN_USAGE.quota, credit_buckets: [{ type: "subscription", total: "100", remaining: "500", used_percent: 0, resets_at_ms: null, expires_at_ms: null }] },
    })
    expect(usage.windows[0].limit).toBe(100)
    expect(usage.windows[0].amount).toBe(0)
    expect(usage.windows[0].used).toBe(0)
  })

  test("a negative remaining is clamped to none used", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      quota: { ...PLAN_USAGE.quota, credit_buckets: [{ type: "subscription", total: "100", remaining: "-5", used_percent: 0, resets_at_ms: null, expires_at_ms: null }] },
    })
    expect(usage.windows[0].amount).toBe(100)
  })

  test("the subscription's reset wins over a booster's earlier one", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      quota: {
        ...PLAN_USAGE.quota,
        credit_buckets: [
          { type: "booster", total: "10", remaining: "10", used_percent: 0, resets_at_ms: 1768000000000, expires_at_ms: null },
          { type: "subscription", total: "10", remaining: "10", used_percent: 0, resets_at_ms: 1769875200000, expires_at_ms: null },
        ],
      },
    })
    expect(usage.windows[0].resetsAt).toBe(iso(1769875200000))
  })

  test("a reset earlier than the credits' expiry leaves no runs-out time", () => {
    const usage = parsePlanUsage({
      ...PLAN_USAGE,
      quota: {
        ...PLAN_USAGE.quota,
        credit_buckets: [{ type: "subscription", total: "10", remaining: "10", used_percent: 0, resets_at_ms: 1768000000000, expires_at_ms: 1769875200000 }],
      },
    })
    expect(usage.windows[0].resetsAt).toBe(iso(1768000000000))
    expect(usage.windows[0].runsOutAt).toBeUndefined()
  })

  test("the earliest bucket's expiry is the runs-out time", () => {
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
    expect(usage.windows[0].runsOutAt).toBe(iso(1768000000000))
    expect(usage.windows[0].runsOut).toBe(20)
  })
})

describe("活动额度的边界", () => {
  test("a residual over the total is clamped", () => {
    const usage = parseCampaignGrants({ status: 1, total: { credit_total: "100", credit_used: "0", credit_residual: "500" }, grants: [] })
    expect(usage.windows[0].limit).toBe(100)
    expect(usage.windows[0].amount).toBe(0)
    expect(usage.windows[0].used).toBe(0)
  })

  test("the earliest usable grant's residual is the runs-out amount", () => {
    const usage = parseCampaignGrants({
      status: 1,
      total: { credit_total: "300", credit_used: "0", credit_residual: "300" },
      grants: [
        { credit_residual: "100", expire_at: "1796176800", usable_now: true },
        { credit_residual: "200", expire_at: "1797000000", usable_now: true },
      ],
    })
    expect(usage.windows[0].runsOutAt).toBe(new Date(1796176800 * 1000).toISOString())
    expect(usage.windows[0].runsOut).toBe(100)
  })

  test("a grant spent to 0 is passed over: the next grant with credits left runs out first", () => {
    const usage = parseCampaignGrants({
      status: 1,
      total: { credit_total: "300", credit_used: "100", credit_residual: "200" },
      grants: [
        { credit_residual: "0", credit_used: "100", expire_at: "1796176800", usable_now: true },
        { credit_residual: "200", expire_at: "1797000000", usable_now: true },
      ],
    })
    expect(usage.windows[0].runsOutAt).toBe(new Date(1797000000 * 1000).toISOString())
    expect(usage.windows[0].runsOut).toBe(200)
  })

  test("every grant spent gives no runs-out time", () => {
    const usage = parseCampaignGrants({
      status: 1,
      total: { credit_total: "100", credit_used: "100", credit_residual: "0" },
      grants: [{ credit_residual: "0", credit_used: "100", expire_at: "1796176800", usable_now: true }],
    })
    expect(usage.windows[0].used).toBe(100)
    expect(usage.windows[0].runsOutAt).toBeUndefined()
    expect(usage.windows[0].runsOut).toBeUndefined()
  })

  test("a grant not usable now gives no runs-out time", () => {
    const usage = parseCampaignGrants({
      status: 1,
      total: { credit_total: "100", credit_used: "0", credit_residual: "100" },
      grants: [{ credit_residual: "100", expire_at: "1796176800", usable_now: false }],
    })
    expect(usage.windows[0].runsOutAt).toBeUndefined()
  })
})

describe("等待与取消", () => {
  test("expires_at in milliseconds is capped at fifteen minutes", async () => {
    let now = 1_800_000_000_000
    let polls = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      nowImpl: () => now,
      sleepImpl: async (ms) => {
        now += ms
      },
      fetchImpl: async (url) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-cap", poll_interval_sec: 60, expires_at: now + 86_400_000 })
        polls += 1
        // 没有上限时这里会一直问下去：让它尽早失败，而不是等到天亮。
        if (polls > 30) throw Object.assign(new Error("polled more than 30 times"), { httpStatus: 400 })
        return reply(200, { status: 0, state: "pending" })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    await expect(flow.callback()).rejects.toThrow("过期")
    expect(polls).toBe(15)
    expect(now).toBeLessThanOrEqual(1_800_000_000_000 + 15 * 60 * 1000)
  })

  test("an aborted signal ends the wait at once", async () => {
    let polls = 0
    const controller = new AbortController()
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: filesIn(new Map()),
      fetchImpl: async (url) => {
        if (url.endsWith("/init")) return reply(200, { status: 0, flow_id: "flow-abort", poll_interval_sec: 60, expires_at: Math.floor(Date.now() / 1000) + 600 })
        polls += 1
        // 第一次轮询之后取消：此时正卡在 60 秒的等待里。
        if (polls === 1) setTimeout(() => controller.abort(new Error("取消")), 10)
        return reply(200, { status: 0, state: "pending" })
      },
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, { signal: controller.signal })
    // 等待间隔是 60 秒：忽略 signal 的等待会在这里输给 2 秒的计时器。
    const tooSlow = new Promise((_, reject) => setTimeout(() => reject(new Error("waited out the interval")), 2000))
    await expect(Promise.race([flow.callback(undefined, { signal: controller.signal }), tooSlow])).rejects.toThrow("取消")
    expect(polls).toBeLessThanOrEqual(1)
  })

  test("the host's signal reaches the request", async () => {
    const controller = new AbortController()
    let seen
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url, init) => {
        seen = init.signal
        controller.abort(new Error("stop"))
        return reply(200, NO_PLAN_USAGE)
      },
    })
    await plugin.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "step_plan" } }), {}, { signal: controller.signal })
    expect(seen.aborted).toBe(true)
  })

  test("the host's signal reaches the model catalog request", async () => {
    const controller = new AbortController()
    let seen
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url, init) => {
        seen = init.signal
        controller.abort(new Error("stop"))
        return reply(200, { data: [] })
      },
    })
    await expect(plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk", metadata: { profile: "step_plan" } }, signal: controller.signal })).rejects.toThrow()
    expect(seen.aborted).toBe(true)
  })
})

describe("续期的保存与放弃", () => {
  test("a refreshed session is saved to the account", async () => {
    const saved = []
    const client = {
      auth: {
        async set({ path, body }) {
          saved.push({ id: path.id, body })
        },
      },
    }
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      client,
      fetchImpl: async (url, init) => {
        if (url.includes("PassportService/RefreshToken")) return reply(200, { accessToken: { raw: "new-access" }, refreshToken: { raw: "new-refresh" } })
        if (url.includes("ListMyCreditGrants")) {
          return (init.headers["Oasis-Token"] ?? "").startsWith("new-access") ? reply(200, GRANTS_BODY) : reply(401, { error: "expired" })
        }
        return reply(200, NO_PLAN_USAGE)
      },
    })
    await plugin.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: LOCAL_LOGIN } }), {}, {})
    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBe("stepcode")
    expect(saved[0].body.key).toBe("sk")
    expect(saved[0].body.metadata.login).toEqual({ accessToken: "new-access", refreshToken: "new-refresh", deviceId: "dev", appId: "10300" })
    expect(saved[0].body.metadata.profile).toBe("step_plan")
  })

  test("a restarted host starts from the saved session", async () => {
    const saved = []
    const client = { auth: { async set({ body }) { saved.push(body) } } }
    // StepFun 会轮换 refresh token：第一次换出新的之后，旧的那份再也换不动。
    let rotated = false
    const fetchImpl = async (url, init) => {
      if (url.includes("PassportService/RefreshToken")) {
        if (rotated) return reply(401, { error: "refresh token already used" })
        rotated = true
        return reply(200, { accessToken: { raw: "new-access" }, refreshToken: { raw: "new-refresh" } })
      }
      if (url.includes("ListMyCreditGrants")) {
        return (init.headers["Oasis-Token"] ?? "").startsWith("new-access") ? reply(200, GRANTS_BODY) : reply(401, { error: "expired" })
      }
      return reply(200, NO_PLAN_USAGE)
    }
    const first = await createPlugin({ homedir: "home", readFileImpl: localFiles({}), client, fetchImpl })
    await first.auth.usage(async () => ({ type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: LOCAL_LOGIN } }), {}, {})
    expect(saved).toHaveLength(1)
    const restarted = await createPlugin({ homedir: "home", readFileImpl: localFiles({}), client, fetchImpl })
    const usage = await restarted.auth.usage(async () => saved[0], {}, {})
    expect(saved[0].metadata.login.refreshToken).toBe("new-refresh")
    expect(usage.plan).toBe("StepCode 活动额度")
  })

  test("a session that cannot be refreshed is not asked again", async () => {
    let passport = 0
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({}),
      fetchImpl: async (url) => {
        if (url.includes("PassportService/RefreshToken")) {
          passport += 1
          return reply(401, { error: "expired" })
        }
        if (url.includes("ListMyCreditGrants")) return reply(401, { error: "expired" })
        return reply(200, NO_PLAN_USAGE)
      },
    })
    const auth = { type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: LOCAL_LOGIN } }
    await plugin.auth.usage(async () => auth, {}, {})
    await plugin.auth.usage(async () => auth, {}, {})
    expect(passport).toBe(1)
  })

  test("signing in again uses the new session, not the cached one", async () => {
    const saved = []
    const client = { auth: { async set({ body }) { saved.push(body) } } }
    let revoked = false
    // 第一次续期换出 a1/r1；收到 revoked 后 a1/r1 一律 401；fresh/freshr 一直可用。
    const fetchImpl = async (url, init) => {
      if (url.includes("PassportService/RefreshToken")) {
        return revoked ? reply(401, { error: "refresh token revoked" }) : reply(200, { accessToken: { raw: "a1" }, refreshToken: { raw: "r1" } })
      }
      if (url.includes("ListMyCreditGrants")) {
        const token = init.headers["Oasis-Token"] ?? ""
        if (token.startsWith("fresh")) return reply(200, GRANTS_BODY)
        if (token.startsWith("a1") && !revoked) return reply(200, GRANTS_BODY)
        return reply(401, { error: "expired" })
      }
      return reply(200, NO_PLAN_USAGE)
    }
    const plugin = await createPlugin({ homedir: "home", readFileImpl: localFiles({}), client, fetchImpl })
    const auth = { type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: LOCAL_LOGIN } }
    const first = await plugin.auth.usage(async () => auth, {}, {})
    expect(first.plan).toBe("StepCode 活动额度")

    revoked = true
    const afterRevoke = await plugin.auth.usage(async () => auth, {}, {})
    expect(afterRevoke.plan).toBe("Step Plan")

    // 宿主保存了一次新的登录：缓存里那份 a1/r1 不能再挡在它前面。
    const signedInAgain = { type: "api", key: "sk", metadata: { profile: "step_plan", method: "browser", login: { accessToken: "fresh", refreshToken: "freshr", deviceId: "dev", appId: "10300" } } }
    const again = await plugin.auth.usage(async () => signedInAgain, {}, {})
    expect(again.plan).toBe("StepCode 活动额度")
    expect(saved).toHaveLength(1)
  })
})

describe("本机登录的损坏会话", () => {
  test("a broken step-login.json still signs in locally", async () => {
    const plugin = await createPlugin({
      homedir: "home",
      readFileImpl: localFiles({ auth: { step: { access: "sk-local", profile: "step_plan", uid: "uid-1" } }, login: "{broken" }),
      fetchImpl: async () => reply(200, {}),
    })
    const flow = await plugin.auth.methods[0].authorize(undefined, {})
    expect(flow.url).toBe("")
    const result = await flow.callback()
    expect(result).toMatchObject({ type: "success", key: "sk-local", metadata: { method: "local" } })
    expect(result.metadata.login).toBeUndefined()
  })
})
