// A chat WorkBuddy answers 401 is renewed once and sent once more, before
// the token's time: a browser sign-in's token lasts as long as its refresh
// token (about 340 days), and one WorkBuddy refused before then was
// refused on every request for months, renewed by nothing, its 401 passed
// on as WorkBuddy's HTML page (wenchen855443 on X: "with WorkBuddy as the
// provider, requests return a 401"). What WorkBuddy answers is as measured
// on www.workbuddy.ai on 2026-10-23: a token it doesn't take gets 401 with
// WWW-Authenticate error="invalid_token"; a refresh token it doesn't take
// gets HTTP 401 {"code":12153, "msg":"...invalid_grant..."}.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { unz } from "./testdata/unz.mjs"

let WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  _internal.renewing.clear()
  _internal.refusedRefresh.clear()
  _internal.refusedAnew.clear()
  _internal.renewed.clear()
  _internal.desktopHeld.clear()
})

const CHAT = "https://www.workbuddy.ai/v2/chat/completions"
const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const later = () => Date.now() + 340 * 86400_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "OK", data }))
const PAGE = "<html><head><title>401 Authorization Required</title></head><body><center><h1>401 Authorization Required</h1></center></body></html>"
// WorkBuddy's front door refusing a token, as it does
const refusedToken = () =>
  new Response(PAGE, { status: 401, headers: { "content-type": "text/html; charset=utf-8", "www-authenticate": 'Bearer realm="copilot", error="invalid_token", error_description="invalid token"' } })
// a 401 that says nothing of the token (as some of WorkBuddy's paths answer an accepted one)
const bare401 = () => new Response(PAGE, { status: 401, headers: { "content-type": "text/html" } })
const refreshRefused = () =>
  new Response(JSON.stringify({ code: 12153, msg: "12153:refresh token failed:400 Bad Request: invalid_grant: Invalid refresh token" }), { status: 401 })
const RENEWED = { accessToken: "new", refreshToken: "r2", expiresIn: 340 * 86400, refreshExpiresIn: 340 * 86400 }
const STREAM = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'

// serve answers each path with routes[path](headers, body); a chat is
// served while its token is in good, else refused.
function serve({ good = ["new"], refresh = () => ok(RENEWED), chat, meter } = {}) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const headers = new Headers(init?.headers)
    calls.push({ path: u.pathname, headers, body: unz(init?.body) })
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "")
    if (u.pathname === REFRESH) return refresh(headers)
    // the model list a chat that names no effort reads its default from
    // (withDefaultEffort): no model listed, so no effort added
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (u.pathname === SUMMARY) return meter ? meter(token) : good.includes(token) ? ok({ IsPaidUser: false, Packages: [] }) : refusedToken()
    if (chat) return chat(token)
    return good.includes(token) ? new Response(STREAM, { headers: { "content-type": "text/event-stream" } }) : refusedToken()
  }
  return calls
}
const of = (calls, path) => calls.filter((c) => c.path === path)

// ask is one chat through the loader of a browser sign-in stored as auth;
// stored() is what getAuth reads each time (another process may save)
async function ask(auth, { plugin = WorkBuddyAIAuthPlugin, sets = [], stored } = {}) {
  const hooks = await plugin({ client: { auth: { set: async (x) => sets.push(x) } } })
  const read = stored ?? (async () => auth)
  const opts = await hooks.auth.loader(read)
  const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
  return opts.fetch(CHAT, { method: "POST", body })
}
const signedIn = (over = {}) => ({ type: "oauth", access: "old", refresh: "r1", expires: later(), refreshExpiresAt: later(), uid: "u1", domain: "www.workbuddy.ai", ...over })

