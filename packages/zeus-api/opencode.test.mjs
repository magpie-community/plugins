import { afterEach, expect, test } from "bun:test"
import { ZeusAuthPlugin } from "./opencode.mjs"
import adapter, { authOfValue, credentialOf, modelOf } from "./opencode2.mjs"

const original = globalThis.fetch
const base = "https://zeusnorun.com/v1"
const auth = { type: "api", key: "fixture-alpha" }
const getAuth = async () => auth
const provider = { models: {} }
const hooks = await ZeusAuthPlugin()
const method = hooks.auth.methods[0]
const discover = () => hooks.provider.models(provider, { auth })
const signIn = () => method.authorize({ apiKey: " Bearer fixture-alpha " })
const usage = () => hooks.auth.usage(getAuth)

function reply(data, status = 200) {
  globalThis.fetch = async () => Response.json(data, { status })
}

afterEach(() => { globalThis.fetch = original })

test("declares one dynamic provider without clobbering user settings", async () => {
  const config = {}
  await hooks.config(config)
  expect(config.provider["zeus-api"].api).toBe(base)
  expect(hooks.provider.id).toBe(hooks.auth.provider)
  expect(config.provider["zeus-api"].passthrough).toBe(true)
  config.provider["zeus-api"] = { name: "Personal" }
  await hooks.config(config)
  expect(config.provider["zeus-api"].name).toBe("Personal")
  expect(await hooks.provider.models(provider)).toEqual({})
  expect(await hooks.auth.loader(async () => null)).toEqual({})
  expect((await hooks.auth.usage(async () => null)).windows).toEqual([])
})

test("one masked prompt validates the key at Zeus before saving it", async () => {
  expect(method.prompts[0].type).toBe("password")
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    expect(url).toBe(base + "/models")
    expect(options.headers.authorization).toBe("Bearer fixture-alpha")
    expect(options.redirect).toBe("error")
    expect(options.signal).toBeInstanceOf(AbortSignal)
    return Response.json({ data: [{ id: "gpt-6-sol" }] })
  }
  for (const apiKey of [null, "  ", "abc\ndef", "bad value"]) {
    expect((await method.authorize({ apiKey })).type).toBe("failed")
  }
  expect(calls).toBe(0)
  const result = await signIn()
  expect(result).toEqual({ type: "success", key: auth.key })
  expect(calls).toBe(1)
  expect(authOfValue(credentialOf("v1-0", result))).toEqual(auth)
})

test("empty catalogs have no fallback models and cannot complete a first login", async () => {
  reply({ data: [] })
  expect((await signIn()).type).toBe("failed")
  expect(await discover()).toEqual({})
})

test("uses the listed model ID, routes by family, ignores non-chat models", async () => {
  reply({ data: [
    { id: "gpt-6-sol", display_name: "Sol" }, { id: "gpt-6-sol", display_name: "Sol" },
    { id: "claude-sonnet-4-6" }, { id: "deepseek-chat" }, { id: "openai/o3" },
    { id: "gpt-image-1" }, { id: "text-embedding-3-large" }, null, { id: "__proto__" },
  ] })
  const models = await discover()
  expect(Object.keys(models)).toEqual(["gpt-6-sol", "claude-sonnet-4-6", "deepseek-chat", "openai/o3"])
  expect(models["gpt-6-sol"].name).toBe("Sol")
  expect(models["gpt-6-sol"].api).toEqual({ id: "gpt-6-sol", npm: "@ai-sdk/openai", url: base })
  expect(models["claude-sonnet-4-6"].api.npm).toBe("@ai-sdk/anthropic")
  expect(models["deepseek-chat"].api.npm).toBe("@ai-sdk/openai-compatible")
  expect(models["openai/o3"].api.npm).toBe("@ai-sdk/openai")
  expect(adapter.setup).toBeFunction()
  const result = modelOf("zeus-api", { baseURL: base }, "gpt-6-sol", models["gpt-6-sol"])
  expect(result.modelID).toBe("gpt-6-sol")
  expect(result.capabilities.input).toContain("image")
})

test("each account gets its own models and retains user model settings", async () => {
  globalThis.fetch = async (_url, options) => Response.json({
    data: options.headers.authorization === "Bearer fixture-alpha" ? [{ id: "gpt-6-sol" }] : [{ id: "claude-fable-5" }],
  })
  const other = { ...auth, key: "fixture-beta" }
  const [first, second] = await Promise.all([
    hooks.provider.models({ models: { "gpt-6-sol": { name: "Work" } } }, { auth }),
    hooks.provider.models(provider, { auth: other }),
  ])
  expect(Object.keys(first)).toEqual(["gpt-6-sol"])
  expect(first["gpt-6-sol"].name).toBe("Work")
  expect(Object.keys(second)).toEqual(["claude-fable-5"])
})

