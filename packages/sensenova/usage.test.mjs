// The credit pools: what the console's pool-usage answers, as magpie's
// usage windows. Everything runs against the local fake.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { SenseNovaAuthPlugin } from "./index.mjs"
import { fakeSenseNova, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

// the token endpoint's own path, as the fake registers it
const TOKEN_PATH = "/oauth2/token"
const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, accountId: "yiheng13" }

const pool = (over = {}) => ({
  name: "通用积分池",
  pool_type: "default",
  model_ids: ["glm-5.2"],
  window_5h: { limit: "120000", used: "39657.43456", remaining: "80342.56544", reset_at: "1730000000" },
  window_7d: { limit: "1200000", used: "237942.98928", remaining: "962057.01072", reset_at: "1731000000" },
  grant_balance: "12733.76104",
  nearest_grant_expiry: "2000000000",
  ...over,
})

async function usage() {
  const plugin = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  return plugin.auth.usage(async () => auth)
}

test("a pool's windows are the card's windows: the spent share, the count and the reset", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    expect(r.headers.get("authorization")).toBe("Bearer tok")
    return json({ plan: { id: "free", name: "Free Plan" }, pools: [pool()] })
  })
  const u = await usage()
  expect(u.plan).toBe("Free Plan")
  expect(u.user).toBe("yiheng13")
  const w = u.windows.find((x) => x.name.endsWith("5 hours"))
  expect(w.used).toBeCloseTo(33.05, 1) // the SPENT share: 39657.43 / 120000
  expect(w.amount).toBe(39657.43)
  expect(w.limit).toBe(120000)
  expect(w.unit).toBe("credits")
  expect(w.display).toBe("39657.43 / 120000")
  expect(w.resetsAt).toBe(new Date(1730000000 * 1000).toISOString())
  expect(w.name).toBe("通用积分池 · 5 hours")
})

test("the default pool's two windows come first, a dedicated pool's after them", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({
      plan: { name: "Free Plan" },
      pools: [
        pool({ name: "Flash-Lite积分池", pool_type: "dedicated", window_5h: { limit: "120000", used: "897.29", remaining: "119102.71", reset_at: "1730000000" }, grant_balance: undefined }),
        pool(),
      ],
    }),
  )
  const u = await usage()
  // the GUI draws the first two windows as meters: the default pool's own
  expect(u.windows[0].name).toStartWith("通用积分池")
  expect(u.windows[1].name).toBe("通用积分池 · 7 days")
  expect(u.windows.slice(2).map((w) => w.name)).toEqual(["Flash-Lite积分池 · 5 hours", "Flash-Lite积分池 · 7 days"])
})

test("a grant is a balance that expires, told as the account's balance", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ plan: { name: "Free Plan" }, pools: [pool()] }))
  const u = await usage()
  // the GUI draws a usage balance as its own chip, styled for a short figure:
  // the number in magpie's own countFormat (separators, ≤ 2 decimals), in the
  // console's own word, the expiry beside it — the expiry is the credits',
  // not the plan's, so it never goes near the head's plan-term slot. 2000000000
  // is 2033-05-18 UTC, a year apart from any run date, so the full date shows
  expect(u.balance).toBe("12,733.76 积分 · 2033-05-18 到期")
  expect(u.windows.some((w) => w.name.includes("grants"))).toBe(false)
})

test("a grant expiring this year tells the month and day alone", async () => {
  f = fakeSenseNova()
  // two days out: this year or the next by a hair, both shapes legal
  const soon = String(Math.floor(Date.now() / 1000) + 2 * 86400)
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ plan: { name: "Free Plan" }, pools: [pool({ nearest_grant_expiry: soon })] }))
  const u = await usage()
  expect(u.balance).toMatch(/^12,733\.76 积分 · (?:\d{4}-)?\d{2}-\d{2} 到期$/)
})

