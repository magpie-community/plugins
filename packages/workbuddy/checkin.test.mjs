// The daily check-in through the billing meter, with WorkBuddy's own path
// and idempotent answer. Everything stays on a local fake.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  _internal.renewing.clear()
  _internal.refusedRefresh.clear()
  _internal.renewed.clear()
})

const later = () => Date.now() + 3600_000
const ok = (data = {}) => new Response(JSON.stringify({ code: 0, msg: "ok", data }))
const business = (code, msg) => new Response(JSON.stringify({ code, msg }))
const checkinOf = async (plugin, auth, client = {}) => (await plugin({ client })).auth.checkin(async () => auth)

function serve(routes) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    calls.push({ url: u, init, headers: new Headers(init?.headers) })
    const r = routes[u.pathname]
    return r ? r(init) : new Response("", { status: 404 })
  }
  return calls
}

test("China asks the activity status, then claims through /v2", async () => {
  const calls = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => ok(),
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "claimed" })
  expect(calls.map((c) => c.url.pathname)).toEqual(["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])
  const c = calls[1]
  expect(c.init.method).toBe("POST")
  expect(c.init.body).toBe("{}")
  expect(c.headers.get("authorization")).toBe("Bearer at")
  expect(c.headers.get("x-user-id")).toBe("u")
  // both calls carry the China desktop's Electron user agent, its
  // WorkBuddy/<app> once (plugins#2735)
  const agent = _internal.checkinAgent(_internal.SITES.workbuddy)
  expect(agent).toMatch(/\) WorkBuddy\/5\.13\.2 Chrome\/138\.0\.7204\.251 Electron\/37\.10\.3 Safari/)
  expect(c.headers.get("user-agent")).toBe(agent)
  expect(calls[0].headers.get("user-agent")).toBe(agent)
})

test("the activity status already claimed is done without another claim", async () => {
  const calls = serve({ "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, today_checked_in: true, daily_credit: 100 }) })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "done", credit: 100 })
  expect(calls).toHaveLength(1)
})

test("the status code for an already checked day is done", async () => {
  const calls = serve({ "/v2/billing/meter/checkin-activity-status": () => business(1001, "今天已签到，请明天再来") })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "done" })
  expect(calls).toHaveLength(1)
})

test("an inactive activity is inactive", async () => {
  const calls = serve({ "/v2/billing/meter/checkin-activity-status": () => ok({ active: false, todayCheckedIn: false }) })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "inactive" })
  expect(calls).toHaveLength(1)
})

test("WorkBuddy's already, ineligible and ended codes are distinct", async () => {
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  for (const [code, expected] of [[1001, { outcome: "done" }], [1002, { outcome: "ineligible", message: "not eligible" }], [1003, { outcome: "inactive", message: "event over" }]]) {
    serve({
      "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
      "/v2/billing/meter/daily-checkin": () => business(code, code === 1001 ? "already" : code === 1002 ? "not eligible" : "event over"),
    })
    expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual(expected)
  }
})

test("a claim 401 while credits still read points to WorkBuddy's own app", async () => {
  const calls = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => new Response("", { status: 401 }),
    "/billing/meter/get-user-resource-summary": () => ok({}),
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "ineligible", message: "WorkBuddy's check-in takes WorkBuddy's own app" })
  expect(calls).toHaveLength(3)
})

test("an unreadable reply is failed, never claimed", async () => {
  serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => new Response("<html>"),
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  const out = await checkinOf(WorkBuddyAuthPlugin, auth)
  expect(out.outcome).toBe("failed")
  expect(out.message).toContain("unreadable")
})

test("a transient billing failure retries twice, then reports failure", async () => {
  let calls = 0
  serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => { calls++; return business(10000, "API request failed with status code: 500") },
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  const out = await checkinOf(WorkBuddyAuthPlugin, auth)
  expect(out.outcome).toBe("failed")
  expect(calls).toBe(3)
}, 8000)

test("a token near its end is renewed before the claim", async () => {
  const sets = []
  const calls = serve({
    "/v2/plugin/auth/token/refresh": () => ok({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 }),
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => ok(),
  })
  const auth = { type: "oauth", access: "old", refresh: "r", expires: Date.now() + 60_000, uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth, { auth: { set: async (x) => sets.push(x) } })).toEqual({ outcome: "claimed" })
  expect(calls[0].url.pathname).toBe("/v2/plugin/auth/token/refresh")
  expect(calls[1].headers.get("authorization")).toBe("Bearer new")
  expect(sets).toHaveLength(1)
})

test("a day already in reports today's credit, the built-in's word for it", async () => {
  serve({ "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, today_checked_in: true, today_credit: 30, daily_credit: 100 }) })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "done", credit: 30 })
})

test("the claim's credit, streak and message reach the card", async () => {
  serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => ok({ credit: 30, streak_days: 3, message: "签到成功，连续签到3天" }),
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "claimed", credit: 30, streak: 3, message: "签到成功，连续签到3天" })
})

