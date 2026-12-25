// A refresh WorkBuddy refuses in words that don't say the sign-in is gone:
// 12153 is its code for any failed refresh, a passing fault's too, and one
// of those kept the account signed out until the user signed in again. Only
// its words (invalid_grant, revoked) end a sign-in; another refusal is
// asked again after a wait, and not for ever. Both editions.
import { test, expect, describe, beforeAll, afterAll, afterEach, setSystemTime } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

let dir, stateFile, mod, settle, modules = 0
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline

// load is the module loaded afresh, as a restart of magpie loads it.
const load = () => import(`./index.mjs?unsure-${++modules}`)

beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  dir = mkdtempSync(join(tmpdir(), "workbuddy-unsure-"))
  stateFile = join(dir, "state.json")
  process.env.OPENCODE_WORKBUDDY_STATE = stateFile
  mod = await load()
  settle = [...mod._internal.settleMs]
  mod._internal.settleMs.splice(0, Infinity, 1, 1, 1)
})
afterAll(() => {
  delete process.env.OPENCODE_WORKBUDDY_STATE
  globalThis.fetch = real
  rmSync(dir, { recursive: true, force: true })
  if (settle) mod._internal.settleMs.splice(0, Infinity, ...settle)
})
afterEach(() => {
  setSystemTime()
  globalThis.fetch = offline
  for (const m of ["renewing", "renewed", "refusedRefresh", "aheadHeld", "agedTurns", "unsavedSignIns", "unsure", "failed"]) mod._internal[m]?.clear()
})

const EDITIONS = {
  workbuddy: { plugin: (m) => m.WorkBuddyAuthPlugin, chat: "https://copilot.tencent.com/v2/chat/completions" },
  "workbuddy-ai": { plugin: (m) => m.WorkBuddyAIAuthPlugin, chat: "https://www.workbuddy.ai/v2/chat/completions" },
}
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const DAY = 86400_000
const MIN = 60_000
const json = (status, o) => new Response(JSON.stringify(o), { status })
const ok = (data) => json(200, { code: 0, msg: "OK", data })
const PAGE = "<html><head><title>401 Authorization Required</title></head></html>"
const refusedToken = () => new Response(PAGE, { status: 401, headers: { "www-authenticate": 'Bearer realm="copilot", error="invalid_token"' } })
const PASSING = "refresh token failed:idsvc token: context deadline exceeded"

// what WorkBuddy says of a sign-in that is gone
const GONE = {
  "12153 revoked": () => json(401, { code: 12153, msg: "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)" }),
  "12153 of a token it doesn't know": () => json(401, { code: 12153, msg: "12153:refresh token failed:400 Bad Request: invalid_grant: Invalid refresh token" }),
  "12153 revoked, no invalid_grant": () => json(401, { code: 12153, msg: "refresh token failed: Refresh Token Revoked" }),
  "12153 revoked in a 200": () => json(200, { code: 12153, msg: "refresh token revoked" }),
  "invalid_grant under 10000": () => json(401, { code: 10000, msg: "10000:invalid_grant: refresh token revoked" }),
  "invalid_grant in the body alone": () => json(401, { error: "invalid_grant" }),
}
// and what doesn't say it
const UNSURE = {
  "12153 on a 401": () => json(401, { code: 12153, msg: PASSING }),
  "12153 on a 500": () => json(500, { code: 12153, msg: PASSING }),
  "12153 in a 200": () => json(200, { code: 12153, msg: PASSING }),
  "12153 with no words": () => json(401, { code: 12153 }),
  "10000 token format error": () => json(401, { code: 10000, msg: "10000:token format error" }),
  "another code on a 401": () => json(401, { code: 11001, msg: "refresh token expired" }),
  "another code in a 200": () => json(200, { code: 11002, msg: "bad refresh" }),
  "a 403": () => json(403, { code: 11004, msg: "refused" }),
  "a front door's 401": () => new Response(PAGE, { status: 401 }),
}

// jwt is an access token issued age ago with left to go.
const jwt = (age, left, name) => {
  const now = Date.now()
  const c = { iat: Math.floor((now - age) / 1000), exp: Math.floor((now + left) / 1000), sub: name }
  return "h." + Buffer.from(JSON.stringify(c)).toString("base64url") + ".s"
}
const signedIn = (uid, over = {}) => ({ type: "oauth", access: `access-${uid}`, refresh: `refresh-${uid}`, expires: Date.now() + 340 * DAY, refreshExpiresAt: Date.now() + 340 * DAY, uid, domain: "", ...over })
// a day old, so a request renews it ahead
const dayOld = (uid) => signedIn(uid, { access: jwt(2 * DAY, 28 * DAY, uid), expires: Date.now() + 28 * DAY })

