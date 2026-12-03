// Renewing the JWT with the refresh token, once at a time (Trae spends a
// refresh token once): magpie's auth.refresh, and the check before a
// request.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

test("auth.refresh exchanges the refresh token, once for two asking", async () => {
  f = fakeTrae()
  let n = 0
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", async () => {
    n++
    await Bun.sleep(20)
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: 2000000000 } })
  })
  const hooks = await TraeCNAuthPlugin({ client: {} })
  expect(hooks.auth.refreshLead).toBe(10 * 60 * 1000)
  const auth = signedIn({ expires: Date.now() + 60_000 })
  const [x, y] = await Promise.all([hooks.auth.refresh(auth), hooks.auth.refresh(auth)])
  expect(n).toBe(1)
  // the account had no device key: the one made for it comes back with it
  expect(x).toMatchObject({ access: "jwt-2", refresh: "r-2", expires: 2000000000 * 1000 })
  expect(x.devicePublicKey).toContain("BEGIN PUBLIC KEY")
  expect(y).toEqual(x)
  // asked again with the sign-in from before, it gives the one it got
  expect(await hooks.auth.refresh(auth)).toEqual(x)
  expect(n).toBe(1)
})

test("a refresh token Trae turns away is signIn expired", async () => {
  f = fakeTrae()
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const e = await hooks.auth.refresh(signedIn()).catch((e) => e)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("not matched")
})

test("a request with a token about to end renews it first and saves it", async () => {
  f = fakeTrae()
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 7200_000 } }))
  let auth = null
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    auth = r.headers.get("authorization")
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  const saved = []
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => saved.push(x) } } })
  const opts = await hooks.auth.loader(async () => signedIn({ expires: Date.now() + 30_000 }))
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect(auth).toBe("Cloud-IDE-JWT jwt-2")
  expect(saved[0].body.access).toBe("jwt-2")
  expect(saved[0].body.refresh).toBe("r-2")
  expect(saved[0].body.deviceId).toBe("1234567890123456789")
})

// plugins#1909: two processes of magpie's spend one refresh token at once.
// Trae answers the other one, which saves what it got ~300ms later; this
// request waits for that save and goes out with theirs, still signed in.
test("a renewal refused as spent while another process saves its own uses theirs (plugins#1909)", async () => {
  f = fakeTrae()
  let n = 0
  let stored = signedIn({ expires: Date.now() + 30_000 })
  const theirs = signedIn({ access: "jwt-theirs", refresh: "r-theirs", expires: Date.now() + 7200_000 })
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => {
    n++
    setTimeout(() => { stored = theirs }, 300)
    return json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400)
  })
  let auth = null
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    auth = r.headers.get("authorization")
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  const saved = []
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => saved.push(x) } } })
  const opts = await hooks.auth.loader(async () => stored)
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).not.toBe("expired")
  expect(auth).toBe("Cloud-IDE-JWT jwt-theirs")
  expect(n).toBe(1)
  // theirs stands: nothing written over it
  expect(saved.length).toBe(0)
})

// plugins#1909: a save of a renewal that fails is tried three times and said
// in magpie's log; the account's next use saves it, once, while the store
// still holds the token it spent.
test("a failed save of a renewal is tried 3 times, logged, and saved at the next use (plugins#1909)", async () => {
  f = fakeTrae()
  let n = 0
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => {
    n++
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 7200_000 } })
  })
  const auths = []
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    auths.push(r.headers.get("authorization"))
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  const spent = signedIn({ expires: Date.now() + 30_000 })
  let stored = spent
  let busy = true
  let tries = 0
  const logs = []
  const client = {
    auth: {
      set: async (x) => {
        tries++
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = x.body
      },
    },
    app: { log: async (x) => { logs.push(x.body) } },
  }
  const hooks = await TraeCNAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => stored)
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(3)
  expect(logs.length).toBe(1)
  expect(logs[0]).toMatchObject({ service: "trae-cn", level: "error" })
  expect(logs[0].message).toContain("EBUSY")
  expect(stored).toBe(spent)

  // the store works again: the next use saves the renewal, once
  busy = false
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(4)
  expect(stored).toMatchObject({ access: "jwt-2", refresh: "r-2", uid: "u-1", deviceId: "1234567890123456789" })
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(4)
  expect(n).toBe(1)
  expect(auths).toEqual(["Cloud-IDE-JWT jwt-2", "Cloud-IDE-JWT jwt-2", "Cloud-IDE-JWT jwt-2"])
})

// plugins#1909: a renewal whose save failed leaves the spent token in the
// store, and magpie's auth.refresh may come with it before the next use saves
// the renewal: refresh hands that renewal over instead of spending the token
// again (Trae would answer it 10101, signed out).
test("auth.refresh with the spent token of a renewal whose save failed gives that renewal (plugins#1909)", async () => {
  f = fakeTrae()
  const asked = []
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", (r) => {
    asked.push(r.json.RefreshToken)
    if (asked.length > 1) return json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400)
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 7200_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const spent = signedIn({ expires: Date.now() + 30_000 })
  const client = { auth: { set: async () => { throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } }, app: { log: async () => {} } }
  const hooks = await TraeCNAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => spent)
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  const x = await hooks.auth.refresh(spent)
  expect(x).toMatchObject({ access: "jwt-2", refresh: "r-2" })
  expect(asked).toEqual(["r-1"])
})

// plugins#1909: the renewal kept that way is renewed in its turn, from its own
// refresh token, once its token is near its end.
test("auth.refresh renews a kept renewal near its end from its own refresh token (plugins#1909)", async () => {
  f = fakeTrae()
  const asked = []
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", (r) => {
    asked.push(r.json.RefreshToken)
    if (asked.length === 1) return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 5 * 60_000 } })
    return json({ Result: { Token: "jwt-3", RefreshToken: "r-3", TokenExpireAt: Date.now() + 7200_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const spent = signedIn({ expires: Date.now() + 30_000 })
  const client = { auth: { set: async () => { throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } }, app: { log: async () => {} } }
  const hooks = await TraeCNAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => spent)
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  const x = await hooks.auth.refresh(spent)
  expect(x).toMatchObject({ access: "jwt-3", refresh: "r-3" })
  expect(asked).toEqual(["r-1", "r-2"])
})
