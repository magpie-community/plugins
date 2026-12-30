// A cloud-hosted enterprise (<enterprise>.sso.copilot.tencent.com and its
// like) signs in at its own address, and its billing API has no resource
// summary: POST /billing/meter/get-user-resource-summary answers 404 while
// get-enterprise-user-usage answers its accounts' credits (#3122, shanengcn).
import { afterEach, expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const HOST = "acme.sso.copilot.tencent.com"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const ENTERPRISE = "/billing/meter/get-enterprise-user-usage"
const REFRESH = "/v2/plugin/auth/token/refresh"
const later = () => Date.now() + 340 * 86400_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "OK", data }))
const none = () => new Response("", { status: 404, statusText: "Not Found" })
const refused = () => new Response("", { status: 401, headers: { "www-authenticate": 'Bearer realm="copilot", error="invalid_token"' } })
const USAGE = { credit: 196.13, limitNum: 2000, cycleStartTime: "2026-10-08 00:00:00", cycleResetTime: "2026-11-09 00:00:00" }
// each sign-in has a refresh token of its own: a renewal is remembered by it
let n = 0
const signedIn = (over = {}) => ({ type: "oauth", access: "a", refresh: `cloudhosted-${++n}`, expires: later(), refreshExpiresAt: later(), uid: "u9", domain: HOST, enterpriseId: "ent-1", ...over })

function serve(routes) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const headers = new Headers(init?.headers)
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "")
    calls.push({ host: u.host, path: u.pathname, headers, token })
    return routes[u.pathname]?.(token) ?? none()
  }
  return calls
}
const of = (calls, path) => calls.filter((c) => c.path === path)
const usageOf = async (auth) => (await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })).auth.usage(async () => auth)

test("an enterprise whose billing API has no summary has its credits from the enterprise meter", async () => {
  const calls = serve({ [ENTERPRISE]: () => ok(USAGE) })
  const got = await usageOf(signedIn())
  expect(got.error).toBeUndefined()
  expect(got.plan).toBe("Enterprise")
  expect(got.windows.map((w) => [w.name, w.display, w.limit])).toEqual([["Credits", "196.13 / 2000", 2000]])
  expect([...new Set(calls.map((c) => c.host))]).toEqual([HOST])
})

test("an enterprise account with neither meter says so, and one with no limit has no window", async () => {
  serve({})
  expect((await usageOf(signedIn())).error).toContain("Not Found")
  serve({ [ENTERPRISE]: () => ok({ credit: 3, limitNum: 0 }) })
  const got = await usageOf(signedIn())
  expect([got.error, got.plan, got.windows]).toEqual([undefined, "Enterprise", []])
})

test("a personal account's 404 stays its card's error, the enterprise meter unasked", async () => {
  const calls = serve({ [ENTERPRISE]: () => ok(USAGE) })
  expect((await usageOf(signedIn({ enterpriseId: undefined, domain: "" }))).error).toContain("Not Found")
  expect(of(calls, ENTERPRISE)).toHaveLength(0)
})

test("a summary that answers with no data is not an enterprise without one", async () => {
  const calls = serve({ [SUMMARY]: () => ok(null) })
  const got = await usageOf(signedIn({ enterpriseId: undefined, domain: "" }))
  expect([got.error, got.plan]).toEqual([undefined, "Free plan"])
  expect(of(calls, SUMMARY)).toHaveLength(1)
})

test("the enterprise meter's 401 renews the sign-in once, as the summary's does", async () => {
  const calls = serve({
    [ENTERPRISE]: (t) => (t === "new" ? ok(USAGE) : refused()),
    [REFRESH]: () => ok({ accessToken: "new", refreshToken: `cloudhosted-${++n}`, expiresIn: 86400, refreshExpiresIn: 86400 }),
  })
  const got = await usageOf(signedIn({ uid: "u10", access: "old" }))
  expect(got.windows?.[0]?.display).toBe("196.13 / 2000")
  expect(of(calls, REFRESH)).toHaveLength(1)
  expect(of(calls, ENTERPRISE).map((c) => c.token)).toEqual(["old", "new"])
})

