// A sign-in WorkBuddy revoked (12153 "refresh token revoked"), as
// plugins#2156's routing records show it on 2026-12-08:
// - its front door answered a large chat on such a sign-in with 550 and
//   an empty body, which read as "a firewall in front of the API", while
//   the next account's 401 on the same chat said what it was;
// - every request magpie still routed to it sent its chat and spent the
//   dead refresh token again, 2 to 4 seconds a try (21:13, 21:58, 22:10
//   after the first 12153 at 19:36; four requests at once at 23:12).
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { unz } from "./testdata/unz.mjs"

let WorkBuddyAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, _internal } = await import("./index.mjs"))
  settle = [..._internal.settleMs]
  _internal.settleMs.splice(0, Infinity, 1, 1, 1)
})
let settle
// the module is every test file's: its waits go back as they were
afterAll(() => _internal.settleMs.splice(0, Infinity, ...settle))
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  _internal.renewing.clear()
  _internal.renewed.clear()
  _internal.refusedRefresh.clear()
  _internal.aheadHeld.clear()
  _internal.agedTurns.clear()
})

const CHAT = "https://copilot.tencent.com/v2/chat/completions"
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const later = () => Date.now() + 340 * 86400_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "OK", data }))
const PAGE = "<html><head><title>401 Authorization Required</title></head></html>"
const refusedToken = () =>
  new Response(PAGE, { status: 401, headers: { "content-type": "text/html", "www-authenticate": 'Bearer realm="copilot", error="invalid_token", error_description="invalid token"' } })
// the 12153 of plugins#2156, word for word
const revoked = () =>
  new Response(JSON.stringify({ code: 12153, msg: "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)" }), { status: 401 })
const empty550 = () => new Response("", { status: 550 })
const RENEWED = { accessToken: "new", refreshToken: "r2", expiresIn: 340 * 86400, refreshExpiresIn: 340 * 86400 }
const STREAM = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
// firstAt is the time an unsent answer says WorkBuddy first refused the
// sign-in: "first at 2026-12-15 19:41:28 +08:00", read back to ms
const firstAt = (message) => {
  const m = /first at (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d:\d\d)/.exec(message)
  return m ? Date.parse(`${m[1]}T${m[2]}${m[3]}`) : NaN
}

function serve({ good = ["new"], refresh = () => ok(RENEWED), chat, meter } = {}) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const headers = new Headers(init?.headers)
    calls.push({ path: u.pathname, headers, body: unz(init?.body) })
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "")
    if (u.pathname === REFRESH) return refresh(headers)
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (u.pathname === SUMMARY) return meter ? meter(token) : good.includes(token) ? ok({ IsPaidUser: false, Packages: [] }) : refusedToken()
    if (chat) return chat(token)
    return good.includes(token) ? new Response(STREAM, { headers: { "content-type": "text/event-stream" } }) : refusedToken()
  }
  return calls
}
const of = (calls, path) => calls.filter((c) => c.path === path)

async function ask(auth, { sets = [] } = {}) {
  const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async (x) => sets.push(x) } } })
  const opts = await hooks.auth.loader(async () => auth)
  const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
  return opts.fetch(CHAT, { method: "POST", body })
}
const signedIn = (over = {}) => ({ type: "oauth", access: "old", refresh: "r1", expires: later(), refreshExpiresAt: later(), uid: "u1", ...over })

test("an empty 550 on a sign-in the billing API refuses is a 401: renewed and sent once more", async () => {
  const calls = serve({ chat: (t) => (t === "new" ? new Response(STREAM, { headers: { "content-type": "text/event-stream" } }) : empty550()) })
  const sets = []
  const res = await ask(signedIn(), { sets })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer new"])
  expect(of(calls, SUMMARY).map((c) => c.headers.get("authorization"))).toEqual(["Bearer old"])
  expect(sets[0]).toMatchObject({ body: { access: "new", refresh: "r2" } })
})

test("an empty 550 on a revoked sign-in says the sign-in was refused, and marks it", async () => {
  const calls = serve({ good: [], refresh: revoked, chat: () => empty550() })
  const res = await ask(signedIn())
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  const { error } = await res.json()
  expect(error.message).toBe(
    "WorkBuddy refused this account's sign-in (401); it refused the refresh token too " +
      "(refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)). " +
      "It answered 550 with an empty reply instead of 401. " +
      "Sign in to it again in magpie: Providers → WorkBuddy → this account's Sign in again.",
  )
  expect(error.message).not.toContain("firewall")
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
  expect(of(calls, REFRESH).length).toBe(1)
})

