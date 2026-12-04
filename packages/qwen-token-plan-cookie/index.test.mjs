import { describe, expect, test } from "bun:test"
import { QwenTokenPlanCookiePlugin, QwenTokenPlanAPIPlugin } from "./index.mjs"

const COOKIE = "sid=secret; login_ticket=ticket"
const NOW = 1_800_000_000_000

function envelope(data) {
  return {
    code: "200",
    data: {
      DataV2: {
        ret: ["SUCCESS::ok"],
        data: {
          success: true,
          code: "SUCCESS",
          data,
        },
      },
    },
  }
}

const usage = envelope({
  per1MonthPercentage: 0.971,
  per1MonthResetTime: 1_797_350_400_000,
  per1WeekPercentage: 0.25,
  per1WeekResetTime: 1_799_318_400_000,
  per5HourPercentage: 0,
  per5HourResetTime: 1_798_790_400_000,
})
const subscription = envelope({ specCode: "standard", status: "VALID", endTime: 1_792_022_400_000 })
const quota = envelope({ standard: { monthly: 80000, weekly: 12000, five_hour: 3000 } })

function json(body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  })
}

function fallbackBody(overrides = {}) {
  return {
    plan: "Standard",
    monthly_limit: 80000,
    used_credits: 77648.917008,
    remaining_credits: 2351.082992,
    remaining_percent: 2.93885374,
    reset_at: "2026-12-16T00:00:00+08:00",
    observed_at: new Date(NOW - 30 * 60_000).toISOString(),
    sync_status: "ok",
    stale: false,
    token_usage: {
      days: [{ date: new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }), total_tokens: 17_023_806 }],
    },
    ...overrides,
  }
}

const cookieAccount = (extra = {}) => ({
  type: "api",
  key: "cookie-slot",
  metadata: { cookie: COOKIE, ...extra },
})

function fakeQwen({ subscriptionBody = subscription, quotaBody = quota, seen = [] } = {}) {
  return async (input, init = {}) => {
    const url = new URL(String(input))
    seen.push({
      url: url.href,
      method: init.method,
      headers: init.headers,
      body: init.body instanceof URLSearchParams ? init.body : null,
      redirect: init.redirect,
    })
    if (url.hostname === "platform-home.qianwenai.com") {
      return json({ data: { secToken: "short-lived-token" } })
    }
    if (url.hostname !== "cs-data.qianwenai.com") throw new Error("unexpected host")
    const action = url.searchParams.get("api")?.split("/").at(-1)
    if (action === "usage") return json(usage)
    if (action === "subscription") return json(subscriptionBody)
    if (action === "quota-config") return json(quotaBody)
    return new Response("not found", { status: 404 })
  }
}

async function hooks(fetch = fakeQwen(), client = {}) {
  return QwenTokenPlanCookiePlugin(
    { client: { app: { log: async () => {} }, ...client } },
    { fetch, now: () => NOW },
  )
}

async function apiHooks(fetch = fakeQwen(), client = {}) {
  return QwenTokenPlanAPIPlugin({ client: { app: { log: async () => {} }, ...client } }, { fetch, now: () => NOW })
}