test("an unclassified failure leaves the hook as a throw, not a failed answer", async () => {
  // magpie's wbCheckinFailed runs on a thrown error and keeps the offline
  // words for its 1-minute backoff; a returned failed waits 30 minutes
  globalThis.fetch = async () => { throw new Error("ECONNRESET: The socket connection was closed unexpectedly.") }
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(checkinOf(WorkBuddyAuthPlugin, auth)).rejects.toThrow("ECONNRESET")
})

// Bun's own errors for a fetch that got no answer, as it throws them: a
// TypeError with a string code (bun 1.4.5; the reporter's was getaddrinfo
// ENOTFOUND on a wake-up, plugins#2134), and AbortSignal.timeout's
// DOMException, whose code is the number 23. Neither is WorkBuddy's answer.
const unansweredErrors = () => [
  Object.assign(new TypeError("getaddrinfo ENOTFOUND copilot.tencent.com"), { code: "ENOTFOUND", errno: -3008 }),
  Object.assign(new TypeError("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET", path: "https://copilot.tencent.com", errno: 0 }),
  new DOMException("The operation timed out.", "TimeoutError"),
]

test("a status read that got no answer leaves as a throw, whatever code Bun gave it", async () => {
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  for (const err of unansweredErrors()) {
    expect(err.code).toBeDefined()
    globalThis.fetch = async () => { throw err }
    await expect(checkinOf(WorkBuddyAuthPlugin, auth)).rejects.toBe(err)
  }
})

test("a claim that got no answer leaves as a throw, whatever code Bun gave it", async () => {
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  for (const err of unansweredErrors()) {
    const calls = []
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname
      calls.push(path)
      if (path === "/v2/billing/meter/checkin-activity-status") return ok({ active: true, todayCheckedIn: false })
      throw err
    }
    await expect(checkinOf(WorkBuddyAuthPlugin, auth)).rejects.toBe(err)
    expect(calls).toEqual(["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])
  }
})

test("WorkBuddy's own refusal is still the day's failed answer", async () => {
  // a reply carries its HTTP status: an HTTP error and a business code alike
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  serve({ "/v2/billing/meter/checkin-activity-status": () => new Response(JSON.stringify({ code: 403, msg: "forbidden" }), { status: 403 }) })
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "failed", message: "forbidden" })
  serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => business(4001, "活动太火爆"),
  })
  expect(await checkinOf(WorkBuddyAuthPlugin, auth)).toEqual({ outcome: "failed", message: "活动太火爆" })
})

test("a check-in blocked for security isn't asked again until the next Beijing day", async () => {
  // WorkBuddy AI, 2026-12-22 (plugins#2845): asked every 30 minutes, it
  // refused the account all day
  const said = "This check-in was blocked for security reasons. Please try again later."
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  const beijing = (ms) => new Date(ms + 8 * 3600_000).toISOString()
  const active = () => ok({ active: true, todayCheckedIn: false })
  const status = "/v2/billing/meter/checkin-activity-status"
  const claim = "/v2/billing/meter/daily-checkin"
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    for (const [routes, asked] of [
      [{ [status]: active, [claim]: () => business(4003, said) }, 2],
      // not a hiccup to ask again at once, whatever its status and code
      [{ [status]: active, [claim]: () => new Response(JSON.stringify({ code: 10000, msg: said }), { status: 503 }) }, 2],
      [{ [status]: () => new Response(JSON.stringify({ code: 4003, msg: said }), { status: 403 }) }, 1],
    ]) {
      const calls = serve(routes)
      const before = Date.now()
      const got = await checkinOf(plugin, auth)
      expect(got).toEqual({ outcome: "failed", message: said, until: expect.any(Number) })
      expect(calls).toHaveLength(asked)
      expect(beijing(got.until)).toEndWith("T00:00:00.000Z")
      expect(got.until).toBeGreaterThan(before)
      expect(got.until - Date.now()).toBeLessThanOrEqual(24 * 3600_000)
    }
  }
  // the turn of the day itself is the day after's
  const at = (iso) => new Date(_internal.checkinRefused(new Error(said), Date.parse(iso)).until).toISOString()
  expect(at("2026-12-22T14:31:00+08:00")).toBe("2026-12-22T16:00:00.000Z")
  expect(at("2026-12-22T23:59:59+08:00")).toBe("2026-12-22T16:00:00.000Z")
  expect(at("2026-12-23T00:00:00+08:00")).toBe("2026-12-23T16:00:00.000Z")
})

