// Renewing the JWT with the refresh token, once at a time (Trae spends a
// refresh token once): magpie's auth.refresh, and the check before a
// request.
import "./nonet.mjs"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { TraeCNAuthPlugin } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => {
  f?.close()
  setSystemTime()
})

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

// The refresh token has its own end, which the sign-in's callback names
// (refreshExpireAt) and a renewal's answer names (RefreshExpireAt). That end
// is read and kept, and a request renews before it when it falls first,
// though the access token still has days left; the renewal's own
// refresh-token end is kept so the next request doesn't renew again.
test("a sign-in whose refresh token is near its end is renewed before a request, though its access token has days left", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 14 * 86400_000, RefreshExpireAt: Date.now() + 14 * 86400_000 } })
  })
  let auth = null
  f.route("POST /api/agent/v3/llm_utils_chat", (r) => {
    auth = r.headers.get("authorization")
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn({ expires: Date.now() + 13 * 86400_000, refreshExpiresAt: Date.now() + 60_000 }))
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  expect((await ask()).status).toBe(200)
  expect(renewals).toBe(1)
  expect(auth).toBe("Cloud-IDE-JWT jwt-2")
  // the renewal's own refresh-token end is kept: the next request renews nothing
  expect((await ask()).status).toBe(200)
  expect(renewals).toBe(1)
})

// A renewal whose answer names no refresh-token end must not keep the old
// (ended) one: that would make every later request renew again, spending a
// refresh token a request. The end is dropped, not carried over.
test("a renewal whose answer names no refresh-token end drops the old one rather than renewing every request", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: Date.now() + 14 * 86400_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn({ expires: Date.now() + 13 * 86400_000, refreshExpiresAt: Date.now() + 60_000 }))
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  expect((await ask()).status).toBe(200)
  expect(renewals).toBe(1)
  expect((await ask()).status).toBe(200)
  expect(renewals).toBe(1)
})


// A refresh token that lives under REFRESH_LEAD_MS must not renew on every
// request: the lead is capped at half the life the last renewal gave, so it
// renews at its halfway point instead. Trae Global's sessions run ~12h
// (plugins#2082), well under the day the lead would otherwise be.
test("a refresh token that lives under the lead renews at half its life, not every request", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: Date.now() + 14 * 86400_000, RefreshExpireAt: Date.now() + 12 * 3600_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  let stored = signedIn({ expires: Date.now() + 13 * 86400_000, refreshExpiresAt: Date.now() + 12 * 3600_000 })
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } } })
  const opts = await hooks.auth.loader(async () => stored)
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  for (let i = 0; i < 4; i++) expect((await ask()).status).toBe(200)
  // the first request renews (12h left is inside the day lead); the renewal
  // gives 12h more, whose half is 6h — the next requests, moments later, are
  // outside that, so only one renewal
  expect(renewals).toBe(1)
})

// The lead is kept with the sign-in, so a second process (or a restart) that
// reads the stored sign-in renews at the same point the first one did: a
// short-lived token isn't renewed once more by each new process. Kept only in
// memory, a fresh process would fall back to the full day and renew at once.
test("a second process reading a renewed short-lived sign-in renews nothing", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: Date.now() + 14 * 86400_000, RefreshExpireAt: Date.now() + 12 * 3600_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  let stored = signedIn({ expires: Date.now() + 13 * 86400_000, refreshExpiresAt: Date.now() + 12 * 3600_000 })
  const client = { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } }
  const ask = (opts) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  // the first process renews the 12h token once, and saves it
  const hooks = await TraeCNAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => stored)
  expect((await ask(opts)).status).toBe(200)
  expect(renewals).toBe(1)
  // half of the 12h the renewal gave, to the millisecond it was measured at
  expect(stored.refreshLead).toBeGreaterThan(6 * 3600_000 - 5_000)
  expect(stored.refreshLead).toBeLessThanOrEqual(6 * 3600_000)
  // a second process reads that stored sign-in: the kept lead means its first
  // request renews nothing, though the token has under a day left
  const hooks2 = await TraeCNAuthPlugin({ client })
  const opts2 = await hooks2.auth.loader(async () => stored)
  const before = renewals
  for (let i = 0; i < 3; i++) expect((await ask(opts2)).status).toBe(200)
  expect(renewals).toBe(before)
})

// A renewal's answer whose RefreshExpireAt is not in the future (now - 60s, 1
// read as 1970, a clock that ran ahead) must be read as unknown, 0, like a
// missing or malformed one: kept as an end already past, it would make every
// request renew, spending the rotating token each time.
test("a renewal's answer naming an end already past is read as unknown, not renewed every request", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: Date.now() + 10 * 86400_000, RefreshExpireAt: Date.now() - 60_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  let stored = signedIn({ expires: Date.now() + 30_000 })
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { ...stored, ...x.body } } } } })
  const opts = await hooks.auth.loader(async () => stored)
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  for (let i = 0; i < 4; i++) expect((await ask()).status).toBe(200)
  // the first request renews (the JWT is near its end); the answer's past end
  // is unknown, so the next three renew nothing
  expect(renewals).toBe(1)
})

