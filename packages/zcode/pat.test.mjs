// BigModel refuses to copy a key's secret now: the copy answers 403
// 「请求地址不允许访问」 (Eliot on Discord, 12-03: "BigModel API key: 请求地址不允许访问
// (403, code 403)"), while the same sign-in listed the project's keys a
// moment before. ZCode 4.0 stopped reading the secret: it makes its key for
// the coding plan (usageScene 1) and trades the key's id for a short-lived
// project access token (zai-org/ZCode docs/model-provider-project-access-token.md,
// packages/shared/src/project-access-token-client.ts). A refused copy takes
// that token here too. fetch is a fake, nothing leaves the machine.
import { afterEach, beforeAll, expect, setSystemTime, test } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { createCipheriv, createHash, randomBytes } from "node:crypto"
import { join } from "node:path"

let ZCodeAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  process.env.ZCODE_CREDENTIAL_SECRET = "test-seed"
  ;({ ZCodeAuthPlugin, _internal } = await import("./index.mjs"))
})
const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  setSystemTime()
  _internal.routes.clear()
  _internal.locatedKeys.clear()
  _internal.lastKeys.clear()
  _internal.copyRefused.clear()
  _internal.teamKeys.clear()
})

const LABEL = "ZCode: Z.ai China (国内) GLM Coding Plan"
const zcode = (data) => Response.json({ code: 0, msg: "", data })
const biz = (data) => Response.json({ code: 200, success: true, data })
const refused = () => Response.json({ code: 403, msg: "请求地址不允许访问", success: false }, { status: 403 })
// BigModel's answer for a route it doesn't have, its path without /api/biz
// (caowuli on Discord, 12-12: "BigModel API key: 接口不存在:
// /v1/organization/org-…"), as an HTTP 404 or under an HTTP 200
const noRoute = (status) => (p) => Response.json({ code: 404, msg: "接口不存在: " + p.replace(/^\/api\/biz/, ""), success: false }, { status })
const jwt = (body) => ["{}", JSON.stringify(body)].map((s) => Buffer.from(s).toString("base64url")).join(".") + ".sig"
const ZJWT = jwt({ user_id: "zc-1", sub: "zc-1", token_version: 1 })
const AUTHORIZE =
  "https://zchat.z.ai/api/oauth/authorize?client_id=client_cn&redirect_uri=" +
  encodeURIComponent("https://zcode.z.ai/api/v1/oauth/cli/callback/zai_cn") +
  "&state=st-1&response_type=code"
const ready = {
  status: "ready",
  token: ZJWT,
  user: { user_id: "zc-1", name: "Ada", email: "ada@example.cn", avatar: "" },
  zai: { user_id: "cn-zai-1", access_token: "cn-oauth-token" },
  bigmodel: { customer_id: "bm-cust-1", access_token: "bm-linked-jwt" },
}
const OWN = "/api/biz/v1/organization/own-org/projects/own-p/api_keys"
const TEAM = "/api/biz/v1/organization/t1/projects/tp1/api_keys"

