// The silent renewal's holds: a renewal that fails doesn't open the headless
// browser again with the next credit read. AlanWang1027713 on X: once the
// console's SSO session had ended, every read opened Chrome (23 launches in
// 40 minutes, four crash reports). The renewal here is a fake that counts
// launches, and the clock is held, so nothing waits and no browser runs.
import "./nonet.mjs"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { InkStoneAuthPlugin } from "./index.mjs"
import { fakeInkStone, jwtOf, ok, poolUsageFixture, packagesFixture } from "./fake.mjs"

const T0 = Date.UTC(2026, 11, 3, 1, 0, 0)
const MIN = 60_000
const token = (expMs, who = "a") => jwtOf({ exp: Math.floor(expMs / 1000), who })

// no real profile is ever reached, even if the hook were not taken
let savedProfile
beforeAll(() => {
  savedProfile = process.env.MAGPIE_INKSTONE_PROFILE
  process.env.MAGPIE_INKSTONE_PROFILE = join(tmpdir(), `inkstone-no-profile-${process.pid}`)
})
afterAll(() => {
  if (savedProfile === undefined) delete process.env.MAGPIE_INKSTONE_PROFILE
  else process.env.MAGPIE_INKSTONE_PROFILE = savedProfile
})

let f
afterEach(() => {
  f?.close()
  f = undefined
})

/**
 * The plugin with a held clock and a fake renewal. answer() is what each
 * renewal brings back; launches counts them. The account is kept where
 * client.auth.set writes it, as magpie's store would.
 */
async function rig({ answer, auth, validate = () => ok({ name: "张三", phone: "12345678901" }), clientLogs }) {
  const r = { clock: T0, launches: 0, stored: structuredClone(auth), good: new Set() }
  f = fakeInkStone()
  // the console takes only the tokens a test says are good
  f.route("GET /api/tokenplan/v1/credits/balance", (req) =>
    r.good.has((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""))
      ? ok(poolUsageFixture())
      : new Response("", { status: 401 }),
  )
  f.route("GET /api/tokenplan/v1/credits/packages", () => ok(packagesFixture()))
  f.route("GET /api/tokenplan/v1/users/validate", validate)
  f.route("POST /api/tokenplan/v1/users/free-grant", () => ok({ has_received: true }))
  r.p = await InkStoneAuthPlugin(
    { client: { auth: { set: async ({ body }) => (r.stored = structuredClone(body)) }, app: { log: ({ body }) => clientLogs?.push(body?.message) } } },
    {
      now: () => r.clock,
      quotaTtlMs: 1,
      renewSession: async ({ browserPath }) => {
        r.launches++
        r.renewedBrowser = browserPath
        return answer(r)
      },
    },
  )
  r.read = () => r.p.auth.usage(async () => structuredClone(r.stored))
  r.balanceReads = () => f.seen.filter((x) => x.path === "/api/tokenplan/v1/credits/balance").length
  return r
}

const account = (uaaToken, extra = {}) => ({ type: "oauth", access: "sk-a", apiKey: "sk-a", uaaToken, username: "张三", ...extra })

test("a renewal that finds the session gone opens no browser again until the account signs in", async () => {
  const expired = token(T0 - 30 * MIN)
  const r = await rig({ auth: account(expired), answer: () => ({ token: "", reason: "gone" }) })
  for (let i = 0; i < 30; i++) {
    const u = await r.read()
    expect(u.error).toBe("console session expired; sign in again to see ink credits")
    expect(u.signIn).toBe("kept")
    r.clock += 2 * MIN
  }
  expect(r.launches).toBe(1)
  // a day later still none, and the ended token isn't sent to the console again
  const sent = r.balanceReads()
  r.clock += 24 * 60 * MIN
  expect((await r.read()).error).toContain("sign in again")
  expect(r.launches).toBe(1)
  expect(r.balanceReads()).toBe(sent)

  // the user signs in again: a new console token, and the card works
  const fresh = token(r.clock + 8 * 60 * MIN, "b")
  r.good.add(fresh)
  r.stored = account(fresh)
  const u = await r.read()
  expect(u.error).toBeUndefined()
  expect(u.balance).toBe("10 墨点 · 2 个可用包")
  // and when that one nears its end, the renewal runs again
  r.clock += 7 * 60 * MIN + 55 * MIN
  await r.read()
  expect(r.launches).toBe(2)
})

test("a pasted console token ends the hold too", async () => {
  const r = await rig({ auth: account(token(T0 - MIN)), answer: () => ({ token: "", reason: "gone" }) })
  await r.read()
  await r.read()
  expect(r.launches).toBe(1)
  // pasted: kept under metadata, as magpie's api method saves it
  const pasted = token(T0 + 5 * MIN, "c")
  r.stored = { type: "api", key: "sk-a", metadata: { apiKey: "sk-a", uaaToken: pasted } }
  await r.read()
  expect(r.launches).toBe(2)
})

