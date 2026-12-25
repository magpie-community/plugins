// An access token WorkBuddy refuses right after giving it out: it has just
// taken the refresh token, so one such answer doesn't say the sign-in is
// gone. It marked the account signed out at once, so a while in which
// WorkBuddy took no access token signed out every account whose usage was
// read in it; and nothing but a new sign-in took the mark off, with every
// answer after it good. Both editions.
import { test, expect, describe, beforeAll, afterAll, afterEach, setSystemTime } from "bun:test"
import { realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } from "./index.mjs"

const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
const settle = [..._internal.settleMs]

beforeAll(() => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  _internal.settleMs.splice(0, Infinity, 1, 1, 1)
})
afterAll(() => {
  globalThis.fetch = real
  _internal.settleMs.splice(0, Infinity, ...settle)
})
afterEach(() => {
  setSystemTime()
  globalThis.fetch = offline
  for (const m of ["renewing", "renewed", "refusedRefresh", "refusedAnew", "aheadHeld", "agedTurns", "unsavedSignIns", "unsure", "failed", "answeredAt", "refusedAt"]) _internal[m]?.clear()
})

const EDITIONS = {
  workbuddy: { plugin: WorkBuddyAuthPlugin, api: "https://copilot.tencent.com/v2" },
  "workbuddy-ai": { plugin: WorkBuddyAIAuthPlugin, api: "https://www.workbuddy.ai/v2" },
}
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const CHAT = "/v2/chat/completions"
const TTS = "/agenttool/v1/tts"
const DAY = 86400_000
const MIN = 60_000
const json = (status, o) => new Response(JSON.stringify(o), { status })
const ok = (data) => json(200, { code: 0, msg: "OK", data })
const PAGE = "<html><head><title>401 Authorization Required</title></head></html>"
const refusedToken = () => new Response(PAGE, { status: 401, headers: { "www-authenticate": 'Bearer realm="copilot", error="invalid_token"' } })
const gone = () => json(401, { code: 12153, msg: "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)" })

// serve is a WorkBuddy that gives a new pair at each refresh (a refresh
// token once), and takes an access token when takes(token, path) says so.
function serve(takes) {
  const calls = []
  let n = 0
  const spent = new Set()
  const s = { calls, takes, refresh: null }
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const h = new Headers(init?.headers)
    const token = (h.get("authorization") ?? "").replace(/^Bearer /, "")
    calls.push({ path: u.pathname, token })
    if (u.pathname === REFRESH) {
      if (s.refresh) return s.refresh()
      const r = h.get("x-refresh-token") ?? ""
      if (r && spent.has(r)) return gone()
      spent.add(r)
      n++
      return ok({ accessToken: `new-${n}`, refreshToken: `r-${n}`, expiresIn: 340 * 86400, refreshExpiresIn: 340 * 86400 })
    }
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (!s.takes(token, u.pathname)) return refusedToken()
    if (u.pathname === SUMMARY) return ok({ IsPaidUser: false, Packages: [] })
    if (u.pathname === CHAT) await s.hold
    if (u.pathname === CHAT) return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } })
    return ok({})
  }
  return s
}
const count = (s, path = REFRESH) => s.calls.filter((c) => c.path === path).length

