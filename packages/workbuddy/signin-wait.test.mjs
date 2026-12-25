// A browser sign-in waits for WorkBuddy to confirm it, and a request that
// gets no answer ends the wait, saying which host and what is in the way.
// Bjing (Discord, 2026-12-04) signed in on the web page ("登录成功") while
// magpie, asking copilot.tencent.com through 全局代理, kept on "this
// finishes by itself"; the account's usage read failed the same way.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
const times = { ..._internal.SIGN_IN }
afterEach(() => {
  globalThis.fetch = real
  Object.assign(_internal.SIGN_IN, times)
})

const site = _internal.SITES.workbuddy
const quick = () => Object.assign(_internal.SIGN_IN, { poll: 10, total: 5000, ask: 100, unanswered: 3 })
const ok = (data) => new Response(JSON.stringify({ code: 0, data }))
const notYet = () => new Response(JSON.stringify({ code: 11217, msg: "not yet" }), { status: 200 })
const state = () => ok({ state: "s", authUrl: "https://www.workbuddy.cn/login?platform=workbuddy" })
const token = () => ok({ accessToken: "a2", refreshToken: "r2", expiresIn: 3600 })
const account = () => ok({ uid: "u2", nickname: "second", type: "personal" })

// fake is WorkBuddy with checks(n) as its answer to the n-th token check
const fake = (checks) => {
  const asked = { token: 0 }
  globalThis.fetch = async (url, init) => {
    const p = new URL(String(url)).pathname
    if (p.endsWith("/auth/state")) return state()
    if (p.endsWith("/login/account")) return account()
    if (p.endsWith("/auth/token")) return checks(++asked.token, init?.signal)
    return ok({})
  }
  return asked
}
// held never answers, and ignores its signal too
const held = () => new Promise(() => {})
// stalled never answers but ends with its signal, as Bun's fetch does
const stalled = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))

for (const [name, hang] of [["ignores its signal", (n, s) => held()], ["ends with its signal", (n, s) => stalled(s)]]) {
  test(`a check that gets no answer ends the sign-in, naming the host and the proxy (a fetch that ${name})`, async () => {
    quick()
    const asked = fake(hang)
    const flow = await _internal.browserSignIn(site)
    const start = Date.now()
    const r = await flow.callback()
    expect(r.type).toBe("failed")
    expect(r.error).toContain("copilot.tencent.com")
    expect(r.error).toContain("3 times in a row")
    expect(r.error).toContain("proxy")
    expect(asked.token).toBe(3)
    expect(Date.now() - start).toBeLessThan(4000)
  })
}

test("a slow WorkBuddy that answers is waited for", async () => {
  quick()
  fake(async (n) => {
    await Bun.sleep(60)
    return n < 4 ? notYet() : token()
  })
  const r = await (await _internal.browserSignIn(site)).callback()
  expect(r.type).toBe("success")
  expect(r.access).toBe("a2")
  expect(r.accountId).toBe("second")
})

test("a check that went unanswered once is asked again", async () => {
  quick()
  const asked = fake((n, s) => (n % 2 ? stalled(s) : n < 6 ? notYet() : token()))
  const r = await (await _internal.browserSignIn(site)).callback()
  expect(r.type).toBe("success")
  expect(asked.token).toBe(6)
})

test("a sign-in WorkBuddy never confirms ends at its deadline", async () => {
  Object.assign(_internal.SIGN_IN, { poll: 10, total: 300, ask: 100, unanswered: 3 })
  fake(() => notYet())
  const r = await (await _internal.browserSignIn(site)).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toContain('answered "not finished yet" for 0 minutes')
  expect(r.error).toContain("open the sign-in page in a private window")
  expect(r.error).not.toContain("sign out")
})

test("a sign-in whose page WorkBuddy confirmed, but whose account it never named, says it timed out", async () => {
  Object.assign(_internal.SIGN_IN, { poll: 10, total: 300, ask: 100, unanswered: 3 })
  globalThis.fetch = async (url) => {
    const p = new URL(String(url)).pathname
    if (p.endsWith("/auth/state")) return state()
    if (p.endsWith("/auth/token")) return token()
    return new Response(JSON.stringify({ code: 12151, msg: "not yet" }))
  }
  const r = await (await _internal.browserSignIn(site)).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("didn't confirm the sign-in within 0 minutes")
})

test("a sign-in magpie gave up on stops asking", async () => {
  quick()
  Object.assign(_internal.SIGN_IN, { ask: 10_000 })
  const asked = fake((n, s) => (n === 1 ? notYet() : stalled(s)))
  const flow = await _internal.browserSignIn(site)
  const ctl = new AbortController()
  const done = flow.callback(undefined, { signal: ctl.signal })
  while (asked.token < 2) await Bun.sleep(5)
  const at = Date.now()
  ctl.abort()
  const r = await done
  expect(r.type).toBe("failed")
  expect(Date.now() - at).toBeLessThan(500)
  await Bun.sleep(100)
  expect(asked.token).toBe(2)
})

test("a sign-in page asked for and not answered names the host", async () => {
  globalThis.fetch = async () => {
    throw new DOMException("The operation timed out.", "TimeoutError")
  }
  await expect(_internal.browserSignIn(site)).rejects.toThrow(/copilot\.tencent\.com.*didn't answer in time: The operation timed out\. A proxy/)
})

test("WorkBuddy's own refusal of a check is said as it was", async () => {
  quick()
  fake(() => new Response(JSON.stringify({ code: 10001, msg: "state invalid" }), { status: 400 }))
  const r = await (await _internal.browserSignIn(site)).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("state invalid")
  expect(r.error).not.toContain("proxy")
})