test("several granted pools add up, and the earliest expiry is the one told", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({
      plan: { name: "Free Plan" },
      pools: [
        pool({ grant_balance: "100", nearest_grant_expiry: "2100000000" }),
        pool({ name: "Flash-Lite积分池", pool_type: "dedicated", grant_balance: "50.5", nearest_grant_expiry: "2000000000" }),
      ],
    }),
  )
  const u = await usage()
  expect(u.balance).toBe("150.5 积分 · 2033-05-18 到期")
})

test("a grant with no expiry is a balance alone", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({ plan: { name: "Free Plan" }, pools: [pool({ nearest_grant_expiry: "0" })] }),
  )
  const u = await usage()
  expect(u.balance).toBe("12,733.76 积分")
})

test("a pool with no window of its own is left out", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({
      plan: { name: "Free Plan" },
      pools: [pool({ window_5h: undefined, window_7d: undefined, grant_balance: undefined, nearest_grant_expiry: undefined })],
    }),
  )
  const u = await usage()
  expect(u.windows).toEqual([])
})

test("a pool the console reports no limit for is skipped", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({ plan: { name: "Free Plan" }, pools: [pool({ window_5h: { limit: "0", used: "0" } })] }),
  )
  const u = await usage()
  expect(u.windows.some((x) => x.name.endsWith("5 hours"))).toBe(false)
})

test("the console refusing the token is an error, not an empty card", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ code: 16, message: "Unauthenticated" }, 401))
  f.route("POST /oauth2/token", () => json({ error: "invalid_grant" }, 400))
  const u = await usage()
  expect(u.error).toContain("sign in again")
  expect(u.signIn).toBe("expired")
})

test("a token the console refuses is renewed and the read tried again", async () => {
  f = fakeSenseNova()
  let calls = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    calls++
    if (r.headers.get("authorization") === "Bearer tok") return json({ code: 16 }, 401)
    return json({ plan: { name: "Free Plan" }, pools: [pool()] })
  })
  f.route("POST /oauth2/token", () => json({ access_token: "tok2", refresh_token: "r2", expires_in: 3600 }))
  const u = await usage()
  expect(u.error).toBeUndefined()
  expect(u.plan).toBe("Free Plan")
  expect(calls).toBe(2) // refused, renewed, tried again
})

test("a 403 from the console is renewed like a 401", async () => {
  // the console refuses an expired session with 401 or 403; a 403 that is
  // not renewed leaves the credit read broken until the host renews on its
  // own, and the account's own renewal is what keeps the sign-in alive
  f = fakeSenseNova()
  let calls = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    calls++
    if (r.headers.get("authorization") === "Bearer tok") return json({ code: 16 }, 403)
    return json({ plan: { name: "Free Plan" }, pools: [pool()] })
  })
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "tok2", refresh_token: "r2", expires_in: 3600 }))
  const u = await usage()
  expect(u.error).toBeUndefined()
  expect(u.signIn).toBe("renewed")
  expect(calls).toBe(2) // refused, renewed, tried again
})

test("a 403 a renewed token gets too renews nothing more until a read passes", async () => {
  // a 403 for another reason than the token (an account the console bars):
  // renewed at each read, it would spend a refresh token every time
  f = fakeSenseNova()
  let barredNow = true
  let renewals = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    barredNow || r.headers.get("authorization") === "Bearer spent"
      ? json({ code: 7 }, barredNow ? 403 : 401)
      : json({ plan: { name: "Free Plan" }, pools: [pool()] }),
  )
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "tok" + ++renewals, refresh_token: "r" + renewals, expires_in: 3600 }))
  let saved = { type: "oauth", access: "tok", refresh: "r0", expires: Date.now() + 3600_000, accountId: "yiheng13" }
  const plugin = await SenseNovaAuthPlugin({ client: { auth: { set: async ({ body }) => void (saved = body) } } })
  const read = () => plugin.auth.usage(async () => saved)
  for (let i = 0; i < 3; i++) {
    const u = await read()
    expect(u.signIn).toBe("kept")
    expect(u.error).toContain("403")
  }
  expect(renewals).toBe(1)
  // a 401 is still renewed: the token itself is refused then
  barredNow = false
  saved = { ...saved, access: "spent" }
  expect((await read()).signIn).toBe("renewed")
  expect(renewals).toBe(2)
})