// A renewal due only for the refresh token's end (the JWT still has days left)
// that Trae refuses must serve the request with the JWT, as main did, and not
// spend the refused token again on every request: the sign-in prompt is left
// to the JWT's own end. A regression otherwise signs the user out up to the
// whole remaining JWT life sooner than before.
test("an early renewal Trae refuses serves the JWT and doesn't retry the refused token", async () => {
  f = fakeTrae()
  let exchanges = 0
  let chats = 0
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => {
    exchanges++
    return json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400)
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    chats++
    return sse([["output", { response: "hi" }], ["done", {}]])
  })
  // the JWT has 5 days left; the refresh token ended an hour ago
  const cur = signedIn({ expires: Date.now() + 5 * 86400_000, refreshExpiresAt: Date.now() - 3600_000, refreshLead: 86400_000 })
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(async () => cur)
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  const r1 = await ask()
  expect(r1.status).toBe(200)
  await r1.text()
  const r2 = await ask()
  expect(r2.status).toBe(200)
  await r2.text()
  // the JWT served both requests; the refused token was spent once, not once
  // per request
  expect(chats).toBe(2)
  expect(exchanges).toBe(1)
})

// The rotating /cloudide/… renewal (exchange) reads its answer's end the same
// way: a past end is unknown, so it doesn't renew on every request. Trae CN
// reaches it when the device-bound route is turned away.
test("the rotating /cloudide/… renewal reads a past end as unknown", async () => {
  f = fakeTrae()
  let renewals = 0
  // the device-bound route is turned away, so the /cloudide/… one is used
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => json({ ResponseMetadata: { Error: { Code: "20101", Message: "refresh token is invalid" } } }, 400))
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: Date.now() + 10 * 86400_000, RefreshExpireAt: Date.now() - 60_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  let stored = signedIn({ expires: Date.now() + 30_000 })
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { ...stored, ...x.body } } } } })
  const opts = await hooks.auth.loader(async () => stored)
  const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
  for (let i = 0; i < 4; i++) expect((await ask()).status).toBe(200)
  expect(renewals).toBe(1)
})

// A sign-in callback naming an end already past (a clock that ran ahead, a
// stale page) is read as unknown too, not as an end that renews every request.
test("a sign-in callback naming a past end is read as unknown", async () => {
  f = fakeTrae()
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const a = await hooks.auth.methods[0].authorize()
  const q = new URL(a.url).searchParams
  const url = new URL(q.get("auth_callback_url"))
  const exp = Math.floor(Date.now() / 1000) + 7200
  for (const [k, v] of Object.entries({
    userJwt: JSON.stringify({ Token: "jwt-cb", TokenExpireAt: exp }),
    userInfo: JSON.stringify({ UserID: "u-cb", ScreenName: "Ann" }),
    refreshToken: "r-cb", refreshExpireAt: String(Math.floor(Date.now() / 1000) - 60),
  })) url.searchParams.set(k, v)
  await fetch(url)
  const got = await a.callback()
  expect(got.type).toBe("success")
  // the past end is dropped, not kept
  expect(got.refreshExpiresAt ?? 0).toBe(0)
})

