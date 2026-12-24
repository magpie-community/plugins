// A sign-in WorkBuddy says is gone (12153, "refresh token revoked" on a
// 401, invalid_grant) is marked, and its account is answered signed out
// without a request: magpie takes it out of its rotations and polls until
// it is signed in again. A transient failure (the network, 429, a 5xx)
// marks nothing. The mark and the token digest it was made of are kept in
// the state file, so a restart doesn't try the dead sign-in again, and a
// sign-in saved since (other tokens) drops it.
import { test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

let dir, stateFile, modules = 0
let mod, WorkBuddyAuthPlugin, _internal
let settle
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline

beforeAll(async () => {
  // the suite refuses a real home, and so does this file: no real sign-in,
  // no real state file is read
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  dir = mkdtempSync(join(tmpdir(), "workbuddy-invalid-"))
  stateFile = join(dir, "state.json")
  process.env.OPENCODE_WORKBUDDY_STATE = stateFile
  mod = await load("main")
  ;({ WorkBuddyAuthPlugin, _internal } = mod)
  settle = [..._internal.settleMs]
  _internal.settleMs.splice(0, Infinity, 1, 1, 1)
})

afterAll(() => {
  delete process.env.OPENCODE_WORKBUDDY_STATE
  globalThis.fetch = real
  rmSync(dir, { recursive: true, force: true })
  if (settle) _internal.settleMs.splice(0, Infinity, ...settle)
})

afterEach(() => {
  globalThis.fetch = offline
  mod._internal.renewing.clear()
  mod._internal.renewed.clear()
  mod._internal.refusedRefresh.clear()
  mod._internal.aheadHeld.clear()
  mod._internal.agedTurns.clear()
  mod._internal.desktopHeld.clear()
  mod._internal.unsavedSignIns.clear()
})

// load is this module loaded afresh, as a restart of magpie loads it: its
// own maps, and the state file this file names.
async function load(tag) {
  return await import(`./index.mjs?invalid-${tag}-${++modules}`)
}

const SITE = () => mod._internal.SITES.workbuddy
const CHAT = "https://copilot.tencent.com/v2/chat/completions"
const CHAT_PATH = "/v2/chat/completions"
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const later = () => Date.now() + 340 * 86400_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "OK", data }))
const STREAM = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
const PAGE = "<html><head><title>401 Authorization Required</title></head></html>"
const invalidToken = () =>
  new Response(PAGE, { status: 401, headers: { "content-type": "text/html", "www-authenticate": 'Bearer realm="copilot", error="invalid_token"' } })
const revoked12153 = () =>
  new Response(JSON.stringify({ code: 12153, msg: "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)" }), { status: 401 })
const revokedPhrase = () => new Response(JSON.stringify({ code: 0, msg: "refresh token revoked" }), { status: 401 })
const invalidGrant = () => new Response(JSON.stringify({ code: 0, msg: "invalid_grant: Invalid refresh token" }), { status: 401 })
const revoked200 = () => new Response(JSON.stringify({ code: 12153, msg: "refresh token revoked" }), { status: 200 })

// serve answers the paths a chat reads; refresh and chat are the test's.
function serve({ chat, refresh, meter } = {}) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const headers = new Headers(init?.headers)
    calls.push({ path: u.pathname, headers })
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "")
    if (u.pathname === REFRESH) return refresh ? refresh(headers) : ok({ accessToken: "new", refreshToken: "r2", expiresIn: 340 * 86400, refreshExpiresIn: 340 * 86400 })
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (u.pathname === SUMMARY) return meter ? meter(token) : ok({ IsPaidUser: false, Packages: [] })
    if (chat) return chat(token)
    return new Response(STREAM, { headers: { "content-type": "text/event-stream" } })
  }
  return calls
}
const of = (calls, path) => calls.filter((c) => c.path === path)

const signedIn = (uid, over = {}) => ({
  type: "oauth",
  access: `access-${uid}`,
  refresh: `refresh-${uid}`,
  expires: later(),
  refreshExpiresAt: later(),
  uid,
  domain: "",
  ...over,
})

async function ask(auth, { plugin = WorkBuddyAuthPlugin, stored } = {}) {
  const hooks = await plugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(stored ?? (async () => auth))
  const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
  return opts.fetch(CHAT, { method: "POST", body })
}

function stateOf() {
  return JSON.parse(readFileSync(stateFile, "utf8"))
}

