import { describe, expect, test } from "bun:test"
import { MonkPlugin, _internal } from "./index.mjs"

const { createPlugin, configModels, modelOf, planText, agentTag, URLS, BASE, SITE, ID } = _internal

const auth = { type: "api", key: "monk-key" }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

// fakeFetch answers Monk's endpoints from local data and records each call:
// no test reaches the network.
function fakeFetch(calls, overrides = {}) {
  return async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, init, headers: new Headers(init.headers) })
    if (url === `${BASE}/me`) return overrides.me?.() ?? json(ME)
    if (url === `${BASE}/models`) return overrides.models?.() ?? json(CATALOG)
    if (overrides.other) return overrides.other(url, init)
    return json({ error: { message: `unexpected ${url}`, code: "invalid_request" } }, 404)
  }
}

// GET /v1/me, as Monk answers it for an expired subscription with no Pro
// wallet: still HTTP 200, so the card can say what expired.
const ME = {
  object: "monk.me",
  key: { tail: "2a00", kind: "subscription", active: false },
  plan: { status: "expired", expires_at: "2026-11-30T07:07:51.257Z", days_left: 0, renew_url: `${SITE}/me/#keys` },
  limits: {
    daily_cost_cny: { used: 0, limit: 300, resets_at: "2026-12-16T00:00:00.000Z" },
    requests_1h: { used: 6, limit: 480 },
    requests_6h: { used: 20, limit: 1600 },
    prompt_tokens_1h: { used: 1200, limit: 20000000 },
    prompt_tokens_today: { used: 3000, limit: 300000000, resets_at: "2026-12-16T00:00:00.000Z", over_routes_to: "monk-free" },
    concurrency: { limit: 4 },
    limited: null,
    cooldown_until: null,
  },
  budgets: { daily_cost_cny: null, agents: {} },
  agents: {},
  models: [{ id: "monk", status: "active" }],
  notices: [{ code: "plan_expired" }],
  docs: {},
}

const CATALOG = { object: "list", data: [{ id: "monk" }, { id: "monk-fast" }, { id: "monk-coding" }, { id: "monk-free" }] }

const plugin = (calls, overrides) => createPlugin({ fetchImpl: fakeFetch(calls, overrides) })
const withAuth = (p) => p.auth.loader(async () => auth)

describe("config", () => {
  test("declares the one provider, its OpenAI-compatible API and the combos", async () => {
    const cfg = {}
    await plugin([]).config(cfg)
    const p = cfg.provider[ID]
    expect(p.name).toBe("Monk")
    expect(p.npm).toBe("@ai-sdk/openai-compatible")
    expect(p.api).toBe(BASE)
    expect(Object.keys(p.models)).toEqual(["monk", "monk-fast", "monk-coding", "monk-free", "monk-opus", "monk-astra", "monk-neon"])
    for (const m of Object.values(p.models)) expect(m.modalities).toEqual({ input: ["text", "image"] })
  })

  test("marks the pay-as-you-go models and none of the bundles as Pro", () => {
    const models = configModels()
    for (const id of ["monk", "monk-fast", "monk-coding", "monk-free"]) expect(models[id].tag).toBeUndefined()
    for (const id of ["monk-opus", "monk-astra", "monk-neon"]) expect(models[id].tag).toBe("Pro")
  })

  test("leaves a provider the user configured alone", async () => {
    const mine = { name: "My Monk", npm: "@ai-sdk/openai", api: "https://proxy.example/v1", models: {} }
    const cfg = { provider: { [ID]: mine } }
    await plugin([]).config(cfg)
    expect(cfg.provider[ID]).toBe(mine)
  })
})

