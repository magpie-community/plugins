import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { _internal, SubQPlugin } from "./index.mjs"

const { createPlugin, normalize, tagReasoning, tagAnswer, row, pretty, MODELS, SAVANT, CHAT, EFFORTS, VARIANTS, BASE, CONSOLE } = _internal

const auth = { type: "api", key: "sk-test" }
const json = (status, body, type = "application/json") =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": type } })

// The catalog captured from GET https://api.subq.ai/v1/models on 2026-12-03:
// both Savant ids and four Snap ones, which this provider leaves out.
const catalog = JSON.parse(readFileSync(new URL("./testdata/models.json", import.meta.url), "utf8"))

function fake(calls, handler) {
  calls.handler = handler
  return async (input, init) => {
    calls.push({ input: String(input), init })
    return calls.handler(calls.length - 1, input, init)
  }
}

describe("config", () => {
  test("declares the subq provider with the documented models", async () => {
    const plugin = await createPlugin()
    const cfg = {}
    await plugin.config(cfg)
    const p = cfg.provider.subq
    expect(p.name).toBe("SubQ")
    expect(p.npm).toBe("@ai-sdk/openai-compatible")
    expect(p.api).toBe(BASE)
    expect(Object.keys(p.models)).toEqual(["subq-savant-1.4", "subq-savant-latest"])
    const m = p.models["subq-savant-1.4"]
    expect(m.name).toBe("SubQ Savant 1.4")
    expect(m.limit).toEqual({ context: 4000000, output: 128000 })
    expect(m.cost).toEqual({ input: 0.1, output: 0.5, cache_read: 0.01 })
    expect(m.reasoning).toBe(true)
    expect(m.tool_call).toBe(true)
    expect(m.modalities).toEqual({ input: ["text", "image"], output: ["text"] })
    expect(m.variants).toEqual({ low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } })
  })

  test("keeps a provider the user configured", async () => {
    const plugin = await createPlugin()
    const cfg = { provider: { subq: { name: "Mine", api: "https://proxy/v1" } } }
    await plugin.config(cfg)
    expect(cfg.provider.subq).toEqual({ name: "Mine", api: "https://proxy/v1" })
  })
})

describe("auth", () => {
  test("offers an api key sign-in and maps it to the base URL", async () => {
    const plugin = await createPlugin()
    expect(plugin.auth.provider).toBe("subq")
    expect(plugin.auth.methods).toEqual([{ type: "api", label: "SubQ API key", placeholder: "console.subq.ai/api-keys" }])
    const loaded = await plugin.auth.loader(async () => auth)
    expect(loaded.baseURL).toBe(BASE)
    expect(loaded.apiKey).toBe("sk-test")
    expect(typeof loaded.fetch).toBe("function")
  })

  test("loads nothing without an API-key account", async () => {
    const plugin = await createPlugin()
    expect(await plugin.auth.loader(async () => undefined)).toEqual({})
    expect(await plugin.auth.loader(async () => ({ type: "oauth" }))).toEqual({})
    expect(await plugin.auth.loader(async () => ({ type: "api" }))).toEqual({})
  })
})