// zcode.z.ai, bigmodel.cn and the plan's endpoint, with BigModel refusing
// every copy; each project token is pat-<n>, good for an hour
function vendor({ keys = [{ name: "zcode-api-key", apiKey: "own" }], team = false, copy = refused } = {}) {
  const calls = []
  let n = 0
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url)
    const h = new Headers(init.headers)
    const c = { host: u.host, path: u.pathname, method: init.method ?? "GET", auth: h.get("authorization"), key: h.get("x-api-key"), body: typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : undefined }
    calls.push(c)
    const p = u.pathname
    if (u.host === "zcode.z.ai" && p === "/api/v1/oauth/cli/init") return zcode({ flow_id: "f-cn", authorize_url: AUTHORIZE, poll_interval_sec: 0, expires_at: 0, poll_token: "pt" })
    if (u.host === "zcode.z.ai" && p === "/api/v1/oauth/cli/poll/f-cn") return zcode(ready)
    if (u.host === "zcode.z.ai" && p === "/api/v1/zcode-plan/billing/balance") return zcode({ plans: [], balances: [] })
    if (u.host === "bigmodel.cn" && p === "/api/biz/customer/getCustomerInfo")
      return biz({
        organizations: [
          { organizationId: "own-org", organizationName: "默认机构", projects: [{ projectId: "own-p", projectName: "默认项目", projectType: 1 }] },
          ...(team ? [{ organizationId: "t1", organizationName: "Team", projects: [{ projectId: "tp1", projectName: "Team", projectType: 2 }] }] : []),
        ],
      })
    if (u.host === "bigmodel.cn" && p === OWN && c.method === "GET") return biz(keys)
    if (u.host === "bigmodel.cn" && p === OWN && c.method === "POST") return biz({ apiKey: "own" })
    if (u.host === "bigmodel.cn" && p === TEAM && c.method === "GET") return biz([{ name: "zcode-team-api-key", apiKey: "tk", keyType: 2 }])
    if (u.host === "bigmodel.cn" && p.includes("/api_keys/copy/")) return copy(p)
    if (u.host === "bigmodel.cn" && p.endsWith("/access_tokens") && c.method === "POST") {
      n++
      const now = Date.now()
      return biz({ enable: true, accessToken: `pat-${n}`, tokenType: "Bearer", expiresIn: 3600, expiresAt: Math.floor(now / 1000) + 3600 })
    }
    if (u.host === "bigmodel.cn" && p === "/api/biz/team/subscribe/product/querySubscribeDetail" && h.get("Bigmodel-Organization") === "t1")
      return biz({ hasSubscription: true, status: "EFFECTIVE", memberGrantStatus: "VALID", productName: "GLM Coding Team Max" })
    // the plan is read with the key it serves: a project token only
    if (p === "/api/biz/subscription/list") return c.auth?.startsWith("pat-") ? biz([{ status: "VALID", productName: "GLM Coding Pro" }]) : Response.json({ code: 401, msg: "bad key" }, { status: 401 })
    if (u.host === "open.bigmodel.cn") return Response.json({ id: "msg", content: [] })
    return new Response("unexpected " + u.host + p, { status: 404 })
  }
  return calls
}

async function signIn(label, inputs) {
  const hooks = await ZCodeAuthPlugin({ client: { auth: { set: async () => {} } } })
  const m = hooks.auth.methods.find((x) => x.label === label)
  expect(m).toBeDefined()
  return (await m.authorize(inputs)).callback()
}

const tokenAsks = (calls) => calls.filter((c) => c.path.endsWith("/access_tokens"))

test("a refused copy signs in with the key's project token, asked as ZCode 4.0 asks it", async () => {
  const calls = vendor()
  const r = await signIn(LABEL)
  expect(r.type).toBe("success")
  const s = JSON.parse(r.refresh)
  expect(s).toMatchObject({
    site: "bigmodel",
    key: "",
    base: "https://open.bigmodel.cn/api/anthropic",
    token: "bm-linked-jwt",
    loc: { origin: "https://bigmodel.cn", org: "own-org", project: "own-p", apiKeyId: "own", pat: true },
    plan: "GLM Coding Pro",
  })
  // no token is kept: it lasts an hour, and the location gets a new one
  expect(r.refresh).not.toContain("pat-")
  expect(r.access).not.toContain("pat-")
  expect(r.expires).toBe(0)
  const asks = tokenAsks(calls)
  expect(asks).toHaveLength(1)
  expect(asks[0]).toMatchObject({
    host: "bigmodel.cn",
    method: "POST",
    path: OWN + "/own/access_tokens",
    auth: "Bearer bm-linked-jwt",
    body: { clientType: "zcode", clientVersion: _internal.APP_VERSION },
  })
  // a saved sign-in has no key of its own, so located gives it the token
  const st = _internal.stateOf({ ...r, type: "oauth" })
  expect(st.key).toBe("")
  expect((await _internal.located(st)).key).toMatch(/^pat-/)
})

for (const status of [404, 200])
  test(`a copy BigModel no longer has (接口不存在, HTTP ${status}) signs in with the key's project token`, async () => {
    const calls = vendor({ copy: noRoute(status) })
    const r = await signIn(LABEL)
    expect(r.error).toBeUndefined()
    expect(r.type).toBe("success")
    expect(JSON.parse(r.refresh)).toMatchObject({ site: "bigmodel", key: "", loc: { org: "own-org", project: "own-p", apiKeyId: "own", pat: true }, plan: "GLM Coding Pro" })
    expect(tokenAsks(calls)[0]).toMatchObject({ path: OWN + "/own/access_tokens", auth: "Bearer bm-linked-jwt" })
  })

for (const status of [404, 200])
  test(`a team seat whose copy is gone (接口不存在, HTTP ${status}) takes its key's project token`, async () => {
    vendor({ team: true, copy: noRoute(status) })
    const r = await signIn("ZCode: a team's GLM Coding Plan", { site: "zai_cn" })
    expect(r.error).toBeUndefined()
    expect(JSON.parse(r.refresh)).toMatchObject({ key: "", org: "t1", project: "tp1", loc: { apiKeyId: "tk", pat: true } })
    expect((await _internal.located(_internal.stateOf({ ...r, type: "oauth" }))).key).toMatch(/^pat-/)
  })