test("a renewal that fails to launch waits 15 minutes, then twice as long each time, up to 4 hours", async () => {
  const r = await rig({ auth: account(token(T0 - MIN)), answer: () => ({ token: "", reason: "launch" }) })
  const launchedAt = []
  // read every 5 minutes for 16 hours
  for (let i = 0; i <= 16 * 12; i++) {
    const before = r.launches
    await r.read()
    if (r.launches > before) launchedAt.push((r.clock - T0) / MIN)
    r.clock += 5 * MIN
  }
  const gaps = launchedAt.slice(1).map((t, i) => t - launchedAt[i])
  expect(gaps.slice(0, 6)).toEqual([15, 30, 60, 120, 240, 240])
  expect(Math.max(...gaps)).toBe(240)
})

test("the 401 retry is held as well: a token the console refuses opens one browser, not one per read", async () => {
  // the token isn't near its end, so only the 401 path renews
  const refused = token(T0 + 6 * 60 * MIN)
  const r = await rig({ auth: account(refused), answer: () => ({ token: "", reason: "gone" }) })
  for (let i = 0; i < 20; i++) {
    expect((await r.read()).error).toContain("console session expired")
    r.clock += MIN
  }
  expect(r.launches).toBe(1)
})

test("the daily check-in is held by the same rule", async () => {
  const r = await rig({ auth: account(token(T0 - MIN)), answer: () => ({ token: "", reason: "offline" }) })
  for (let i = 0; i < 10; i++) {
    await r.p.auth.checkin(async () => structuredClone(r.stored))
    r.clock += MIN
  }
  expect(r.launches).toBe(1)
  r.clock += 15 * MIN
  await r.p.auth.checkin(async () => structuredClone(r.stored))
  expect(r.launches).toBe(2)
})

test("the console handing back the same token waits for that token's end, then counts the session gone", async () => {
  const same = token(T0 + 5 * MIN)
  const r = await rig({ auth: account(same), answer: () => ({ token: same, reason: "" }) })
  r.good.add(same)
  for (let i = 0; i < 4; i++) {
    expect((await r.read()).error).toBeUndefined()
    r.clock += MIN
  }
  expect(r.launches).toBe(1)
  r.clock = T0 + 5 * MIN + 1000
  r.good.delete(same)
  for (let i = 0; i < 10; i++) {
    expect((await r.read()).error).toContain("sign in again")
    r.clock += 10 * MIN
  }
  expect(r.launches).toBe(2)
})

test("a session of another account in the profile holds this account until it signs in", async () => {
  const theirs = token(T0 + 8 * 60 * MIN, "other")
  const r = await rig({
    auth: account(token(T0 - MIN)),
    answer: () => ({ token: theirs, reason: "" }),
    validate: () => ok({ name: "李四" }),
  })
  for (let i = 0; i < 10; i++) {
    await r.read()
    r.clock += 30 * MIN
  }
  expect(r.launches).toBe(1)
})

test("the mismatch message says why: a pasted account has no session of its own, a browser one was pushed out", async () => {
  const theirs = token(T0 + 8 * 60 * MIN, "other")
  const validate = () => ok({ name: "李四" })
  // pasted account (magpie keeps an api method's answers under metadata,
  // including the source we return from authorize)
  const lines1 = []
  const r1 = await rig({
    auth: { type: "api", key: "sk-a", metadata: { apiKey: "sk-a", uaaToken: token(T0 - MIN), username: "张三", source: "manual" } },
    answer: () => ({ token: theirs, reason: "" }),
    validate,
    clientLogs: lines1,
  })
  await r1.read()
  const pasteMsg = lines1.find((m) => m.includes("belongs to")) ?? ""
  expect(pasteMsg).toContain("belongs to 李四, not 张三")
  expect(pasteMsg).toContain("signed in by paste")
  // browser account: the shared profile moved on to the other account
  const lines2 = []
  const r2 = await rig({
    auth: account(token(T0 - MIN)),
    answer: () => ({ token: theirs, reason: "" }),
    validate,
    clientLogs: lines2,
  })
  await r2.read()
  const browserMsg = lines2.find((m) => m.includes("belongs to")) ?? ""
  expect(browserMsg).toContain("belongs to 李四, not 张三")
  expect(browserMsg).toContain("the shared browser profile now holds the other account's sign-in")
  expect(browserMsg).not.toContain("signed in by paste")
})

test("a renewal that works is used at once and ends any backoff", async () => {
  let n = 0
  const next = token(T0 + 8 * 60 * MIN, "renewed")
  const r = await rig({
    auth: account(token(T0 - MIN)),
    answer: () => (++n === 1 ? { token: "", reason: "launch" } : { token: next, reason: "" }),
  })
  r.good.add(next)
  await r.read()
  r.clock += 15 * MIN
  const u = await r.read()
  expect(u.error).toBeUndefined()
  expect(r.launches).toBe(2)
  expect(r.stored.uaaToken).toBe(next)
})

test("each account is held on its own", async () => {
  const r = await rig({ auth: account(token(T0 - MIN)), answer: () => ({ token: "", reason: "gone" }) })
  await r.read()
  await r.read()
  expect(r.launches).toBe(1)
  const other = { type: "oauth", access: "sk-b", apiKey: "sk-b", uaaToken: token(T0 - MIN, "b"), username: "张三" }
  await r.p.auth.usage(async () => structuredClone(other))
  expect(r.launches).toBe(2)
})