describe("loader", () => {
  test("points the SDK at Monk with the account's key", async () => {
    const loader = await withAuth(plugin([]))
    expect(loader.baseURL).toBe(BASE)
    expect(loader.apiKey).toBe("monk-key")
    expect(typeof loader.fetch).toBe("function")
  })

  test("carries magpie's caller as X-Monk-Agent and stamps the client", async () => {
    const calls = []
    const loader = await withAuth(plugin(calls))
    await loader.fetch(`${BASE}/chat/completions`, { method: "POST", headers: { "x-magpie-caller-agent": "pi" } })
    const sent = calls.at(-1).headers
    expect(sent.get("x-monk-agent")).toBe("pi")
    expect(sent.get("user-agent")).toBe("magpie-monk/0.1.0")
  })

  test("decodes a percent-encoded caller and replaces one Monk would refuse", async () => {
    const calls = []
    const loader = await withAuth(plugin(calls))
    await loader.fetch(`${BASE}/chat/completions`, { headers: { "x-magpie-caller-agent": "claude%2Fcode" } })
    expect(calls.at(-1).headers.get("x-monk-agent")).toBe("magpie")
    await loader.fetch(`${BASE}/chat/completions`, { headers: { "x-magpie-caller-agent": "claude-code_2.1" } })
    expect(calls.at(-1).headers.get("x-monk-agent")).toBe("claude-code_2.1")
  })

  test("says magpie when no caller is named", async () => {
    const calls = []
    const loader = await withAuth(plugin(calls))
    await loader.fetch(`${BASE}/chat/completions`)
    expect(calls.at(-1).headers.get("x-monk-agent")).toBe("magpie")
  })

  test("returns nothing to override before a key is stored", async () => {
    const p = plugin([])
    expect(await p.auth.loader(async () => undefined)).toEqual({})
  })
})

