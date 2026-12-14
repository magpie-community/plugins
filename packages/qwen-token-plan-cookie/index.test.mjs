import { describe, expect, test } from "bun:test"
import { QwenTokenPlanCookiePlugin } from "./index.mjs"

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

const cookieAccount = (extra = {}, withCookie = true) => ({
  type: "api",
  key: "cookie-slot",
  metadata: { source: "console-cookie", ...(withCookie ? { cookie: COOKIE } : {}), ...extra },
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

describe("Qwen Token Plan Cookie provider", () => {
  test("declares two sign-in methods on one neutral provider without taking over qwen", async () => {
    const plugin = await hooks()
    const config = { provider: {} }
    await plugin.config(config)
    const provider = config.provider["qwen-token-plan-cookie"]
    expect(provider.name).toBe("Qwen Token Plan (Cookie)")
    expect(provider.npm).toBe("@ai-sdk/openai-compatible")
    expect(provider.api).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1")
    const mixed = { provider: { "qwen-token-plan-cookie": { name: "old", npm: "@ai-sdk/openai-compatible", api: "https://old.invalid", models: { old: {} } } } }
    await plugin.config(mixed)
    expect(mixed.provider["qwen-token-plan-cookie"].name).toBe("Qwen Token Plan (Cookie)")
    expect(plugin.auth.provider).toBe("qwen-token-plan-cookie")
    expect(plugin.auth.single).toBe(false)
    expect(typeof plugin.auth.loader).toBe("function")
    expect(typeof plugin.auth.usage).toBe("function")
    expect(plugin.auth.methods).toHaveLength(2)
    expect(plugin.auth.methods[0].type).toBe("api")
    expect(plugin.auth.methods[0].label).toBe("Token Plan API Key")
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
    expect(plugin.auth.methods[1].type).toBe("api")
    expect(plugin.auth.methods[1].prompts[0].type).toBe("password")
    expect(plugin.auth.methods[1].prompts).toHaveLength(1)
    expect(plugin.auth.methods[1].prompts[0].key).toBe("cookie")
    const models = provider.models
    expect(Object.keys(models)).toEqual([
      "auto", "qwen4-max", "qwen4-max-preview", "qwen3.8-max", "qwen3.8-flash",
      "qwen3.7-max", "qwen3.7-plus", "qwen3.6-flash", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017",
      "deepseek-v4-pro", "deepseek-v4-pro-0813", "deepseek-v4-flash-0731", "glm-5.4", "glm-5.3", "glm-5.2",
    ])
    expect(models["qwen4-max"].also).toEqual(["@ai-sdk/anthropic"])
    expect(models.auto.also).toEqual(["@ai-sdk/anthropic"])
    expect(Object.keys(models["qwen4-max"].variants)).toEqual(["none", "low", "high", "xhigh"])
    expect(Object.keys(models["qwen3.8-max"].variants)).toEqual(["low", "medium", "xhigh"])
    expect(models["qwen3.7-plus"].variants).toBeUndefined()
    expect(models["qwen3.7-plus"].limit).toEqual({ context: 1_000_000, output: 65536 })
    expect(Object.keys(models["deepseek-v4.1-flash-1017"].variants)).toEqual(["none", "low", "high", "max"])
    expect(models["qwen3.7-plus"].modalities.input).toContain("image")
    expect(models["qwen3.8-max"].limit.output).toBe(131072)
    expect(models["qwen3.8-max"].modalities.input).toContain("pdf")
  })

  test("lets Magpie own its native API-key credential and validates it through models", async () => {
    const seen = []
    const plugin = await hooks(async (input, init) => {
      seen.push({ url: String(input), headers: init.headers })
      return json({ data: [{ id: "qwen4-max" }] })
    })
    expect(plugin.auth.methods[0].authorize).toBeUndefined()
    const models = await plugin.provider.models({}, { auth: { type: "api", key: "sk-sp-native" } })
    expect(Object.keys(models)).toEqual(["qwen4-max"])
    expect(seen[0].headers.Authorization).toBe("Bearer sk-sp-native")
  })

  test("validates the Cookie and returns real plan windows in Magpie's shape", async () => {
    const seen = []
    const plugin = await hooks(fakeQwen({ seen }))
    const result = await plugin.auth.methods[1].authorize({ cookie: ` Cookie: ${COOKIE} ` })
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
    const result = await plugin.auth.methods[1].authorize({ cookie: "a=1\r\nX-Evil: 1" })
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
    for (const body of ["<html><title>Sign in</title></html>", ""]) {
      const login = await hooks(async () => new Response(body, { status: 200 }))
      const result = await login.auth.usage(async () => ({
        type: "api", key: "key", metadata: { source: "console-cookie", cookie: COOKIE },
      }))
      expect(result.signIn).toBe("expired")
      expect(result.error).toContain("Cookie 已失效")
    }
  })

  test("keeps percentage windows when optional subscription or quota answers fail", async () => {
    const plugin = await hooks(fakeQwen({
      subscriptionBody: null,
      quotaBody: null,
    }))
    const result = await plugin.auth.methods[1].authorize({ cookie: COOKIE })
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

  test("skips a null ratio window while keeping the valid monthly reading", async () => {
    const partialUsage = envelope({
      per1MonthPercentage: 0.25,
      per1MonthResetTime: 1_797_350_400_000,
      per1WeekPercentage: null,
      per1WeekResetTime: 1_799_318_400_000,
      per5HourPercentage: null,
    })
    const fetch = fakeQwen()
    const plugin = await hooks(async (input, init) => {
      const url = new URL(String(input))
      const action = url.searchParams.get("api")?.split("/").at(-1)
      if (action === "usage") return json(partialUsage)
      return fetch(input, init)
    })
    const result = await plugin.auth.methods[1].authorize({ cookie: COOKIE })
    expect(result.type).toBe("success")
    const usage = await plugin.auth.usage(async () => ({
      type: "api", key: result.key, metadata: result.metadata,
    }))
    expect(usage.windows).toHaveLength(1)
    expect(usage.windows[0].name).toBe("每月")
    expect(usage.windows[0].used).toBe(25)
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
    const result = await plugin.auth.methods[1].authorize({ cookie: COOKIE })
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

  test("never merges a Set-Cookie whose Domain belongs to another site", async () => {
    const writes = []
    const official = fakeQwen()
    const plugin = await hooks(async (input, init) => {
      const response = await official(input, init)
      if (new URL(String(input)).hostname === "platform-home.qianwenai.com") {
        const headers = new Headers(response.headers)
        headers.set("set-cookie", "sid=attacker-controlled; Path=/; Domain=example.com")
        return new Response(await response.text(), { status: 200, headers })
      }
      return response
    }, { auth: { set: async (value) => writes.push(value) } })
    const result = await plugin.auth.usage(async () => ({
      type: "api", key: "key", metadata: { source: "console-cookie", cookie: COOKIE },
    }))
    expect(result.error).toBeUndefined()
    expect(writes).toHaveLength(0)
  })

  test("opens the official Token Plan console from the card action", async () => {
    const plugin = await hooks()
    const result = await plugin.auth.action(undefined, undefined, { id: "open-console" })
    expect(result.url).toBe("https://platform.qianwenai.com/home/analytics/token-plan/individual")
  })

  test("marks a refused API key expired and reports an unavailable catalog without fake models", async () => {
    const refused = await hooks(async () => new Response("no", { status: 401 }))
    const rejected = refused.auth.usage(async () => ({ type: "api", key: "sk-sp-invalid" }))
    await expect(rejected).resolves.toMatchObject({ signIn: "expired" })
    const offline = await hooks(async () => { throw new Error("offline") })
    const result = await offline.auth.usage(async () => ({ type: "api", key: "sk-sp-valid" }))
    expect(result.error).toContain("暂时不可用")
    expect(result.windows).toEqual([])
  })

  test("loads only the API-key account for inference and never a Cookie account", async () => {
    const plugin = await hooks()
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "sk-sp-test" }))
    expect(loaded.baseURL).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1")
    expect(loaded.apiKey).toBe("sk-sp-test")
    await expect(plugin.auth.loader(async () => cookieAccount())).rejects.toThrow("仅供只读额度查询")
  })

  test("maps only Magpie's official Messages URLs and preserves streams", async () => {
    const seen = []
    const fetch = async (input, init = {}) => {
      seen.push({ url: input instanceof Request ? input.url : String(input), redirect: init.redirect })
      expect(input.body).not.toBeNull()
      expect(init.signal).toBeDefined()
      return new Response('data: {"type":"message_start"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    const isolated = await QwenTokenPlanCookiePlugin({}, { fetch })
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
    for (const url of ["https://example.com/v1/chat/completions", "http://token-plan.maas.qianwenaiapi.com/v1/chat/completions"]) {
      await expect(routed.fetch(url, { method: "POST", headers: { Authorization: "Bearer synthetic", "x-api-key": "synthetic" }, body: "{}" })).rejects.toThrow("仅允许发送到官方 API")
    }
    expect(seen).toHaveLength(3)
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
    const plugin = await hooks(fetch)
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-sp-live" } })
    expect(Object.keys(models)).toEqual(["qwen4-max", "qwen3.8-max", "qwen3.7-plus", "deepseek-v4.1-flash-1017"])
    expect(models["qwen4-max"].capabilities.input.image).toBe(true)
    expect(models["qwen4-max"].also).toEqual(["@ai-sdk/anthropic"])
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models")
    expect(seen[0].headers.Authorization).toBe("Bearer sk-sp-live")
    expect(seen[0].headers.Cookie).toBeUndefined()
    expect(seen[0].redirect).toBe("error")

    const card = await plugin.auth.usage(async () => ({ type: "api", key: "sk-sp-live" }))
    expect(card.plan).toBe("Token Plan · API Key")
    expect(card.windows).toEqual([])
    expect(seen).toHaveLength(2)
  })

  test("offers GLM-5.4 and a chat model the catalog doesn't know yet, never a media model (#2085)", async () => {
    const plugin = await hooks(async () => json({ data: [
      { id: "glm-5.5" }, { id: "glm-5.4" }, { id: "qwen4-max" }, { id: "kimi-k2.6" },
      { id: "qwen-image-2.0" }, { id: "wan2.7-image-pro" }, { id: "happyhorse-1.1-t2v" },
      { id: "qwen-audio-3.0-tts-plus" }, { id: "qwen3.9-omni-realtime" }, { id: "qwen4-vl" }, { id: "text-embedding-v5" },
    ] }))
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "sk-sp-live" } })
    expect(Object.keys(models)).toEqual(["qwen4-max", "glm-5.4", "glm-5.5", "kimi-k2.6"])
    expect(models["glm-5.4"].name).toBe("GLM-5.4")
    expect(models["glm-5.4"].limit).toEqual({ context: 1048576, output: 131072 })
    expect(models["glm-5.4"].capabilities.input.image).toBe(true)
    expect(Object.keys(models["glm-5.4"].variants)).toEqual(["low", "high", "max"])
    // a model only /models names is offered as plain text until the catalog knows it
    expect(models["glm-5.5"].name).toBe("glm-5.5")
    expect(models["glm-5.5"].capabilities.input.image).toBe(false)
    expect(models["glm-5.5"].attachment).toBe(false)
    expect(models["glm-5.5"].variants).toBeUndefined()
    expect(models["glm-5.5"].api.url).toBe("https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1")
  })

  test("keeps the documented catalog on a list network error and expires a refused key", async () => {
    const previous = { models: { kept: { id: "kept" } } }
    const down = await hooks(async () => { throw new Error("offline") })
    expect(await down.provider.models(previous, { auth: { type: "api", key: "key" } })).toBe(previous.models)
    for (const status of [401, 403]) {
      const plugin = await hooks(async () => new Response("no", { status }))
      await expect(plugin.provider.models(previous, { auth: { type: "api", key: "key" } })).rejects.toMatchObject({ signIn: "expired" })
    }
    const malformed = await hooks(async () => json({ data: [{ id: 42 }] }))
    await expect(malformed.provider.models(previous, { auth: { type: "api", key: "key" } })).rejects.toThrow("有效的模型列表")
  })

  test("Cookie accounts return no models, whichever sign-in comes first", async () => {
    for (const order of ["cookie-first", "key-first"]) {
      const seen = []
      const plugin = await hooks(async (input, init = {}) => {
        seen.push({ url: String(input), headers: init.headers })
        return json({ data: [{ id: "qwen4-max" }, { id: "qwen3.8-max" }] })
      })
      const cookie = cookieAccount()
      const key = { type: "api", key: "sk-sp-live", metadata: { source: "token-plan-api-key" } }
      const accounts = order === "cookie-first" ? [cookie, key] : [key, cookie]
      const lists = []
      for (const account of accounts) {
        lists.push(await plugin.provider.models({ models: {} }, { auth: account }))
      }
      expect(lists[order === "cookie-first" ? 0 : 1]).toEqual({})
      expect(Object.keys(lists[order === "cookie-first" ? 1 : 0])).toEqual(["qwen4-max", "qwen3.8-max"])
      expect(seen).toHaveLength(1)
      expect(seen[0].headers.Cookie).toBeUndefined()
      expect(seen[0].headers.Authorization).toBe("Bearer sk-sp-live")
    }
  })

  test("a Cookie account supplies no models even when account routing is misconfigured", async () => {
    const seen = []
    const catalog = { models: { "qwen4-max": { id: "qwen4-max" } } }
    const plugin = await hooks(async (input) => {
      seen.push(String(input))
      return json({ data: [{ id: "qwen4-max" }] })
    })
    expect(await plugin.provider.models(catalog, { auth: cookieAccount() })).toEqual({})
    expect(seen).toEqual([])

    const full = await plugin.provider.models({ models: {} }, {
      auth: { type: "api", key: "sk-sp-live" },
    })
    expect(Object.keys(full)).toEqual(["qwen4-max"])
    expect(seen).toEqual(["https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models"])

    const cookieOnly = cookieAccount({}, false)
    expect(cookieOnly.metadata.cookie).toBeUndefined()
    expect(cookieOnly.metadata.source).toBe("console-cookie")
    expect(await plugin.provider.models(catalog, { auth: cookieOnly })).toEqual({})
    expect(seen).toHaveLength(1)

    const cookieDenied = await hooks(async () => new Response("no", { status: 401 }))
    await expect(cookieDenied.provider.models(catalog, { auth: cookieAccount() })).resolves.toEqual({})
  })
})
