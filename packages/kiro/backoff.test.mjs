// plugins#1716: a renewal magpie asks for (auth.refresh) that fails isn't
// tried again on every pass. The next try waits base, then twice that, up
// to cap; asks in between are nothing to renew, without asking Kiro, and
// only the first of a state reaches magpie's log (auth.refresh throws once,
// then answers undefined). A refresh token Kiro refused (gone) is marked
// signIn "expired" once and never tried again until the account holds
// another. A renewal that works, by magpie or a request, starts again.
//
// The clock the backoff reads is _internal.backoff.now, held here: nothing
// waits for time to pass.
import { test, expect, afterAll, beforeAll, afterEach, beforeEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let plugin, backoff, realNow
beforeAll(async () => {
  // Bun reads HOME once, at start: run as HOME=$(mktemp -d) bun test, so
  // no real sign-in (~/.kiro, ~/.aws, kiro-cli's) is ever read or written
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  let internal
  ;({ KiroAuthPlugin: plugin, _internal: internal } = await import("./index.mjs"))
  backoff = internal.backoff
  realNow = backoff.now
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
let t
beforeEach(() => {
  t = 1_000_000
  backoff.now = () => t
})
afterEach(() => {
  globalThis.fetch = offline
  backoff.now = realNow
})

const MIN = 60_000
const PROFILE = "arn:aws:codewhisperer:us-east-1:111111111111:profile/TEST"
const REFRESH = "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken"
const signIn = (over = {}) => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 5 * 60_000, method: "social",
  region: "us-east-1", profileArn: PROFILE, accountId: "me@example.com", ...over })

// kiro answers each refresh as how() says ("net": unreachable, a status,
// or 200 with a new token, and a new refresh token unless keep) and every
// request to Kiro's API with a 500
function kiro(how, { keep = false } = {}) {
  const seen = { refreshes: 0, sent: 0 }
  globalThis.fetch = async (url) => {
    if (String(url) === REFRESH) {
      seen.refreshes++
      const s = how()
      if (s === "net") throw new TypeError("fetch failed")
      if (s !== 200) return new Response("{}", { status: s })
      return Response.json({ accessToken: `new${seen.refreshes}`, ...(keep ? {} : { refreshToken: `r${seen.refreshes + 1}` }), expiresIn: 3600 })
    }
    if (new URL(String(url)).pathname !== "/featureConfiguration") seen.sent++
    return new Response(JSON.stringify({ message: "boom" }), { status: 500 })
  }
  return seen
}
const hooksWith = () => plugin({ client: { auth: { set: async () => {} } } })
// serve reads the account's models: the sign-in is in use from then on, and
// magpie renews a sign-in that is used (plugins#2001). The access token is one
// of its own, so the list read leaves the credentials under test alone.
const serve = async (hooks, auth) => {
  await hooks.provider.models({ models: [] }, { auth: { ...auth, access: "served" } })
}
const thrown = (p) => p.then(() => null, (e) => e)

test("a failure that lasts backs off from a minute, doubling to an hour, and is told once", async () => {
  const seen = kiro(() => "net")
  const hooks = await hooksWith()
  const auth = signIn()
  await serve(hooks, auth)
  const e = await thrown(hooks.auth.refresh(auth))
  expect(e?.message).toBe("refreshing Kiro's sign-in: fetch failed")
  expect(e.signIn).toBeUndefined()
  expect(seen.refreshes).toBe(1)
  // magpie asks again 30s later: held, and quiet
  t += 30_000
  expect(await hooks.auth.refresh(auth)).toBeUndefined()
  expect(seen.refreshes).toBe(1)
  // each wait twice the last: 1, 2, 4, 8, 16, 32 minutes, then an hour
  const waits = []
  let last = 1_000_000
  for (let i = 0; i < 9; i++) {
    const before = seen.refreshes
    while (seen.refreshes === before) {
      t += 15_000
      expect(await hooks.auth.refresh(auth)).toBeUndefined() // never thrown again
    }
    waits.push(Math.round((t - last) / MIN))
    last = t
  }
  expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60])
})

test("a network failure is never final, and a renewal that works starts the count again", async () => {
  let answer = "net"
  const seen = kiro(() => answer)
  const hooks = await hooksWith()
  const auth = signIn()
  await serve(hooks, auth)
  await thrown(hooks.auth.refresh(auth))
  t += MIN
  expect(await hooks.auth.refresh(auth)).toBeUndefined()
  expect(seen.refreshes).toBe(2)
  // Kiro reachable again: renewed once its wait is over
  answer = 200
  t += 2 * MIN
  const got = await hooks.auth.refresh(auth)
  expect(got).toMatchObject({ access: "new3", refresh: "r4" })
  // a failure after that is told again, its wait a minute again
  answer = 503
  const next = signIn({ access: got.access, refresh: got.refresh, expires: got.expires - 55 * MIN })
  const e = await thrown(hooks.auth.refresh(next))
  expect(e?.message).toBe("refreshing Kiro's sign-in: 503 Service Unavailable")
  t += MIN - 1
  expect(await hooks.auth.refresh(next)).toBeUndefined()
  expect(seen.refreshes).toBe(4)
  t += 1
  expect(await hooks.auth.refresh(next)).toBeUndefined()
  expect(seen.refreshes).toBe(5)
})

