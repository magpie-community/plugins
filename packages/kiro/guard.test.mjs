// Kiro suspends an account it takes for automated use: 403
// TEMPORARILY_SUSPENDED, "We detected unusual user activity". Every call
// made while suspended is another refusal on the account. The guard keeps
// magpie's calls on one account paced (two in flight, a gap between starts,
// minute/hour/day caps) and rests a suspended account for 72 hours, kept in
// magpie's config folder, without asking Kiro again meanwhile.
import { test, expect, afterAll, beforeAll, beforeEach, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

let plugin, internal, GUARD, SUSPENDED, guardSettings, guardKey, guardStatePath, makeGuard
beforeAll(async () => {
  // Bun reads HOME once, at start: run as HOME=$(mktemp -d) bun test, so
  // no real sign-in (~/.kiro, ~/.aws, kiro-cli's) is ever read or written
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ KiroAuthPlugin: plugin, _internal: internal } = await import("./index.mjs"))
  ;({ GUARD, SUSPENDED, guardSettings, guardKey, guardStatePath, makeGuard } = internal)
})
const offline = async () => { throw new Error("no network in tests") }
const realFetch = globalThis.fetch
globalThis.fetch = offline
let dir, savedXdg
beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME
  dir = mkdtempSync(join(tmpdir(), "kiro-guard-"))
  process.env.XDG_CONFIG_HOME = dir
})
afterEach(() => {
  globalThis.fetch = offline
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  rmSync(dir, { recursive: true, force: true })
})
afterAll(() => { globalThis.fetch = realFetch })

const clock = (start = 1_000_000) => {
  let t = start
  const waits = []
  return {
    now: () => t,
    sleep: async (ms) => { waits.push(ms); t += ms },
    set: (v) => (t = v),
    advance: (ms) => (t += ms),
    waits,
  }
}
const limits = (over = {}) => ({ guard: { maxConcurrent: 2, minGapMs: 0, jitterMs: 0, maxPerMinute: 0, maxPerHour: 0, maxPerDay: 0, ...over } })
const AUTH = { type: "oauth", access: "t", refresh: "r", expires: Date.now() + 60 * 60_000, method: "social", region: "us-east-1",
  profileArn: "arn:aws:codewhisperer:us-east-1:111111111111:profile/TEST", accountId: "me@example.com" }
const SUSPENDED_BODY = JSON.stringify({ message: "Your User ID is temporarily suspended. We detected unusual user activity and locked it as a security precaution. TEMPORARILY_SUSPENDED", reason: "TEMPORARILY_SUSPENDED" })

test("guardSettings reads options.guard and clamps what can't be used", () => {
  expect(guardSettings()).toEqual(GUARD)
  expect(guardSettings({ guard: { maxConcurrent: 1, minGapMs: 500, jitterMs: 0, maxPerMinute: 8, maxPerHour: 90, maxPerDay: 300, suspendMs: 1000 } })).toEqual({ maxConcurrent: 1, minGapMs: 500, jitterMs: 0, maxPerMinute: 8, maxPerHour: 90, maxPerDay: 300, suspendMs: 1000 })
  // a concurrency of zero is one, and words aren't numbers
  expect(guardSettings({ guard: { maxConcurrent: 0, minGapMs: "fast" } })).toEqual({ ...GUARD, maxConcurrent: 1 })
  expect(guardSettings({ guard: { maxConcurrent: 9.9 } }).maxConcurrent).toBe(9)
})

test("guardKey names an account as magpie does and never keeps a key's text", () => {
  expect(guardKey({ accountId: "me@example.com", profileArn: "arn" }, {})).toBe("me@example.com")
  expect(guardKey({ profileArn: "arn" }, {})).toBe("arn")
  expect(guardKey({}, { profile: "arn2" })).toBe("arn2")
  const k = guardKey({ key: "ksk_secret" }, {})
  expect(k).toMatch(/^key:[0-9a-f]{64}$/)
  expect(k).not.toContain("ksk_secret")
  expect(guardKey({}, {})).toBe("kiro")
})

test("a call starts at least minGapMs after the last, and the gap is waited out", async () => {
  const c = clock()
  const g = makeGuard(limits({ minGapMs: 1000, jitterMs: 0 }), { now: c.now, sleep: c.sleep, statePath: join(dir, "state.json") })
  const first = await g.enter("a", undefined)
  expect(c.waits).toEqual([])
  first.release()
  c.advance(100)
  const second = await g.enter("a", undefined)
  expect(c.waits).toEqual([900])
  expect(c.now()).toBe(1_001_000)
  second.release()
  expect(g.limits.minGapMs).toBe(1000)
})

test("minute, hour and day caps count earlier starts in their window", async () => {
  const c = clock()
  const g = makeGuard(limits({ maxPerMinute: 2 }), { now: c.now, sleep: c.sleep, statePath: join(dir, "state.json") })
  ;(await g.enter("a", undefined)).release()
  c.advance(100)
  ;(await g.enter("a", undefined)).release()
  c.advance(100)
  const third = await g.enter("a", undefined)
  expect(c.waits).toEqual([59_800])
  third.release()

  // an hour's cap is longer than the guard holds: magpie is told (429)
  const h = clock()
  const hourly = makeGuard(limits({ maxPerHour: 1 }), { now: h.now, sleep: h.sleep, statePath: join(dir, "state.json") })
  ;(await hourly.enter("a", undefined)).release()
  h.advance(1000)
  const refused = await hourly.enter("a", undefined)
  expect(refused.response.status).toBe(429)
  expect(refused.response.headers.get("x-kiro-guard")).toBe("limit")
  expect(Number(refused.response.headers.get("retry-after"))).toBeGreaterThan(3500)
  expect(h.waits).toEqual([])
  expect((await refused.response.json()).message).toContain("paced")
})