test("an empty 550 on an enterprise's chat is a refused sign-in when its enterprise meter refuses it", async () => {
  const STREAM = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
  const calls = serve({
    [ENTERPRISE]: (t) => (t === "new" ? ok(USAGE) : refused()),
    [REFRESH]: () => ok({ accessToken: "new", refreshToken: `cloudhosted-${++n}`, expiresIn: 86400, refreshExpiresIn: 86400 }),
    "/v3/config": () => ok({ models: [] }),
    "/v2/chat/completions": (t) => (t === "new" ? new Response(STREAM, { headers: { "content-type": "text/event-stream" } }) : new Response("", { status: 550 })),
  })
  const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(async () => signedIn({ uid: "u11", access: "old" }))
  const res = await opts.fetch("https://copilot.tencent.com/v2/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "m", stream: true, messages: [{ role: "user", content: "Say ok." }] }),
  })
  expect(res.status).toBe(200)
  await res.text()
  expect(of(calls, REFRESH)).toHaveLength(1)
})

// ---- the enterprise's own sign-in

const method = async (plugin) => (await plugin({ client: {} })).auth.methods.find((m) => /enterprise/.test(m.label))
const signInWith = async (typed, { token = {}, who = {} } = {}) => {
  const calls = serve({
    "/v2/plugin/auth/state": () => ok({ state: "s", authUrl: `https://${HOST}/login?state=s` }),
    "/v2/plugin/auth/token": () => ok({ accessToken: "a", refreshToken: "r", expiresIn: 3600, ...token }),
    "/v2/plugin/login/account": () => ok({ uid: "u", nickname: "admin", type: "ultimate", enterpriseId: "ent-1", enterpriseName: "Acme", ...who }),
  })
  const flow = await (await method(WorkBuddyAuthPlugin)).authorize({ domain: typed })
  return { flow, calls, result: await flow.callback() }
}

test("an enterprise's sign-in is asked at its own address, every step of it", async () => {
  for (const typed of [HOST, `https://${HOST}/`, ` HTTPS://ACME.sso.copilot.tencent.com/login?x=1 `]) {
    const { flow, calls, result } = await signInWith(typed)
    expect(new URL(flow.url).host).toBe(HOST)
    expect(calls.map((c) => c.host + c.path)).toEqual([
      HOST + "/v2/plugin/auth/state", HOST + "/v2/plugin/auth/token", HOST + "/v2/plugin/login/account"])
    expect(calls[2].headers.get("x-domain")).toBe(HOST)
    expect([result.type, result.domain, result.enterpriseId]).toEqual(["success", HOST, "ent-1"])
  }
})

test("the account is served where it signed in, whatever domain the answer names", async () => {
  expect((await signInWith(HOST, { token: { domain: "www.workbuddy.cn" } })).result.domain).toBe(HOST)
  expect((await signInWith(HOST, { token: { domain: HOST } })).result.domain).toBe(HOST)
})

test("only a cloud-hosted enterprise's address is taken, and nothing is asked of another", async () => {
  const m = await method(WorkBuddyAuthPlugin)
  const ask = m.prompts[0]
  for (const good of [HOST, "acme.copilot.qq.com", "https://a-1.sso.codebuddy.cn/x"]) expect(ask.validate(good)).toBeUndefined()
  const calls = serve({})
  for (const bad of ["", undefined, "acme", "example.com", "copilot.tencent.com", "tencent.sso.copilot.tencent.com",
    "acme.sso.copilot.tencent.com.example.com", "https://acme.sso.copilot.tencent.com@example.com/", "a.b.sso.copilot.tencent.com"]) {
    expect(ask.validate(bad)).toContain("cloud-hosted")
    expect(() => m.authorize({ domain: bad })).toThrow("cloud-hosted")
  }
  expect(calls).toHaveLength(0)
})

test("the usual sign-in is the first still and asks nothing; WorkBuddy AI has no enterprise one", async () => {
  const { methods } = (await WorkBuddyAuthPlugin({ client: {} })).auth
  expect([methods[0].label, methods[0].prompts]).toEqual(["WorkBuddy account (browser)", undefined])
  expect(await method(WorkBuddyAIAuthPlugin)).toBeUndefined()
})

test("an enterprise account is named as WorkBuddy's client names it, a personal one by its nickname", async () => {
  expect((await signInWith(HOST, { who: { displayName: "Zhang San", enterpriseUserName: "zs" } })).result.accountId).toBe("Zhang San · Acme")
  expect((await signInWith(HOST, { who: { enterpriseUserName: "zs" } })).result.accountId).toBe("zs · Acme")
  expect((await signInWith(HOST)).result.accountId).toBe("admin · Acme")
  const personal = { type: "personal", enterpriseId: "", enterpriseName: "", nickname: "n", displayName: "Other" }
  expect((await signInWith(HOST, { who: personal })).result.accountId).toBe("n")
})
