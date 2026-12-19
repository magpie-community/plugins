// agnes-cn, Agnes's China site with a pay-as-you-go API key (plugins#1858),
// and the international agnes provider as 0.1.2 served it.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as entry from "./opencode.mjs"
import { _internal } from "./index.mjs"

const { createPlugin, createChinaPlugin, CN, MODELS } = _internal
const key = "cn-test-key"
const apiAuth = async () => ({ type: "api", key })

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

// fakeFetch answers by URL and records every request.
function fakeFetch(routes) {
  const calls = []
  const fetchImpl = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes[url]
    if (route instanceof Error) throw route
    if (typeof route === "function") return route()
    if (route) return route
    return new Response("<html>not here</html>", { status: 404 })
  }
  return { calls, fetchImpl }
}

const SUB = "https://api.agnes-ai.cn/v1/dashboard/billing/subscription"
const USED = "https://api.agnes-ai.cn/v1/dashboard/billing/usage"

test("the package serves both sites, each under its own provider id", async () => {
  const ids = []
  for (const fn of Object.values(entry)) {
    const hooks = await fn()
    ids.push([hooks.auth.provider, hooks.provider.id])
  }
  expect(ids).toEqual([
    ["agnes-cn", "agnes-cn"],
    ["agnes", "agnes"],
  ])
})

describe("agnes-cn config", () => {
  test("declares the China API host with the same models and no USD prices", async () => {
    const cfg = {}
    await createChinaPlugin().config(cfg)
    const p = cfg.provider["agnes-cn"]
    expect(p.api).toBe("https://api.agnes-ai.cn/v1")
    expect(p.npm).toBe("@ai-sdk/openai-compatible")
    expect(p.name).toBe("Agnes 中国站")
    expect(Object.keys(p.models)).toEqual(Object.keys(MODELS))
    for (const row of Object.values(p.models)) expect(row.cost).toBeUndefined()
    expect(p.models["agnes-2.5-pro"].limit).toEqual({ context: 1048576, output: 65536 })
    expect(cfg.provider.agnes).toBeUndefined()
  })

  test("keeps what the user configured", async () => {
    const cfg = { provider: { "agnes-cn": { name: "Mine", models: { extra: { name: "X" } } } } }
    await createChinaPlugin().config(cfg)
    expect(cfg.provider["agnes-cn"].name).toBe("Mine")
    expect(cfg.provider["agnes-cn"].models.extra).toEqual({ name: "X" })
    expect(cfg.provider["agnes-cn"].models["agnes-3.0-flash"]).toBeDefined()
  })
})

describe("agnes-cn sign-in", () => {
  test("is a pasted API key, sent to api.agnes-ai.cn", async () => {
    const plugin = createChinaPlugin()
    expect(plugin.auth.methods.map((m) => m.type)).toEqual(["api"])
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
    expect(await plugin.auth.loader(apiAuth)).toEqual({
      baseURL: "https://api.agnes-ai.cn/v1",
      apiKey: key,
    })
    expect(await plugin.auth.loader(async () => ({ type: "api", key: `  ${key}\n` }))).toEqual({
      baseURL: CN.base,
      apiKey: key,
    })
    expect(await plugin.auth.loader(async () => undefined)).toEqual({})
  })
})

describe("agnes-cn host", () => {
  // apihub.agnes-ai.cn runs the international New API build, so a China key
  // is refused there; the China docs name api.agnes-ai.cn (plugins#1858).
  test("every request goes to api.agnes-ai.cn, never apihub", async () => {
    const { calls, fetchImpl } = fakeFetch({
      "https://api.agnes-ai.cn/v1/models": jsonRes(200, { data: [{ id: "agnes-3.0-flash" }] }),
    })
    const plugin = createChinaPlugin({ fetchImpl })
    const cfg = {}
    await plugin.config(cfg)
    const models = await plugin.provider.models({}, { auth: { type: "api", key } })
    await plugin.auth.usage(apiAuth)
    const loader = await plugin.auth.loader(apiAuth)
    const urls = [
      cfg.provider["agnes-cn"].api,
      loader.baseURL,
      ...Object.values(models).map((m) => m.api.url),
      ...calls.map((c) => c.url),
    ]
    expect(calls.length).toBe(3)
    for (const url of urls) expect(new URL(url).hostname).toBe("api.agnes-ai.cn")
  })
})

