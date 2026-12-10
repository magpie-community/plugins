import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { WorkRallyAuthPlugin as plugin, _internal } from "../opencode.mjs"
import { clearModelCache } from "../lib/models.mjs"
import { encodeAccount } from "../lib/cookies.mjs"

const ACCOUNT = encodeAccount({
  cookie: "zw.ticket=t; uin=o42",
  accountId: "me@example.com",
  ecell: "me@example.com",
  userId: "42",
  name: "Me",
})

const realFetch = globalThis.fetch
let calls

/** Answer every request with `handler(url, init)` and record it. */
function mockFetch(handler) {
  calls = []
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input)
    calls.push({ url, init })
    return handler(url, init)
  }
}

const signIn = (auth = { type: "api", key: ACCOUNT }) => async () => auth

function pluginInput() {
  return {
    client: { app: { log: () => {} } },
  }
}

beforeEach(() => clearModelCache())
afterEach(() => {
  globalThis.fetch = realFetch
})

describe("config hook", () => {
  test("declares the workrally provider without overwriting a user's config", async () => {
    const hooks = await plugin(pluginInput())
    const cfg = {}
    await hooks.config(cfg)
    expect(cfg.provider.workrally.npm).toBe("@ai-sdk/openai-compatible")
    expect(cfg.provider.workrally.api).toBe("https://workrally.qq.com/api/llmproxy")
    expect(Object.keys(cfg.provider.workrally.models).length).toBeGreaterThan(5)

    const mine = { provider: { workrally: { name: "Mine" } } }
    await hooks.config(mine)
    expect(mine.provider.workrally.name).toBe("Mine")
  })
})

describe("loader fetch", () => {
  test("sends the account cookie and the proxy bearer, not the agent's key", async () => {
    mockFetch(() => new Response('data: {"ok":true}\n\n', { headers: { "content-type": "text/event-stream" } }))
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer sk-agent", "content-type": "application/json" },
      body: JSON.stringify({ model: "glm-5.3-external", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    expect(res.headers.get("content-type")).toBe("text/event-stream")
    const { init } = calls[0]
    expect(init.headers.get("cookie")).toBe("zw.ticket=t; uin=o42")
    expect(init.headers.get("authorization")).toBe("Bearer rally-proxy")
    expect(init.headers.get("accept")).toBe("text/event-stream")
    const body = JSON.parse(init.body)
    expect(body.agent_id).toBe("workrally-desktop")
    expect(typeof body.session_id).toBe("string")
    expect(body.model).toBe("glm-5.3-external")
  })

  test("rejects paths the proxy does not serve", async () => {
    mockFetch(() => new Response("should not be called"))
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/embeddings", { method: "POST" })
    expect(res.status).toBe(404)
    expect(calls.length).toBe(0)
  })

  test("marks the account when WorkRally refuses the session", async () => {
    mockFetch(() => new Response('{"error":{"message":"login required"}}', { status: 401 }))
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "hy4", messages: [] }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  })

  test("leaves a model-only 401 alone except for 'kept'", async () => {
    mockFetch(() => new Response('{"error":{"code":"model_not_found"}}', { status: 401 }))
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "nope", messages: [] }),
    })
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  })

  test("passes rate limits through untouched", async () => {
    mockFetch(() => new Response("slow down", { status: 429 }))
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "hy4", messages: [] }),
    })
    expect(res.status).toBe(429)
    expect(res.headers.get("x-magpie-sign-in")).toBeNull()
    expect(await res.text()).toBe("slow down")
  })

  test("turns a transport failure into a retryable 502", async () => {
    mockFetch(() => {
      throw new TypeError("fetch failed: ECONNRESET")
    })
    const hooks = await plugin(pluginInput())
    const loaded = await hooks.auth.loader(signIn())
    const res = await loaded.fetch("https://workrally.qq.com/api/llmproxy/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "hy4", messages: [] }),
    })
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toContain("ECONNRESET")
  })

  test("returns nothing when no account is signed in", async () => {
    const hooks = await plugin(pluginInput())
    expect(await hooks.auth.loader(async () => undefined)).toEqual({})
  })
})