for (const [name, refresh, reason] of [
  ["12153", revoked12153, "refresh token revoked"],
  ["HTTP 401 refresh token revoked", revokedPhrase, "refresh token revoked"],
  ["invalid_grant", invalidGrant, "invalid_grant"],
  ["12153 in a 200 envelope", revoked200, "refresh token revoked"],
]) {
  test(`${name} marks the account, and its requests are answered signed out unsent`, async () => {
    const uid = `gone-${name.replace(/[^a-z0-9]/gi, "")}`
    const auth = signedIn(uid)
    const calls = serve({ chat: () => invalidToken(), refresh })
    const first = await ask(auth)
    expect(first.status).toBe(401)
    expect(first.headers.get("X-Magpie-Sign-In")).toBe("expired")
    expect((await first.json()).error.message).toContain("Sign in to it again in magpie")
    expect(of(calls, CHAT_PATH).length).toBe(1)
    expect(of(calls, REFRESH).length).toBe(1)

    // the mark, the time and the reason are kept; no token and no uid is
    const file = stateOf()
    const held = file.sites.workbuddy.invalid[_internal.invalidKey(auth)]
    expect(held).toMatchObject({ reason: expect.stringContaining(reason), tokens: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(held.at).toBeGreaterThan(0)
    const text = JSON.stringify(file)
    expect(text).not.toContain(auth.access)
    expect(text).not.toContain(auth.refresh)
    expect(text).not.toContain(uid)

    // a chat, a usage read, a renewal and a check-in ask nothing
    const quiet = serve({ chat: () => { throw new Error("a marked account was asked") } })
    const again = await ask(auth)
    expect(again.status).toBe(401)
    expect(again.headers.get("X-Magpie-Sign-In")).toBe("expired")
    const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
    const usage = await hooks.auth.usage(async () => auth)
    expect(usage.signIn).toBe("expired")
    expect(usage.error).toContain("Sign in to it again in magpie")
    const e = await hooks.auth.refresh(auth).catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e.signIn).toBe("expired")
    expect((await hooks.auth.checkin(async () => auth)).outcome).toBe("ineligible")
    expect(quiet).toHaveLength(0)
  })
}

test("auth.refresh meeting 12153 marks the account and throws signIn expired", async () => {
  const uid = "refresh-first"
  const auth = signedIn(uid, { expires: Date.now() + 60_000 })
  const calls = serve({ refresh: revoked12153 })
  const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
  const e = await hooks.auth.refresh(auth).catch((x) => x)
  expect(e).toBeInstanceOf(Error)
  expect(e.signIn).toBe("expired")
  expect(of(calls, REFRESH).length).toBe(1)
  expect(_internal.invalidAt(SITE(), auth)).toBeTruthy()
  // marked: the next renewal asks nothing
  const quiet = serve({ refresh: () => { throw new Error("a marked account was asked") } })
  expect((await hooks.auth.refresh(auth).catch((x) => x)).signIn).toBe("expired")
  expect(quiet).toHaveLength(0)
})

for (const [name, refresh] of [
  ["the network", () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }) }],
  ["429", () => new Response("slow down", { status: 429 })],
  ["500", () => new Response("busy", { status: 500 })],
]) {
  test(`${name} is transient: nothing is marked, and the next request is sent`, async () => {
    const uid = `transient-${name.replace(/[^a-z0-9]/gi, "")}`
    const auth = signedIn(uid)
    const calls = serve({ chat: () => invalidToken(), refresh })
    const first = await ask(auth)
    expect(first.status).toBe(401)
    expect(first.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(_internal.invalidAt(SITE(), auth)).toBeUndefined()

    const again = serve({ chat: () => invalidToken(), refresh })
    const res = await ask(auth)
    expect(res.status).toBe(401)
    expect(of(again, CHAT_PATH).length).toBe(1)
    expect(_internal.invalidAt(SITE(), auth)).toBeUndefined()
  })
}

test("signing in again with other tokens clears the mark and is served", async () => {
  const uid = "relogin"
  const old = signedIn(uid)
  serve({ chat: () => invalidToken(), refresh: revoked12153 })
  expect((await ask(old)).status).toBe(401)
  expect(_internal.invalidAt(SITE(), old)).toBeTruthy()

  const fresh = signedIn(uid, { access: "fresh-access", refresh: "fresh-refresh" })
  const calls = serve()
  const res = await ask(fresh)
  expect(res.status).toBe(200)
  expect(_internal.invalidAt(SITE(), fresh)).toBeUndefined()
  expect(_internal.invalidAt(SITE(), old)).toBeUndefined()
  expect(stateOf().sites.workbuddy.invalid?.[_internal.invalidKey(old)]).toBeUndefined()
  expect(of(calls, CHAT_PATH).length).toBe(1)
})

test("the mark survives a restart, and the restarted plugin asks nothing", async () => {
  const uid = "restart"
  const auth = signedIn(uid)
  serve({ chat: () => invalidToken(), refresh: revoked12153 })
  expect((await ask(auth)).status).toBe(401)

  const restarted = await load("restart")
  const quiet = serve({ chat: () => { throw new Error("a marked account was asked") } })
  const res = await ask(auth, { plugin: restarted.WorkBuddyAuthPlugin })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  const usage = await (await restarted.WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })).auth.usage(async () => auth)
  expect(usage.signIn).toBe("expired")
  expect(quiet).toHaveLength(0)

  // another sign-in's tokens are served, and the mark dropped
  const fresh = signedIn(uid, { access: "restart-fresh", refresh: "restart-refresh" })
  const calls = serve()
  expect((await ask(fresh, { plugin: restarted.WorkBuddyAuthPlugin })).status).toBe(200)
  expect(restarted._internal.invalidAt(restarted._internal.SITES.workbuddy, fresh)).toBeUndefined()
  expect(of(calls, CHAT_PATH).length).toBe(1)
})