// serve answers the refresh with the test's, and a chat or a usage read by
// whether the access token is one of good.
function serve({ refresh, good = [] }) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const token = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "")
    calls.push({ path: u.pathname, token, at: Date.now() })
    if (u.pathname === REFRESH) return refresh(calls.filter((c) => c.path === REFRESH).length)
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (token !== "new" && !good.includes(token)) return refusedToken()
    if (u.pathname === SUMMARY) return ok({ IsPaidUser: false, Packages: [] })
    if (u.pathname === "/v2/chat/completions") return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } })
    return ok({})
  }
  return calls
}
const renewedAnswer = () => ok({ accessToken: "new", refreshToken: "r2", expiresIn: 340 * 86400, refreshExpiresIn: 340 * 86400 })
const asked = (calls, path = REFRESH) => calls.filter((c) => c.path === path).length

const marks = (id) => {
  try { return JSON.parse(readFileSync(stateFile, "utf8")).sites?.[id]?.invalid ?? {} } catch { return {} }
}

for (const [id, ed] of Object.entries(EDITIONS)) {
  const uid = (name) => `${id}-${name}`.replace(/[^a-z0-9]+/gi, "-")
  const hooksOf = (client = {}, m = mod) => ed.plugin(m)({ client: { auth: { set: async () => {}, ...client.auth }, app: client.app } })
  async function ask(auth, client, m) {
    const opts = await (await hooksOf(client, m)).auth.loader(async () => auth)
    const res = await opts.fetch(ed.chat, { method: "POST", body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] }) })
    const text = await res.text()
    return { status: res.status, mark: res.headers.get("X-Magpie-Sign-In"), text }
  }
  const marked = (auth) => marks(id)[mod._internal.invalidKey(auth)]

  describe(id, () => {
    for (const [name, answer] of Object.entries(GONE)) test(`${name}: signed out at once, and not asked again`, async () => {
      const auth = signedIn(uid("gone " + name))
      const calls = serve({ refresh: answer })
      expect(await ask(auth)).toMatchObject({ status: 401, mark: "expired" })
      expect(marked(auth)).toBeTruthy()
      expect(await ask(auth)).toMatchObject({ status: 401, mark: "expired" })
      expect(asked(calls)).toBe(1)
      // kept across a restart
      const m = await load()
      expect(await ask(auth, {}, m)).toMatchObject({ status: 401, mark: "expired" })
      expect(asked(calls)).toBe(1)
    })

    for (const [name, answer] of Object.entries(UNSURE)) test(`${name}: the account is kept, and the refresh asked again after a wait`, async () => {
      // its access token refused: the answer keeps the account
      const auth = signedIn(uid("unsure " + name))
      let passed = false
      const calls = serve({ refresh: () => (passed ? renewedAnswer() : answer()) })
      const t0 = Date.now()
      const first = await ask(auth)
      expect(first).toMatchObject({ status: 401, mark: "kept" })
      expect(first.text).toContain("tried again after a wait")
      expect(marked(auth)).toBeUndefined()
      passed = true
      // not asked within the wait, by a request, a usage read or magpie's
      // own renewal
      expect(await ask(auth)).toMatchObject({ status: 401, mark: "kept" })
      const hooks = await hooksOf()
      expect((await hooks.auth.usage(async () => auth)).signIn).toBe("kept")
      const own = await hooks.auth.refresh({ ...auth, expires: Date.now() + MIN }).catch((e) => e)
      expect(own).toBeInstanceOf(Error)
      expect(own.signIn).toBeUndefined()
      expect(asked(calls)).toBe(1)
      // after it, the fault gone, the same sign-in is renewed
      setSystemTime(new Date(t0 + MIN + 5000))
      expect(await ask(auth)).toMatchObject({ status: 200 })
      expect(asked(calls)).toBe(2)

      // renewed ahead, its access token goes on
      const old = dayOld(uid("ahead " + name))
      passed = false
      const more = serve({ refresh: answer, good: [old.access] })
      mod._internal.agedTurns.clear()
      expect(await ask(old)).toMatchObject({ status: 200 })
      expect(asked(more)).toBe(1)
      expect(marked(old)).toBeUndefined()
      expect((await (await hooksOf()).auth.usage(async () => old)).signIn).toBe("kept")
      expect(asked(more)).toBe(1)
    })

    test("the same words six times in a row need a sign-in, the token kept: a restart asks again", async () => {
      const auth = signedIn(uid("given up"))
      const lines = []
      const client = { app: { log: async (x) => lines.push(x.body.message) } }
      let id2 = 0
      // a request id in the words makes them no other words
      const calls = serve({ refresh: () => json(401, { code: 12153, msg: `${PASSING} (request 7f3a-${++id2}c)` }) })
      const t0 = Date.now()
      const at = []
      let gone
      // one request each 20 s for two hours
      for (let s = 0; s <= 2 * 3600; s += 20) {
        setSystemTime(new Date(t0 + s * 1000))
        const n = asked(calls)
        const r = await ask(auth, client)
        expect(r.status).toBe(401)
        if (asked(calls) > n) at.push(s / 60)
        if (r.mark === "expired" && gone === undefined) gone = s / 60
      }
      // the waits of a renewal that failed: 1, 2, 4, 8 and 16 minutes
      expect(at.map((m) => Math.round(m))).toEqual([0, 1, 3, 7, 15, 31])
      expect(Math.round(gone)).toBe(31)
      expect(lines.length).toBe(6)
      expect(lines[0]).toContain("tried again after a wait")
      expect(lines[5]).toContain("refused it 6 times in a row without saying the sign-in is gone")
      const last = await ask(auth, client)
      expect(last.text).toContain("until it is signed in again or magpie restarts")
      expect((await (await hooksOf()).auth.usage(async () => auth)).signIn).toBe("expired")
      // its chats aren't sent either, once it needs a sign-in
      const chats = asked(calls, "/v2/chat/completions")
      await ask(auth, client)
      expect(asked(calls, "/v2/chat/completions")).toBe(chats)
      // nothing is kept in the file, so the stored token is asked for again
      expect(marked(auth)).toBeUndefined()
      const m = await load()
      serve({ refresh: renewedAnswer })
      expect(await ask(auth, {}, m)).toMatchObject({ status: 200 })
    })

    test("words that change each time end the asking too", async () => {
      const auth = signedIn(uid("changing"))
      const words = ["timeout", "reset", "refused", "busy", "closed"]
      const calls = serve({ refresh: (n) => json(401, { code: 12153, msg: `refresh token failed: ${words[n % 5]}` }) })
      const t0 = Date.now()
      let r
      for (let m = 0; m <= 12 * 60; m += 5) {
        setSystemTime(new Date(t0 + m * MIN))
        r = await ask(auth)
      }
      expect(asked(calls)).toBe(12)
      expect(r.mark).toBe("expired")
    })

    test("given up, the account goes on while its access token works", async () => {
      const auth = dayOld(uid("still works"))
      const calls = serve({ refresh: UNSURE["12153 on a 401"], good: [auth.access] })
      const t0 = Date.now()
      for (let h = 0; h <= 48; h++) {
        setSystemTime(new Date(t0 + h * 3600_000))
        expect(await ask(auth)).toMatchObject({ status: 200 })
      }
      expect(asked(calls)).toBe(6)
      expect((await (await hooksOf()).auth.usage(async () => auth)).signIn).toBe("kept")
      // another account's turn isn't taken by it (agedTurns)
      const next = dayOld(uid("its neighbour"))
      const more = serve({ refresh: renewedAnswer, good: [next.access] })
      await ask(auth)
      await ask(next)
      expect(asked(more)).toBe(1)
    })

    test("a fault that isn't WorkBuddy's answer to the refresh is asked again at the next request, as before", async () => {
      for (const answer of [() => { throw new TypeError("fetch failed") }, () => new Response("slow down", { status: 429 }), () => new Response("bad gateway", { status: 502 })]) {
        const auth = signedIn(uid("fault " + answer))
        const calls = serve({ refresh: answer })
        for (let i = 0; i < 8; i++) expect(await ask(auth)).toMatchObject({ status: 401, mark: "kept" })
        expect(asked(calls)).toBe(8)
      }
    })

    test("a mark an older version kept for the code alone is dropped, and magpie told the sign-in works", async () => {
      const mark = (auth, reason) => {
        mod._internal.keepInvalid(id, auth, reason)
        const s = JSON.parse(readFileSync(stateFile, "utf8"))
        delete s.sites[id].invalid[mod._internal.invalidKey(auth)].gone // as 0.2.88 wrote it
        writeFileSync(stateFile, JSON.stringify(s))
      }
      const passing = signedIn(uid("old mark"))
      const dead = signedIn(uid("old mark, gone"))
      mark(passing, PASSING)
      mark(dead, "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)")
      const m = await load()
      const calls = serve({ refresh: () => { throw new Error("asked") }, good: [passing.access, dead.access] })
      const hooks = await hooksOf({}, m)
      expect((await hooks.auth.usage(async () => passing)).signIn).toBe("renewed")
      expect((await hooks.auth.usage(async () => passing)).signIn).toBe("kept")
      expect(await ask(passing, {}, m)).toMatchObject({ status: 200 })
      expect(marked(passing)).toBeUndefined()
      expect((await hooks.auth.usage(async () => dead)).signIn).toBe("expired")
      expect(marked(dead)).toBeTruthy()
      expect(asked(calls)).toBe(0)
    })

    for (const [name, answer, mark] of [["for good", GONE["12153 revoked"], "expired"], ["in passing", UNSURE["12153 on a 401"], "kept"]]) test(`six requests at once, refused ${name}: the token is spent once`, async () => {
      const auth = signedIn(uid("six " + name))
      const calls = serve({ refresh: async () => { await new Promise((r) => setTimeout(r, 20)); return answer() } })
      // magpie's lock: one at a time, the stored sign-in given to each
      let tail = Promise.resolve()
      const lock = (_, fn) => {
        const r = tail.then(() => fn({ ...auth }))
        tail = r.catch(() => {})
        return r
      }
      const got = await Promise.all(Array.from({ length: 6 }, () => ask(auth, { auth: { lock } })))
      for (const r of got) expect(r).toMatchObject({ status: 401, mark })
      expect(asked(calls)).toBe(1)
    })
  })
}
