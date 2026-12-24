// What magpie's log says of a renewal (plugins#2156). WorkBuddy revoked
// sign-ins within hours of a renewal that went well, and the log named
// neither the renewals that did nor what had asked for the one that
// didn't: a chat or a usage read WorkBuddy refused spends the refresh
// token too, unsaid.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let WorkBuddyAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, _internal } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
const clear = () => {
  for (const k of ["renewing", "refusedRefresh", "renewed", "aheadHeld", "agedTurns"]) _internal[k].clear()
}
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  clear()
})

const HOUR = 3600_000
const DAY = 24 * HOUR
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
// jwt is an access token WorkBuddy's way, issued age ago and ending in left
const jwt = (age, left, n = "") => {
  const at = (ms) => Math.floor((Date.now() + ms) / 1000)
  return `h${n}.${Buffer.from(JSON.stringify({ iat: at(-age), exp: at(left) })).toString("base64url")}.s`
}
const signIn = (over = {}) => ({ type: "oauth", access: jwt(14.2 * HOUR, 27 * DAY), refresh: "secret-refresh", expires: Date.now() + 27 * DAY, uid: "user-uid-1", domain: "", ...over })
const json = (status, o) => new Response(JSON.stringify(o), { status })
const renewal = () => json(200, { code: 0, msg: "ok", data: { accessToken: "secret-new", refreshToken: "secret-refresh-2", expiresIn: 28 * 86400, refreshExpiresIn: 30 * 86400 } })
const revoked = () => json(401, { code: 12153, msg: "refresh token failed: refresh token revoked" })

// serve refuses every token but the renewed one, and answers a refresh
function serve(refresh = renewal, good = (t) => t.startsWith("secret-new")) {
  const spent = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const h = new Headers(init?.headers)
    if (u.pathname === REFRESH) {
      spent.push(h.get("x-refresh-token"))
      return refresh()
    }
    if (u.pathname === "/v3/config") return json(200, { code: 0, data: { models: [] } })
    if (!good((h.get("authorization") ?? "").replace(/^Bearer /, ""))) {
      return new Response("", { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } })
    }
    if (u.pathname === SUMMARY) return json(200, { code: 0, data: { IsPaidUser: false, Packages: [] } })
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  return spent
}

// magpie is its client: the log, the stored sign-in and its renewal lock
function magpie(stored) {
  const m = { stored, logs: [] }
  m.client = {
    app: { log: async ({ body }) => void m.logs.push(body) },
    auth: {
      set: async ({ body }) => void (m.stored = { ...m.stored, ...body }),
      lock: async (_, fn) => fn({ ...m.stored }),
    },
  }
  return m
}
async function chat(m, stored) {
  const hooks = await WorkBuddyAuthPlugin({ client: m.client })
  const opts = await hooks.auth.loader(async () => stored ?? m.stored)
  return opts.fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: "{}" })
}
// secret is what no line may hold: a token, the account's id
function noSecrets(m) {
  for (const l of m.logs) for (const s of ["secret", "user-uid", ".ey", m.stored.access]) expect(l.message).not.toContain(s)
}

test("a refused chat's renewal is said: what asked for it, whose, how old, no token", async () => {
  const spent = serve()
  const m = magpie(signIn())
  expect((await chat(m)).status).toBe(200)
  expect(spent).toEqual(["secret-refresh"])
  expect(m.logs.length).toBe(1)
  expect(m.logs[0]).toMatchObject({ service: "workbuddy", level: "info" })
  expect(m.logs[0].message).toMatch(/^renewed the WorkBuddy sign-in: a new access token, a new refresh token \(a chat was refused \(401\); sign-in [0-9a-f]{8}, its access token issued 14\.2 h ago\)$/)
  noSecrets(m)
})

