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
  for (const k of ["renewing", "refusedRefresh", "renewed", "aheadHeld", "agedTurns", "answeredAt", "refusedAt"]) _internal[k]?.clear()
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
  expect(m.logs[0].message).toMatch(/^renewed the WorkBuddy sign-in: a new access token, a new refresh token \(a chat was refused \(401\) with invalid_token; sign-in [0-9a-f]{8}, its access token issued 14\.2 h ago\)$/)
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
  expect(m.logs[0].message).toContain("a usage read was refused (401) with invalid_token")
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

// A refusal's line says how close before it the account still worked and
// whether others went with it, so a report no longer needs a day's log to
// tell (plugins#2156).
const NEAR = /; last good answer \d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:\d\d \((a chat|a usage read|a check-in|a renewal)\); (no|\d+) other accounts? refused in the last 10 min\)$/
test("a refusal's line says the account's last good answer and how many others went with it", async () => {
  // four accounts that work, then all refused; every value of a sign-in is one the line must not hold
  let good = true
  serve(revoked, () => good)
  const id = (n) => ({ uid: `8f3c-${n}-user-uid`, refresh: `secret-refresh-${n}`, access: jwt(3 * HOUR, 27 * DAY, n), accountId: `1380013800${n}`, user: `Zhang San ${n}`, enterpriseId: n === 4 ? "ent-77120" : undefined, email: `zhang${n}@example.com` })
  const ms = [1, 2, 3, 4].map((n) => magpie(signIn(id(n))))
  const hooks = await Promise.all(ms.map((m) => WorkBuddyAuthPlugin({ client: m.client })))
  const usage = (i) => hooks[i].auth.usage(async () => ms[i].stored)
  const now = Date.now
  const t0 = now()
  let ahead = 0
  Date.now = () => t0 + ahead
  const settle = _internal.settleMs
  _internal.settleMs = [0]
  try {
    expect((await usage(0)).signIn).toBe("renewed")
    ahead = 2 * 60_000
    expect((await chat(ms[1])).status).toBe(200)
    expect((await usage(2)).signIn).toBe("renewed")
    good = false
    ahead = 5 * 60_000
    expect((await chat(ms[0])).status).toBe(401)
    ahead = 6 * 60_000
    expect((await usage(1)).signIn).toBe("expired")
    // eleven minutes after the first, ten less a second after the second
    ahead = 16 * 60_000 - 1000
    expect((await usage(2)).signIn).toBe("expired")
    // never answered here, and refused an hour later by itself
    ahead = 80 * 60_000
    expect((await usage(3)).signIn).toBe("expired")
  } finally {
    _internal.settleMs = settle
    Date.now = now
  }
  const said = ms.map((m) => m.logs.map((l) => l.message))
  expect(said.map((l) => l.length)).toEqual([1, 1, 1, 1])
  const [a, b, c, d] = said.map((l) => l[0])
  for (const l of [a, b, c]) expect(l).toMatch(NEAR)
  const at = (l) => Date.parse(l.match(/last good answer (\S+) (\S+) ([+-]\d\d:\d\d)/).slice(1).join(" ").replace(" ", "T").replace(" ", ""))
  const sec = (ms) => Math.floor(ms / 1000) * 1000
  expect([a, b, c].map(at)).toEqual([sec(t0), sec(t0 + 2 * 60_000), sec(t0 + 2 * 60_000)])
  expect(a).toContain("(a usage read); no other accounts refused in the last 10 min)")
  expect(b).toContain("(a chat); 1 other account refused in the last 10 min)")
  expect(c).toContain("(a usage read); 1 other account refused in the last 10 min)")
  expect(d).toContain("; no good answer since this magpie started; no other accounts refused in the last 10 min)")
  // nothing of any sign-in, whole or in part (four characters running), is
  // in any line: only the plugin's own number for it, the head of a hash
  for (const [i, l] of [a, b, c, d].entries()) {
    expect(l).toContain(`sign-in ${_internal.invalidKey(ms[i].stored).slice(0, 8)}, `)
    const plain = l.replace(/sign-in [0-9a-f]{8}/, "").replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:\d\d/g, "").replace("12153", "")
    for (const m of ms) for (const k of ["uid", "accountId", "user", "enterpriseId", "email", "access", "refresh"]) {
      const v = String(m.stored[k] ?? "")
      for (let j = 0; j + 5 <= v.length; j++) {
        const part = v.slice(j, j + 5)
        // words the lines are written in ("refresh" of the made-up token)
        if (/^[a-z-]+$/.test(part) && "a refresh token was refused; the renewing sign-in failed user".includes(part.replace(/-/g, " ").trim())) continue
        expect(plain).not.toContain(part)
      }
    }
  }
})

test("a check-in and a renewal count as good answers, a refused day-old renewal says them too", async () => {
  let answer = renewal
  serve(() => answer(), () => true)
  const m = magpie(signIn({ access: jwt(25 * HOUR, 27 * DAY) }))
  await chat(m)
  const key = `workbuddy\n${_internal.invalidKey(m.stored)}`
  expect(_internal.answeredAt.get(key).what).toBe("a chat")
  const plain = globalThis.fetch
  globalThis.fetch = async (url, init) => (String(url instanceof Request ? url.url : url).includes("checkin-activity-status") ? json(200, { code: 0, data: { active: true, today_checked_in: true } }) : plain(url, init))
  const hooks = await WorkBuddyAuthPlugin({ client: m.client })
  expect((await hooks.auth.checkin(async () => m.stored)).outcome).toBe("done")
  expect(_internal.answeredAt.get(key).what).toBe("a check-in")
  // a day later its renewal ahead is refused: the other line that says a sign-in is gone
  answer = revoked
  const now = Date.now
  try {
    Date.now = () => now() + 25 * HOUR
    m.stored.access = jwt(25 * HOUR, 27 * DAY, "later")
    await chat(m)
  } finally {
    Date.now = now
  }
  const gone = m.logs.map((l) => l.message).filter((l) => l.includes("the sign-in is gone"))
  expect(gone.length).toBe(1)
  expect(gone[0]).toMatch(NEAR)
  expect(gone[0]).toContain("(a check-in)")
  noSecrets(m)
})