test("a sign-in in progress or no plugin browser profile opens nothing and holds nothing", async () => {
  // renewSession opened no browser for these, so the next read asks again
  let reason = "busy"
  const r = await rig({ auth: account(token(T0 - MIN)), answer: () => ({ token: "", reason }) })
  await r.read()
  const once = r.launches
  expect(once).toBeGreaterThan(0)
  await r.read()
  expect(r.launches).toBe(2 * once)
  reason = "no-profile"
  await r.read()
  await r.read()
  expect(r.launches).toBe(4 * once)
})

test("the stored browser reaches the silent renewal", async () => {
  const expired = token(T0 - 30 * MIN)
  const r = await rig({
    auth: account(expired, { metadata: { browser: "/opt/edge/msedge" } }),
    answer: () => ({ token: "", reason: "gone" }),
  })
  await r.read()
  expect(r.renewedBrowser).toBe("/opt/edge/msedge")
})

test("non-CDP renewal fails closed when users/validate errors and never saves an unverified token", async () => {
  const fresh = token(T0 + 8 * MIN * 60, "unverified")
  const expired = token(T0 - MIN)
  const r = await rig({
    auth: account(expired),
    answer: () => ({ token: fresh, reason: "" }),
    validate: () => new Response("server error", { status: 500 }),
  })
  r.good.add(fresh)
  const u = await r.read()
  expect(u.error).toContain("console session expired")
  expect(r.stored.uaaToken).toBe(expired)
  // backs off like a transient failure, rather than hammering on the next minute
  r.clock += 5 * MIN
  await r.read()
  expect(r.launches).toBe(1)
})

test("non-CDP renewal rejects a different user with the same display name when consoleId is known", async () => {
  const fresh = token(T0 + 8 * 60 * MIN, "other-same-name")
  const expired = token(T0 - MIN)
  const r = await rig({
    auth: account(expired, { consoleId: "inkstone-expected-owner" }),
    answer: () => ({ token: fresh, reason: "" }),
    validate: () => ok({ name: "张三", phone: "13900009999" }),
  })
  r.good.add(fresh)
  const u = await r.read()
  expect(u.error).toContain("console session expired")
  expect(r.stored.uaaToken).toBe(expired)
  // confirmed mismatch holds as gone until next sign-in
  r.clock += 6 * 60 * MIN
  await r.read()
  expect(r.launches).toBe(1)
})

test("non-CDP renewal does not overwrite a newer token saved concurrently while the browser ran", async () => {
  const expired = token(T0 - MIN)
  const renewed = token(T0 + 8 * 60 * MIN, "renewed")
  const concurrent = token(T0 + 12 * 60 * MIN, "pasted-mid-flight")
  let r
  r = await rig({
    auth: account(expired),
    answer: () => {
      // user re-signed in while headless browser was fetching a token
      r.stored = account(concurrent)
      return { token: renewed, reason: "" }
    },
  })
  r.good.add(concurrent)
  r.good.add(renewed)
  await r.read()
  expect(r.stored.uaaToken).toBe(concurrent)
})

test("non-CDP renewal does not clear hold or return an unsaved token when client.auth.set fails", async () => {
  const expired = token(T0 - MIN)
  const renewed = token(T0 + 8 * 60 * MIN, "renewed")
  f = fakeInkStone()
  f.route("GET /api/tokenplan/v1/credits/balance", () => new Response("", { status: 401 }))
  f.route("GET /api/tokenplan/v1/credits/packages", () => ok(packagesFixture()))
  f.route("GET /api/tokenplan/v1/users/validate", () => ok({ name: "张三", phone: "12345678901" }))
  let launches = 0
  let clock = T0
  const stored = account(expired)
  const p = await InkStoneAuthPlugin(
    { client: { auth: { set: async () => ({ data: false }) } } },
    {
      now: () => clock,
      quotaTtlMs: 1,
      renewSession: async () => {
        launches++
        return { token: renewed, reason: "" }
      },
    },
  )
  const u = await p.auth.usage(async () => structuredClone(stored))
  expect(u.error).toContain("console session expired")
  expect(stored.uaaToken).toBe(expired)
  // save failure triggers backoff instead of retrying immediately
  clock += 5 * MIN
  await p.auth.usage(async () => structuredClone(stored))
  expect(launches).toBe(1)
})

test("CDP account without INKSTONE_BROWSER_CDP skips renewal without entering failure backoff spam", async () => {
  const old = process.env.INKSTONE_BROWSER_CDP
  delete process.env.INKSTONE_BROWSER_CDP
  try {
    const lines = []
    const r = await rig({
      auth: account(token(T0 - MIN), { accountId: "inkstone-cdp1", metadata: { browserContextId: "ctx-1" } }),
      answer: () => ({ token: "", reason: "launch" }),
      clientLogs: lines,
    })
    await r.read()
    expect(r.launches).toBe(0)
    expect(lines.some((m) => m.includes("silent renewal failed"))).toBe(false)
  } finally {
    if (old !== undefined) process.env.INKSTONE_BROWSER_CDP = old
  }
})