test("a refused usage read's renewal, refused too, is said with WorkBuddy's words, once", async () => {
  const spent = serve(revoked)
  const m = magpie(signIn())
  const hooks = await WorkBuddyAuthPlugin({ client: m.client })
  const usage = () => hooks.auth.usage(async () => m.stored)
  expect((await usage()).signIn).toBe("expired")
  expect(spent).toEqual(["secret-refresh"])
  expect(m.logs.length).toBe(1)
  expect(m.logs[0]).toMatchObject({ service: "workbuddy", level: "warn" })
  expect(m.logs[0].message).toContain("a usage read was refused (401)")
  expect(m.logs[0].message).toContain("refresh token revoked")
  expect(m.logs[0].message).toMatch(/sign-in [0-9a-f]{8}, its access token issued 14\.2 h ago/)
  await usage()
  expect(spent.length).toBe(1)
  expect(m.logs.length).toBe(1)
  noSecrets(m)
})

test("two accounts' lines are told apart, one account's are not", async () => {
  serve()
  const whose = (m) => m.logs[0].message.match(/sign-in ([0-9a-f]{8})/)[1]
  const a = magpie(signIn()), b = magpie(signIn({ uid: "user-uid-2", refresh: "secret-b" })), again = magpie(signIn({ refresh: "secret-c" }))
  for (const m of [a, b, again]) await chat(m)
  expect(whose(a)).not.toBe(whose(b))
  expect(whose(a)).toBe(whose(again))
})

test("magpie's own renewal is said, and a sign-in taken from another host", async () => {
  serve()
  const m = magpie(signIn({ expires: Date.now() + 3 * 60 * 1000 }))
  const hooks = await WorkBuddyAuthPlugin({ client: m.client })
  expect((await hooks.auth.refresh(m.stored, "workbuddy")).access).toBe("secret-new")
  expect(m.logs.map((l) => l.message)).toEqual([expect.stringContaining("(magpie's own renewal near its end; sign-in ")])
  clear()
  // read before another host saved its renewal: that one is taken
  const read = signIn({ access: jwt(25 * HOUR, 27 * DAY) })
  const n = magpie(signIn({ access: "secret-new", refresh: "secret-theirs" }))
  const spent = serve()
  expect((await chat(n, read)).status).toBe(200)
  expect(spent).toEqual([])
  expect(n.logs.map((l) => l.message)).toEqual([expect.stringContaining("saved since was taken, nothing was spent (a day old; sign-in ")])
  noSecrets(n)
})

// LingYingNX's five revoked sign-ins had all been renewed in one second
test("accounts a day old aren't all renewed at once: one, and the next after a while", async () => {
  const spent = serve(renewal, () => true)
  const ms = [1, 2, 3].map((n) => magpie(signIn({ access: jwt(25 * HOUR, 27 * DAY, n), refresh: `secret-${n}`, uid: `user-uid-${n}` })))
  const all = async () => (await Promise.all(ms.map((m) => chat(m)))).map((r) => r.status)
  expect(await all()).toEqual([200, 200, 200])
  expect(spent.length).toBe(1)
  expect(await all()).toEqual([200, 200, 200])
  expect(spent.length).toBe(1)
  const now = Date.now
  try {
    Date.now = () => now() + 6 * 60 * 1000
    await all()
    expect(spent.length).toBe(2)
    Date.now = () => now() + 12 * 60 * 1000
    await all()
  } finally {
    Date.now = now
  }
  expect([...spent].sort()).toEqual(["secret-1", "secret-2", "secret-3"])
  // one near its end waits for nobody
  const late = magpie(signIn({ access: jwt(19 * DAY, 9 * DAY), expires: Date.now() + 9 * DAY, refresh: "secret-late", uid: "user-uid-9" }))
  _internal.agedTurns.set("workbuddy", { key: "another", until: Date.now() + HOUR })
  await chat(late)
  expect(spent.at(-1)).toBe("secret-late")
})

test("requests of the account whose turn it is share its renewal, none sent with the token replaced", async () => {
  const sent = []
  const spent = serve(renewal, (t) => sent.push(t.startsWith("secret-new")))
  const m = magpie(signIn({ access: jwt(25 * HOUR, 27 * DAY) }))
  const read = { ...m.stored }
  await Promise.all([chat(m, read), chat(m, read), chat(m, read)])
  expect(spent.length).toBe(1)
  expect(sent.length).toBeGreaterThanOrEqual(3)
  expect(sent.every(Boolean)).toBe(true)
})