for (const status of [401, 403, 429, 503]) {
  test("HTTP " + status + " has a safe error and only 401 expires the sign-in", async () => {
    reply({ message: "private fixture-alpha" }, status)
    const result = await signIn()
    expect(result.type).toBe("failed")
    expect(result.error).not.toContain("fixture-alpha")
    const card = await usage()
    expect(card.windows).toEqual([])
    expect(card.signIn).toBe(status === 401 ? "expired" : undefined)
    expect(card.error).not.toContain("fixture-alpha")
    await expect(discover()).rejects.toThrow(result.error)
  })
}

test("network failure and malformed JSON leave the last good catalog to Magpie", async () => {
  for (const mock of [
    async () => { throw new Error("fixture-alpha") },
    async () => new Response("not JSON"),
    async () => Response.json({ data: [{}] }),
    async () => Response.json({ data: null }),
  ]) {
    globalThis.fetch = mock
    await expect(discover()).rejects.toThrow()
    expect((await signIn()).error).not.toContain("fixture-alpha")
  }
})

test("the Zeus wallet uses remaining, keeps zero and displays actual daily cost separately", async () => {
  reply({ mode: "unrestricted", planName: "Basic", unit: "USD", remaining: "0", balance: 2,
    usage: { today: { requests: 3, cost: 5, actual_cost: 0.0123 } } })
  const card = await usage()
  expect(card.plan).toBe("Basic")
  expect(card.balance).toBe("$0.00")
  expect(card.windows[0].balance).toBe(0)
  expect(card.windows[1]).toEqual({ name: "今日", display: "3 次请求 · $0.0123", aside: true })
})

test("missing, zero and invalid usage are distinct", async () => {
  reply({ remaining: null, balance: "3.20" })
  expect((await usage()).balance).toBe("$3.20")
  reply({ remaining: "", balance: false })
  expect((await usage()).windows).toEqual([])
  reply({ isValid: false, remaining: 3 })
  expect((await usage()).signIn).toBe("expired")
  reply({ usage: { today: { requests: 0 } } })
  const card = await usage()
  expect(card.balance).toBeUndefined()
  expect(card.windows[0].display).toBe("0 次请求")
})

for (const path of ["/responses", "/chat/completions", "/messages?beta=true"]) {
  test("streams " + path + " unchanged with only the selected key and forwards cancellation", async () => {
    const loader = await hooks.auth.loader(getAuth)
    const controller = new AbortController()
    const body = new TextEncoder().encode('{"stream":true}')
    const upstream = new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } })
    globalThis.fetch = async (url, options) => {
      expect(url).toBe(base + path)
      expect(options.body).toBe(body)
      expect(options.signal).toBe(controller.signal)
      expect(options.redirect).toBe("error")
      const claude = path.startsWith("/messages")
      expect(options.headers.get("authorization")).toBe(claude ? null : "Bearer fixture-alpha")
      expect(options.headers.get("x-api-key")).toBe(claude ? auth.key : null)
      expect(options.headers.has("cookie")).toBe(false)
      expect(options.headers.get("anthropic-version")).toBe("2023-06-01")
      return upstream
    }
    const result = await loader.fetch(base + path, { method: "POST", body, signal: controller.signal,
      headers: { authorization: "foreign", "x-api-key": "foreign", cookie: "private", "anthropic-version": "2023-06-01" } })
    expect(result).toBe(upstream)
    expect(result.bodyUsed).toBe(false)
  })
}

test("keeps credentials on the fixed origin and approved model paths", async () => {
  const loader = await hooks.auth.loader(getAuth)
  let count = 0
  globalThis.fetch = async () => { count++ }
  for (const url of ["https://example.org/v1/messages", "http://zeusnorun.com/v1/messages", base + "/other", "https://user@zeusnorun.com/v1/responses"]) {
    await expect(loader.fetch(url)).rejects.toThrow()
  }
  expect(count).toBe(0)
})

test("passes through upstream failures and headers so the gateway can handle retries", async () => {
  const loader = await hooks.auth.loader(getAuth)
  const upstream = new Response("busy", { status: 429, headers: { "retry-after": "6" } })
  globalThis.fetch = async () => upstream
  expect(await loader.fetch(new Request(base + "/responses", { method: "POST" }))).toBe(upstream)
})