test("a 401 before the token's time is renewed, saved and sent once more, which takes a mark off", async () => {
  const calls = serve()
  const sets = []
  const res = await ask(signedIn(), { sets })
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(STREAM)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  const chats = of(calls, "/v2/chat/completions")
  expect(chats.map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer new"])
  expect(chats[1].body).toBe(chats[0].body) // the same request, again
  const r = of(calls, REFRESH)
  expect(r.length).toBe(1)
  expect(r[0].headers.get("x-refresh-token")).toBe("r1")
  expect(sets.length).toBe(1)
  expect(sets[0]).toMatchObject({ path: { id: "workbuddy-ai" }, body: { access: "new", refresh: "r2", uid: "u1" } })
})

test("a refresh WorkBuddy turns away too ends in signing in again, the account marked", async () => {
  const calls = serve({ refresh: refreshRefused })
  const res = await ask(signedIn())
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  const { error } = await res.json()
  expect(error.type).toBe("authentication_error")
  expect(error.message).toBe(
    "WorkBuddy AI refused this account's sign-in (401); it refused the refresh token too " +
      "(12153:refresh token failed:400 Bad Request: invalid_grant: Invalid refresh token). " +
      "Sign in to it again in magpie: Providers → WorkBuddy AI → this account's Sign in again.",
  )
  expect(of(calls, "/v2/chat/completions").length).toBe(1)
  expect(of(calls, REFRESH).length).toBe(1)
})

test("a refresh that fails for another reason says so, the account kept", async () => {
  serve({ refresh: () => new Response("busy", { status: 502 }) })
  const res = await ask(signedIn())
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error.message).toContain("renewing it failed: Bad Gateway")
})

test("a renewed token refused too is not renewed or sent again, and the account is kept (anew.test.mjs)", async () => {
  const calls = serve({ good: [] })
  const res = await ask(signedIn())
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  expect((await res.json()).error.message).toContain("it refused the token renewed for it too")
  expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer new"])
  expect(of(calls, REFRESH).length).toBe(1)
})

test("a 401 with no refresh token is said, and marked only when the token itself was refused", async () => {
  let calls = serve()
  let res = await ask(signedIn({ refresh: "", refreshExpiresAt: 0 }))
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect((await res.json()).error.message).toContain("there is no refresh token to renew it with. Sign in to it again in magpie")
  expect(of(calls, REFRESH).length).toBe(0)
  expect(of(calls, "/v2/chat/completions").length).toBe(1)

  // a refresh token past its end is as none
  calls = serve()
  res = await ask(signedIn({ refreshExpiresAt: Date.now() - 1000 }))
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect((await res.json()).error.message).toContain("its refresh token has ended")
  expect(of(calls, REFRESH).length).toBe(0)

  // a 401 that doesn't say the token was refused leaves the account as it is
  serve({ chat: bare401 })
  res = await ask(signedIn({ refresh: "" }))
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
})

test("a token another process saved since is taken, not renewed again", async () => {
  // another process renews and saves while this request is out
  let saved = false
  const calls = serve({ good: ["theirs"], chat: (t) => (t === "theirs" ? new Response(STREAM) : ((saved = true), refusedToken())) })
  const stored = async () => (saved ? signedIn({ access: "theirs", refresh: "r9" }) : signedIn())
  const res = await ask(null, { stored })
  expect(res.status).toBe(200)
  expect(of(calls, REFRESH).length).toBe(0)
  expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer theirs"])
})

test("a refresh token another process spent while this one renewed: the one it saved is taken", async () => {
  let spent = false
  const calls = serve({ good: ["theirs"], refresh: () => ((spent = true), refreshRefused()) })
  const stored = async () => (spent ? signedIn({ access: "theirs", refresh: "r9" }) : signedIn())
  const res = await ask(null, { stored })
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer theirs"])
})

test("a 401 on a later try of the same request (after a 400 the request is sent again for) isn't renewed twice", async () => {
  // the system prompt refused as an unapproved channel, then the renewed token refused
  let chats = 0
  const calls = serve({
    chat: (token) => {
      chats++
      if (chats === 1) return refusedToken()
      if (chats === 2) return new Response(JSON.stringify({ code: 11004, msg: "Illegal API invocation from an unapproved channel" }), { status: 400 })
      return refusedToken()
    },
  })
  const hooks = await WorkBuddyAIAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  const body = JSON.stringify({ model: "m", messages: [{ role: "system", content: "You are X." }, { role: "user", content: "hi" }] })
  const res = await opts.fetch(CHAT, { method: "POST", body })
  expect(res.status).toBe(401)
  expect((await res.json()).error.message).toContain("it refused the token renewed for it too")
  expect(of(calls, REFRESH).length).toBe(1)
  expect(chats).toBe(3)
})

function desktopFile(name, info) {
  const dir = process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(homedir(), "AppData", "Local", "CodeBuddyExtension") : join(homedir(), ".local", "share", "CodeBuddyExtension")
  mkdirSync(join(dir, "Data", "Public", "auth"), { recursive: true })
  const file = join(dir, "Data", "Public", "auth", name)
  writeFileSync(file, JSON.stringify(info))
  return file
}
const desk = (access) => ({ auth: { accessToken: access, refreshToken: "desk-refresh", expiresAt: Date.now() + 3600_000, domain: "www.workbuddy.ai" }, account: { uid: "d1", nickname: "D" } })
const DESKTOP = { type: "oauth", access: "", refresh: "", expires: 0, source: "desktop", uid: "d1" }

