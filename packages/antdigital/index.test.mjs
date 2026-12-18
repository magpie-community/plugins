import { describe, expect, test } from "bun:test"
import { AntDigitalPlugin, _internal } from "./index.mjs"
import * as opencode from "./opencode.mjs"

const { createPlugin, modelOf, baseOf, ID, BASE, PAGE_LIMIT } = _internal

function jsonRes(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

const auth = { type: "api", key: "ant-test-key" }

describe("config", () => {
  test("declares the default connection and keeps a configured provider", async () => {
    const plugin = await createPlugin()
    const configured = {
      provider: {
        other: { name: "Other" },
        [ID]: { name: "Mine", api: "https://proxy.example/v1" },
      },
    }
    await plugin.config(configured)

    expect(configured.provider[ID]).toEqual({
      name: "Mine",
      api: "https://proxy.example/v1",
      npm: "@ai-sdk/openai-compatible",
      website: "https://maas.antdigital.com/docs",
      models: {},
    })
    expect(configured.provider.other).toEqual({ name: "Other" })

    const fresh = {}
    await plugin.config(fresh)
    expect(fresh.provider[ID]).toEqual({
      name: "蚂蚁数字科技",
      npm: "@ai-sdk/openai-compatible",
      api: BASE,
      website: "https://maas.antdigital.com/docs",
      models: {},
    })
  })
})

describe("auth", () => {
  test("offers an API key sign-in", async () => {
    const plugin = await createPlugin()
    expect(plugin.auth.provider).toBe(ID)
    expect(plugin.auth.methods).toEqual([
      {
        type: "api",
        label: "Ant Digital MaaS API key",
        labels: { zh: "蚂蚁数字科技 API Key" },
        placeholder: "maas.antdigital.com/console/apiKey",
      },
    ])
  })

  test("loads the default endpoint and key, and honours a configured endpoint", async () => {
    const plugin = await createPlugin()
    expect(await plugin.auth.loader(async () => auth)).toEqual({ baseURL: BASE, apiKey: auth.key })
    expect(await plugin.auth.loader(async () => auth, { options: { baseURL: "https://proxy.example/v1/" } })).toEqual({
      baseURL: "https://proxy.example/v1",
      apiKey: auth.key,
    })
    expect(await plugin.auth.loader(async () => undefined)).toEqual({})
    expect(await plugin.auth.loader(async () => ({ type: "oauth" }))).toEqual({})
  })
})

describe("provider.models", () => {
  test("reads every page with limit=100 and after_id", async () => {
    const requests = []
    const fetchImpl = async (input, init) => {
      const url = new URL(String(input))
      requests.push({ url, init, headers: new Headers(init.headers) })
      const after = url.searchParams.get("after_id")
      const page = after ? 2 : 1
      const rows =
        page === 1
          ? Array.from({ length: PAGE_LIMIT }, (_, index) => ({
              id: `model-${index + 1}`,
              display_name: `Model ${index + 1}`,
              max_input_tokens: 100000 + index,
              max_tokens: 8000,
              created_at: "2026-12-15T03:47:13Z",
            }))
          : [
              {
                id: "model-101",
                display_name: "Model 101",
                max_input_tokens: 1000000,
                max_tokens: 384000,
                created_at: "2026-12-16T00:00:00Z",
              },
            ]
      return jsonRes(200, {
        data: rows,
        has_more: page === 1,
        last_id: page === 1 ? `model-${PAGE_LIMIT}` : "model-101",
      })
    }

    const plugin = createPlugin({ fetchImpl })
    const models = await plugin.provider.models({ models: {} }, { auth })

    expect(Object.keys(models)).toHaveLength(PAGE_LIMIT + 1)
    expect(requests).toHaveLength(2)
    expect(requests[0].url.origin + requests[0].url.pathname).toBe(`${BASE}/models`)
    expect(requests[0].url.searchParams.get("limit")).toBe("100")
    expect(requests[0].url.searchParams.get("after_id")).toBeNull()
    expect(requests[0].headers.get("authorization")).toBe(`Bearer ${auth.key}`)
    expect(requests[0].init.redirect).toBe("error")
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal)
    expect(requests[1].url.searchParams.get("limit")).toBe("100")
    expect(requests[1].url.searchParams.get("after_id")).toBe(`model-${PAGE_LIMIT}`)

    const last = models["model-101"]
    expect(last.id).toBe("model-101")
    expect(last.name).toBe("Model 101")
    expect(last.api).toEqual({ id: "model-101", url: BASE, npm: "@ai-sdk/openai-compatible" })
    expect(last.limit).toEqual({ context: 1000000, output: 384000 })
    expect(last.capabilities).toEqual({
      temperature: true,
      toolcall: true,
      input: { text: true },
      output: { text: true },
    })
    expect(last.release_date).toBe("2026-12-16")
  })

  test("uses a configured endpoint for both the request and its model rows", async () => {
    let requested = ""
    const plugin = createPlugin({
      fetchImpl: async (input) => {
        requested = String(input)
        return jsonRes(200, { data: [{ id: "m1" }], has_more: false })
      },
    })
    const models = await plugin.provider.models(
      { options: { baseURL: "https://proxy.example/v1/" }, models: {} },
      { auth },
    )
    expect(requested).toStartWith("https://proxy.example/v1/models?")
    expect(models.m1.api.url).toBe("https://proxy.example/v1")
  })

  test("returns the configured models without calling the API when no key is saved", async () => {
    let calls = 0
    const plugin = createPlugin({
      fetchImpl: async () => {
        calls++
        throw new Error("must not be called")
      },
    })
    const defaults = { "default-model": { id: "default-model", name: "Default" } }
    expect(await plugin.provider.models({ models: defaults }, {})).toBe(defaults)
    expect(calls).toBe(0)
  })

  test("marks a refused key as expired", async () => {
    const plugin = createPlugin({
      fetchImpl: async () => jsonRes(401, { error: { message: "Invalid API key" } }),
    })
    let error
    try {
      await plugin.provider.models({ models: {} }, { auth })
    } catch (caught) {
      error = caught
    }
    expect(error?.message).toBe("Ant Digital models: HTTP 401: Invalid API key")
    expect(error?.status).toBe(401)
    expect(error?.signIn).toBe("expired")
  })

  test("surfaces a JSON 400 pagination error", async () => {
    const plugin = createPlugin({
      fetchImpl: async () => jsonRes(400, { error: { message: "limit must be between 1 and 100" } }),
    })
    await expect(
      plugin.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("Ant Digital models: HTTP 400: limit must be between 1 and 100")
  })

  test("keeps a plain-text 400 reason", async () => {
    const plugin = createPlugin({
      fetchImpl: async () =>
        new Response("limit must be between 1 and 100", {
          status: 400,
          headers: { "content-type": "text/plain" },
        }),
    })
    await expect(
      plugin.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("Ant Digital models: HTTP 400: limit must be between 1 and 100")
  })

  test("rejects a paginated reply without a model list", async () => {
    const plugin = createPlugin({
      fetchImpl: async () => jsonRes(200, { has_more: false }),
    })
    await expect(
      plugin.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("Ant Digital models: the response has no model list")
  })

  test("rejects has_more when last_id is empty", async () => {
    const plugin = createPlugin({
      fetchImpl: async () => jsonRes(200, { data: [{ id: "m1" }], has_more: true }),
    })
    await expect(
      plugin.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("has_more is true but last_id is empty")
  })

  test("refuses a page that repeats or cycles a cursor", async () => {
    let page = 0
    const repeated = createPlugin({
      fetchImpl: async () => {
        page++
        return jsonRes(200, {
          data: [{ id: `m${page}` }],
          has_more: true,
          last_id: "m1",
        })
      },
    })
    await expect(
      repeated.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("pagination did not advance")

    const replies = [
      { data: [{ id: "a" }], has_more: true, last_id: "a" },
      { data: [{ id: "b" }], has_more: true, last_id: "b" },
      { data: [{ id: "c" }], has_more: true, last_id: "a" },
    ]
    let index = 0
    const cycle = createPlugin({ fetchImpl: async () => jsonRes(200, replies[index++]) })
    await expect(
      cycle.provider.models({ models: {} }, { auth }),
    ).rejects.toThrow("pagination did not advance")
  })
})

describe("helpers", () => {
  test("maps model metadata and ignores rows without an id", () => {
    expect(modelOf({ id: "", display_name: "Empty" })).toBeNull()
    const model = modelOf({
      id: "m1",
      name: "Fallback",
      max_input_tokens: "1000",
      max_tokens: -1,
      created_at: "2026-01-02T03:04:05Z",
    })
    expect(model.name).toBe("Fallback")
    expect(model.limit).toEqual({ context: 1000, output: 0 })
    expect(model.release_date).toBe("2026-01-02")
  })

  test("selects the same endpoint the loader uses", () => {
    expect(baseOf(undefined)).toBe(BASE)
    expect(baseOf({ api: "https://api.example/v1/" })).toBe("https://api.example/v1")
    expect(baseOf({ api: "https://api.example/v1", options: { baseURL: "https://option.example/v2/" } })).toBe(
      "https://option.example/v2",
    )
  })

  test("the OpenCode 1.x entry exports only the plugin function", async () => {
    expect(Object.keys(opencode)).toEqual(["AntDigitalPlugin"])
    expect(opencode.AntDigitalPlugin).toBe(AntDigitalPlugin)
    expect(typeof (await AntDigitalPlugin()).auth.loader).toBe("function")
  })
})
