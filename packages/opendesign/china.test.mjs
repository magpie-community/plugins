import { test, expect, mock, afterEach } from "bun:test"
import { OpenDesignCNAuthPlugin, _internal as I } from "./china.mjs"
import { OpenDesignAuthPlugin } from "./index.mjs"
import { MODELS_CN } from "./models-cn.mjs"

// bun test runs every package's files in one process: restore the fetch a
// test stubbed, as index.test.mjs does.
const realFetch = globalThis.fetch
afterEach(() => {
  mock.restore()
  globalThis.fetch = realFetch
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const LINK = "https://api.opendesign.cn/v1"
const ID = "opendesign-cn"

async function configOf(fn = OpenDesignCNAuthPlugin) {
  const hooks = await fn({})
  const cfg = { provider: {} }
  await hooks.config(cfg)
  return { hooks, cfg }
}

test("config registers only opendesign-cn, with the China host and the 24 seeded text models", async () => {
  const { cfg } = await configOf()
  expect(Object.keys(cfg.provider)).toEqual([ID])
  const p = cfg.provider[ID]
  expect(p.name).toBe("Open Design 中国站")
  expect(p.api).toBe(LINK)
  expect(p.npm).toBe("@ai-sdk/openai-compatible")
  expect(Object.keys(p.models)).toEqual(Object.keys(MODELS_CN))
  expect(Object.keys(p.models)).toHaveLength(24)
  // the media models listed on the site are NOT chat models of this first cut
  expect(p.models["seedream-5.5"]).toBeUndefined()
  expect(p.models["magi-2"]).toBeUndefined()
})

test("both plugins share one package without changing the international provider", async () => {
  const intl = await OpenDesignAuthPlugin({})
  const cn = await OpenDesignCNAuthPlugin({})
  const cfg = { provider: {} }
  await intl.config(cfg)
  await cn.config(cfg)
  expect(Object.keys(cfg.provider).sort()).toEqual(["opendesign", "opendesign-cn"])
  expect(cfg.provider.opendesign.api).toBe("https://amr-link.open-design.ai/v1")
  expect(cfg.provider[ID].api).toBe(LINK)
  expect(Object.keys(cfg.provider.opendesign.models)).toHaveLength(29)
  expect(cfg.provider.opendesign.models["deepseek-v4.1-flash-1214"]).toBeDefined()
  expect(cfg.provider[ID].models["deepseek-v4.1-flash-1214"]).toBeUndefined()
})

test("seed rows carry the documented China limits, input kinds and reasoning levels", () => {
  const m = I.seed()["deepseek-v4.1-flash"]
  expect(m.name).toBe("DeepSeek V4.1 Flash 1214")
  expect(m.limit).toEqual({ context: 1048000, output: 393216 })
  expect(m.modalities).toEqual({ input: ["text", "image"], output: ["text"] })
  expect(m.reasoning).toBe(true)
  expect(m.attachment).toBe(true)
  expect(m.tool_call).toBe(true)
  expect(m.api).toEqual({ npm: "@ai-sdk/openai-compatible" })
  expect(m.provider).toEqual({ npm: "@ai-sdk/openai-compatible" })
  expect(Object.keys(m.variants)).toEqual(["low", "medium", "high", "max"])
  expect(m.variants.high).toEqual({ reasoningEffort: "high" })
  expect(m).not.toHaveProperty("rate")
  expect(m).not.toHaveProperty("also")

  const pro = I.seed()["deepseek-v4-pro"]
  expect(pro.attachment).toBe(false)
  expect(Object.keys(pro.variants)).toEqual(["low", "medium", "high", "max"])

  // MiniMax M4: data-reasoning=0 and no reasoning_effort levels on its page
  const m4 = I.seed()["minimax-m4"]
  expect(m4.reasoning).toBe(false)
  expect(m4).not.toHaveProperty("variants")
  expect(m4.limit).toEqual({ context: 1000000, output: 32000 })

  // Qwen's page lists none as an allowed level; the seed keeps it
  expect(Object.keys(I.seed()["qwen4-max"].variants)).toEqual(["none", "low", "medium", "high"])
})

test("the only sign-in method is a pasted China-site API key, with no usage or action hooks", async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  expect(hooks.auth.provider).toBe(ID)
  expect(hooks.auth.methods).toHaveLength(1)
  expect(hooks.auth.methods[0].type).toBe("api")
  expect(hooks.auth.methods[0].authorize).toBeUndefined()
  expect(hooks.auth.methods[0].label).toContain("中国站")
  expect(hooks.auth.methods[0].placeholder).not.toContain("sk-amr")
  expect(hooks.auth.usage).toBeUndefined()
  expect(hooks.action).toBeUndefined()
})

test("loader returns the China base URL and key and nothing without a sign-in", async () => {
  const hooks = await OpenDesignCNAuthPlugin({})
  expect(await hooks.auth.loader(async () => ({ type: "api", key: "  cn-key  " }))).toEqual({ baseURL: LINK, apiKey: "cn-key" })
  expect(await hooks.auth.loader(async () => ({ type: "oauth", access: "cn-access" }))).toEqual({ baseURL: LINK, apiKey: "cn-access" })
  expect(await hooks.auth.loader(async () => null)).toEqual({})
  expect(await hooks.auth.loader(async () => { throw new Error("none") })).toEqual({})
})

test("models reads the China catalog with the pasted key and returns only the known text models", async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", headers: new Headers(init?.headers) })
    return json({ data: [
      { id: "deepseek-v4.1-flash", metadata: { context_limit: 999, context_budget: 111 }, architecture: { input_modalities: ["text", "image", "video"] } },
      { id: "glm-5.4" },
      { id: "seedream-5.5" },
      { id: "brand-new-cn" },
      { object: "model" },
    ] })
  }
  const out = await hooks.provider.models(given, { auth: { type: "api", key: "cn-key" } })
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe("https://api.opendesign.cn/v1/models")
  expect(calls[0].method).toBe("GET")
  expect(calls[0].headers.get("authorization")).toBe("Bearer cn-key")
  expect(calls[0].headers.get("accept")).toBe("application/json")
  expect(Object.keys(out)).toEqual(["deepseek-v4.1-flash", "glm-5.4"])
  const ds = out["deepseek-v4.1-flash"]
  expect(ds.name).toBe("DeepSeek V4.1 Flash 1214")
  expect(ds.limit).toEqual({ context: 999, output: 111 })
  expect(ds.api).toEqual({ id: "deepseek-v4.1-flash", url: LINK, npm: "@ai-sdk/openai-compatible" })
  expect(ds.capabilities.reasoning).toBe(true)
  expect(ds.capabilities.input).toMatchObject({ text: true, image: true, video: true })
  expect(ds.capabilities.output).toMatchObject({ text: true, image: false })
  expect(Object.keys(ds.variants)).toEqual(["low", "medium", "high", "max"])
  expect(ds).not.toHaveProperty("rate")
  expect(ds).not.toHaveProperty("also")
  const gl = out["glm-5.4"]
  expect(gl.limit).toEqual({ context: 1048000, output: 943718 })
  expect(gl.capabilities.reasoning).toBe(true)
})