describe("usage", () => {
  test("reads the plan and the windows Monk counts", async () => {
    const usage = await plugin([]).auth.usage(async () => auth)
    expect(usage.plan).toBe("Subscription expired")
    expect(usage.until).toBe("2026-11-30T07:07:51.257Z")
    const by = Object.fromEntries(usage.windows.map((w) => [w.name, w]))
    expect(by["1 hour"].display).toBe("6 / 480 calls")
    expect(by["1 hour"].span).toBe(3600)
    expect(by["6 hours"].display).toBe("20 / 1,600 calls")
    expect(by["Today"].display).toBe("3K / 300M tokens")
    expect(by["Today"].unit).toBe("tokens")
    expect(by["Daily cost"].display).toBe("¥0.00 / ¥300.00")
    expect(by["Daily cost"].resetsAt).toBe("2026-12-16T00:00:00.000Z")
    expect(by["Monk Pro"]).toBeUndefined()
    expect(usage.error).toBeUndefined()
  })

  test("offers no buttons to a magpie that has no card actions", async () => {
    const usage = await plugin([]).auth.usage(async () => auth)
    expect(usage.actions).toBeUndefined()
  })

  test("offers renew, Pro and dashboard when it has them", async () => {
    const calls = []
    const p = createPlugin({ fetchImpl: fakeFetch(calls), magpie: { cardActions: true } })
    const usage = await p.auth.usage(async () => auth)
    expect(usage.actions.map((a) => a.id)).toEqual(["renew", "pro", "usage"])
    expect(usage.actions[0].labels.zh).toBe("续费")
  })

  test("shows the Pro wallet and today's spend when the key has one", async () => {
    const me = {
      ...ME,
      plan: { status: "active", expires_at: "2027-01-14T00:00:00.000Z", days_left: 30 },
      opus: { balance_cny: 12.5, daily_limit_cny: 20, today_cost_cny: 1.25 },
    }
    const usage = await plugin([], { me: () => json(me) }).auth.usage(async () => auth)
    expect(usage.plan).toBe("Subscription · 30 days left")
    const by = Object.fromEntries(usage.windows.map((w) => [w.name, w]))
    expect(by["Monk Pro"].balance).toBe(12.5)
    expect(by["Monk Pro"].balanceText).toBe("¥12.50")
    expect(by["Monk Pro · today"].display).toBe("¥1.25 / ¥20.00")
  })

  test("marks an expired key, so routing stops choosing it", async () => {
    const usage = await plugin([], { me: () => json({ error: { code: "invalid_api_key" } }, 401) }).auth.usage(async () => auth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("invalid or inactive")
  })

  test("says when Monk is holding the key back", async () => {
    const me = { ...ME, limits: { ...ME.limits, limited: { reason: "daily_quota_exceeded", until: "2026-12-16T00:00:00.000Z" } } }
    const usage = await plugin([], { me: () => json(me) }).auth.usage(async () => auth)
    expect(usage.error).toBe("daily_quota_exceeded")
  })

  test("reports a network failure as words, not a throw", async () => {
    const p = createPlugin({
      fetchImpl: async () => {
        throw new Error("getaddrinfo ENOTFOUND monk.party")
      },
    })
    const usage = await p.auth.usage(async () => auth)
    expect(usage.error).toContain("could not be reached")
  })

  test("sends nothing before a key is stored", async () => {
    const calls = []
    expect(await plugin(calls).auth.usage(async () => undefined)).toEqual({ windows: [] })
    expect(calls).toHaveLength(0)
  })
})

describe("actions", () => {
  test("opens the account's page for each button", async () => {
    const p = plugin([])
    expect(await p.auth.action(async () => auth, null, { id: "renew" })).toEqual({ url: `${SITE}/me/#keys` })
    expect(await p.auth.action(async () => auth, null, { id: "pro" })).toEqual({ url: `${SITE}/me/#pro` })
    expect(await p.auth.action(async () => auth, null, { id: "usage" })).toEqual({ url: `${SITE}/me/` })
    expect(URLS.usage).toBe(`${SITE}/me/`)
  })

  test("answers an unknown id with words", async () => {
    expect(await plugin([]).auth.action(async () => auth, null, { id: "nope" })).toEqual({ message: "Unknown action." })
  })
})

describe("the account's models", () => {
  test("keeps the declared list when Monk refuses the call", async () => {
    const declared = { monk: { id: "monk" } }
    const hooks = plugin([], { models: () => json({ error: { code: "invalid_api_key" } }, 401) })
    expect(await hooks.provider.models({ models: declared }, { auth })).toBe(declared)
  })

  test("keeps the declared list when the network fails", async () => {
    const declared = { monk: { id: "monk" } }
    const p = createPlugin({
      fetchImpl: async () => {
        throw new Error("offline")
      },
    })
    expect(await p.provider.models({ models: declared }, { auth })).toBe(declared)
  })

  test("offers the combos the key has and nothing it lacks", async () => {
    const out = await plugin([]).provider.models({ models: {} }, { auth })
    expect(Object.keys(out)).toEqual(["monk", "monk-fast", "monk-coding", "monk-free"])
  })

  test("keeps a model the plugin does not know about", async () => {
    const out = await plugin([], { models: () => json({ data: [{ id: "monk" }, { id: "monk-next" }] }) }).provider.models({ models: {} }, { auth })
    expect(Object.keys(out)).toEqual(["monk", "monk-next"])
    expect(out["monk-next"].limit.context).toBe(131072)
  })

  test("reads a window and a name Monk publishes for the model", async () => {
    const out = await plugin([], {
      models: () => json({ data: [{ id: "monk", display_name: "Monk", context_window: 65536, max_output_tokens: 8192 }] }),
    }).provider.models({ models: {} }, { auth })
    expect(out.monk.limit).toEqual({ context: 65536, output: 8192 })
  })

  test("returns OpenCode's Model shape, not config's", () => {
    const m = modelOf("monk-opus")
    expect(m.capabilities.input.image).toBe(true)
    expect(m.modalities).toBeUndefined()
    expect(m.tag).toBe("Pro")
  })
})

describe("helpers", () => {
  test("planText says what the plan is doing", () => {
    expect(planText(ME, null)).toBe("Subscription expired")
    expect(planText({ plan: { status: "active", days_left: 12 } }, null)).toBe("Subscription · 12 days left")
    expect(planText({ plan: {} }, 3)).toBe("Monk Pro")
    expect(planText({ plan: {} }, null)).toBe("")
  })

  test("agentTag keeps what Monk accepts and replaces the rest", () => {
    expect(agentTag("pi")).toBe("pi")
    expect(agentTag("a.b_c:d-e")).toBe("a.b_c:d-e")
    expect(agentTag("claude/code")).toBe("magpie")
    expect(agentTag("")).toBe("magpie")
    expect(agentTag(undefined)).toBe("magpie")
    // Monk takes at most 64 characters, so a longer name keeps its start
    expect(agentTag("x".repeat(200))).toBe("x".repeat(64))
  })

  test("the plugin is the only export OpenCode 1.x loads", async () => {
    const v1 = await import("./opencode.mjs")
    expect(Object.keys(v1)).toEqual(["MonkPlugin"])
    expect(typeof (await MonkPlugin({}))).toBe("object")
  })
})