test("a desktop sign-in refused reads the app's file again: its new token is taken, its refresh token never spent", async () => {
  const file = desktopFile("workbuddy-desktop-ai.info", desk("desk-old"))
  try {
    // what was renewed here before is the one refused
    _internal.desktopHeld.set("workbuddy-ai|d1", { access: "held", refresh: "x", expires: Date.now() + 7200_000, uid: "d1", source: "desktop" })
    // the app signed in again meanwhile
    writeFileSync(file, JSON.stringify(desk("desk-new")))
    const calls = serve({ good: ["desk-new"] })
    const res = await ask(DESKTOP)
    expect(res.status).toBe(200)
    expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer held", "Bearer desk-new"])
    expect(of(calls, REFRESH).length).toBe(0)
    expect(_internal.desktopHeld.get("workbuddy-ai|d1").access).toBe("desk-new")
  } finally {
    rmSync(file, { force: true })
  }
})

test("a desktop sign-in whose own token is refused says to sign in to the app again, never marked", async () => {
  const file = desktopFile("workbuddy-desktop-ai.info", desk("desk-old"))
  try {
    const calls = serve({ good: [] })
    const res = await ask(DESKTOP)
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await res.json()).error.message).toContain("Sign in to WorkBuddy AI desktop again")
    expect(of(calls, REFRESH).length).toBe(0)
    expect(of(calls, "/v2/chat/completions").length).toBe(1)
  } finally {
    rmSync(file, { force: true })
  }
})

test("usage meets a 401 the same way: renewed once and read again", async () => {
  const calls = serve({ meter: (t) => (t === "new" ? ok({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: "100", CycleUsedCapacity: "10" }] }) : refusedToken()) })
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const out = await hooks.auth.usage(async () => signedIn())
  expect(out).toMatchObject({ plan: "Pro", signIn: "renewed" })
  expect(out.windows[0].used).toBe(10)
  expect(of(calls, REFRESH).length).toBe(1)
})

test("usage whose refresh is turned away says to sign in again, the account marked", async () => {
  serve({ refresh: refreshRefused })
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const out = await hooks.auth.usage(async () => signedIn())
  expect(out.signIn).toBe("expired")
  expect(out.error).toContain("WorkBuddy refused this account's sign-in (401); it refused the refresh token too")
})

// A conversation's ids are one account's own (conversation.test.mjs): a chat
// sent again as another account, saved since by someone else, goes with
// that account's ids, and a renewed token of the same account keeps them.
test("a chat sent again as another account carries that account's ids", async () => {
  const calls = serve()
  // another account is saved once the first chat was refused
  const stored = async () => (of(calls, "/v2/chat/completions").length ? signedIn({ access: "new", uid: "u2" }) : signedIn())
  const res = await ask(signedIn(), { stored })
  expect(res.status).toBe(200)
  const chats = of(calls, "/v2/chat/completions")
  expect(chats.length).toBe(2)
  const [first, second] = chats.map((c) => c.headers)
  expect(second.get("x-user-id")).toBe("u2")
  expect(second.get("x-conversation-id")).toMatch(/^[0-9a-f]{32}$/)
  expect(second.get("x-conversation-id")).not.toBe(first.get("x-conversation-id"))
  expect(second.get("x-conversation-request-id")).not.toBe(first.get("x-conversation-request-id"))

  const same = serve()
  expect((await ask(signedIn())).status).toBe(200)
  const [a, b] = of(same, "/v2/chat/completions").map((c) => c.headers)
  expect(b.get("x-user-id")).toBe("u1")
  expect(b.get("x-conversation-id")).toBe(a.get("x-conversation-id"))
  expect(b.get("x-conversation-request-id")).toBe(a.get("x-conversation-request-id"))
})