// auth.refresh's kept-renewal path (newerHere): a renewal whose save failed is
// handed to magpie here. Near its refresh-token end, auth.refresh renews it
// from its own token; refused while its JWT lives, it hands the kept renewal
// back rather than throwing, and a second call doesn't spend the refused
// token again.
test("auth.refresh's kept renewal, refused early near its refresh-token end, is handed back and not tried again", async () => {
  const t0 = Date.now()
  setSystemTime(new Date(t0))
  f = fakeTrae()
  const asked = []
  f.route("POST /trae/api/v3/oauth/ExchangeToken", (r) => {
    asked.push(r.json?.RefreshToken)
    // the first renewal (from the request) works; the kept renewal's own
    // token is refused after
    if (asked.length > 1) return json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400)
    return json({ Result: { Token: "jwt-2", RefreshToken: "r-2", TokenExpireAt: t0 + 10 * 86400_000, RefreshExpireAt: t0 + 20 * 3600_000 } })
  })
  f.route("POST /cloudide/api/v3/trae/oauth/ExchangeToken", (r) => {
    asked.push(r.json?.RefreshToken)
    return json({ ResponseMetadata: { Error: { Code: "10101", Message: "refresh token is not matched to the client" } } }, 400)
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  // the save fails, so the renewal is kept in memory and handed to magpie by
  // auth.refresh rather than saved
  const client = { auth: { set: async () => { throw new Error("EBUSY") } }, app: { log: async () => {} } }
  const hooks = await TraeCNAuthPlugin({ client })
  const was = signedIn({ expires: t0 + 60_000 })
  const opts = await hooks.auth.loader(async () => was)
  // a request renews (r-1 -> r-2), the save fails, and the request goes on
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  expect(asked.length).toBe(1)
  // 15h later r-2's end (in 5h) is inside its lead: auth.refresh with the
  // sign-in from before renews the kept renewal from r-2, Trae refuses, its
  // JWT lives, so it is handed back
  setSystemTime(new Date(t0 + 15 * 3600_000))
  expect(await hooks.auth.refresh(was)).toMatchObject({ access: "jwt-2", refresh: "r-2" })
  const after = asked.length
  expect(after).toBeGreaterThan(1)
  expect(asked.slice(1).every((t) => t === "r-2")).toBe(true)
  // asked again, the refused r-2 isn't tried again
  expect(await hooks.auth.refresh(was)).toMatchObject({ refresh: "r-2" })
  expect(asked.length).toBe(after)
})

// A device-bound renewal keeps the refresh token, so renewing for its end
// can't move that end: once it was renewed for the end, the end isn't due
// again for that token, or every request renews until the end passes (up to a
// full day). Trae CN's own renewal is this route.
for (const [name, ans] of [["names no end", () => ({})], ["names the same end", (x) => ({ RefreshExpireAt: x })]]) {
  test(`a device-bound renewal that keeps the refresh token renews once, not every request (${name})`, async () => {
    f = fakeTrae()
    const X = Date.now() + 12 * 3600_000
    let renewals = 0
    f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
      renewals++
      return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-1", TokenExpireAt: Date.now() + 10 * 86400_000, ...ans(X) } })
    })
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
    let stored = signedIn({ expires: Date.now() + 10 * 86400_000, refreshExpiresAt: X, refreshLead: 86400_000 })
    const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } } })
    const opts = await hooks.auth.loader(async () => stored)
    const ask = () => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
    for (let i = 0; i < 6; i++) expect((await ask()).status).toBe(200)
    // the first request renews (12h left is inside the day lead); the kept
    // token's end can't move, so the next five renew nothing
    expect(renewals).toBe(1)
  })
}

// auth.refresh's near(): the kept renewal it hands back isn't renewed again
// when a renewal for its end was already settled (a device-bound one that
// can't move the end), so magpie's renewal loop doesn't spend it every time.
// The renewal's JWT runs longer than the one it replaces, as Trae's does:
// newerHere wants a later end, and both read off one clock in the same
// millisecond tied and renewed again (plugins#2336).
test("auth.refresh doesn't renew a kept renewal whose end was already settled", async () => {
  const t0 = Date.now()
  setSystemTime(new Date(t0))
  f = fakeTrae()
  let renewals = 0
  const X = t0 + 12 * 3600_000
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-1", TokenExpireAt: t0 + 10 * 86400_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  let stored = signedIn({ expires: t0 + 9 * 86400_000, refreshExpiresAt: X, refreshLead: 86400_000 })
  const was = stored
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } } })
  const opts = await hooks.auth.loader(async () => stored)
  // one request renews the 12h token (inside the day lead); the kept token's
  // end can't move, so the stored sign-in marks it settled
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  expect(renewals).toBe(1)
  expect(stored.refreshEndSettled).toBe(true)
  // magpie's auth.refresh with the sign-in from before the renewal:
  // newerHere is true, and near() sees the kept renewal's end settled, so it
  // is handed back rather than renewed again
  const x = await hooks.auth.refresh(was)
  expect(x).toMatchObject({ refresh: "r-1" })
  expect(renewals).toBe(1)
})

// magpie merges what auth.refresh returns over the stored sign-in
// (`{ ...was, ...fields }`), so a refresh-token end the renewal dropped must
// be sent as 0, not left out: left out, the old ended value survives and the
// next request renews again.
test("auth.refresh sends a dropped refresh-token end as 0, so magpie's merge doesn't keep the old one", async () => {
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: Date.now() + 14 * 86400_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const was = signedIn({ expires: Date.now() + 5 * 60_000, refreshExpiresAt: Date.now() + 60_000 })
  let stored = was
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } } })
  const got = await hooks.auth.refresh(was)
  // the renewal named no refresh-token end: refresh says 0, not nothing
  expect(got.refreshExpiresAt).toBe(0)
  // magpie's host: all[key] = { ...was, ...fields }
  stored = { type: "oauth", ...was, ...got }
  expect(stored.refreshExpiresAt).toBe(0)
  const hooks2 = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { stored = { type: "oauth", ...x.body } } } } })
  const opts = await hooks2.auth.loader(async () => stored)
  const before = renewals
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  // the dropped end is unknown, not ended: no extra renewal
  expect(renewals).toBe(before)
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