test("after a restart, a marked account's answer says it went unsent and when WorkBuddy first refused it", async () => {
  // plugins#2156 (12-15): an account WorkBuddy refused with 12153 and the
  // later requests magpie routed to it, answered here unsent, read the same
  // in the routing records. The unsent answer says so, with the first
  // refusal's time as the state file keeps it.
  const uid = "restart-unsent"
  const auth = signedIn(uid)
  serve({ chat: () => invalidToken(), refresh: revoked12153 })
  const first = await ask(auth)
  expect(first.status).toBe(401)
  expect((await first.json()).error.message).not.toContain("not sent to WorkBuddy")
  const at = stateOf().sites.workbuddy.invalid[_internal.invalidKey(auth)].at

  const restarted = await load("restart-unsent")
  const quiet = serve({ chat: () => { throw new Error("a marked account was asked") }, refresh: () => { throw new Error("a marked account was renewed") } })
  const hooks = await restarted.WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
  // magpie's own renewal meets the known refusal: said unsent too
  const e = await hooks.auth.refresh({ ...auth, expires: Date.now() + 60_000 }).catch((x) => x)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("not sent to WorkBuddy")
  expect(stateOf().sites.workbuddy.invalid[_internal.invalidKey(auth)].at).toBe(at)

  const res = await ask(auth, { plugin: restarted.WorkBuddyAuthPlugin })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  const message = (await res.json()).error.message
  expect(message).toContain("it refused the refresh token too (refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)), first at ")
  expect(message).toContain("; not sent to WorkBuddy: this account is held signed out until it is signed in again.")
  const m = /first at (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d:\d\d)/.exec(message)
  expect(m).toBeTruthy()
  expect(Date.parse(`${m[1]}T${m[2]}${m[3]}`)).toBe(Math.floor(at / 1000) * 1000)
  const usage = await hooks.auth.usage(async () => auth)
  expect(usage.error).toContain("not sent to WorkBuddy")
  expect(quiet).toHaveLength(0)
})

test("a kept live renewal is recovered before a refused stored token, on every path", async () => {
  const site = SITE()
  const setup = (uid) => {
    const old = signedIn(uid)
    const live = signedIn(uid, { access: `live-${uid}`, refresh: `live-${uid}-r` })
    _internal.keepInvalid(site, old, "refresh token revoked")
    _internal.refusedRefresh.set(`workbuddy\n${old.refresh}`, {
      e: { message: "refresh token revoked", code: 12153, status: 401 },
      access: old.access,
      why: "it refused the refresh token too (refresh token revoked)",
    })
    _internal.unsavedSignIns.set(`workbuddy\n${old.refresh}`, live)
    return { old, live }
  }
  // auth.refresh gives the kept renewal
  {
    const { old, live } = setup("unsaved-refresh")
    const calls = serve()
    const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
    const got = await hooks.auth.refresh(old)
    expect(got).toMatchObject({ access: live.access, refresh: live.refresh })
    expect(of(calls, REFRESH).length).toBe(0)
  }
  // a chat uses the kept renewal
  {
    const { old, live } = setup("unsaved-fetch")
    const calls = serve()
    const res = await ask(old)
    expect(res.status).toBe(200)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${live.access}`])
  }
  // usage reads with the kept renewal
  {
    const { old, live } = setup("unsaved-usage")
    const calls = serve({ meter: (token) => (token === live.access ? ok({ IsPaidUser: false, Packages: [] }) : invalidToken()) })
    const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
    const out = await hooks.auth.usage(async () => old)
    expect(out.signIn).not.toBe("expired")
    const meters = of(calls, SUMMARY)
    expect(meters.length).toBeGreaterThan(0)
    expect(meters[0].headers.get("authorization")).toBe(`Bearer ${live.access}`)
  }
  // check-in asks with the kept renewal
  {
    const { old, live } = setup("unsaved-checkin")
    const calls = []
    globalThis.fetch = async (url, init) => {
      const u = new URL(String(url))
      const headers = new Headers(init?.headers)
      calls.push({ path: u.pathname, headers })
      if (u.pathname === "/v2/billing/meter/checkin-activity-status") return ok({ active: true, todayCheckedIn: false })
      if (u.pathname === "/v2/billing/meter/daily-checkin") return ok()
      return new Response("", { status: 404 })
    }
    const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
    expect(await hooks.auth.checkin(async () => old)).toEqual({ outcome: "claimed" })
    expect(calls.map((c) => c.path)).toEqual(["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${live.access}`)
  }
})