describe("agnes-cn with the console's sign-in token pasted as the key", () => {
  // localStorage.token from platform.agnes-ai.cn, what the international
  // provider's console-token prompt asks for: a JWT, not an API key
  const jwt =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjoxMjM0NSwiZXhwIjoxNzk5OTk5OTk5fQ.c2lnbmF0dXJlLXBhcnQ"
  const jwtAuth = async () => ({ type: "api", key: jwt })

  test("the sign-in field asks for the API 密钥 page's key, not localStorage.token", () => {
    const [method] = createChinaPlugin().auth.methods
    expect(method.placeholder).toContain("API 密钥")
    expect(method.placeholder).toContain("platform.agnes-ai.cn")
    expect(method.placeholder).toContain("not localStorage.token")
  })

  test("is sent nowhere, and the account says to paste an API key", async () => {
    const { calls, fetchImpl } = fakeFetch({})
    const plugin = createChinaPlugin({ fetchImpl })
    await expect(plugin.provider.models({}, { auth: { type: "api", key: jwt } })).rejects.toMatchObject({
      signIn: "expired",
      message: expect.stringContaining("not an API key"),
    })
    const usage = await plugin.auth.usage(jwtAuth)
    expect(usage).toMatchObject({ plan: "API key", windows: [], signIn: "expired" })
    expect(usage.error).toContain("API 密钥")
    expect(await plugin.auth.loader(jwtAuth)).toEqual({})
    expect(calls).toEqual([])
  })

  test("a real key with dots or the same start is still a key", async () => {
    const { calls, fetchImpl } = fakeFetch({
      "https://api.agnes-ai.cn/v1/models": jsonRes(200, { data: [{ id: "agnes-3.0-flash" }] }),
    })
    const plugin = createChinaPlugin({ fetchImpl })
    for (const k of ["sk-abc.def", "eyJnotajwt"]) {
      expect(await plugin.auth.loader(async () => ({ type: "api", key: k }))).toEqual({
        baseURL: CN.base,
        apiKey: k,
      })
    }
    await plugin.provider.models({}, { auth: { type: "api", key: "sk-abc.def" } })
    expect(calls.length).toBe(1)
  })
})

describe("agnes-cn models", () => {
  test("lists the key's live text models from the China host", async () => {
    const { calls, fetchImpl } = fakeFetch({
      "https://api.agnes-ai.cn/v1/models": jsonRes(200, {
        data: [{ id: "agnes-3.0-flash" }, { id: "agnes-cn-only" }, { id: "agnes-image-1" }],
      }),
    })
    const models = await createChinaPlugin({ fetchImpl }).provider.models(
      { models: {} },
      { auth: { type: "api", key } },
    )
    expect(calls.map((c) => c.url)).toEqual(["https://api.agnes-ai.cn/v1/models"])
    expect(calls[0].init.headers.authorization).toBe(`Bearer ${key}`)
    expect(Object.keys(models)).toEqual(["agnes-3.0-flash", "agnes-cn-only"])
    for (const row of Object.values(models)) {
      expect(row.providerID).toBe("agnes-cn")
      expect(row.api.url).toBe("https://api.agnes-ai.cn/v1")
      expect(row.cost).toBeUndefined()
    }
    expect(models["agnes-3.0-flash"].limit).toEqual({ context: 524288, output: 65536 })
  })

  test("a refused key is expired; a server error keeps the list it had", async () => {
    const refused = fakeFetch({ "https://api.agnes-ai.cn/v1/models": jsonRes(401, { error: {} }) })
    await expect(
      createChinaPlugin({ fetchImpl: refused.fetchImpl }).provider.models({}, { auth: { type: "api", key } }),
    ).rejects.toMatchObject({ signIn: "expired" })

    const down = fakeFetch({ "https://api.agnes-ai.cn/v1/models": jsonRes(502, {}) })
    const had = { models: { a: { name: "A" } } }
    expect(
      await createChinaPlugin({ fetchImpl: down.fetchImpl }).provider.models(had, {
        auth: { type: "api", key },
      }),
    ).toBe(had.models)
  })
})