// A settled flag must clear when the renewal actually moves the refresh
// token's end: a new token (sameToken false) or a kept token whose end moved
// later (movedLater true). Otherwise the flag would block a needed renewal.
for (const [name, res] of [["new token", (t0) => ({ RefreshToken: "r-2", RefreshExpireAt: t0 + 20 * 3600_000 })], ["same token, later end", (t0) => ({ RefreshToken: "r-1", RefreshExpireAt: t0 + 20 * 3600_000 })]]) {
  test(`a settled sign-in's renewal clears the flag and renews once more at the new end (${name})`, async () => {
    const t0 = Date.now()
    setSystemTime(new Date(t0))
    f = fakeTrae()
    let renewals = 0
    f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
      renewals++
      return json({ Result: { Token: "jwt-" + (renewals + 1), TokenExpireAt: t0 + 10 * 86400_000, ...res(t0) } })
    })
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
    const box = { cur: signedIn({ expires: t0 + 60_000, refreshExpiresAt: t0 + 6 * 3600_000, refreshLead: 86400_000, refreshEndSettled: true }) }
    const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { box.cur = { type: "oauth", ...x.body } } } } })
    const ask = (opts) => opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
    // the JWT is near its end, so the request renews; the new end is later, so
    // the flag clears
    const opts = await hooks.auth.loader(async () => box.cur)
    expect((await ask(opts)).status).toBe(200)
    expect(box.cur.refreshEndSettled).toBe(false)
    // 15h later the new end (in 5h) is inside its lead: it renews once more
    setSystemTime(new Date(t0 + 15 * 3600_000))
    const before = renewals
    const opts2 = await (await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { box.cur = { type: "oauth", ...x.body } } } } })).auth.loader(async () => box.cur)
    expect((await ask(opts2)).status).toBe(200)
    expect(renewals).toBe(before + 1)
  })
}

// magpie's own renewal (auth.refresh, merged over the stored sign-in) must not
// leave a settled true on a new token: out() always sends the flag, so a
// renewal to a new token clears it, and the new token's end is renewed for.
test("auth.refresh's answer clears a settled flag on a new token, so its end is renewed for", async () => {
  const t0 = Date.now()
  setSystemTime(new Date(t0))
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-" + (renewals + 1), TokenExpireAt: t0 + 10 * 86400_000, RefreshExpireAt: t0 + 20 * 3600_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const was = signedIn({ expires: t0 + 5 * 60_000, refreshExpiresAt: t0 + 6 * 3600_000, refreshLead: 86400_000, refreshEndSettled: true })
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async () => {} } } })
  const got = await hooks.auth.refresh(was)
  // magpie's host: all[key] = { ...was, ...fields }; the new token clears it
  const stored = { ...was, ...got, type: "oauth" }
  expect(stored.refresh).toBe("r-2")
  expect(stored.refreshEndSettled).toBe(false)
  // 15h later the new token's end (in 5h) is inside its lead: one renewal
  setSystemTime(new Date(t0 + 15 * 3600_000))
  const before = renewals
  const box = { cur: stored }
  const opts = await (await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { box.cur = { type: "oauth", ...x.body } } } } })).auth.loader(async () => box.cur)
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  expect(renewals).toBe(before + 1)
})

// A new refresh token whose end is no later than the old one must not be
// marked settled: it is a fresh token to renew by, even if its end doesn't
// move ahead (a server clock that lags, or an end the answer rounds down).
test("a new token whose end isn't later isn't marked settled", async () => {
  const t0 = Date.now()
  setSystemTime(new Date(t0))
  f = fakeTrae()
  let renewals = 0
  f.route("POST /trae/api/v3/oauth/ExchangeToken", () => {
    renewals++
    // a new token, but its end is the same as the old one's
    return json({ Result: { Token: "jwt-" + (renewals + 1), RefreshToken: "r-2", TokenExpireAt: t0 + 10 * 86400_000, RefreshExpireAt: t0 + 6 * 3600_000 } })
  })
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([["output", { response: "hi" }], ["done", {}]]))
  const box = { cur: signedIn({ expires: t0 + 60_000, refreshExpiresAt: t0 + 6 * 3600_000, refreshLead: 86400_000 }) }
  const hooks = await TraeCNAuthPlugin({ client: { auth: { set: async (x) => { box.cur = { type: "oauth", ...x.body } } } } })
  const opts = await hooks.auth.loader(async () => box.cur)
  expect((await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(200)
  // a new token: not settled, though its end didn't move
  expect(box.cur.refresh).toBe("r-2")
  expect(box.cur.refreshEndSettled).toBe(false)
})
