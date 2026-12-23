// plugins#2001: magpie renews a sign-in ahead of its end (auth.refresh), and
// a sign-in nothing uses is not renewed: an account nobody uses shouldn't cost
// a call to Kiro, and the failures of those calls are what a quiet machine
// keeps seeing. A sign-in that is used is renewed as before, and a request's
// own refresh renews a sign-in nothing used yet, so a long session goes on.
//
// The clock is set here (setSystemTime): nothing waits for time to pass, and
// no test reaches the network or reads the real HOME.
import { test, expect, afterAll, beforeAll, afterEach, setSystemTime } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let plugin
beforeAll(async () => {
  // Bun reads HOME once, at start: run as HOME=$(mktemp -d) bun test, so
  // no real sign-in (~/.kiro, ~/.aws, kiro-cli's) is ever read or written
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ KiroAuthPlugin: plugin } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  setSystemTime() // the real clock again
})

const PROFILE = "arn:aws:codewhisperer:us-east-1:111111111111:profile/TEST"
const REFRESH = "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken"
const NOW = Date.parse("2026-12-20T10:00:00Z")
const HOUR = 60 * 60 * 1000
const signIn = (over = {}) => ({ type: "oauth", access: "old", refresh: "r1", expires: NOW + 5 * 60_000, method: "social",
  region: "us-east-1", profileArn: PROFILE, accountId: "me@example.com", ...over })

// kiro answers the refresh with a new token, and every request to Kiro's
// API with a 500; it notes both.
function kiro() {
  const seen = { refreshes: [], sent: [] }
  globalThis.fetch = async (url, init) => {
    if (String(url) === REFRESH) {
      seen.refreshes.push(JSON.parse(init.body))
      return Response.json({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
    }
    seen.sent.push(new URL(String(url)).pathname)
    return new Response(JSON.stringify({ message: "boom" }), { status: 500 })
  }
  return seen
}
const hooksWith = async () => {
  const saves = []
  const hooks = await plugin({ client: { auth: { set: async (r) => void saves.push(r) } } })
  return { hooks, saves }
}

// serve is a request through the plugin: the sign-in is in use from then on
async function serve(hooks, auth) {
  const l = await hooks.auth.loader(async () => auth)
  const res = await l.fetch("https://kiro.invalid/v1/messages", { method: "POST",
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] }) })
  return res.status
}

test("a sign-in nothing uses is not renewed: no call to Kiro and no timer (plugins#2001)", async () => {
  setSystemTime(new Date(NOW))
  const seen = kiro()
  const timers = []
  const realTimeout = globalThis.setTimeout
  globalThis.setTimeout = (...args) => {
    timers.push(args)
    return realTimeout(...args)
  }
  try {
    const { hooks } = await hooksWith()
    expect(await hooks.auth.refresh(signIn())).toBeUndefined()
  } finally {
    globalThis.setTimeout = realTimeout
  }
  expect(seen.refreshes).toEqual([])
  expect(seen.sent).toEqual([])
  expect(timers).toEqual([])
})

test("a sign-in that served a request is renewed as before (plugins#2001)", async () => {
  setSystemTime(new Date(NOW))
  const seen = kiro()
  const { hooks } = await hooksWith()
  expect(await serve(hooks, signIn())).toBe(500)
  const got = await hooks.auth.refresh(signIn())
  expect(got).toMatchObject({ access: "new", refresh: "r2" })
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
})

test("a sign-in that served nothing for two hours isn't renewed (plugins#2001)", async () => {
  setSystemTime(new Date(NOW))
  const seen = kiro()
  const { hooks } = await hooksWith()
  expect(await serve(hooks, signIn())).toBe(500)
  setSystemTime(new Date(NOW + 3 * HOUR))
  expect(await hooks.auth.refresh(signIn())).toBeUndefined()
  expect(seen.refreshes).toEqual([])
})

test("a request renews a sign-in nothing used yet, so a long session goes on (plugins#2001)", async () => {
  setSystemTime(new Date(NOW))
  const seen = kiro()
  const { hooks } = await hooksWith()
  const lapsed = signIn({ expires: NOW - 1000 })
  expect(await serve(hooks, lapsed)).toBe(500)
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
})
