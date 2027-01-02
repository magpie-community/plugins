// The plan named beside the quotas is the plan page's, not the usage
// envelope's userType (#3247): qoder.com says personal_standard there for a
// paid personal_lite account, which the card showed as "Free".
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const PLAN = "/api/v2/user/plan"
const USAGE = "/sash/api/v2/me/usage"
const json = (v, status = 200) => new Response(JSON.stringify(v), { status })
const envelope = (userType) => ({
  displayMode: "qoder",
  qoderUsage: { userType, userQuota: { total: 1000, used: 400, remaining: 600, unit: "credits" } },
})

const account = () => ({
  type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000,
  accountId: "one@x", uid: "u1", deviceToken: "dt", deviceRefresh: "drt",
})

// card is the usage hook over a fake Qoder: `serve` answers the plan page and
// the usage envelope, `seen` counts the paths asked, and `again`/`renewed`
// stand in for signing in again and for a token renewed.
async function card(serve, make = QoderAuthPlugin) {
  let auth = account()
  const seen = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    seen.push(u.pathname)
    return serve(u, init)
  }
  const hooks = await make({ client: { auth: { set: async ({ body }) => (auth = body) } } })
  return {
    usage: () => hooks.auth.usage(async () => auth),
    seen,
    plans: () => seen.filter((path) => path === PLAN),
    renewed: () => (auth = { ...auth, access: "jt-two", refresh: "rt-two" }),
    again: () => (auth = { ...auth, deviceToken: "dt-new", deviceRefresh: "drt-new" }),
  }
}

test("the plan beside the quotas is the plan page's, not the usage's userType", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return json({ user_type: "personal_lite", is_personal_version: true })
    if (u.pathname === USAGE) return json(envelope("personal_standard"))
    return new Response("", { status: 404 })
  })
  const out = await p.usage()
  expect(out.plan).toBe("personal_lite")
  expect(out.windows.length).toBeGreaterThan(0)
  expect(out.error).toBeUndefined()
  expect(p.plans()).toEqual([PLAN])
})

test("a free account is still Free, both pages naming it", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return json({ user_type: "personal_standard", is_personal_version: true })
    if (u.pathname === USAGE) return json(envelope("personal_standard"))
    return new Response("", { status: 404 })
  })
  expect((await p.usage()).plan).toBe("Free")
})

// The plan is what #3247 asked for; the quotas are the read's own answer, so
// a plan page that doesn't answer takes nothing with it.
test("a plan page that can't be read keeps the usage's word and the quotas stand", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return new Response("", { status: 500 })
    if (u.pathname === USAGE) return json(envelope("personal_professional"))
    return new Response("", { status: 404 })
  })
  const out = await p.usage()
  expect(out.error).toBeUndefined()
  expect(out.plan).toBe("personal_professional")
  expect(out.windows.length).toBeGreaterThan(0)
})

// The quotas were just read with this token, so a plan page that refuses it is
// saying nothing about the sign-in: no device token is rotated for it, and
// the next usage reads don't ask it again at once.
test("a plan page that refuses the token rotates nothing and isn't asked at every read", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return new Response("", { status: 401 })
    if (u.pathname === USAGE) return json(envelope("personal_professional"))
    if (u.pathname === "/api/v1/deviceToken/refresh") return json({ token: "dt2", refresh_token: "drt2" })
    return new Response("", { status: 404 })
  })
  for (let i = 0; i < 3; i++) expect((await p.usage()).plan).toBe("personal_professional")
  expect(p.seen.filter((path) => path.includes("deviceToken"))).toEqual([])
  expect(p.plans()).toHaveLength(1)
})

// A plan page that never answers holds the quotas up for a few seconds only.
test("a plan page that hangs is given up on after five seconds", async () => {
  const waits = []
  const timeout = AbortSignal.timeout
  AbortSignal.timeout = (ms) => (waits.push(ms), timeout.call(AbortSignal, ms))
  try {
    const p = await card((u) => {
      if (u.pathname === PLAN) return json({ user_type: "personal_lite" })
      if (u.pathname === USAGE) return json(envelope("personal_standard"))
      return new Response("", { status: 404 })
    })
    waits.length = 0
    expect((await p.usage()).plan).toBe("personal_lite")
    expect(waits[p.seen.indexOf(PLAN)]).toBe(5_000)
  } finally {
    AbortSignal.timeout = timeout
  }
})

// The usage read runs often, so the plan is asked once per sign-in for an
// hour — as cursor's GetPlanInfo cache is (packages/cursor/index.mjs:594).
test("the plan is asked once for a sign-in, and again for the next one", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return json({ user_type: "personal_lite", is_personal_version: true })
    if (u.pathname === USAGE) return json(envelope("personal_standard"))
    return new Response("", { status: 404 })
  })
  expect((await p.usage()).plan).toBe("personal_lite")
  expect((await p.usage()).plan).toBe("personal_lite")
  expect(p.plans()).toHaveLength(1)
  // a token renewed is the same sign-in: nothing to ask again
  p.renewed()
  expect((await p.usage()).plan).toBe("personal_lite")
  expect(p.plans()).toHaveLength(1)
  // signed in again, on another device token: the plan is asked again, as the
  // account's subscription can have changed while it was signed out
  p.again()
  expect((await p.usage()).plan).toBe("personal_lite")
  expect(p.plans()).toHaveLength(2)
})

// A plan read that failed is no reason to lose the plan the card had: the
// remembered word is kept while it is remembered.
test("a plan page that starts failing keeps the plan it gave", async () => {
  let ok = true
  const p = await card((u) => {
    if (u.pathname === PLAN) return ok ? json({ user_type: "personal_ultra", is_personal_version: true }) : new Response("", { status: 500 })
    if (u.pathname === USAGE) return json(envelope("personal_standard"))
    return new Response("", { status: 404 })
  })
  expect((await p.usage()).plan).toBe("personal_ultra")
  ok = false
  const second = await p.usage()
  expect(second.plan).toBe("personal_ultra")
  expect(second.windows.length).toBeGreaterThan(0)
})

test("Qoder CN is named by its own plan page too", async () => {
  const p = await card((u) => {
    if (u.pathname === PLAN) return json({ user_type: "personal_professional", is_personal_version: true })
    if (u.pathname === USAGE) return json(envelope("personal_standard"))
    return new Response("", { status: 404 })
  }, QoderCNAuthPlugin)
  const out = await p.usage()
  expect(out.plan).toBe("personal_professional")
  expect(p.plans()).toEqual([PLAN])
})

// An Enterprise card names its plan itself and was never in #3247.
const ENTERPRISE = { displayMode: "enterprise", enterpriseUsage: { detailUrl: "https://example.org/billing", openMode: "web" } }
const QUOTA = {
  userId: "u1", userType: "teams", usageType: "credits", isQuotaExceeded: false, expiresAt: 1790812800,
  userQuota: { total: 0, used: 0, remaining: 0, unit: "credits" },
  orgResourcePackage: { cap: 1000, used: 45, remaining: 955, unit: "credits" },
}

test("an Enterprise card names its own plan and reads no plan page", async () => {
  const p = await card((u) => {
    if (u.pathname === USAGE) return json(ENTERPRISE)
    if (u.pathname === "/api/v2/quota/usage") return json(QUOTA)
    if (u.pathname.endsWith("/model/list")) return json({ app: [] })
    return new Response("", { status: 404 })
  })
  const out = await p.usage()
  expect(out.plan).toBe("Enterprise")
  expect(p.plans()).toEqual([])
})
