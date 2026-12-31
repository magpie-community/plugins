// The quota magpie shows comes from DescribeUserBillingStatus's usageStats.
// Since 2026-12-09 the monthly AI credits are the ai_credits row; older
// responses only carry the legacy hunyuan_ai allowance. The other rows there
// (session sharing, secrets, space) are unrelated, and reporting one of
// them as the AI window would show a number that never moves.
import { afterEach, expect, test } from "bun:test"
import { OrcaTermAuthPlugin } from "./index.mjs"

// The suite fires far more than the account's ten-a-minute budget; lift the
// pacer so these tests measure the plugin, not the limiter.
process.env.ORCATERM_NO_PACE = "1"


const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const usage = async (reply) => {
  globalThis.fetch = async () => reply()
  const hooks = await OrcaTermAuthPlugin({ client: { app: { log: () => {} } } })
  return hooks.auth.usage(async () => ({ type: "api", key: "uin=o1234567890; skey=deadbeef" }))
}

const billing = (usageStats) =>
  new Response(JSON.stringify({ data: { Response: { roleType: "basic", usageStats } } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

test("the legacy hunyuan_ai allowance is reported when ai_credits is absent", async () => {
  const u = await usage(() =>
    billing([
      { feature: "session_share", quotaLimit: -1, quotaUsed: 0 },
      { feature: "hunyuan_ai", quotaLimit: 1000, quotaUsed: 370 },
    ]),
  )
  expect(u.windows).toHaveLength(1)
  expect(u.windows[0].name).toBe("AI Q&A")
  expect(u.windows[0].amount).toBe(370)
  expect(u.windows[0].limit).toBe(1000)
  expect(u.windows[0].used).toBe(37)
  expect(u.plan).toContain("basic")
})

test("the monthly AI credits window wins over the legacy hunyuan_ai allowance", async () => {
  const u = await usage(() =>
    billing([
      { feature: "session_share", quotaLimit: -1, quotaUsed: 0 },
      {
        feature: "hunyuan_ai",
        quotaLimit: 6000,
        quotaUsed: 0,
        quotaStartDate: "2026-12-15T16:23:25.000Z",
        quotaEndDate: "2027-01-15T16:23:25.000Z",
      },
      {
        feature: "ai_credits",
        quotaLimit: 3000,
        quotaUsed: 120,
        quotaStartDate: "2026-12-15T16:23:25.000Z",
        quotaEndDate: "2026-12-15T16:23:25.000Z",
      },
    ]),
  )
  expect(u.windows).toHaveLength(1)
  expect(u.windows[0].name).toBe("AI 积分")
  expect(u.windows[0].amount).toBe(120)
  expect(u.windows[0].limit).toBe(3000)
  expect(u.windows[0].used).toBe(4)
  expect(u.windows[0].unit).toBe("积分/月")
  expect(u.windows[0].resetsAt).toBe("2027-01-15T16:23:25.000Z")
  expect(u.windows[0].span).toBe(31 * 24 * 60 * 60)
})

// The unrelated rows must not be shown: session sharing's -1 limit would
// read as an exhausted account.
test("rows that are not the AI allowance are left out", async () => {
  const u = await usage(() =>
    billing([
      { feature: "session_share", quotaLimit: -1, quotaUsed: 0 },
      { feature: "secret", quotaLimit: 5, quotaUsed: 1 },
    ]),
  )
  expect(u.windows).toHaveLength(0)
  expect(u.error).toBeTruthy()
})

// A refusal here is the sign-in's, and magpie should mark the account
// rather than keep asking it for quota.
test("a refused quota read marks the sign-in", async () => {
  const u = await usage(
    () =>
      new Response(JSON.stringify({ data: { Response: { Error: { Code: "VERIFY_SKEY_UIN_FAILED" } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  )
  expect(u.signIn).toBe("expired")
  expect(u.windows).toEqual([])
})

// Reading quota must never throw: a broken answer would take down the
// account card instead of just leaving the number out.
test("an unreadable answer becomes an error string, not a throw", async () => {
  const u = await usage(() => new Response("not json", { status: 200 }))
  expect(typeof u.error).toBe("string")
  expect(u.windows).toEqual([])
})

const oauthToken = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url")}.${Buffer.from('{"userId":"test-user","providerUsername":"QR tester"}').toString("base64url")}.FAKE_SIGNATURE_ONLY`

test("QR accounts read quota using ot_session only on orcaterm.com", async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init })
    const action = JSON.parse(init.body).action
    if (action === "GetUserInfo") return new Response(JSON.stringify({ data: { Response: { nickName: "QR tester" } } }))
    return billing([{ feature: "hunyuan_ai", quotaLimit: 1000, quotaUsed: 0, quotaEndDate: "2026-11-21T16:00:00.000Z" }])
  }
  const hooks = await OrcaTermAuthPlugin()
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: oauthToken }))
  expect(u.windows).toHaveLength(1)
  expect(u.windows[0].amount).toBe(0)
  expect(u.windows[0].limit).toBe(1000)
  expect(u.windows[0].resetsAt).toBe("2026-11-21T16:00:00.000Z")
  expect(u.user).toBe("QR tester")
  expect(seen).toHaveLength(2)
  for (const { url, init } of seen) {
    expect(new URL(url).origin).toBe("https://orcaterm.com")
    expect(new URL(url).pathname).toBe("/cgi/api")
    expect(url.includes(oauthToken)).toBe(false)
    const h = new Headers(init.headers)
    expect(h.get("cookie")).toBe(`ot_session=${oauthToken}`)
    expect(h.get("authorization")).toBeNull()
    expect(h.get("x-csrfcode")).toBeNull()
    expect(init.redirect).toBe("error")
  }
})

test("an explicitly refused OAuth quota read marks that account expired", async () => {
  const seen = []
  globalThis.fetch = async url => {
    seen.push(new URL(url).origin)
    return new Response(JSON.stringify({ data: { Response: { Error: { Code: "VERIFY_USER_FAILED" } } } }))
  }
  const hooks = await OrcaTermAuthPlugin()
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: oauthToken }))
  expect(u.signIn).toBe("expired")
  expect(u.windows).toEqual([])
  expect(seen).toEqual(["https://orcaterm.com"])
})

test("OAuth identity lookup failure preserves the token's display name", async () => {
  globalThis.fetch = async (url, init) => {
    if (JSON.parse(init.body).action === "GetUserInfo") throw new Error("identity unavailable")
    return billing([{ feature: "hunyuan_ai", quotaLimit: 1000, quotaUsed: 10 }])
  }
  const hooks = await OrcaTermAuthPlugin()
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: oauthToken }))
  expect(u.user).toBe("QR tester")
  expect(u.windows[0].amount).toBe(10)
})