test("unnamed accounts do not share the barred set entry", async () => {
  f = fakeSenseNova()
  let renewals = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    const authz = r.headers.get("authorization")
    if (authz === "Bearer tok-b") return json({ plan: { name: "P" }, pools: [pool()] })
    return json({ code: 7 }, 403)
  })
  f.route("POST " + TOKEN_PATH, (r) => {
    renewals++
    return json({ access_token: r.form?.refresh_token === "r-a" ? "tok-a" : "tok-b", refresh_token: `rn-${renewals}`, expires_in: 3600 })
  })
  const acctA = { type: "oauth", access: "old-a", refresh: "r-a", expires: Date.now() + 3600_000 }
  const acctB = { type: "oauth", access: "old-b", refresh: "r-b", expires: Date.now() + 3600_000 }
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  // First unnamed account hits 403 even after renewing
  const uA = await p.auth.usage(async () => acctA)
  expect(uA.signIn).toBe("kept")
  expect(renewals).toBe(1)
  // Second unnamed account must still be allowed to renew on 403
  const uB = await p.auth.usage(async () => acctB)
  expect(uB.signIn).toBe("renewed")
  expect(renewals).toBe(2)
})

test("a session the console ended says why, and that the plugin keeps no password", async () => {
  // the platform ended the session: the account has to sign in again, and
  // the message says so, with what to do (the plugin keeps no password, so
  // it cannot sign in by itself; the browser sign-in renews itself)
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ code: 16, message: "Unauthenticated" }, 401))
  f.route("POST " + TOKEN_PATH, () => json({ error: "invalid_grant" }, 400))
  const u = await usage()
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("sign in again")
  expect(u.error).toContain("keeps no password")
})

test("a sign-in with no refresh token says the session cannot renew", async () => {
  // an account saved without a refresh token (a password sign-in the
  // console gave no refresh token to) reads the credits until the access
  // token's end and then cannot renew: the message says that, not a bare
  // "sign in again"
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ code: 16 }, 401))
  const plugin = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const u = await plugin.auth.usage(async () => ({
    type: "oauth",
    access: "tok",
    expires: Date.now() + 3600_000,
    accountId: "yiheng13",
  }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("cannot renew")
})

test("not signed in says so", async () => {
  const plugin = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const u = await plugin.auth.usage(async () => ({ type: "oauth" }))
  expect(u.error).toBe("not signed in")
})

test("usage spends a renewal that already landed instead of its own refresh token", async () => {
  // the host renews under its own lock ahead of expiry; if one lands while a
  // usage read is in flight, that renewal's token is the one to use, and the
  // refresh token this account holds must stay unspent — Hydra spends it once
  f = fakeSenseNova()
  let spent = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer old" ? json({}, 401) : json({ plan: { name: "P" }, pools: [] }))
  f.route("POST " + TOKEN_PATH, () => (spent++, json({ access_token: "mine", refresh_token: "r3" })))
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  let n = 0
  const u = await p.auth.usage(async () => (n++ === 0
    ? { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3 }
    : { type: "oauth", access: "theirs", refresh: "r2", expires: Date.now() + 3600e3 }))
  expect(u.signIn).toBe("renewed")
  expect(spent).toBe(0)
})

test("a renewal that can't be saved is not reported as renewed", async () => {
  // an unsaved pair is no recovery: the next host would spend a refresh token
  // that is already spent, so this reads as a failure and nothing is claimed
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer old" ? json({}, 401) : json({ plan: { name: "P" }, pools: [] }))
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "new", refresh_token: "r2" }))
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => { throw new Error("disk") } } } })
  const u = await p.auth.usage(async () => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3 }))
  expect(u.error).toContain("could not be saved")
  expect(u.signIn).not.toBe("renewed")
})