for (const [id, ed] of Object.entries(EDITIONS)) {
  // an account as magpie keeps it: its sign-in, and the mark magpie would
  // have on it, going by what the plugin says (internal/provider
  // notePluginSaid: expired marks, renewed takes the mark off, kept leaves
  // it as it is)
  const account = (name, over = {}) => {
    const uid = `${id}-${name}`.replace(/[^a-z0-9]+/gi, "-")
    const it = { marked: false, logs: [], saved: { type: "oauth", access: `access-${uid}`, refresh: `refresh-${uid}`, expires: Date.now() + 340 * DAY, refreshExpiresAt: Date.now() + 340 * DAY, uid, domain: "", ...over } }
    it.hooks = ed.plugin({ client: { auth: { set: async (r) => { it.saved = r.body } }, app: { log: async ({ body }) => { it.logs.push(body) } } } })
    const told = (said) => {
      if (said === "expired") it.marked = true
      if (said === "renewed") it.marked = false
      return said
    }
    it.usage = async () => {
      const u = await (await it.hooks).auth.usage(async () => it.saved)
      return { said: told(u.signIn), error: u.error }
    }
    const post = async (path, body) => {
      const opts = await (await it.hooks).auth.loader(async () => it.saved)
      const res = await opts.fetch(ed.api + path, { method: "POST", body: JSON.stringify(body) })
      const text = await res.text()
      return { status: res.status, said: told(res.headers.get("X-Magpie-Sign-In")), error: res.ok ? undefined : JSON.parse(text).error.message }
    }
    it.chat = () => post("/chat/completions", { model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
    it.speech = () => post("/audio/speech", { model: "workbuddy-tts", input: "Say ok." })
    return it
  }

  describe(id, () => {
    for (const what of ["usage", "chat", "speech"]) test(`${what}: a token refused right after it was renewed keeps the account`, async () => {
      const a = account(`one ${what}`)
      const s = serve(() => false)
      const first = await a[what]()
      expect(first.said).toBe("kept")
      expect(first.error).toContain("it refused the token renewed for it too; tried again after a wait")
      expect(count(s)).toBe(1)
      // the renewal itself was kept, and nothing is renewed in the wait
      expect(a.saved.access).toBe("new-1")
      for (const w of ["usage", "chat", "speech"]) expect((await a[w]()).said).toBe("kept")
      expect(count(s)).toBe(1)
      expect(a.marked).toBe(false)
      const lines = a.logs.filter((l) => l.level === "warn")
      expect(lines.length).toBe(1)
      expect(lines[0].message).toMatch(/refused the token it had just renewed the sign-in with; the account is kept, and renewed again after a wait \(.* was refused \(401\); sign-in [0-9a-f]{8}, /)
      // WorkBuddy takes the token again: the account goes on with no renewal
      s.takes = () => true
      expect((await a.chat()).status).toBe(200)
      expect((await a.usage()).error).toBeUndefined()
      expect(count(s)).toBe(1)
    })

    test("seven accounts read in one poll while WorkBuddy takes no token: all are kept, and go on after it", async () => {
      const all = Array.from({ length: 7 }, (_, i) => account(`poll ${i}`))
      const s = serve(() => false)
      await Promise.all(all.map((a) => a.usage()))
      expect(all.map((a) => a.marked)).toEqual(all.map(() => false))
      expect(count(s)).toBe(7)
      s.takes = () => true
      for (const a of all) {
        expect((await a.usage()).said).toBe("renewed")
        expect((await a.chat()).status).toBe(200)
      }
      expect(count(s)).toBe(7)
    })

    for (const what of ["usage", "chat"]) test(`${what}: six in a row need a sign-in, and aren't renewed any more; a new sign-in starts afresh`, async () => {
      const a = account(`six ${what}`)
      const s = serve(() => false)
      let now = Date.now()
      for (let n = 1; n <= 6; n++) {
        const r = await a[what]()
        expect([n, r.said]).toEqual([n, n < 6 ? "kept" : "expired"])
        expect(count(s)).toBe(n)
        // a moment before the wait ends it still isn't renewed
        if (n < 6) {
          setSystemTime(new Date(now + 2 ** (n - 1) * MIN - 1000))
          expect((await a[what]()).said).toBe("kept")
          expect(count(s)).toBe(n)
          now += 2 ** (n - 1) * MIN + 1000
          setSystemTime(new Date(now))
        }
      }
      expect(a.marked).toBe(true)
      expect(a.logs.at(-1).message).toContain("it needs a sign-in, refused so 6 times in a row")
      setSystemTime(new Date(now + DAY / 2))
      const more = await a[what]()
      expect(more.said).toBe("expired")
      expect(more.error).toContain("6 times in a row")
      expect(count(s)).toBe(6)
      // signed in again: one refusal of its renewed token keeps it again
      a.marked = false
      a.saved = { ...a.saved, access: "again", refresh: "again-r" }
      expect((await a[what]()).said).toBe("kept")
      expect(count(s)).toBe(7)
      expect(a.marked).toBe(false)
    })

    test("needing a sign-in after six, the account goes on by itself once WorkBuddy takes its token", async () => {
      const a = account("back")
      const s = serve(() => false)
      let now = Date.now()
      for (let n = 1; n <= 6; n++) {
        await a.usage()
        setSystemTime(new Date((now += 20 * MIN)))
      }
      expect(a.marked).toBe(true)
      s.takes = () => true
      expect((await a.usage()).said).toBe("renewed")
      expect(a.marked).toBe(false)
      expect(count(s)).toBe(6)
      // and the count starts over
      s.takes = () => false
      expect((await a.usage()).said).toBe("kept")
    })

    test("requests refused at once count once", async () => {
      const a = account("burst")
      const s = serve(() => false)
      const got = await Promise.all(Array.from({ length: 8 }, () => a.chat()))
      expect(got.map((r) => r.said)).toEqual(got.map(() => "kept"))
      expect(count(s)).toBe(1)
      expect([..._internal.refusedAnew.values()].map((h) => h.n)).toEqual([1])
    })

    test("a good usage read doesn't end the count of refused chats, nor take their mark off", async () => {
      const a = account("chat alone")
      const s = serve((_, path) => path !== CHAT)
      let now = Date.now()
      for (let n = 1; n <= 6; n++) {
        expect((await a.chat()).said).toBe(n < 6 ? "kept" : "expired")
        expect((await a.usage()).said).toBe(n < 6 ? "renewed" : "kept")
        setSystemTime(new Date((now += 20 * MIN)))
      }
      expect(count(s)).toBe(6)
      expect(a.marked).toBe(true)
      await a.chat()
      expect(count(s)).toBe(6)
      // a chat that goes through does
      s.takes = () => true
      expect((await a.chat()).said).toBe("renewed")
      expect(a.marked).toBe(false)
    })

    for (const what of ["usage", "chat"]) test(`${what}: an answer that goes through takes magpie's mark off the account`, async () => {
      const a = account(`mark ${what}`)
      a.marked = true
      const s = serve(() => true)
      await a[what]()
      expect(a.marked).toBe(false)
      expect(count(s)).toBe(0)
    })

    test("a sign-in WorkBuddy ended is still marked at once, and stays so", async () => {
      const a = account("ended")
      const s = serve(() => false)
      s.refresh = gone
      expect((await a.usage()).said).toBe("expired")
      s.takes = () => true
      expect((await a.usage()).said).toBe("expired")
      expect((await a.chat()).said).toBe("expired")
      expect(a.marked).toBe(true)
      expect(count(s)).toBe(1)
    })

    test("a chat answered after WorkBuddy ended the sign-in leaves the mark on", async () => {
      const a = account("in flight")
      const s = serve((_, path) => path === CHAT)
      s.refresh = gone
      let go
      s.hold = new Promise((r) => (go = r))
      const chat = a.chat()
      while (!count(s, CHAT)) await new Promise((r) => setTimeout(r, 1))
      expect((await a.usage()).said).toBe("expired")
      go()
      expect(await chat).toMatchObject({ status: 200, said: "kept" })
      expect(a.marked).toBe(true)
    })
  })
}
