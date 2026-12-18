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
  expect(method.prompts[0].message).toContain("zeusnorun.com")
  expect(method.prompts[0].message).toContain("请勿")
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    expect(url).toBe(base + "/models")
    expect(options.headers.authorization).toBe("Bearer fixture-alpha")
    expect(options.redirect).toBe("error")
    expect(options.credentials).toBe("omit")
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

test("only a Zeus key prompt remains, even with card actions available", async () => {
  reply({ remaining: 42 })
  const plugin = await ZeusAuthPlugin({ magpie: { cardActions: true } })
  expect(plugin.auth.action).toBeUndefined()
  expect(plugin.auth.methods).toHaveLength(1)
  expect(plugin.auth.methods[0].prompts).toHaveLength(1)
  const card = await plugin.auth.usage(getAuth)
  expect(card.actions).toBeUndefined()
  expect(card.balance).toBe("$42.00")
})

test("recognizable foreign credentials are rejected locally in every Zeus path", async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++ }
  for (const key of ["sk-proj-test", "sk-svcacct-test", "sk-ant-test", "xai-test", "AIzaTest",
    "github_pat_test", "gho_test", "Bearer ghp_test", "ya29.test", "eyJabc.test.test", "https://example.org/test"]) {
    const result = await method.authorize({ apiKey: key })
    expect(result.type).toBe("failed")
    expect(result.error).not.toContain(key)
    const foreign = { type: "api", key }
    await expect(hooks.auth.loader(async () => foreign)).rejects.toThrow("Zeus")
    await expect(hooks.provider.models(provider, { auth: foreign })).rejects.toThrow("Zeus")
    expect((await hooks.auth.usage(async () => foreign)).windows).toEqual([])
  }
  expect(calls).toBe(0)
})

test("cancelled login cannot start a request or save a late result", async () => {
  const controller = new AbortController()
  let calls = 0
  globalThis.fetch = async (_url, options) => {
    calls++
    controller.abort("private reason")
    expect(options.signal.aborted).toBe(true)
    return Response.json({ data: [{ id: "test-model" }] })
  }
  const login = () => method.authorize({ apiKey: auth.key }, { signal: controller.signal })
  expect(await login()).toEqual({ type: "failed", error: "已取消宙斯登录。" })
  expect(await login()).toEqual({ type: "failed", error: "已取消宙斯登录。" })
  expect(calls).toBe(1)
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
      expect(options.headers.get("anthropic-version")).toBe(claude ? "2023-06-01" : null)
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

test("relay transport rebuilds the URL, headers and options with the selected key only", async () => {
  const loader = await hooks.auth.loader(getAuth)
  const headers = {
    accept: "text/event-stream", "anthropic-version": "2023-06-01", "anthropic-beta": "tools-2024-04-04, prompt-caching-2024-07-31",
    Authorization: "foreign", Cookie: "foreign", "X-API-Key": "foreign", "X-App": "foreign", "User-Agent": "foreign",
    "OpenAI-Organization": "foreign", "ChatGPT-Account-ID": "foreign", "X-Custom-Token": "foreign", "X-Goog-API-Key": "foreign",
  }
  let sent
  globalThis.fetch = async (url, init) => { sent = { url, init } }
  let conversions = 0
  const input = { toString: () => ++conversions === 1 ? "https://ZEUSNORUN.COM:443/v1/messages?beta=true" : "https://example.org/" }
  await loader.fetch(input, { headers, body: "{}", signal: undefined, credentials: "include", redirect: "follow",
    referrer: "https://example.org/", proxy: "foreign", tls: { rejectUnauthorized: false }, verbose: true })
  expect(conversions).toBe(1)
  expect(sent.url).toBe(base + "/messages?beta=true")
  expect({ ...sent.init, headers: Object.fromEntries(sent.init.headers) }).toEqual({
    method: "POST", body: "{}", signal: undefined, redirect: "error", credentials: "omit",
    headers: { "content-type": "application/json", accept: "text/event-stream", "x-api-key": auth.key,
      "anthropic-version": "2023-06-01", "anthropic-beta": headers["anthropic-beta"] },
  })
  await loader.fetch(base + "/messages/count_tokens", { headers: { accept: "foreign", "anthropic-version": "foreign", "anthropic-beta": "foreign" } })
  expect(Object.fromEntries(sent.init.headers)).toEqual({ "x-api-key": auth.key, "content-type": "application/json", "anthropic-version": "2023-06-01" })
  const req = new Request(base + "/responses/compact", { method: "POST", headers, body: "{ }" })
  await loader.fetch(req)
  expect(sent.init.signal).toBe(req.signal)
  expect(await new Response(sent.init.body).text()).toBe("{ }")
  expect(Object.fromEntries(sent.init.headers)).toEqual({ "content-type": "application/json", accept: "text/event-stream", authorization: "Bearer fixture-alpha" })
})

test("no unexpected methods, query parameters, fragments or malformed URLs reach the network", async () => {
  const loader = await hooks.auth.loader(getAuth)
  let calls = 0
  globalThis.fetch = async () => { calls++ }
  for (const url of ["invalid private", base + "/messages?beta=true&key=private", base + "/messages?beta=private",
    base + "/responses?api_key=private", base + "/responses#private", base + "/chat/completions?beta=true"]) {
    await expect(loader.fetch(url)).rejects.toThrow("仅允许")
  }
  await expect(loader.fetch(base + "/messages", { method: "GET" })).rejects.toThrow("POST")
  expect(calls).toBe(0)
})

test("network failures and cancellations omit private error details", async () => {
  const loader = await hooks.auth.loader(getAuth)
  globalThis.fetch = async () => { throw Error("fixture-alpha private request body") }
  await expect(loader.fetch(base + "/responses")).rejects.toThrow(/^未能连接 Zeus，请检查网络后重试。$/)
  const signal = AbortSignal.abort("private cancellation reason")
  await expect(loader.fetch(base + "/responses", { signal })).rejects.toThrow(/^已取消 Zeus 请求。$/)
})

test("passes through upstream failures and headers so the gateway can handle retries", async () => {
  const loader = await hooks.auth.loader(getAuth)
  const upstream = new Response("busy", { status: 429, headers: { "retry-after": "6" } })
  globalThis.fetch = async () => upstream
  expect(await loader.fetch(new Request(base + "/responses", { method: "POST" }))).toBe(upstream)
})