test("an empty 550 the billing API doesn't refuse passes on as it came, the chat sent once", async () => {
  const calls = serve({ good: ["old"], chat: () => empty550() })
  const res = await ask(signedIn())
  expect(res.status).toBe(550)
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
  expect(of(calls, SUMMARY).length).toBe(1)
  expect(of(calls, REFRESH).length).toBe(0)
})

test("an empty 550 the billing API doesn't answer passes on as it came", async () => {
  const calls = serve({ chat: () => empty550(), meter: () => { throw new Error("connection reset") } })
  const res = await ask(signedIn())
  expect(res.status).toBe(550)
  expect(of(calls, REFRESH).length).toBe(0)
})

test("a sign-in whose refresh token WorkBuddy revoked isn't sent or renewed again", async () => {
  const calls = serve({ good: [], refresh: revoked })
  const before = Date.now()
  const first = await ask(signedIn())
  const after = Date.now()
  expect(first.status).toBe(401)
  expect(first.headers.get("X-Magpie-Sign-In")).toBe("expired")
  const said = (await first.json()).error.message
  expect(said).toContain("it refused the refresh token too (refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401))")
  expect(said).not.toContain("not sent to WorkBuddy")
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
  expect(of(calls, REFRESH).length).toBe(1)

  // the next requests magpie routes to it, one after another and at once:
  // answered here, and their routing records say so, with WorkBuddy's
  // first words and when they came, so they don't read as WorkBuddy
  // refusing the account again (plugins#2156, 20:49 on 12-15)
  const again = [await ask(signedIn()), ...(await Promise.all([1, 2, 3, 4].map(() => ask(signedIn()))))]
  for (const r of again) {
    expect(r.status).toBe(401)
    expect(r.headers.get("X-Magpie-Sign-In")).toBe("expired")
    const message = (await r.json()).error.message
    expect(message).not.toBe(said)
    expect(message).toContain("it refused the refresh token too (refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)), first at ")
    expect(message).toContain("; not sent to WorkBuddy: this account is held signed out until it is signed in again.")
    expect(message).toContain("Sign in to it again in magpie")
    expect(firstAt(message)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000)
    expect(firstAt(message)).toBeLessThanOrEqual(after)
  }
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
  expect(of(calls, REFRESH).length).toBe(1)
})

test("the account signed in again is sent as any other", async () => {
  let calls = serve({ good: [], refresh: revoked })
  await ask(signedIn())
  calls = serve({ good: ["fresh"] })
  const res = await ask(signedIn({ access: "fresh", refresh: "r9" }))
  expect(res.status).toBe(200)
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
})

test("a refresh token refused ahead marks the sign-in and answers it signed out, unsent", async () => {
  // a sign-in two days old is renewed ahead of a request (AGED_MS)
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const iat = Math.floor(Date.now() / 1000) - 2 * 86400
  const jwt = `${b64({ alg: "none" })}.${b64({ iat, exp: iat + 30 * 86400 })}.x`
  const aged = () => signedIn({ access: jwt, expires: (iat + 30 * 86400) * 1000 })
  if (!_internal.ahead(aged())) throw new Error("the fixture isn't renewed ahead")
  const calls = serve({ good: [jwt], refresh: revoked })
  const res = await ask(aged())
  // the sign-in is gone even though its access token still had time: the
  // account is marked, and no chat is sent on the dead sign-in
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect((await res.json()).error.message).toContain("it refused the refresh token too (refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401))")
  expect(of(calls, REFRESH).length).toBe(1)
  expect(of(calls, "/v2/chat/completions").length).toBe(0)
  expect(_internal.aheadHeld.has("workbuddy\nr1")).toBe(false)
  // no wait asks the dead token again: the next request is answered unsent
  const again = await ask(aged())
  expect(again.status).toBe(401)
  expect(again.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect(of(calls, REFRESH).length).toBe(1)
  expect(of(calls, "/v2/chat/completions").length).toBe(0)
})