test("a request carries the project token, and a new one two minutes before it ends", async () => {
  const calls = vendor()
  const r = await signIn(LABEL)
  const auth = { ...r, type: "oauth" }
  const saved = []
  const hooks = await ZCodeAuthPlugin({ client: { auth: { set: async (x) => saved.push(x) } } })
  const opts = await hooks.auth.loader(async () => auth, { id: "zcode" })
  const send = () => opts.fetch("https://open.bigmodel.cn/api/anthropic/v1/messages", { method: "POST", body: JSON.stringify({ model: "glm-4.6", messages: [] }) })
  const t0 = Date.now()
  const plan = () => calls.filter((c) => c.host === "open.bigmodel.cn")
  expect((await send()).status).toBe(200)
  const first = plan().at(-1)
  expect([first.key, first.auth]).toContain("pat-1") // the one that read the plan at sign-in, still good
  // still good: the same token, none asked
  setSystemTime(new Date(t0 + 30 * 60_000))
  await send()
  expect(tokenAsks(calls)).toHaveLength(1)
  // two minutes before its end: a new one
  setSystemTime(new Date(t0 + 59 * 60_000))
  await send()
  expect(tokenAsks(calls)).toHaveLength(2)
  const last = plan().at(-1)
  expect([last.key, last.auth]).toContain("pat-2")
  // no copy is asked again once refused, and no token is saved
  expect(calls.filter((c) => c.path.includes("/copy/")).length).toBe(1)
  expect(JSON.stringify(saved)).not.toContain("pat-")
})

test("a key made for ZCode is made for the coding plan (usageScene 1), as ZCode makes it", async () => {
  const calls = vendor({ keys: [] })
  const r = await signIn(LABEL)
  expect(r.type).toBe("success")
  const made = calls.find((c) => c.path === OWN && c.method === "POST")
  expect(made.body).toEqual({ name: "zcode-api-key", usageScene: 1 })
  expect(JSON.parse(r.refresh).loc.apiKeyId).toBe("own")
})

test("a team seat whose copy is refused takes its key's project token", async () => {
  const calls = vendor({ team: true })
  const r = await signIn("ZCode: a team's GLM Coding Plan", { site: "zai_cn" })
  expect(r.type).toBe("success")
  const s = JSON.parse(r.refresh)
  expect(s).toMatchObject({ site: "bigmodel", key: "", org: "t1", project: "tp1", loc: { origin: "https://bigmodel.cn", org: "t1", project: "tp1", apiKeyId: "tk", pat: true } })
  expect(r.refresh).not.toContain("pat-")
  const ask = tokenAsks(calls)[0]
  expect(ask).toMatchObject({ path: TEAM + "/tk/access_tokens", auth: "Bearer bm-linked-jwt", body: { clientType: "zcode" } })
  expect((await _internal.located(_internal.stateOf({ ...r, type: "oauth" }))).key).toMatch(/^pat-/)
})

test("a token turned off (enable false) is said, not sent", async () => {
  vendor()
  const was = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/access_tokens")) return biz({ enable: false, accessToken: "pat-x", expiresIn: 3600 })
    return was(input, init)
  }
  const r = await signIn(LABEL)
  expect(r.type).toBe("failed")
  expect(r.error).toContain("project token is turned off")
})

// ---- the ZCode app's own sign-in ------------------------------------------------------

const dir = () => join(homedir(), ".zcode", "v2")
function enc(text) {
  const key = createHash("sha256").update("test-seed").digest()
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", key, iv)
  const data = Buffer.concat([c.update(text, "utf8"), c.final()])
  return "enc:v1:" + [iv, c.getAuthTag(), data].map((b) => b.toString("base64url")).join(".")
}
const loc = (account) =>
  "project-key-location:v1:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel", account, null, 1, "non-team"]))

