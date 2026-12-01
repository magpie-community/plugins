import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "./index.mjs"

const MONTH = { code: "200", data: { success: true, DataV2: { data: { data: {
  per1MonthPercentage: 0.9400232827574645, per1MonthResetTime: 1797523200000 } } } } }
const reply = (body) => async () => ({ ok: true, status: 200, json: async () => body })
const cred = { type: "oauth", cookie: "c=1", secToken: "tok", region: "ap-southeast-1", account: "acct" }
const client = { auth: { get: async () => cred, set: async () => {} } }

test("auth.usage returns the month window from the stored sign-in", async () => {
  const plugin = await QwenCloudPlugin({ client, magpie: {}, fetchImpl: reply(MONTH) })
  const w = await plugin.auth.usage(async () => cred)
  expect(w.signIn).toBe("renewed")
  expect(w.windows).toEqual([{ name: "Month", used: 94.00232827574645, resetsAt: new Date(1797523200000).toISOString() }])
})

test("auth.usage without a sign-in keeps it", async () => {
  const plugin = await QwenCloudPlugin({ client, magpie: {}, fetchImpl: reply(MONTH) })
  const w = await plugin.auth.usage(async () => null)
  expect(w.signIn).toBe("kept")
})

test("the browser sign-in method is declared", async () => {
  const plugin = await QwenCloudPlugin({ client, magpie: {} })
  expect(plugin.auth.provider).toBe("qwencloud-plus")
  expect(plugin.auth.methods[0].type).toBe("oauth")
  expect(typeof plugin.auth.methods[0].authorize).toBe("function")
})

test("config keeps the preset provider's settings", async () => {
  const plugin = await QwenCloudPlugin({ client, magpie: {} })
  const config = { provider: { "qwencloud-plus": { key: "sk-x", models: { auto: {} }, chat: "https://x" } } }
  await plugin.config(config)
  expect(config.provider["qwencloud-plus"].key).toBe("sk-x")
  expect(config.provider["qwencloud-plus"].chat).toBe("https://x")
})