test("with no lock, a refusal whose tokens another process saved meanwhile recovers without an invalid mark", async () => {
  const uid = "settled-recovery"
  const old = signedIn(uid, { access: "old-access", refresh: "old-refresh", expires: Date.now() + 1000 })
  const live = signedIn(uid, { access: "live-access", refresh: "live-refresh" })
  let attempted = false
  let rotated = false
  const stored = async () => {
    if (!attempted) return old
    if (rotated) return live
    // the other process saves its renewal just after this first re-read
    rotated = true
    return old
  }
  let calls
  calls = serve({
    refresh: () => {
      attempted = true
      return revoked12153()
    },
  })
  const res = await ask(old, { stored })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).not.toBe("expired")
  expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${live.access}`])
  expect(of(calls, REFRESH).length).toBe(1)
  expect(_internal.invalidAt(SITE(), old)).toBeUndefined()
  expect({ ...stateOf().sites.workbuddy.invalid }[_internal.invalidKey(old)]).toBeUndefined()
})

test("with no lock, a refusal whose stored sign-in never advances is marked and isolated", async () => {
  const uid = "settled-gone"
  const old = signedIn(uid, { access: "gone-old-access", refresh: "gone-old-refresh", expires: Date.now() + 1000 })
  const calls = serve({ refresh: revoked12153 })
  const res = await ask(old, { stored: async () => old })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect(of(calls, REFRESH).length).toBe(1)
  expect(of(calls, CHAT_PATH).length).toBe(0)
  const held = stateOf().sites.workbuddy.invalid[_internal.invalidKey(old)]
  expect(held).toMatchObject({ reason: expect.stringContaining("refresh token revoked"), tokens: expect.stringMatching(/^[0-9a-f]{64}$/) })
  expect(_internal.invalidAt(SITE(), old)).toBeTruthy()
  // isolated: the next request asks nothing
  const quiet = serve({ chat: () => { throw new Error("a marked account was asked") } })
  const again = await ask(old)
  expect(again.status).toBe(401)
  expect(again.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect(quiet).toHaveLength(0)
})

test("an old state file keeps what it holds, and invalid entries that aren't objects are ignored", () => {
  const oldFile = join(dir, "old-state.json")
  const salt = "0123456789abcdef0123456789abcdef"
  writeFileSync(
    oldFile,
    JSON.stringify({
      salt,
      sites: {
        workbuddy: {
          moved: ["a-digest"],
          comma: ["another-digest"],
          afterTools: ["kimi-k3.1-pro"],
          offline: { "glm-5.3": 1700000000000 },
        },
      },
    }),
  )
  const old = _internal.readState(oldFile)
  expect(old.salt).toBe(salt)
  expect(old.sites.workbuddy).toEqual({
    moved: ["a-digest"],
    comma: ["another-digest"],
    afterTools: ["kimi-k3.1-pro"],
    offline: { "glm-5.3": 1700000000000 },
  })
  // no invalid key: nothing of the old file is taken for a mark
  expect(_internal.invalidAt(SITE(), signedIn("old-file"))).toBeUndefined()

  const malformed = join(dir, "malformed-state.json")
  writeFileSync(malformed, JSON.stringify({ salt, sites: { workbuddy: { invalid: { a: "not-an-object", b: { at: 1, reason: "x", tokens: 7 } } } } }))
  expect(_internal.readState(malformed).sites.workbuddy.invalid).toEqual({ a: "not-an-object", b: { at: 1, reason: "x", tokens: 7 } })
  expect(_internal.invalidAt(SITE(), { ...signedIn("malformed"), refresh: "x", access: "y" })).toBeUndefined()
})
