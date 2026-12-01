import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "./index.mjs"

test("config declares the model catalog itself (no preset key needed)", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  const p = config.provider["qwencloud-plus"]
  const models = p.models
  expect(Array.isArray(models)).toBe(false)
  expect(Object.keys(models).length).toBe(23) // 14 chat + 3 image + 4 video + 2 audio
  expect(models["qwen3.8-flash"].name).toBe("Qwen3.8-Flash")
  expect(models["qwen3.8-flash"].tool_call).toBe(true)
  expect(p.name).toBeTruthy()
})

test("config keeps the operator's delisted models and URL settings", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: { "qwencloud-plus": { chat: "https://x/v1", anthropic: "https://x/anthropic", delisted: ["glm-5.2"] } } }
  await plugin.config(config)
  const p = config.provider["qwencloud-plus"]
  expect(p.chat).toBe("https://x/v1")
  expect(p.anthropic).toBe("https://x/anthropic")
  expect(p.delisted).toEqual(["glm-5.2"])
  expect(p.models["glm-5.2"]).toBeUndefined()
})
test("config carries the parity fields of the preset provider", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  const p = config.provider["qwencloud-plus"]
  expect(p.icon).toBe("qwen-color")
  expect(p.chat).toContain("compatible-mode/v1")
  expect(p.anthropic).toContain("/apps/anthropic")
  expect(p.website).toContain("qwencloud.com")
  expect(p.keysUrl).toContain("analytics/token-plan")
  expect(p.billing).toBe("plan")
})

test("provider.models pulls new models from the vendor list", async () => {
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => ({ data: [{ id: "qwen3.8-flash" }, { id: "qwen5-ultra" }, { id: "qwen-image-4.0-pro" }, { id: "qwen-audio-3.1-tts" }] }),
  })
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, fetchImpl })
  const got = await plugin.provider.models({ models: { "qwen3.8-flash": { name: "Qwen3.8-Flash" } } }, { auth: { key: "sk-x" } })
  expect(got["qwen3.8-flash"].name).toBe("Qwen3.8-Flash")
  expect(got["qwen5-ultra"]).toBeTruthy()
  expect(got["qwen5-ultra"].name).toBe("qwen5-ultra")
  expect(got["qwen-image-4.0-pro"]).toBeUndefined()
  expect(got["qwen-audio-3.1-tts"]).toBeUndefined()
})

test("provider.models keeps the catalog when the vendor list fails", async () => {
  const fetchImpl = async () => { throw new Error("offline") }
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, fetchImpl })
  const base = { "qwen3.8-flash": { name: "Qwen3.8-Flash" } }
  const got = await plugin.provider.models({ models: base }, { auth: { key: "sk-x" } })
  expect(got).toEqual(base)
})

test("provider.models without a key returns what it has", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const base = { auto: { name: "Auto" } }
  expect(await plugin.provider.models({ models: base }, {})).toEqual(base)
})

test("the plugin names itself Qwen Token Plan Plus and carries an icon", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  expect(config.provider["qwencloud-plus"].name).toBe("Qwen Token Plan Plus")
  expect(plugin.auth.icon).toMatch(/^data:image\/svg\+xml/)
  expect(plugin.auth.icon.length).toBeLessThan(1 << 20)
})

test("the provider id is its own, not the built-in preset's", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  expect(plugin.auth.provider).toBe("qwencloud-plus")
  const config = { provider: {} }
  await plugin.config(config)
  expect(config.provider["qwencloud-plus"]).toBeTruthy()
})

test("config declares the API the provider speaks", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const config = { provider: {} }
  await plugin.config(config)
  expect(config.provider["qwencloud-plus"].npm).toBe("@ai-sdk/openai-compatible")
})