// plugins#1909: two processes of magpie's spend one refresh token at once;
// WorkBuddy turns the late one away while the other saves what it got. The
// store is read again for a while before the sign-in is taken as gone.
test("a refresh token turned away while another process saves its renewal goes on with theirs (plugins#1909)", async () => {
  const calls = serve({ good: ["theirs"], refresh: refreshRefused })
  let now = signedIn()
  const timer = setTimeout(() => (now = signedIn({ access: "theirs", refresh: "r3" })), 300)
  try {
    const sets = []
    const res = await ask(signedIn(), { sets, stored: async () => now })
    expect(res.status).toBe(200)
    expect(res.headers.get("X-Magpie-Sign-In")).not.toBe("expired")
    expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer theirs"])
    expect(of(calls, REFRESH).length).toBe(1)
    expect(sets).toEqual([])
  } finally {
    clearTimeout(timer)
  }
})

test("a renewal whose save fails is said in the log and saved at the next use (plugins#1909)", async () => {
  const calls = serve()
  let stored = signedIn()
  const was = JSON.stringify(stored)
  let busy = true
  const tries = [], saves = [], logs = []
  const client = {
    auth: { set: async (x) => {
      tries.push(x)
      if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
      saves.push(x)
      stored = x.body
    } },
    // a renewal that went well has its line too (renew-log.test.mjs)
    app: { log: async (x) => void (x.body.level !== "info" && logs.push(x.body)) },
  }
  try {
    const hooks = await WorkBuddyAIAuthPlugin({ client })
    const chat = async () => {
      const opts = await hooks.auth.loader(async () => stored)
      const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
      return opts.fetch(CHAT, { method: "POST", body })
    }
    expect((await chat()).status).toBe(200)
    expect(tries.length).toBe(3)
    expect(logs.length).toBe(1)
    expect(logs[0]).toMatchObject({ service: "workbuddy-ai", level: "error" })
    expect(logs[0].message).toContain("EBUSY")
    expect(JSON.stringify(stored)).toBe(was)
    busy = false
    // past KEEP_RENEWED_MS: the renewal is still had, not WorkBuddy asked again
    _internal.renewed.clear()
    expect((await chat()).status).toBe(200)
    expect(saves.length).toBe(1)
    expect(saves[0]).toMatchObject({ path: { id: "workbuddy-ai" }, body: { access: "new", refresh: "r2", uid: "u1" } })
    expect((await chat()).status).toBe(200)
    expect(saves.length).toBe(1)
    expect(of(calls, REFRESH).length).toBe(1)
    expect(of(calls, "/v2/chat/completions").map((c) => c.headers.get("authorization"))).toEqual(["Bearer old", "Bearer new", "Bearer new", "Bearer new"])
    expect(logs.length).toBe(1)
  } finally {
    _internal.unsavedSignIns?.clear()
  }
})

// plugins#1909: a renewal whose save failed leaves the spent refresh token
// in the store, and magpie's auth.refresh may come with it before the next
// use saves it again, past the minute renewed keeps it: the kept renewal is
// given, or renewed from its own token when near its end.
async function unsavedRenewal(first) {
  let n = 0
  const calls = serve({ refresh: () => ok(n++ ? { ...RENEWED, accessToken: "newer", refreshToken: "r3" } : first) })
  const stored = signedIn({ expires: Date.now() - 1000 })
  const client = { auth: { set: async () => { throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } }, app: { log: async () => {} } }
  const hooks = await WorkBuddyAIAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => stored)
  const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "Say ok." }] })
  expect((await opts.fetch(CHAT, { method: "POST", body })).status).toBe(200)
  _internal.renewed.clear()
  return { calls, hooks, stored }
}

test("auth.refresh with a spent token gives the renewal whose save failed (plugins#1909)", async () => {
  try {
    const { calls, hooks, stored } = await unsavedRenewal(RENEWED)
    expect(await hooks.auth.refresh(stored)).toMatchObject({ access: "new", refresh: "r2" })
    expect(of(calls, REFRESH).map((c) => c.headers.get("x-refresh-token"))).toEqual(["r1"])
    expect(_internal.unsavedSignIns.size).toBe(0)
  } finally {
    _internal.unsavedSignIns?.clear()
  }
})

test("auth.refresh renews a kept renewal near its end from its own token (plugins#1909)", async () => {
  try {
    const { calls, hooks, stored } = await unsavedRenewal({ ...RENEWED, expiresIn: 180 })
    expect(await hooks.auth.refresh(stored)).toMatchObject({ access: "newer", refresh: "r3" })
    expect(of(calls, REFRESH).map((c) => c.headers.get("x-refresh-token"))).toEqual(["r1", "r2"])
  } finally {
    _internal.unsavedSignIns?.clear()
  }
})