describe("normalize", () => {
  test("drops a temperature other than 1 and keeps 1", () => {
    expect(normalize({ model: "m", temperature: 0.2 }).temperature).toBeUndefined()
    expect(normalize({ model: "m", temperature: 0 }).temperature).toBeUndefined()
    expect(normalize({ model: "m", temperature: 1 }).temperature).toBe(1)
    expect("temperature" in normalize({ model: "m" })).toBe(false)
  })

  test("maps every reasoning level to one SubQ takes, never turning reasoning off", () => {
    expect(normalize({ reasoning_effort: "none" }).reasoning_effort).toBe("low")
    expect(normalize({ reasoning_effort: "minimal" }).reasoning_effort).toBe("low")
    expect(normalize({ reasoning_effort: "medium" }).reasoning_effort).toBe("high")
    expect(normalize({ reasoning_effort: "xhigh" }).reasoning_effort).toBe("max")
    expect(normalize({ reasoning_effort: "HIGH" }).reasoning_effort).toBe("high")
    expect("reasoning_effort" in normalize({ reasoning_effort: "banana" })).toBe(false)
  })

  test("reads a reasoning object, and refuses to switch reasoning off", () => {
    expect(normalize({ reasoning: { effort: "max" } }).reasoning_effort).toBe("max")
    expect(normalize({ reasoning: { enabled: false } }).reasoning_effort).toBe("low")
    expect(normalize({ reasoning: { effort: "none" } }).reasoning_effort).toBe("low")
    expect(normalize({ reasoning: { enabled: true } }).reasoning_effort).toBe("high")
    const out = normalize({ reasoning: { effort: "low" } })
    expect("reasoning" in out).toBe(false)
  })

  test("sends max_tokens rather than max_completion_tokens", () => {
    expect(normalize({ max_completion_tokens: 9000 }).max_tokens).toBe(9000)
    expect("max_completion_tokens" in normalize({ max_completion_tokens: 9000 })).toBe(false)
    // a max_tokens already set is the caller's cap
    expect(normalize({ max_tokens: 100, max_completion_tokens: 9000 }).max_tokens).toBe(100)
  })

  // SubQ accepts the empty forms and refuses a real value with a 400 naming the
  // field, so none of them is dropped: an answer served without what the caller
  // asked for, and nothing said about it, is worse than SubQ's own error.
  test("leaves the parameters SubQ doesn't serve exactly as sent", () => {
    const body = {
      logprobs: false,
      top_logprobs: 0,
      logit_bias: {},
      audio: null,
      web_search_options: null,
      functions: [],
      function_call: null,
      modalities: ["text"],
      metadata: { ticket: "T-1" },
    }
    expect(normalize({ ...body })).toEqual(body)
    expect(normalize({ logprobs: true }).logprobs).toBe(true)
    expect(normalize({ top_logprobs: 5 }).top_logprobs).toBe(5)
    expect(normalize({ logit_bias: { 50256: -100 } }).logit_bias).toEqual({ 50256: -100 })
    expect(normalize({ audio: { voice: "alloy" } }).audio).toEqual({ voice: "alloy" })
    expect(normalize({ web_search_options: { search_context_size: "low" } }).web_search_options).toEqual({ search_context_size: "low" })
    expect(normalize({ modalities: ["text", "audio"] }).modalities).toEqual(["text", "audio"])
  })

  // The one that matters most: a legacy chat client's tools must not vanish,
  // leaving the model to answer as if it had none.
  test("never loses a tool list, legacy or current", () => {
    const functions = [{ name: "f", description: "does f", parameters: { type: "object", properties: { a: { type: "string" } } } }]
    const body = normalize({ model: "subq-savant-1.4", functions, function_call: { name: "f" } })
    expect(body.functions).toEqual(functions)
    expect(body.function_call).toEqual({ name: "f" })
    const tools = [{ type: "function", function: { name: "f", parameters: { type: "object" } } }]
    expect(normalize({ tools, tool_choice: "auto" })).toEqual({ tools, tool_choice: "auto" })
  })

  test("never forces a tool call", () => {
    expect(normalize({ tool_choice: "auto" }).tool_choice).toBe("auto")
    expect(normalize({ tool_choice: "none" }).tool_choice).toBe("none")
    expect(normalize({ tool_choice: "required" }).tool_choice).toBe("auto")
    expect(normalize({ tool_choice: { type: "function", function: { name: "f" } } }).tool_choice).toBe("auto")
  })

  test("leaves response_format as sent", () => {
    const schema = { type: "json_schema", json_schema: { name: "x", schema: { type: "object" } } }
    expect(normalize({ response_format: schema }).response_format).toEqual(schema)
    expect(normalize({ response_format: { type: "json_object" } }).response_format).toEqual({ type: "json_object" })
    expect(normalize({ response_format: { type: "text" } }).response_format).toEqual({ type: "text" })
  })

  test("keeps four stop sequences of at most 256 characters, and drops the rest", () => {
    expect(normalize({ stop: "END" }).stop).toBe("END")
    expect(normalize({ stop: ["a", "b", "c", "d", "e"] }).stop).toEqual(["a", "b", "c", "d"])
    expect(normalize({ stop: ["keep", "x".repeat(300)] }).stop).toEqual(["keep"])
    // a prefix would stop generation somewhere the caller never asked for
    expect("stop" in normalize({ stop: ["x".repeat(300)] })).toBe(false)
    expect("stop" in normalize({ stop: "x".repeat(300) })).toBe(false)
    expect(normalize({ stop: "x".repeat(256) }).stop).toBe("x".repeat(256))
    expect("stop" in normalize({ stop: [] })).toBe(false)
    expect("stop" in normalize({ stop: [""] })).toBe(false)
  })

  test("drops the store flag, which is the Responses API's", () => {
    expect("store" in normalize({ store: false })).toBe(false)
  })
})