test("a failed check-in says what the reply's body said, not only the status", async () => {
  // a reply with no msg: another message field of its JSON, else the first
  // ~200 characters of a body that isn't JSON (plugins#2342). An empty
  // body, or JSON with no message field, reads as before.
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  const failed = async (body) => {
    serve({ "/v2/billing/meter/checkin-activity-status": () => new Response(body, { status: 502 }) })
    return await checkinOf(WorkBuddyAuthPlugin, auth)
  }
  expect(await failed("upstream connect error or disconnect/reset before headers"))
    .toEqual({ outcome: "failed", message: "upstream connect error or disconnect/reset before headers" })
  expect(await failed('{"message":"积分服务繁忙"}')).toEqual({ outcome: "failed", message: "积分服务繁忙" })
  expect(await failed('{"code":500,"error":{"message":"points gateway overloaded"}}'))
    .toEqual({ outcome: "failed", message: "error 500: points gateway overloaded" })
  expect(await failed("<html><body><h1>502 Bad Gateway</h1>\n<p>积分网关超时</p></body></html>"))
    .toEqual({ outcome: "failed", message: "502 Bad Gateway 积分网关超时" })
  expect(await failed("")).toEqual({ outcome: "failed", message: "Bad Gateway" })
  expect(await failed("{}")).toEqual({ outcome: "failed", message: "Bad Gateway" })
  // a token-like run in the reply never goes into the message, and a long
  // body is cut
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig"
  const leaked = await failed(`refused Bearer s3cr3t-value with ${jwt}`)
  expect(leaked).toEqual({ outcome: "failed", message: "refused Bearer … with …" })
  expect(leaked.message).not.toContain(jwt)
  expect(leaked.message).not.toContain("s3cr3t-value")
  expect((await failed("x".repeat(400))).message).toBe("x".repeat(200) + "…")

  // the account's own access token, were a reply to echo it, is masked too
  const mine = { ...auth, access: "at-1234567890" }
  serve({ "/v2/billing/meter/checkin-activity-status": () => new Response("token at-1234567890 refused", { status: 403 }) })
  expect(await checkinOf(WorkBuddyAuthPlugin, mine)).toEqual({ outcome: "failed", message: "token … refused" })
})

test("WorkBuddy AI checks in through its own /v2 meter, as China does", async () => {
  // WorkBuddy AI 5.12.5 (2026-12-15) turned the China build's check-in on
  // (product.json DisableCheckin false); its desktop asks the same two /v2
  // paths on www.workbuddy.ai (plugins#2538)
  const calls = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, today_checked_in: false, daily_credit: 25 }),
    "/v2/billing/meter/daily-checkin": () => ok({ credit: 25, streak_days: 1 }),
  })
  const auth = { type: "oauth", access: "at", refresh: "r", expires: later(), uid: "u", domain: "" }
  expect(await checkinOf(WorkBuddyAIAuthPlugin, auth)).toEqual({ outcome: "claimed", credit: 25, streak: 1 })
  expect(calls.map((c) => c.url.origin + c.url.pathname)).toEqual([
    "https://www.workbuddy.ai/v2/billing/meter/checkin-activity-status",
    "https://www.workbuddy.ai/v2/billing/meter/daily-checkin",
  ])
  const c = calls[1]
  expect(c.init.method).toBe("POST")
  expect(c.init.body).toBe("{}")
  expect(c.headers.get("authorization")).toBe("Bearer at")
  expect(c.headers.get("x-user-id")).toBe("u")
  // from 5.12.0 both check-in calls carry the desktop's Electron user
  // agent (plugins#2732), not the WorkBuddy/<app> of its credit reads
  const electron = (os) => `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddyAI/5.12.5 workbuddy-ai/5.12.5 Chrome/138.0.7204.251 Electron/37.10.3 Safari/537.36`
  const agent = electron(process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "Windows NT 10.0; Win64; x64")
  expect(calls.map((c) => c.headers.get("user-agent"))).toEqual([agent, agent])
  expect(c.headers.get("accept-language")).toBe(null)

  // a day already in is done, with no claim
  const again = serve({ "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, today_checked_in: true, today_credit: 25 }) })
  expect(await checkinOf(WorkBuddyAIAuthPlugin, auth)).toEqual({ outcome: "done", credit: 25 })
  expect(again).toHaveLength(1)

  // a claim turned away 401 while the credits read names the AI build
  const refused = serve({
    "/v2/billing/meter/checkin-activity-status": () => ok({ active: true, todayCheckedIn: false }),
    "/v2/billing/meter/daily-checkin": () => new Response("", { status: 401 }),
    "/billing/meter/get-user-resource-summary": () => ok({}),
  })
  expect(await checkinOf(WorkBuddyAIAuthPlugin, auth)).toEqual({ outcome: "ineligible", message: "WorkBuddy AI's check-in takes WorkBuddy AI's own app" })
  // the credits read is the desktop's: WorkBuddy/<app>, in English
  const read = refused.find((c) => c.url.pathname === "/billing/meter/get-user-resource-summary")
  expect(read.headers.get("user-agent")).toBe("WorkBuddy/5.12.5")
  expect(read.headers.get("accept-language")).toBe("en")
})

test("a WorkBuddy AI API key is ineligible, and nothing is asked", async () => {
  const calls = serve({})
  const got = await checkinOf(WorkBuddyAIAuthPlugin, { type: "api", key: "ck_test" })
  expect(got.outcome).toBe("ineligible")
  expect(calls).toHaveLength(0)
})

test("an API key account is ineligible, and nothing is asked", async () => {
  // a key reads no credits, so a failed answer would only be asked again
  // every 30 minutes all day
  const calls = serve({})
  const got = await checkinOf(WorkBuddyAuthPlugin, { type: "api", key: "ck_test" })
  expect(got.outcome).toBe("ineligible")
  expect(calls).toHaveLength(0)
})
