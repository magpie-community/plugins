import { test, expect } from "bun:test"
import { QwenCloudPlugin } from "./index.mjs"

const fakeSignIn = async () => ({ cookie: "c=1", secToken: "s", account: "a", accountId: "123", region: "ap-southeast-1" })

test("authorize gives an auto callback returning the oauth credential", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: { set: async () => {} } }, magpie: {}, signInImpl: fakeSignIn })
  const a = plugin.auth.methods[0].authorize({ account: "123" })
  expect(typeof a.callback).toBe("function")
  expect(a.method).toBe("auto")
  const r = await a.callback()
  expect(r.type).toBe("success")
  expect(r.cookie).toBe("c=1")
  expect(r.accountId).toBe("123")
  expect(r.expires).toBe(0)
})

test("authorize callback reports a cancelled sign-in as failed", async () => {
  const plugin = await QwenCloudPlugin({ client: { auth: {} }, magpie: {}, signInImpl: async () => { throw Object.assign(new Error("cancelled"), { cancelled: true }) } })
  const r = await plugin.auth.methods[0].authorize({}).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toBe("cancelled")
})