// ZCode 3.18's own profile (id, username, displayName) by default; ZCode
// 4.0 on keeps Z.ai's user as the site gave it, its id under user_id
const PROFILE_318 = { id: "zc-1", username: "Ada", displayName: "Ada" }
function appHas(userInfo = PROFILE_318) {
  mkdirSync(dir(), { recursive: true })
  const store = {
    zcodejwttoken: "Bearer " + ZJWT,
    "oauth:active_provider": "zai_cn",
    "oauth:zai_cn:access_token": "cn-oauth-token",
    "oauth:zai_cn:user_info": JSON.stringify(userInfo),
    "oauth:linked_bigmodel": JSON.stringify({ userId: "zc-1", customerId: "bm-cust-1", accessToken: "bm-linked-jwt" }),
    [loc("bm-cust-1")]: JSON.stringify({ organizationId: "org7", projectId: "proj7", apiKeyId: "k7" }),
  }
  writeFileSync(join(dir(), "credentials.json"), JSON.stringify(Object.fromEntries(Object.entries(store).map(([k, v]) => [k, enc(v)]))))
  writeFileSync(join(dir(), "setting.json"), JSON.stringify({ providerFamilyDomain: "bigmodel" }))
}

for (const [why, copy] of [["refused", refused], ["gone (接口不存在, HTTP 404)", noRoute(404)], ["gone (接口不存在, HTTP 200)", noRoute(200)]])
  test(`the ZCode app's key location, its copy ${why}, takes the key's project token`, async () => {
    appHas()
    const calls = vendor({ copy })
    const hooks = await ZCodeAuthPlugin({ client: {} })
    const m = hooks.auth.methods.find((x) => x.label === "ZCode app's sign-in")
    const got = await (await m.authorize()).callback()
    expect(got.type).toBe("success")
    const s = await _internal.located(_internal.stateOf({ ...got, type: "oauth" }))
    expect(s.key).toMatch(/^pat-/)
    const ask = tokenAsks(calls)[0]
    expect(ask).toMatchObject({ path: "/api/biz/v1/organization/org7/projects/proj7/api_keys/k7/access_tokens", auth: "Bearer bm-linked-jwt" })
  })

// the key itself gone: its project token answers 404 (in the envelope, as
// ZCode reads it), and the sign-in is left keyless, as before
test("the ZCode app's key location whose key is gone, its copy gone too, is left keyless", async () => {
  appHas()
  vendor({ copy: noRoute(200) })
  const was = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/access_tokens")) return Response.json({ code: 404, msg: "API Key不存在", success: false })
    return was(input, init)
  }
  const hooks = await ZCodeAuthPlugin({ client: {} })
  const m = hooks.auth.methods.find((x) => x.label === "ZCode app's sign-in")
  const got = await (await m.authorize()).callback()
  const s = await _internal.located(_internal.stateOf({ ...got, type: "oauth" }))
  expect(s.key).toBe("")
})

// caowuli on Discord (12-12), ZCode 4.2.0 signed in on China: its
// user_info is Z.ai's user as given (commitSession saves rawProfile), id
// under user_id, and the linked BigModel account names that id. Read as
// ZCode reads it, the linked account's key location is taken, not passed
// over for no one.
test("ZCode 4.x's China sign-in (user_info as Z.ai gave it) takes the linked BigModel account's key", async () => {
  appHas({ user_id: "zc-1", name: "Ada", email: "ada@example.cn", avatar: "" })
  const calls = vendor({ copy: noRoute(200) })
  const hooks = await ZCodeAuthPlugin({ client: {} })
  const m = hooks.auth.methods.find((x) => x.label === "ZCode app's sign-in")
  const got = await (await m.authorize()).callback()
  expect(got.error).toBeUndefined()
  expect(got.type).toBe("success")
  const s = await _internal.located(_internal.stateOf({ ...got, type: "oauth" }))
  expect(s.site).toBe("bigmodel")
  expect(s.key).toMatch(/^pat-/)
  expect(tokenAsks(calls)[0]).toMatchObject({ path: "/api/biz/v1/organization/org7/projects/proj7/api_keys/k7/access_tokens", auth: "Bearer bm-linked-jwt" })
})

// a linked account named for someone else is still passed over
test("ZCode 4.x's China sign-in whose linked BigModel account is another user's is not taken", async () => {
  appHas({ user_id: "zc-2", name: "Bob", email: "bob@example.cn", avatar: "" })
  const calls = vendor({ copy: noRoute(200) })
  const hooks = await ZCodeAuthPlugin({ client: {} })
  const m = hooks.auth.methods.find((x) => x.label === "ZCode app's sign-in")
  const got = await (await m.authorize()).callback()
  const s = got.type === "success" ? await _internal.located(_internal.stateOf({ ...got, type: "oauth" })) : {}
  expect(s.key ?? "").not.toMatch(/^pat-/)
  expect(calls.some((c) => c.auth === "Bearer bm-linked-jwt" || c.auth === "bm-linked-jwt")).toBe(false)
})