describe("tagged reasoning", () => {
  test("copies reasoning to reasoning_content on a message and on a delta", () => {
    expect(tagReasoning({ choices: [{ message: { role: "assistant", content: "42", reasoning: "six sevens" } }] })).toBe(true)
    const message = { choices: [{ message: { role: "assistant", content: "42", reasoning: "six sevens" } }] }
    tagReasoning(message)
    expect(message.choices[0].message.reasoning_content).toBe("six sevens")

    const delta = { choices: [{ index: 0, delta: { reasoning: "six " } }] }
    tagReasoning(delta)
    expect(delta.choices[0].delta).toEqual({ reasoning: "six ", reasoning_content: "six " })
  })

  test("leaves an event alone when there is nothing to add", () => {
    expect(tagReasoning({ choices: [{ delta: { content: "hi" } }] })).toBe(false)
    expect(tagReasoning({ choices: [{ delta: { reasoning: "" } }] })).toBe(false)
    expect(tagReasoning({ choices: [{ delta: { reasoning: "x", reasoning_content: "kept" } }] })).toBe(false)
    expect(tagReasoning({ choices: [] })).toBe(false)
    expect(tagReasoning({})).toBe(false)
  })

  test("rewrites a JSON answer", async () => {
    const res = json(200, {
      id: "chatcmpl-1",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "90 days", reasoning: "the notice period" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 110, completion_tokens: 253, total_tokens: 363, prompt_tokens_details: { cached_tokens: 0 } },
    })
    const out = await tagAnswer(res)
    expect(out.status).toBe(200)
    expect(out.headers.get("content-type")).toBe("application/json")
    const body = await out.json()
    expect(body.choices[0].message.reasoning_content).toBe("the notice period")
    expect(body.choices[0].message.content).toBe("90 days")
    expect(body.usage.completion_tokens).toBe(253)
  })

  test("rewrites a streamed delta split across chunks", async () => {
    const frames = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"reasoning":"six sevens "}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"forty two"}}]}\n\n',
      "data: [DONE]\n\n",
    ].join("")
    // cut every frame in half, so a delta arrives in two chunks
    const chunks = frames.split("").reduce((all, ch, i) => {
      if (i % 37 === 0) all.push("")
      all[all.length - 1] += ch
      return all
    }, [])
    const body = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c))
        controller.close()
      },
    })
    const res = new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "content-length": "999", "content-encoding": "gzip" } })
    const out = await tagAnswer(res)
    expect(out.headers.get("content-length")).toBeNull()
    expect(out.headers.get("content-encoding")).toBeNull()
    const text = await out.text()
    expect(text).toBe(
      [
        'data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}',
        "",
        'data: {"choices":[{"index":0,"delta":{"reasoning":"six sevens ","reasoning_content":"six sevens "}}]}',
        "",
        'data: {"choices":[{"index":0,"delta":{"content":"forty two"}}]}',
        "",
        "data: [DONE]",
        "",
        "",
      ].join("\n"),
    )
  })

  test("leaves an error, an unreadable JSON body and another content type alone", async () => {
    const refusal = json(400, { error: { message: "Model 'subq-snap-1.2' does not support completions requests.", code: "validation_error" } })
    const out = await tagAnswer(refusal)
    expect(out.status).toBe(400)
    expect(await out.json()).toEqual({ error: { message: "Model 'subq-snap-1.2' does not support completions requests.", code: "validation_error" } })

    const broken = new Response("{not json", { status: 200, headers: { "content-type": "application/json" } })
    expect(await (await tagAnswer(broken)).text()).toBe("{not json")

    const plain = new Response("ok", { status: 200, headers: { "content-type": "text/plain" } })
    expect(await (await tagAnswer(plain)).text()).toBe("ok")
  })
})

describe("the loader's fetch", () => {
  test("normalizes a chat completions body before it goes out", async () => {
    const calls = []
    const fetchImpl = fake(calls, async () => json(200, { choices: [{ index: 0, message: { role: "assistant", content: "hi" } }] }))
    const plugin = createPlugin({ fetchImpl })
    const loaded = await plugin.auth.loader(async () => auth)
    await loaded.fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-test" },
      body: JSON.stringify({ model: "subq-savant-1.4", messages: [{ role: "user", content: "hi" }], temperature: 0.3, reasoning_effort: "none", max_completion_tokens: 512, store: false }),
    })
    expect(calls.length).toBe(1)
    expect(calls[0].input).toBe(`${BASE}/chat/completions`)
    expect(JSON.parse(calls[0].init.body)).toEqual({
      model: "subq-savant-1.4",
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "low",
      max_tokens: 512,
    })
  })

  test("leaves another endpoint's request and body alone", async () => {
    const calls = []
    const fetchImpl = fake(calls, async () => json(200, { data: [] }))
    const plugin = createPlugin({ fetchImpl })
    const loaded = await plugin.auth.loader(async () => auth)
    const body = JSON.stringify({ temperature: 0.3, store: false })
    await loaded.fetch(`${BASE}/models`, { method: "GET" })
    await loaded.fetch(`${BASE}/responses`, { method: "POST", body })
    expect(calls[1].init.body).toBe(body)
    expect(calls[0].input).toBe(`${BASE}/models`)
  })

  test("passes a body it cannot read straight through", async () => {
    const calls = []
    const fetchImpl = fake(calls, async () => json(200, {}))
    const plugin = createPlugin({ fetchImpl })
    const loaded = await plugin.auth.loader(async () => auth)
    await loaded.fetch(`${BASE}/chat/completions`, { method: "POST", body: new Uint8Array([1, 2, 3]) })
    await loaded.fetch(`${BASE}/chat/completions`, { method: "POST", body: "not json" })
    expect(calls[0].init.body).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls[1].init.body).toBe("not json")
  })
})