describe("agnes-cn usage", () => {
  test("shows what is left on the key, read with the key from the China host only", async () => {
    const { calls, fetchImpl } = fakeFetch({
      [SUB]: jsonRes(200, { object: "billing_subscription", hard_limit_usd: 50, access_until: 0 }),
      [USED]: jsonRes(200, { object: "list", total_usage: 1234 }),
    })
    const usage = await createChinaPlugin({ fetchImpl }).auth.usage(apiAuth)
    expect(usage).toEqual({ plan: "API key", balance: "37.66", windows: [], signIn: "renewed" })
    expect(calls.map((c) => c.url).sort()).toEqual([USED, SUB].sort())
    for (const c of calls) expect(c.init.headers.authorization).toBe(`Bearer ${key}`)
  })

  test("an unlimited key shows no balance", async () => {
    const { fetchImpl } = fakeFetch({
      [SUB]: jsonRes(200, { hard_limit_usd: 100000000 }),
      [USED]: jsonRes(200, { total_usage: 0 }),
    })
    expect(await createChinaPlugin({ fetchImpl }).auth.usage(apiAuth)).toEqual({
      plan: "API key",
      windows: [],
      signIn: "renewed",
    })
  })

  const quiet = {
    "routes missing (404 page)": {},
    "only the total readable": { [SUB]: jsonRes(200, { hard_limit_usd: 10 }) },
    "refused key": { [SUB]: jsonRes(401, { error: {} }), [USED]: jsonRes(401, { error: {} }) },
    "not JSON": {
      [SUB]: new Response("<html>", { status: 200 }),
      [USED]: new Response("<html>", { status: 200 }),
    },
    "odd numbers": {
      [SUB]: jsonRes(200, { hard_limit_usd: "10" }),
      [USED]: jsonRes(200, { total_usage: -1 }),
    },
    "network down": { [SUB]: new Error("ECONNRESET"), [USED]: new Error("ECONNRESET") },
    "one route refused": { [SUB]: jsonRes(401, { error: {} }), [USED]: jsonRes(200, { total_usage: 0 }) },
  }
  // A read of both billing routes is the key requests send working now, so
  // it says "renewed" (the two tests above) and takes off a lapse magpie
  // marked before, as agy-cli (plugins#2309) and agy-tui (0.1.96) do; it
  // said "kept" whatever the routes did. Every case here is not a read, a
  // 401 above all, and still says "kept".
  for (const [name, routes] of Object.entries(quiet)) {
    test(`degrades quietly, with no error, when ${name}`, async () => {
      const { fetchImpl } = fakeFetch(routes)
      expect(await createChinaPlugin({ fetchImpl }).auth.usage(apiAuth)).toEqual({
        plan: "API key",
        windows: [],
        signIn: "kept",
      })
    })
  }

  // New API can answer a billing route 200 with an error body: that is not a
  // read of the key, so the sign-in says nothing new
  test("a 200 carrying an error is not a read: the sign-in stays kept", async () => {
    const { fetchImpl } = fakeFetch({
      [SUB]: jsonRes(200, { error: { message: "无效的令牌" }, hard_limit_usd: 10 }),
      [USED]: jsonRes(200, { total_usage: 0 }),
    })
    expect((await createChinaPlugin({ fetchImpl }).auth.usage(apiAuth)).signIn).toBe("kept")
  })

  test("signed out: no usage and no request", async () => {
    const { calls, fetchImpl } = fakeFetch({})
    expect(await createChinaPlugin({ fetchImpl }).auth.usage(async () => undefined)).toEqual({})
    expect(calls).toEqual([])
  })
})

describe("the international provider", () => {
  // testdata/international-0.1.2.json is what 0.1.2 (origin/main e5618ebb)
  // gave for the same calls, plus the browser-select prompt this branch adds
  // to the three browser methods. browserList keeps the options deterministic.
  test("config, sign-in methods, models, usage and loader are 0.1.2's plus the browser select", async () => {
    const want = JSON.parse(readFileSync(join(import.meta.dir, "testdata/international-0.1.2.json"), "utf8"))
    const plugin = createPlugin({
      fetchImpl: async () => jsonRes(200, { data: [{ id: "agnes-3.0-flash" }, { id: "agnes-new" }] }),
      browserList: () => ["/opt/chromium/chrome", "/opt/edge/msedge"],
    })
    const cfg = {}
    await plugin.config(cfg)
    const got = {
      cfg,
      methods: plugin.auth.methods.map(({ authorize, ...rest }) => rest),
      live: await plugin.provider.models({}, { auth: { type: "api", key: "k" } }),
      usage: await plugin.auth.usage(async () => ({ type: "api", key: "k" })),
      loader: await plugin.auth.loader(async () => ({ type: "api", key: "k" })),
    }
    expect(JSON.parse(JSON.stringify(got))).toEqual(want)
  })

  test("never reaches the China site", async () => {
    const { calls, fetchImpl } = fakeFetch({
      "https://apihub.agnes-ai.com/v1/models": jsonRes(200, { data: [{ id: "agnes-3.0-flash" }] }),
    })
    const plugin = createPlugin({ fetchImpl })
    await plugin.provider.models({}, { auth: { type: "api", key } })
    await plugin.auth.usage(async () => ({ type: "api", key, metadata: { consoleToken: "t", keyProfile: "plan" } }))
    expect(calls.length).toBeGreaterThan(1)
    for (const c of calls) expect(new URL(c.url).hostname.endsWith(".agnes-ai.com")).toBe(true)
  })
})