describe("Qwen Token Plan Cookie provider", () => {
  test("declares API-key models and a separate Cookie usage account without taking over qwen", async () => {
    const plugin = await hooks()
    const config = { provider: {} }
    await plugin.config(config)
    const provider = config.provider["qwen-token-plan-cookie"]
    expect(provider.name).toBe("Qwen Token Plan (Cookie)")
    expect(provider.npm).toBeUndefined()
    expect(provider.api).toBeUndefined()
    expect(provider.models).toEqual({})
    const mixed = { provider: { "qwen-token-plan-cookie": { name: "old", npm: "@ai-sdk/openai-compatible", api: "https://old.invalid", models: { old: {} } } } }
    await plugin.config(mixed)
    expect(mixed.provider["qwen-token-plan-cookie"]).toEqual({ name: "Qwen Token Plan (Cookie)", models: {} })
    expect(plugin.auth.provider).toBe("qwen-token-plan-cookie")
    expect(plugin.auth.single).toBe(false)
    expect(typeof plugin.auth.loader).toBe("function")
    expect(typeof plugin.auth.usage).toBe("function")
    expect(plugin.auth.methods).toHaveLength(1)
    expect(plugin.auth.methods[0].type).toBe("api")
    expect(plugin.auth.methods[0].prompts[0].type).toBe("password")
    expect(plugin.auth.methods[0].prompts[1].validate("")).toBeUndefined()
    const api = await apiHooks()
    const apiConfig = { provider: {} }
    await api.config(apiConfig)
    const models = apiConfig.provider["qwen-token-plan-api"].models
    expect(Object.keys(models).slice(0, 10)).toEqual([
      "qwen4-max", "qwen3.8-max", "deepseek-v4.1-flash-1017", "auto", "qwen3.8-flash",
      "qwen3.7-max", "qwen3.7-plus", "qwen3.6-flash", "deepseek-v4.1-flash", "deepseek-v4-pro",
    ])
    expect(apiConfig.provider["qwen-token-plan-api"].catalog).toBeUndefined()
    expect(models["qwen4-max-preview"]).toBeUndefined()
    expect(models["qwen4-max"].also).toEqual(["@ai-sdk/anthropic"])
    expect(models.auto.also).toBeUndefined()
    expect(Object.keys(models["qwen4-max"].variants)).toEqual(["none", "low", "high", "xhigh"])
    expect(Object.keys(models["qwen3.8-max"].variants)).toEqual(["low", "medium", "xhigh"])
    expect(models["qwen3.7-plus"].variants).toBeUndefined()
    expect(models["qwen3.7-plus"].limit).toEqual({ context: 1_000_000, output: 65536 })
    expect(Object.keys(models["deepseek-v4.1-flash-1017"].variants)).toEqual(["none", "low", "high", "max"])
    expect(models["qwen3.7-plus"].modalities.input).toContain("image")
    expect(models["qwen3.8-max"].limit.output).toBe(131072)
    expect(models["qwen3.8-max"].modalities.input).toContain("pdf")
  })

  test("validates the Cookie and returns real plan windows in Magpie's shape", async () => {
    const seen = []
    const plugin = await hooks(fakeQwen({ seen }))
    const result = await plugin.auth.methods[0].authorize({ cookie: ` Cookie: ${COOKIE} ` })
    expect(result.type).toBe("success")
    expect(result.accountId).toBe("千问 Token Plan · Standard")
    expect(result.metadata.cookie).toBe(COOKIE)
    expect(result.metadata.email).toBe("千问 Token Plan · Standard")
    expect(result.metadata.source).toBe("console-cookie")
    expect(result.key).not.toContain("sid=secret")

    const usage = await plugin.auth.usage(async () => ({
      type: "api",
      key: result.key,
      metadata: result.metadata,
    }))
    expect(usage.plan).toBe("Standard")
    expect(usage.error).toBeUndefined()
    expect(usage.signIn).toBe("renewed")
    expect(usage.windows).toHaveLength(3)

    const monthly = usage.windows.find((window) => window.name === "每月")
    expect(monthly.used).toBeCloseTo(97.1, 6)
    expect(monthly.resetsAt).toBe("2026-12-15T16:00:00.000Z")
    expect(monthly.display).toContain("80,000 Credits")
    expect(monthly.display).toContain("约剩")
    expect(monthly.amount).toBeUndefined()
    expect(monthly.limit).toBeUndefined()
    expect(usage.windows.find((window) => window.name === "每周").used).toBe(25)
    expect(usage.windows.find((window) => window.name === "5 小时").used).toBe(0)
    expect(usage.actions).toEqual([{ id: "open-console", label: "打开千问控制台" }])

    expect(seen).toHaveLength(4)
    expect(seen.every((request) => request.redirect === "error")).toBe(true)
    expect(seen.every((request) => request.headers.Cookie === COOKIE)).toBe(true)
    expect(seen.every((request) => ["platform-home.qianwenai.com", "cs-data.qianwenai.com"].includes(new URL(request.url).hostname))).toBe(true)
    const subscriptionRequest = seen.find((request) => request.url.includes("subscription"))
    expect(JSON.parse(subscriptionRequest.body.get("params")).Data.commodityCode)
      .toBe("sfm_tokenplansolo_public_cn")
  })

  test("rejects malformed Cookie headers before any request", async () => {
    let calls = 0
    const plugin = await hooks(async () => {
      calls++
      return json({})
    })
    const result = await plugin.auth.methods[0].authorize({ cookie: "a=1\r\nX-Evil: 1" })
    expect(result.type).toBe("failed")
    expect(result.error).toContain("单行可打印 ASCII")
    expect(calls).toBe(0)
  })

  test("turns a login page or 401 into a clear expired sign-in", async () => {
    const plugin = await hooks()
    const result = await plugin.auth.usage(async () => ({
      type: "api",
      key: "key",
      metadata: { source: "console-cookie" },
    }))
    expect(result.error).toBeDefined()

    const expired = await hooks(async () => new Response("login", { status: 401 }))
    const failed = await expired.auth.usage(async () => ({
      type: "api",
      key: "key",
      metadata: { source: "console-cookie", cookie: COOKIE },
    }))
    expect(failed.signIn).toBe("expired")
    expect(failed.error).toContain("Cookie 已失效")
  })

  test("keeps percentage windows when optional subscription or quota answers fail", async () => {
    const plugin = await hooks(fakeQwen({
      subscriptionBody: null,
      quotaBody: null,
    }))
    const result = await plugin.auth.methods[0].authorize({ cookie: COOKIE })
    expect(result.type).toBe("success")
    expect(result.accountId).toBe("千问 Token Plan · Token Plan")
    const usage = await plugin.auth.usage(async () => ({
      type: "api",
      key: result.key,
      metadata: result.metadata,
    }))
    expect(usage.plan).toBe("Token Plan")
    expect(usage.windows).toHaveLength(3)
    expect(usage.windows.every((window) => window.display === undefined)).toBe(true)
  })

  test("does not turn a missing or invalid ratio into zero", async () => {
    const invalidUsage = envelope({
      per1MonthPercentage: "not-a-number",
      per1MonthResetTime: 1_797_350_400_000,
    })
    const fetch = fakeQwen()
    const plugin = await hooks(async (input, init) => {
      const url = new URL(String(input))
      const action = url.searchParams.get("api")?.split("/").at(-1)
      if (action === "usage") return json(invalidUsage)
      return fetch(input, init)
    })
    const result = await plugin.auth.methods[0].authorize({ cookie: COOKIE })
    expect(result.type).toBe("failed")
    expect(result.error).toContain("无效的用量比例")
  })

  test("merges only validated Set-Cookie updates back into the saved auth", async () => {
    const seen = []
    const writes = []
    const fetch = fakeQwen({ seen })
    const plugin = await hooks(async (input, init) => {
      const response = await fetch(input, init)
      if (new URL(String(input)).hostname === "platform-home.qianwenai.com") {
        const headers = new Headers(response.headers)
        headers.set("set-cookie", "sid=rotated; Path=/; Domain=.qianwenai.com")
        return new Response(await response.text(), { status: 200, headers })
      }
      return response
    }, {
      auth: {
        set: async (value) => writes.push(value),
      },
    })
    const result = await plugin.auth.usage(async () => ({
      type: "api",
      key: "key",
      metadata: { source: "console-cookie", cookie: COOKIE },
    }))
    expect(result.error).toBeUndefined()
    expect(writes).toHaveLength(1)
    expect(writes[0].body.metadata.cookie).toContain("sid=rotated")
    expect(seen.at(-1).headers.Cookie).toContain("sid=rotated")
  })

  test("opens the official Token Plan console from the card action", async () => {
    const plugin = await hooks()
    const result = await plugin.auth.action(undefined, undefined, { id: "open-console" })
    expect(result.url).toBe("https://platform.qianwenai.com/home/analytics/token-plan/individual")
  })

  test("verifies an API Key before saving and never saves a refused or unverifiable one", async () => {
    const valid = await apiHooks(async () => json({ data: [{ id: "qwen4-max" }] }))
    const signed = await valid.auth.methods[0].authorize({ apiKey: "sk-sp-valid" })
    expect(signed.type).toBe("success")
    expect(signed.key).toBe("sk-sp-valid")
    expect(signed.metadata.cookie).toBeUndefined()

    const refused = await apiHooks(async () => new Response("no", { status: 401 }))
    const rejected = await refused.auth.methods[0].authorize({ apiKey: "sk-sp-invalid" })
    expect(rejected).toMatchObject({ type: "failed" })
    expect(rejected.error).not.toContain("sk-sp-invalid")

    const offline = await apiHooks(async () => { throw new Error("offline") })
    expect((await offline.auth.methods[0].authorize({ apiKey: "sk-sp-valid" })).error).toContain("未保存")
  })

  test("loads only the API-key account for inference and never a Cookie account", async () => {
    const cookiePlugin = await hooks()
    const plugin = await apiHooks()
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "sk-sp-test" }))
    expect(loaded.baseURL).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1")
    expect(loaded.apiKey).toBe("sk-sp-test")
    expect(await cookiePlugin.auth.loader(async () => cookieAccount())).toEqual({})
    expect(await plugin.auth.loader(async () => cookieAccount())).toEqual({})
  })

  test("maps only Magpie's official Messages URLs and preserves streams", async () => {
    const seen = []
    const fetch = async (input, init = {}) => {
      seen.push({ url: input instanceof Request ? input.url : String(input), redirect: init.redirect })
      expect(input.body).not.toBeNull()
      expect(init.signal).toBeDefined()
      return new Response('data: {"type":"message_start"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    const isolated = await QwenTokenPlanAPIPlugin({}, { fetch })
    const routed = await isolated.auth.loader(async () => ({ type: "api", key: "sk-sp-test" }))
    const controller = new AbortController()
    const stream = await routed.fetch("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/messages?beta=1", {
      method: "POST", body: '{"model":"qwen4-max"}', signal: controller.signal,
    })
    expect(await stream.text()).toContain("message_start")
    expect(seen[0]).toEqual({ url: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1/messages?beta=1", redirect: "error" })

    await routed.fetch("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/messages/count_tokens", { method: "POST", body: "{}", signal: controller.signal })
    expect(seen[1].url).toBe("https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1/messages/count_tokens")
    await routed.fetch("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions", { method: "POST", body: "{}", signal: controller.signal })
    expect(seen[2].url).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions")
  })

  test("fetches the key's live text model list without sharing the Cookie or querying media models", async () => {
    const seen = []
    const fetch = async (input, init = {}) => {
      seen.push({ url: String(input), headers: init.headers, redirect: init.redirect })
      return json({ data: [
        { id: "qwen4-max" }, { id: "qwen3.8-max" }, { id: "qwen3.7-plus" },
        { id: "deepseek-v4.1-flash-1017" }, { id: "wan3.0-video" }, { id: "qwen-audio-3.0-asr-flash" },
      ] })
    }
    const plugin = await apiHooks(fetch)
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-sp-live" } })
    expect(Object.keys(models)).toEqual(["qwen4-max", "qwen3.8-max", "deepseek-v4.1-flash-1017", "qwen3.7-plus"])
    expect(models["qwen4-max"].capabilities.input.image).toBe(true)
    expect(models["qwen4-max"].also).toEqual(["@ai-sdk/anthropic"])
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models")
    expect(seen[0].headers.Authorization).toBe("Bearer sk-sp-live")
    expect(seen[0].headers.Cookie).toBeUndefined()
    expect(seen[0].redirect).toBe("error")

    const card = await plugin.auth.usage(async () => ({ type: "api", key: "sk-sp-live" }))
    expect(card.plan).toBe("Token Plan · API Key")
    expect(card.windows[0].display).toBe("4 个文本模型")
    expect(card.windows[0].aside).toBe(true)
  })

  test("keeps the documented catalog on a list network error and expires a refused key", async () => {
    const previous = { models: { kept: { id: "kept" } } }
    const down = await apiHooks(async () => { throw new Error("offline") })
    expect(await down.provider.models(previous, { auth: { type: "api", key: "key" } })).toBe(previous.models)
    for (const status of [401, 403]) {
      const plugin = await apiHooks(async () => new Response("no", { status }))
      await expect(plugin.provider.models(previous, { auth: { type: "api", key: "key" } })).rejects.toMatchObject({ signIn: "expired" })
    }
    const malformed = await apiHooks(async () => json({ data: [{ id: 42 }] }))
    await expect(malformed.provider.models(previous, { auth: { type: "api", key: "key" } })).rejects.toThrow("有效的模型列表")
  })

  test("never calls the fallback while the primary Cookie read is healthy", async () => {
    let fallbackCalls = 0
    const official = fakeQwen()
    const plugin = await hooks(async (input, init) => {
      if (String(input).startsWith("https://status.jimmycloud.cc/")) {
        fallbackCalls++
        return json(fallbackBody())
      }
      return official(input, init)
    })
    const card = await plugin.auth.usage(async () => cookieAccount({ fallbackToken: "read-only-token" }))
    expect(card.error).toBeUndefined()
    expect(card.user).toBe("官网 Cookie")
    expect(card.windows).toHaveLength(3)
    expect(fallbackCalls).toBe(0)
  })

  test("does not save an unverifiable optional fallback on sign-in", async () => {
    const official = fakeQwen()
    const plugin = await hooks(async (input, init) => {
      if (String(input).startsWith("https://status.jimmycloud.cc/")) return new Response("unavailable", { status: 503 })
      return official(input, init)
    })
    const signed = await plugin.auth.methods[0].authorize({ cookie: COOKIE, fallbackToken: "read-only-token" })
    expect(signed.type).toBe("failed")
    expect(signed.error).toContain("503")
    expect(signed.error).not.toContain("read-only-token")
  })

  test("uses the read-only fallback only after Cookie failure, with Credits and today's Tokens kept distinct", async () => {
    const seen = []
    const plugin = await hooks(async (input, init = {}) => {
      seen.push({ url: String(input), headers: init.headers, redirect: init.redirect })
      if (String(input).startsWith("https://status.jimmycloud.cc/")) return json(fallbackBody())
      return new Response("expired", { status: 401 })
    })
    const card = await plugin.auth.usage(async () => cookieAccount({ fallbackToken: "read-only-token" }))
    expect(card.user).toBe("后备只读接口")
    expect(card.signIn).toBe("expired")
    expect(card.error).toContain("Cookie 已失效")
    expect(card.error).toContain("当前显示后备")
    expect(card.windows[0].name).toBe("每月")
    expect(card.windows[0].used).toBeCloseTo(97.06114626, 8)
    expect(card.windows[0].display).toContain("2,351 / 80,000 Credits")
    expect(card.windows[0].resetsAt).toBe("2026-12-15T16:00:00.000Z")
    expect(card.windows[1]).toEqual({ name: "今日 Tokens", display: "17,023,806 Tokens", aside: true })
    const backup = seen.find((request) => request.url.startsWith("https://status.jimmycloud.cc/"))
    expect(backup.headers.Authorization).toBe("Bearer read-only-token")
    expect(backup.headers.Cookie).toBeUndefined()
    expect(backup.redirect).toBe("error")
    expect(seen.filter((request) => !request.url.startsWith("https://status.jimmycloud.cc/")).every((request) => request.headers.Authorization === undefined)).toBe(true)
  })

  test("does not turn a refused, unavailable, stale or inconsistent fallback into fresh quota", async () => {
    const cases = [
      { answer: new Response("no", { status: 401 }), text: "后备只读令牌也被拒绝" },
      { answer: new Response("no", { status: 503 }), text: "HTTP 503" },
      { answer: json(fallbackBody({ stale: true })), text: "已过期或同步异常" },
      { answer: json(fallbackBody({ sync_status: "error" })), text: "已过期或同步异常" },
      { answer: json(fallbackBody({ remaining_percent: 99 })), text: "百分比与 Credits 不一致" },
      { answer: json(fallbackBody({ remaining_credits: 100000 })), text: "数值互相不一致" },
      { answer: json(fallbackBody({ observed_at: new Date(NOW - 36 * 60_000).toISOString() })), text: "不是近期观测值" },
      { answer: json(fallbackBody({ observed_at: new Date(NOW + 6 * 60_000).toISOString() })), text: "不是近期观测值" },
      { answer: json(fallbackBody({ token_usage: { days: [{ date: new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }), total_tokens: -1 }] } })), text: "今日 Tokens" },
    ]
    for (const item of cases) {
      const plugin = await hooks(async (input) => String(input).startsWith("https://status.jimmycloud.cc/") ? item.answer : new Response("no", { status: 401 }))
      const card = await plugin.auth.usage(async () => cookieAccount({ fallbackToken: "read-only-token" }))
      expect(card.error).toContain(item.text)
      expect(card.windows).toBeUndefined()
      expect(card.signIn).toBe("expired")
    }
  })

  test("verifies an optional fallback before saving and rotates the Cookie without dropping its token", async () => {
    let backupCalls = 0
    const official = fakeQwen()
    const writes = []
    const plugin = await hooks(async (input, init) => {
      if (String(input).startsWith("https://status.jimmycloud.cc/")) {
        backupCalls++
        return json(fallbackBody())
      }
      const response = await official(input, init)
      if (new URL(String(input)).hostname === "platform-home.qianwenai.com") {
        const headers = new Headers(response.headers)
        headers.set("set-cookie", "sid=rotated; Path=/; Domain=.qianwenai.com")
        return new Response(await response.text(), { status: 200, headers })
      }
      return response
    }, { auth: { set: async (value) => writes.push(value) } })
    const signed = await plugin.auth.methods[0].authorize({ cookie: COOKIE, fallbackToken: "read-only-token" })
    expect(signed.type).toBe("success")
    expect(signed.metadata.fallbackToken).toBe("read-only-token")
    expect(backupCalls).toBe(1)

    const usage = await plugin.auth.usage(async () => cookieAccount({ fallbackToken: "read-only-token" }))
    expect(usage.error).toBeUndefined()
    expect(writes).toHaveLength(1)
    expect(writes[0].body.metadata.fallbackToken).toBe("read-only-token")
    expect(writes[0].body.metadata.cookie).toContain("sid=rotated")
  })
})