describe("provider.models", () => {
  test("lists the Savant line of the live catalog and leaves Snap out", async () => {
    const calls = []
    const plugin = createPlugin({ fetchImpl: fake(calls, async () => json(200, catalog)) })
    const provider = { id: "subq", models: { bootstrap: {} } }
    const models = await plugin.provider.models(provider, { auth })
    expect(Object.keys(models)).toEqual(["subq-savant-1.4", "subq-savant-latest"])
    expect(models["subq-savant-1.4"].name).toBe("SubQ Savant 1.4")
    expect(models["subq-savant-latest"].limit).toEqual(SAVANT)
    expect(models["subq-savant-latest"].cost.input).toBe(0.1)
    expect(calls[0].init.headers.authorization).toBe("Bearer sk-test")
    expect(calls[0].init.redirect).toBe("error")
    // an alias reasons the same way its version does
    expect(models["subq-savant-latest"].variants).toEqual(VARIANTS)
  })

  test("keeps a version the docs don't list, with unknown limits and Savant's price", async () => {
    const plugin = createPlugin({
      fetchImpl: fake([], async () => json(200, { object: "list", data: [{ id: "subq-savant-1.5", name: "", object: "model" }] })),
    })
    const models = await plugin.provider.models({ id: "subq", models: {} }, { auth })
    expect(models["subq-savant-1.5"].name).toBe("SubQ Savant 1.5")
    expect(models["subq-savant-1.5"].limit).toEqual({ context: 0, output: 0 })
    // SubQ prices the family (subq.ai/pricing): jimlee0824v2 on X, 1.5's
    // calls had no cost
    expect(models["subq-savant-1.5"].cost).toEqual({ input: 0.1, output: 0.5, cache_read: 0.01 })
    expect(models["subq-savant-1.5"].reasoning).toBe(true)
  })

  test("keeps the previous list when the catalog can't be read", async () => {
    const previous = { kept: { id: "kept" } }
    for (const answer of [
      () => json(500, { error: { code: "internal" } }),
      () => json(503, { error: { code: "authorization_failed" } }),
      () => {
        throw new TypeError("network down")
      },
    ]) {
      const plugin = createPlugin({ fetchImpl: async () => answer() }) // eslint-disable-line no-await-in-loop
      expect(await plugin.provider.models({ id: "subq", models: previous }, { auth })).toBe(previous)
    }
  })

  test("refuses a 200 that isn't JSON", async () => {
    const plugin = createPlugin({ fetchImpl: async () => new Response("no", { status: 200, headers: { "content-type": "text/plain" } }) })
    await expect(plugin.provider.models({ id: "subq", models: {} }, { auth })).rejects.toThrow("SubQ sent no model list")
  })

  test("refuses a catalog that is not a model list", async () => {
    const plugin = createPlugin({ fetchImpl: async () => json(200, { object: "list", data: [{ object: "model" }] }) })
    await expect(plugin.provider.models({ id: "subq", models: {} }, { auth })).rejects.toThrow("SubQ sent no model list")
  })

  test("keeps the previous list without an account", async () => {
    const previous = { kept: { id: "kept" } }
    const plugin = createPlugin({ fetchImpl: async () => json(200, catalog) })
    expect(await plugin.provider.models({ id: "subq", models: previous }, {})).toBe(previous)
    expect(await plugin.provider.models({ id: "subq", models: previous })).toBe(previous)
  })
})