describe("provider.models", () => {
  test("maps the live catalogue", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify([{ id: "glm-5.3-external", displayName: "GLM-5.3", contextLength: 1000000, maxOutputTokens: 128000, supportsTools: true }]),
          { status: 200 },
        ),
    )
    const hooks = await plugin(pluginInput())
    const list = await hooks.provider.models({ models: {} }, { auth: { type: "api", key: ACCOUNT } })
    expect(Object.keys(list)).toEqual(["glm-5.3-external"])
    expect(list[Symbol.for("magpie.fellBack")]).toBeUndefined()
  })

  test("caches per account", async () => {
    mockFetch(() => new Response(JSON.stringify([{ id: "hy4" }]), { status: 200 }))
    const hooks = await plugin(pluginInput())
    await hooks.provider.models({ models: {} }, { auth: { type: "api", key: ACCOUNT } })
    await hooks.provider.models({ models: {} }, { auth: { type: "api", key: ACCOUNT } })
    expect(calls.length).toBe(1)
  })

  test("falls back with a reason when the catalogue cannot be read", async () => {
    mockFetch(() => new Response("nope", { status: 500 }))
    const hooks = await plugin(pluginInput())
    const list = await hooks.provider.models({ models: { a: { name: "A" } } }, { auth: { type: "api", key: ACCOUNT } })
    expect(list.a).toBeDefined()
    expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(list[Symbol.for("magpie.fellBackWhy")]).toContain("500")
  })

  test("falls back without a request when signed out", async () => {
    mockFetch(() => new Response("{}"))
    const hooks = await plugin(pluginInput())
    const list = await hooks.provider.models({ models: { a: { name: "A" } } }, { auth: undefined })
    expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
    expect(calls.length).toBe(0)
  })

  test("asks for a new sign-in when the session expired", async () => {
    mockFetch(() => new Response('{"error":"token expired"}', { status: 401 }))
    const hooks = await plugin(pluginInput())
    let error
    try {
      await hooks.provider.models({ models: {} }, { auth: { type: "api", key: ACCOUNT } })
    } catch (e) {
      error = e
    }
    expect(error?.signIn).toBe("expired")
  })
})

describe("auth.usage", () => {
  test("reports the account and the model count", async () => {
    mockFetch((url) =>
      url.includes("/zenstudio/api/user")
        ? new Response(JSON.stringify({ userInfo: { corp: { self: { id: 42, name: "Me" }, name: "Team" }, profile: { ecell: "me@example.com" } } }))
        : new Response(JSON.stringify([{ id: "hy4" }, { id: "glm-5.3-external" }])),
    )
    const hooks = await plugin(pluginInput())
    const usage = await hooks.auth.usage(signIn())
    expect(usage.plan).toBe("Team")
    expect(usage.user).toBe("me@example.com")
    expect(usage.windows[0].display).toBe("2 个可用")
    expect(usage.error).toBeUndefined()
  })

  test("marks the account when the session expired", async () => {
    mockFetch(() => new Response("{}", { status: 401 }))
    const hooks = await plugin(pluginInput())
    const usage = await hooks.auth.usage(signIn())
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("重新登录")
  })

  test("explains a signed-out provider", async () => {
    const hooks = await plugin(pluginInput())
    const usage = await hooks.auth.usage(async () => undefined)
    expect(usage.error).toContain("登录")
  })
})

describe("chat.headers", () => {
  test("passes the session id for this provider only", async () => {
    const hooks = await plugin(pluginInput())
    const out = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "workrally" }, sessionID: "s1" }, out)
    expect(out.headers["x-workrally-session"]).toBe("s1")

    const other = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "openai" }, sessionID: "s1" }, other)
    expect(other.headers).toEqual({})
  })
})

describe("module shape", () => {
  test("exports exactly one plugin function", async () => {
    const mod = await import("../opencode.mjs")
    // `default` is the OpenCode v1 form {id, server} wrapping the named export.
    const named = Object.entries(mod).filter(([k, v]) => k !== "default" && typeof v === "function")
    expect(named.map(([k]) => k)).toEqual(["WorkRallyAuthPlugin"])
    expect(mod.default.id).toBe("workrally")
    expect(mod.default.server).toBe(mod.WorkRallyAuthPlugin)
  })

  test("_internal exposes the provider id", () => {
    expect(_internal.PROVIDER_ID).toBe("workrally")
  })
})