test("a renewal refused as spent while another process saves its own reads with theirs, not expired (plugins#1909)", async () => {
  f = fakeSenseNova()
  let spent = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer theirs" ? json({ plan: { name: "P" }, pools: [pool()] }) : json({ code: 16 }, 401))
  // another process of magpie's spent r1 a moment before this one
  f.route("POST " + TOKEN_PATH, () => (spent++, json({ error: "invalid_grant", error_description: "The provided authorization grant is invalid" }, 400)))
  let stored = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3, accountId: "yiheng13" }
  const sets = []
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async ({ body }) => { sets.push(body); stored = body } } } })
  // and saves what it got ~300ms later
  const t = setTimeout(() => (stored = { ...stored, access: "theirs", refresh: "r2" }), 300)
  try {
    const u = await p.auth.usage(async () => stored)
    expect(u.error).toBeUndefined()
    expect(u.signIn).not.toBe("expired")
    expect(u.plan).toBe("P")
    expect(spent).toBe(1)
    expect(sets).toEqual([])
  } finally {
    clearTimeout(t)
  }
})

test("a renewal whose save fails is tried three times, logged, and saved at the next use (plugins#1909)", async () => {
  f = fakeSenseNova()
  let spent = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer tok2" ? json({ plan: { name: "P" }, pools: [pool()] }) : json({ code: 16 }, 401))
  f.route("POST " + TOKEN_PATH, () => (spent++, json({ access_token: "tok2", refresh_token: "r2", expires_in: 3600 })))
  let stored = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3, accountId: "yiheng13" }
  const sets = []
  const logs = []
  let tries = 0
  let busy = true
  const client = {
    app: { log: async ({ body }) => logs.push(body) },
    auth: {
      set: async ({ body }) => {
        tries++
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        sets.push(body)
        stored = body
      },
    },
  }
  const p = await SenseNovaAuthPlugin({ client })
  const getAuth = async () => stored
  const u1 = await p.auth.usage(getAuth)
  expect(u1.signIn).not.toBe("renewed")
  expect(tries).toBe(3)
  expect(logs.length).toBe(1)
  expect(logs[0]).toMatchObject({ service: "sensenova-token-plan", level: "error" })
  expect(logs[0].message).toContain("EBUSY")
  // the store still holds the spent token
  expect(stored.refresh).toBe("r1")
  expect(sets).toEqual([])
  // the store works again: the next use saves the renewal, once, and reads with it
  busy = false
  const u2 = await p.auth.usage(getAuth)
  expect(u2.error).toBeUndefined()
  expect(u2.plan).toBe("P")
  expect(sets.length).toBe(1)
  expect(sets[0]).toMatchObject({ type: "oauth", access: "tok2", refresh: "r2", accountId: "yiheng13" })
  const u3 = await p.auth.usage(getAuth)
  expect(u3.error).toBeUndefined()
  expect(sets.length).toBe(1)
  expect(spent).toBe(1)
  expect(logs.length).toBe(1)
})

test("auth.refresh given the spent token after a renewal whose save failed hands over that renewal, not a second spend (plugins#1909)", async () => {
  f = fakeSenseNova()
  let spent = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer tok2" ? json({ plan: { name: "P" }, pools: [pool()] }) : json({ code: 16 }, 401))
  // r1 is spent after the first
  f.route("POST " + TOKEN_PATH, () =>
    ++spent > 1
      ? json({ error: "invalid_grant", error_description: "The provided authorization grant is invalid" }, 400)
      : json({ access_token: "tok2", refresh_token: "r2", expires_in: 3600 }))
  let stored = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3, accountId: "yiheng13" }
  const sets = []
  let busy = true
  const client = {
    app: { log: async () => {} },
    auth: {
      set: async ({ body }) => {
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        sets.push(body)
        stored = body
      },
    },
  }
  const p = await SenseNovaAuthPlugin({ client })
  const getAuth = async () => stored
  await p.auth.usage(getAuth)
  expect(stored.refresh).toBe("r1")
  busy = false
  // magpie renews the stored sign-in, which still holds the spent token
  const got = await p.auth.refresh({ ...stored })
  expect(got).toMatchObject({ access: "tok2", refresh: "r2" })
  expect(spent).toBe(1)
  // magpie saves what it gave; the renewal isn't saved again after
  stored = { ...stored, ...got }
  const u = await p.auth.usage(getAuth)
  expect(u.error).toBeUndefined()
  expect(u.plan).toBe("P")
  expect(sets).toEqual([])
  expect(spent).toBe(1)
})