// IdC's /token and an external IdP's token endpoint may answer without a
// new refresh token: the one that just failed is renewed with again, so
// only the count starting again keeps the next failure from going on the
// old wait, unlogged
test("a renewal that works starts the count again for a refresh token that isn't rotated", async () => {
  let answer = "net"
  const seen = kiro(() => answer, { keep: true })
  const hooks = await hooksWith()
  const auth = signIn()
  await serve(hooks, auth)
  await thrown(hooks.auth.refresh(auth))
  for (const wait of [1, 2, 4]) {
    t += wait * MIN
    expect(await hooks.auth.refresh(auth)).toBeUndefined()
  }
  expect(seen.refreshes).toBe(4) // the next wait would be 8 minutes
  answer = 200
  t += 8 * MIN
  const got = await hooks.auth.refresh(auth)
  expect(got).toEqual({ access: "new5", expires: expect.any(Number) }) // the refresh token kept
  expect(seen.refreshes).toBe(5)
  // the same refresh token fails again: told again, its wait a minute again
  answer = 503
  const next = signIn({ access: got.access, expires: got.expires - 55 * MIN })
  const e = await thrown(hooks.auth.refresh(next))
  expect(e?.message).toBe("refreshing Kiro's sign-in: 503 Service Unavailable")
  expect(seen.refreshes).toBe(6)
  t += MIN - 1
  expect(await hooks.auth.refresh(next)).toBeUndefined()
  expect(seen.refreshes).toBe(6)
  t += 1
  expect(await hooks.auth.refresh(next)).toBeUndefined()
  expect(seen.refreshes).toBe(7)
})

test("a refused refresh token is marked expired once, never tried again, till another sign-in", async () => {
  for (const status of [400, 401, 403]) {
    let answer = status
    const seen = kiro(() => answer)
    const hooks = await hooksWith()
    const auth = signIn()
    await serve(hooks, auth)
    const e = await thrown(hooks.auth.refresh(auth))
    expect(e?.signIn).toBe("expired")
    expect(e.gone).toBe(true)
    // a hundred hours later: still nothing tried, nothing told
    for (let i = 0; i < 100; i++) {
      t += 60 * MIN
      expect(await hooks.auth.refresh(auth)).toBeUndefined()
    }
    expect(seen.refreshes).toBe(1)
    // signed in again: another refresh token, renewed at once
    answer = 200
    expect(await hooks.auth.refresh(signIn({ access: "fresh", refresh: "r9" }))).toMatchObject({ access: "new2" })
    expect(seen.refreshes).toBe(2)
  }
})

test("a failing renewal that Kiro then refuses is told again, marked expired", async () => {
  let answer = "net"
  const seen = kiro(() => answer)
  const hooks = await hooksWith()
  const auth = signIn()
  await serve(hooks, auth)
  expect((await thrown(hooks.auth.refresh(auth)))?.signIn).toBeUndefined()
  answer = 401
  t += MIN
  const e = await thrown(hooks.auth.refresh(auth))
  expect(e?.signIn).toBe("expired")
  expect(seen.refreshes).toBe(2)
  t += 600 * MIN
  expect(await hooks.auth.refresh(auth)).toBeUndefined()
  expect(seen.refreshes).toBe(2)
})

test("a request's own refresh that works clears a failure magpie's renewal met", async () => {
  let answer = "net"
  const seen = kiro(() => answer)
  const hooks = await hooksWith()
  const stored = signIn({ expires: Date.now() - 1000 })
  await serve(hooks, signIn())
  await thrown(hooks.auth.refresh(stored))
  // a request, in the wait, refreshes on its own and Kiro answers
  answer = 200
  const l = await hooks.auth.loader(async () => stored)
  const res = await l.fetch("https://kiro.invalid/v1/messages", { method: "POST", body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] }) })
  expect(res.status).toBe(500)
  expect(seen.refreshes).toBe(2)
  // magpie's renewal goes on with what the request got, its wait gone
  expect(await hooks.auth.refresh(stored)).toMatchObject({ access: "new2", refresh: "r3" })
  expect(seen.refreshes).toBe(2)
})
