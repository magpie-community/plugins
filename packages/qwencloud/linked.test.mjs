import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "./index.mjs"

const fakeSignIn = async () => ({ cookie: "c=1", secToken: "s", account: "a", accountId: "123", region: "ap-southeast-1" })

test("loader serves inference with the account's key", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, signInImpl: fakeSignIn })
  const opts = await plugin.auth.loader(async () => ({ type: "oauth", key: "sk-abc", cookie: "c" }))
  expect(opts.apiKey).toBe("sk-abc")
  expect(opts.baseURL).toContain("maas.qwencloudapi.com")
})

test("loader returns nothing for an account without a key", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const opts = await plugin.auth.loader(async () => ({ type: "oauth", cookie: "c" }))
  expect(opts).toEqual({})
})

test("authorize links the entered API key into the credential", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, signInImpl: fakeSignIn })
  const r = await plugin.auth.methods[0].authorize({ account: "123", apiKey: "sk-abc" }).callback()
  expect(r.type).toBe("success")
  expect(r.key).toBe("sk-abc")
  expect(r.cookie).toBe("c=1")
})

test("the sign-in method asks for the API key", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {} })
  const keys = plugin.auth.methods[0].prompts.map((p) => p.key)
  expect(keys).toContain("apiKey")
})