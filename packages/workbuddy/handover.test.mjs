// A conversation is handed to the next account when WorkBuddy ends one's
// sign-in, but not to a third when it ends the next one's too within ten
// minutes: accounts were lost one after another as the same conversation
// came to each (plugins#2156).
import { test, expect, beforeAll, afterAll, afterEach, setSystemTime } from "bun:test"
import { realpathSync, rmSync, mkdtempSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const CHAT = "https://copilot.tencent.com/v2/chat/completions"
const REFRESH = "/v2/plugin/auth/token/refresh"
const DAY = 86400_000
const START = Date.parse("2027-01-02T04:00:00Z")
const SESSION = "x-magpie-workbuddy-session"
const real = globalThis.fetch
let dir, WorkBuddyAuthPlugin, _internal, settle
// a sign-in ended stays known for good, so each test has accounts of its own
let run = 0

beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME set to a new temp directory")
  dir = mkdtempSync(join(tmpdir(), "workbuddy-handover-"))
  process.env.OPENCODE_WORKBUDDY_STATE = join(dir, "state.json")
  ;({ WorkBuddyAuthPlugin, _internal } = await import("./index.mjs?handover"))
  settle = [..._internal.settleMs]
  _internal.settleMs.splice(0, Infinity, 1, 1, 1)
})
afterAll(() => {
  delete process.env.OPENCODE_WORKBUDDY_STATE
  setSystemTime()
  globalThis.fetch = real
  rmSync(dir, { recursive: true, force: true })
  _internal.settleMs.splice(0, Infinity, ...settle)
})
afterEach(() => {
  run++
  setSystemTime()
  _internal.endedIn?.clear()
  for (const m of ["renewing", "renewed", "refusedRefresh", "refusedAnew", "aheadHeld"]) _internal[m].clear()
  rmSync(join(dir, "state.json"), { force: true })
})

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } })
// the accounts in alive are served; any other's token is refused, and its
// refresh token is revoked (the 12153 of plugins#2156, word for word)
function serve(alive) {
  const sent = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const token = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "")
    if (u.pathname === REFRESH) {
      sent.push("renew")
      return json({ code: 12153, msg: "refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)" }, 401)
    }
    if (u.pathname === "/v2/chat/completions") {
      sent.push(token)
      if (alive.some((n) => n + run === token)) return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } })
      return new Response("<html><head><title>401 Authorization Required</title></head></html>", {
        status: 401,
        headers: { "content-type": "text/html", "www-authenticate": 'Bearer realm="copilot", error="invalid_token", error_description="invalid token"' },
      })
    }
    return json({ code: 0, data: { models: [] } })
  }
  return sent
}
async function ask(name, session, over = {}) {
  const hooks = await WorkBuddyAuthPlugin({ client: { auth: { set: async () => {} } } })
  const auth = { type: "oauth", access: name + run, refresh: "r-" + name + run, expires: Date.now() + 300 * DAY, refreshExpiresAt: Date.now() + 300 * DAY, uid: "u-" + name + run, ...over }
  const opts = await hooks.auth.loader(async () => auth)
  const res = await opts.fetch(CHAT, {
    method: "POST",
    headers: session ? { [SESSION]: session } : {},
    body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] }),
  })
  return { status: res.status, mark: res.headers.get("X-Magpie-Sign-In"), text: await res.text() }
}

test("two accounts ended in one conversation: the third is asked nothing", async () => {
  const sent = serve(["c"])
  expect(await ask("a", "s1")).toMatchObject({ status: 401, mark: "expired" })
  expect(await ask("b", "s1")).toMatchObject({ status: 401, mark: "expired" })
  sent.length = 0
  const c = await ask("c", "s1")
  expect(sent).toEqual([])
  expect(c).toMatchObject({ status: 451, mark: "kept" })
  const { error } = JSON.parse(c.text)
  expect(error.code).toBe("conversation_held")
  expect(error.message).toContain("ended the sign-in of 2 accounts in this conversation")
  expect(error.message).toContain("for 10 more min")
  // another conversation on the same account goes on
  expect((await ask("c", "s2")).status).toBe(200)
  // and so does one that names no session
  expect((await ask("c", "")).status).toBe(200)
})

test("one account ended: the conversation goes to the next as before", async () => {
  const sent = serve(["b"])
  expect((await ask("a", "s1")).status).toBe(401)
  // the same account refused again is still one
  expect((await ask("a", "s1")).status).toBe(401)
  expect((await ask("b", "s1")).status).toBe(200)
  expect(sent.at(-1)).toBe("b" + run)
})

test("the conversation goes on ten minutes after the second", async () => {
  serve(["c"])
  setSystemTime(new Date(START))
  await ask("a", "s1")
  await ask("b", "s1")
  setSystemTime(new Date(START + 9 * 60_000))
  expect((await ask("c", "s1")).status).toBe(451)
  setSystemTime(new Date(START + 10 * 60_000 + 1))
  expect((await ask("c", "s1")).status).toBe(200)
})

test("two ended more than ten minutes apart hold nothing", async () => {
  serve(["c"])
  setSystemTime(new Date(START))
  await ask("a", "s1")
  setSystemTime(new Date(START + 11 * 60_000))
  await ask("b", "s1")
  expect((await ask("c", "s1")).status).toBe(200)
})

test("a refusal known before is no account ended in this conversation", async () => {
  const sent = serve(["c"])
  await ask("a", "s1")
  await ask("b", "s2")
  sent.length = 0
  // both answered unsent, in a third conversation
  expect((await ask("a", "s3")).status).toBe(401)
  expect((await ask("b", "s3")).status).toBe(401)
  expect(sent).toEqual([])
  expect((await ask("c", "s3")).status).toBe(200)
})

test("a renewal refused before the chat is sent counts, and a held one renews nothing", async () => {
  const due = { expires: Date.now() - 1000 }
  const sent = serve([])
  expect(await ask("a", "s1", due)).toMatchObject({ status: 401, mark: "expired" })
  expect(await ask("b", "s1", due)).toMatchObject({ status: 401, mark: "expired" })
  expect(sent).toEqual(["renew", "renew"])
  expect((await ask("c", "s1", due)).status).toBe(451)
  expect(sent).toEqual(["renew", "renew"])
})