test("an invalid_grant in auth.refresh clears any unsaved renewal for that refresh token", async () => {
  f = fakeSenseNova()
  let spent = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ code: 16 }, 401))
  f.route("POST " + TOKEN_PATH, (r) => {
    spent++
    if (r.form?.refresh_token === "r1") {
      return json({ access_token: "tok2", refresh_token: "r2", expires_in: 60 })
    }
    return json({ error: "invalid_grant" }, 400)
  })
  let stored = {
    type: "oauth",
    access: "old",
    refresh: "r1",
    expires: Date.now() + 1000,
    accountId: "yiheng13",
    apiKey: "sk-keep-me",
  }
  const sets = []
  let busy = true
  const client = {
    app: { log: async () => {} },
    auth: {
      set: async ({ body }) => {
        if (busy) throw new Error("EBUSY")
        sets.push(body)
        stored = body
      },
    },
  }
  const p = await SenseNovaAuthPlugin({ client })
  // usage renews r1 -> { tok2, r2 }, but save fails so unsaved keeps r1 -> { tok2, r2 }
  await p.auth.usage(async () => stored)
  expect(spent).toBe(1)
  // r2 is near expiry (expires_in: 60 < EARLY_MS), so auth.refresh spends r2 and gets invalid_grant
  expect(await p.auth.refresh({ ...stored })).toBeUndefined()
  expect(spent).toBe(2)
  // store is writable again; usage must not write back the dead { tok2, r2 }
  busy = false
  const u = await p.auth.usage(async () => stored)
  expect(u.signIn).toBe("kept")
  expect(sets).toEqual([])
})

test("an ended OAuth session with a usable API key returns kept and stops retrying the dead refresh token", async () => {
  f = fakeSenseNova()
  let tokenCalls = 0
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) =>
    r.headers.get("authorization") === "Bearer fresh-tok"
      ? json({ plan: { name: "Free Plan" }, pools: [pool()] })
      : json({ code: 16, message: "Unauthenticated" }, 401),
  )
  f.route("POST " + TOKEN_PATH, (r) => {
    tokenCalls++
    if (r.form?.refresh_token === "dead-r") return json({ error: "invalid_grant" }, 400)
    return json({ access_token: "fresh-tok", refresh_token: "fresh-r2", expires_in: 3600 })
  })
  let saved = {
    type: "oauth",
    access: "old-tok",
    refresh: "dead-r",
    expires: Date.now() + 3600_000,
    accountId: "yiheng13",
    apiKey: "sk-still-works",
  }
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async ({ body }) => void (saved = body) } } })
  const u1 = await p.auth.usage(async () => saved)
  expect(u1.signIn).toBe("kept")
  expect(u1.error).toContain("API key")
  expect(tokenCalls).toBe(1)
  // Repeating usage with the same dead token does not hit /oauth2/token again
  const u2 = await p.auth.usage(async () => saved)
  expect(u2.signIn).toBe("kept")
  expect(tokenCalls).toBe(1)
  // Re-signing in with a new refresh token resumes quota reads
  saved = { ...saved, access: "fresh-tok", refresh: "fresh-r" }
  const u3 = await p.auth.usage(async () => saved)
  expect(u3.error).toBeUndefined()
  expect(u3.plan).toBe("Free Plan")
})

test("a sign-in with no refresh token but a usable API key stays kept", async () => {
  f = fakeSenseNova()
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () => json({ code: 16 }, 401))
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const u = await p.auth.usage(async () => ({
    type: "oauth",
    access: "tok",
    expires: Date.now() + 3600_000,
    accountId: "yiheng13",
    apiKey: "sk-still-works",
  }))
  expect(u.signIn).toBe("kept")
  expect(u.error).toContain("no refresh token")
  expect(u.error).toContain("API key")
})