describe("auth.usage", () => {
  test("checks the key against the files list and reports no window", async () => {
    const calls = []
    const plugin = createPlugin({ fetchImpl: fake(calls, async () => json(200, { object: "list", data: [] })) })
    const usage = await plugin.auth.usage(async () => auth)
    expect(usage).toEqual({ plan: "Pay as you go", windows: [] })
    expect(calls[0].input).toBe(`${BASE}/files?limit=1`)
    expect(calls[0].init.headers.authorization).toBe("Bearer sk-test")
    // a redirect followed with the key on it is how the key leaks
    expect(calls[0].init.redirect).toBe("error")
  })

  test("names the console button only for a magpie that shows card actions", async () => {
    const fetchImpl = async () => json(200, { object: "list", data: [] })
    expect((await createPlugin({ fetchImpl }).auth.usage(async () => auth)).actions).toBeUndefined()
    expect((await createPlugin({ fetchImpl, magpie: {} }).auth.usage(async () => auth)).actions).toBeUndefined()
    const withActions = await createPlugin({ fetchImpl, magpie: { cardActions: true } }).auth.usage(async () => auth)
    expect(withActions.actions).toEqual([{ id: "balance", label: "Balance in the console" }])
    expect(withActions.plan).toBe("Pay as you go")
  })

  test("opens the console's billing page for the balance button", async () => {
    const plugin = createPlugin()
    expect(await plugin.auth.action(async () => auth, { id: "subq" }, { id: "balance" })).toEqual({ url: CONSOLE })
    expect(CONSOLE).toBe("https://console.subq.ai/billing")
    await expect(plugin.auth.action(async () => auth, { id: "subq" }, { id: "top-up" })).rejects.toThrow('SubQ has no "top-up" action')
  })

  test("marks the account when SubQ refuses the key", async () => {
    const plugin = createPlugin({ fetchImpl: async () => json(401, { error: { message: "Invalid API key.", code: "invalid_api_key" } }) })
    const usage = await plugin.auth.usage(async () => auth)
    expect(usage.signIn).toBe("expired")
    expect(usage.windows).toEqual([])
    expect(usage.error).toContain("401")
  })

  test("reports another failure without marking the account", async () => {
    const plugin = createPlugin({ fetchImpl: async () => json(503, { error: { code: "authorization_failed" } }) })
    const usage = await plugin.auth.usage(async () => auth)
    expect(usage).toEqual({ error: "SubQ answered HTTP 503", windows: [] })
  })

  test("reports an unreachable SubQ and loads nothing without an account", async () => {
    const plugin = createPlugin({
      fetchImpl: async () => {
        throw new TypeError("network down")
      },
    })
    expect((await plugin.auth.usage(async () => auth)).error).toContain("SubQ unreachable")
    expect(await plugin.auth.usage(async () => undefined)).toEqual({})
  })
})

describe("the package", () => {
  test("serves the plugin as its only export", async () => {
    const mod = await import("./opencode.mjs")
    expect(Object.keys(mod)).toEqual(["SubQPlugin"])
    const hooks = await mod.SubQPlugin({ client: {} })
    expect(hooks.auth.provider).toBe("subq")
    expect(hooks.provider.id).toBe("subq")
  })

  test("passes magpie's card-action support through to the usage card", async () => {
    const real = globalThis.fetch
    globalThis.fetch = async () => json(200, { object: "list", data: [] })
    try {
      const hooks = await SubQPlugin({ magpie: { cardActions: true } })
      const usage = await hooks.auth.usage(async () => auth)
      expect(usage.actions).toEqual([{ id: "balance", label: "Balance in the console" }])
      // OpenCode hands the plugin no magpie input at all
      const opencode = await SubQPlugin()
      expect((await opencode.auth.usage(async () => auth)).actions).toBeUndefined()
    } finally {
      globalThis.fetch = real
    }
  })

  test("the exported plugin builds the same provider the factory does", async () => {
    const hooks = await SubQPlugin()
    const cfg = {}
    await hooks.config(cfg)
    expect(Object.keys(cfg.provider.subq.models)).toEqual(Object.keys(MODELS))
  })

  test("names a model the docs don't list", () => {
    expect(pretty("subq-savant-1.5")).toBe("SubQ Savant 1.5")
    expect(pretty("subq-savant-latest")).toBe("SubQ Savant (latest)")
    expect(row("subq-savant-1.4").name).toBe("SubQ Savant 1.4")
  })

  test("matches the whole Savant line and nothing else", () => {
    for (const id of ["subq-savant-1.4", "subq-savant-latest", "subq-savant-2"]) expect(CHAT.test(id)).toBe(true)
    for (const id of ["subq-snap-1.2", "subq-snap-latest", "subq-savants", "subq-preview"]) expect(CHAT.test(id)).toBe(false)
  })

  test("keeps every effort it maps to one SubQ takes", () => {
    expect(new Set(Object.values(EFFORTS))).toEqual(new Set(["low", "high", "max"]))
  })
})
