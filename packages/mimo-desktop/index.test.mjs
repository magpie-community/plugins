import { test, expect } from "bun:test"
import { MimoDesktopPlugin } from "./index.mjs"

const input = { client: { app: { log: async () => {} } }, directory: "." }

test("config registers the domestic MiMo provider and its free models", async () => {
  const hooks = await MimoDesktopPlugin(input)
  const config = { provider: {} }
  await hooks.config(config)
  const provider = config.provider["mimo-desktop"]
  expect(provider.name).toBe("MiMo Desktop")
  expect(provider.npm).toBe("@ai-sdk/openai-compatible")
  expect(provider.api).toBe("https://mimo-server-cn.xiaomimimo.com/api/route")
  expect(Object.keys(provider.models).sort()).toEqual([
    "mimo-flash",
    "mimo-pro",
    "mimo-v2.6-flash",
    "mimo-v2.6-pro",
    "mimo-v2.6-pro-ultraspeed",
    "mimo-x-flash-preview",
    "mimo-x-pro-preview",
  ])
  expect(provider.models["mimo-x-pro-preview"]).toEqual({
    name: "MiMo X Pro",
    attachment: true,
    tool_call: true,
    reasoning: true,
    limit: { context: 1_000_000, output: 128_000 },
    modalities: { input: ["text", "image"], output: ["text"] },
  })
})
test("auth offers one Xiaomi account sign-in and the hooks Magpie uses", async () => {
  const hooks = await MimoDesktopPlugin(input)
  const auth = hooks.auth
  expect(auth.provider).toBe("mimo-desktop")
  expect(auth.methods).toHaveLength(1)
  const method = auth.methods[0]
  expect(method.type).toBe("oauth")
  expect(method.label).toBe("Xiaomi account")
  expect(typeof method.authorize).toBe("function")
  expect(typeof auth.loader).toBe("function")
  expect(typeof auth.usage).toBe("function")
  expect(typeof auth.refresh).toBe("function")
  expect(auth.refreshLead).toBe(10 * 60 * 1000)
})