test("a second call waits for the account's slot, and a queued wait can be cancelled", async () => {
  const c = clock()
  const g = makeGuard(limits({ maxConcurrent: 1 }), { now: c.now, sleep: c.sleep, statePath: join(dir, "state.json") })
  const first = await g.enter("a", undefined)
  let second = null
  const p = g.enter("a", undefined).then((v) => (second = v))
  await Promise.resolve()
  expect(second).toBeNull()
  first.release()
  await p
  expect(second?.release).toBeFunction()
  second.release()

  const held = await g.enter("a", undefined)
  const ctl = new AbortController()
  const waiting = g.enter("a", ctl.signal)
  await Promise.resolve()
  ctl.abort()
  const e = await waiting.then(() => null, (err) => err)
  expect(e?.name).toBe("AbortError")
  held.release()
})

test("a suspension 403 rests the account in the state file and is answered without asking Kiro", async () => {
  const c = clock()
  const statePath = join(dir, "state.json")
  const g = makeGuard(limits({ suspendMs: 72 * 60 * 60 * 1000 }), { now: c.now, sleep: c.sleep, statePath })
  expect(g.rest("acct")).toBeNull()
  g.suspend("acct", SUSPENDED_BODY)
  const rest = g.rest("acct")
  expect(rest?.until).toBe(c.now() + 72 * 60 * 60 * 1000)
  expect(rest?.why).toContain("temporarily suspended")
  const file = JSON.parse(readFileSync(statePath, "utf8"))
  expect(file.accounts.acct.until).toBe(rest.until)
  const refused = await g.enter("acct", undefined)
  expect(refused.response.status).toBe(403)
  expect(refused.response.headers.get("x-kiro-guard")).toBe("rest")
  expect(Number(refused.response.headers.get("retry-after"))).toBeGreaterThan(0)
  expect((await refused.response.json()).message).toContain("temporarily suspended")
  // still resting until the time passes, then it asks again
  c.advance(72 * 60 * 60 * 1000 - 1)
  expect(g.rest("acct")).not.toBeNull()
  c.advance(1)
  expect(g.rest("acct")).toBeNull()
  const ok = await g.enter("acct", undefined)
  expect(ok.release).toBeFunction()
  ok.release()
})

test("clearing the state file's entry clears the rest without a restart", async () => {
  const c = clock()
  const statePath = join(dir, "state.json")
  const g = makeGuard(limits(), { now: c.now, sleep: c.sleep, statePath })
  g.suspend("acct", SUSPENDED_BODY)
  expect(g.rest("acct")).not.toBeNull()
  writeFileSync(statePath, JSON.stringify({ version: 1, accounts: {} }))
  expect(g.rest("acct")).toBeNull()
})

test("SUSPENDED matches Kiro's suspension words, not an ordinary refusal", () => {
  expect(SUSPENDED.test(SUSPENDED_BODY)).toBe(true)
  expect(SUSPENDED.test("Your User ID is temporarily suspended.")).toBe(true)
  expect(SUSPENDED.test("Your access to this model is restricted. You can continue using other available models.")).toBe(false)
  expect(SUSPENDED.test('{"message":"USER_REQUEST_RATE_EXCEEDED"}')).toBe(false)
})

test("magpie's Kiro request that gets a suspension 403 is rested, and the next one never reaches Kiro", async () => {
  const seen = { chats: 0, features: 0 }
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    if (url.pathname === "/featureConfiguration") {
      seen.features++
      return Response.json({ configuration: {} })
    }
    if (url.pathname === "/generateAssistantResponse") {
      seen.chats++
      return new Response(SUSPENDED_BODY, { status: 403, headers: { "content-type": "application/json" } })
    }
    return new Response("{}", { status: 404 })
  }
  const hooks = await plugin({ client: { auth: { set: async () => {} } }, magpie: {} }, limits())
  const l = await hooks.auth.loader(async () => AUTH)
  const req = () => l.fetch("https://kiro.invalid/v1/messages", { method: "POST", headers: { "X-Magpie-Conversation": "s1" },
    body: JSON.stringify({ model: "claude-haiku-5.5", messages: [{ role: "user", content: "hi" }] }) })
  const first = await req()
  expect(first.status).toBe(403)
  expect((await first.json()).error.message).toContain("temporarily suspended")
  // one vendor call: no token refresh and no retry after a suspension
  expect(seen.chats).toBe(1)
  const state = JSON.parse(readFileSync(guardStatePath(), "utf8"))
  expect(state.accounts["me@example.com"].until).toBeGreaterThan(Date.now())
  const second = await req()
  expect(second.status).toBe(403)
  expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0)
  expect((await second.json()).error.message).toContain("resting until")
  expect(seen.chats).toBe(1)
})

test("usage and models skip Kiro while the account rests", async () => {
  mkdirSync(join(dir, "magpie"), { recursive: true })
  writeFileSync(guardStatePath(), JSON.stringify({ version: 1, accounts: { "me@example.com": { at: Date.now(), until: Date.now() + 60 * 60_000, why: "unusual user activity" } } }))
  const hooks = await plugin({ client: { auth: { set: async () => {} } }, magpie: {} }, limits())
  const u = await hooks.auth.usage(async () => AUTH)
  expect(u.error).toContain("temporarily suspended")
  expect(u.signIn).toBe("kept")
  const m = await hooks.provider.models({ models: { one: { id: "one" } } }, { auth: AUTH })
  expect(m[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(m[Symbol.for("magpie.fellBackWhy")]).toContain("temporarily suspended")
  expect(m.one).toEqual({ id: "one" })
})