test("a 401 or 403 marks the sign-in expired and never returns the previous list", async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  for (const status of [401, 403]) {
    const key = "cn-secret-key"
    globalThis.fetch = async () => json({ error: { code: "invalid_api_key", message: "bad key " + key } }, status)
    let err
    try { await hooks.provider.models(given, { auth: { type: "api", key } }) } catch (e) { err = e }
    expect(err).toBeDefined()
    expect(err.signIn).toBe("expired")
    expect(err.message).toContain("bad key")
    expect(err.message).not.toContain(key)
  }
})

test("no key, a network error, a 500, a malformed or empty catalog all return the given list unchanged", async () => {
  const { hooks, cfg } = await configOf()
  const given = cfg.provider[ID]
  const previous = given.models
  let called = false
  globalThis.fetch = async () => { called = true; throw new Error("must not fetch without a key") }
  expect(await hooks.provider.models(given, {})).toBe(previous)
  expect(called).toBe(false)

  globalThis.fetch = async () => { throw new Error("network down") }
  expect(await hooks.provider.models(given, { auth: { type: "api", key: "cn-key" } })).toBe(previous)

  for (const make of [
    () => json({ error: { message: "boom" } }, 500),
    () => new Response("{not json", { status: 200 }),
    () => json({ data: [] }),
    () => json({ data: {} }),
    () => json({ data: [{ id: "seedream-5.5" }] }),
  ]) {
    globalThis.fetch = async () => make()
    expect(await hooks.provider.models(given, { auth: { type: "api", key: "cn-key" } })).toBe(previous)
  }
})

test("the OpenCode 1.x entry exports both plugin functions and nothing else", async () => {
  const mod = await import("./opencode.mjs")
  expect(Object.keys(mod).sort()).toEqual(["OpenDesignAuthPlugin", "OpenDesignCNAuthPlugin"])
  for (const value of Object.values(mod)) expect(typeof value).toBe("function")
})
