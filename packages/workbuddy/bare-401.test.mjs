// A bare 401 (an HTML 401 page or an edgeRefused answer built from one, or a meter
// 401 carrying neither invalid_token nor a WorkBuddy error code) never spends a
// single-use refresh token on a browser sign-in that has one to spend:
// WorkBuddy's own paths answer bare 401s on accepted tokens too (invalidToken's
// doc comment; unauthorized.test.mjs), and a failed refresh spend can end in
// 12153 "refresh token revoked" and sign the account out (plugins#2156).
// Desktop sign-ins (reissued rereads the app's file without spending), 401s that
// say invalid_token, JSON 401s naming a WorkBuddy code, and sign-ins with no
// refresh token all keep their existing answers.
import { test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { readFileSync, realpathSync, rmSync, mkdtempSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

let dir, stateFile, mod, _internal
let settle
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline

beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  dir = mkdtempSync(join(tmpdir(), "workbuddy-bare401-"))
  stateFile = join(dir, "state.json")
  process.env.OPENCODE_WORKBUDDY_STATE = stateFile
  mod = await import("./index.mjs?bare401")
  _internal = mod._internal
  settle = [..._internal.settleMs]
  _internal.settleMs.splice(0, Infinity, 1, 1, 1)
})

afterAll(() => {
  delete process.env.OPENCODE_WORKBUDDY_STATE
  globalThis.fetch = real
  rmSync(dir, { recursive: true, force: true })
  if (settle) _internal.settleMs.splice(0, Infinity, ...settle)
})

afterEach(() => {
  globalThis.fetch = offline
  _internal.renewing.clear()
  _internal.renewed.clear()
  _internal.refusedRefresh.clear()
  _internal.refusedAnew.clear()
  _internal.aheadHeld.clear()
  _internal.agedTurns.clear()
  _internal.desktopHeld.clear()
  _internal.unsavedSignIns.clear()
  for (const p of desktopFiles) rmSync(p, { force: true })
  desktopFiles.clear()
})

const REFRESH = "/v2/plugin/auth/token/refresh"
const CHAT_PATH = "/v2/chat/completions"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const later = () => Date.now() + 28 * 86400_000
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "OK", data }))
const STREAM = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
const PAGE = "<html><head><title>401 Authorization Required</title></head></html>"
const refusedToken = () =>
  new Response(PAGE, { status: 401, headers: { "content-type": "text/html", "www-authenticate": 'Bearer realm="copilot", error="invalid_token", error_description="invalid token"' } })
const bare401 = () => new Response(PAGE, { status: 401, headers: { "content-type": "text/html" } })

const CASES = [
  { id: "workbuddy", plugin: () => mod.WorkBuddyAuthPlugin, url: "https://copilot.tencent.com/v2/chat/completions" },
  { id: "workbuddy-ai", plugin: () => mod.WorkBuddyAIAuthPlugin, url: "https://www.workbuddy.ai/v2/chat/completions" },
]

function serve({ good = ["old", "new"], chat, meter, refresh } = {}) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url instanceof Request ? url.url : url))
    const headers = new Headers(init?.headers)
    calls.push({ path: u.pathname, headers })
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "")
    if (u.pathname === REFRESH) return refresh ? refresh(headers) : ok({ accessToken: "new", refreshToken: "r2", expiresIn: 28 * 86400, refreshExpiresIn: 29 * 86400 })
    if (u.pathname === "/v3/config") return ok({ models: [] })
    if (u.pathname === SUMMARY) return meter ? meter(token) : good.includes(token) ? ok({ IsPaidUser: false, Packages: [] }) : refusedToken()
    if (u.pathname === CHAT_PATH && chat) return chat(token)
    if (u.pathname === CHAT_PATH) return good.includes(token) ? new Response(STREAM) : refusedToken()
    return ok({ IsPaidUser: false, Packages: [] })
  }
  return calls
}
const of = (calls, path) => calls.filter((c) => c.path === path)

const signedIn = (uid, over = {}) => ({
  type: "oauth", access: `access-${uid}`, refresh: `refresh-${uid}`, expires: later(), refreshExpiresAt: later(), uid, ...over,
})

// the app's sign-in files a test wrote: taken away after it, or the next test
// file in this process (usage.test.mjs) finds the app signed in
const desktopFiles = new Set()
const writeDesktop = (siteId, token, uid) => {
  const site = _internal.SITES[siteId]
  const base = process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(homedir(), "AppData", "Local", "CodeBuddyExtension")
    : join(homedir(), ".local", "share", "CodeBuddyExtension")
  const p = join(base, "Data", "Public", "auth", site.authID + ".info")
  mkdirSync(join(p, ".."), { recursive: true })
  desktopFiles.add(p)
  writeFileSync(p, JSON.stringify({ auth: { accessToken: token, refreshToken: "desk-r-" + token, expiresAt: later(), domain: "" }, account: { uid, nickname: "D" } }))
}

for (const { id, plugin, url } of CASES) {
  test(`${id}: a chat bare HTML 401 with a refresh token spends nothing and keeps the account; the same token chats next`, async () => {
    const auth = signedIn(`${id}-bare-chat`)
    let bare = true
    const calls = serve({
      chat: () => (bare ? bare401() : new Response(STREAM)),
    })
    const logs = []
    const hooks = await plugin()({ client: { app: { log: async ({ body }) => logs.push(body.message) } } })
    const opts = await hooks.auth.loader(async () => auth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const first = await opts.fetch(url, { method: "POST", body })
    expect(first.status).toBe(401)
    expect(first.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("sign-in is kept and no refresh token was spent (a chat was answered 401 without invalid_token;")
    expect(of(calls, REFRESH)).toHaveLength(0)
    expect(of(calls, CHAT_PATH)).toHaveLength(1)

    bare = false
    const second = await opts.fetch(url, { method: "POST", body })
    expect(second.status).toBe(200)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${auth.access}`, `Bearer ${auth.access}`])
    expect(of(calls, REFRESH)).toHaveLength(0)

    const invalid = existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")).sites?.[id]?.invalid ?? {}) : {}
    expect(invalid[_internal.invalidKey(auth)]).toBeUndefined()
  })

  // plugins#2156, #3100: only a page and the billing API's codeless 401 were
  // known as bare; a chat's own in any other shape spent the refresh token
  for (const [what, body, type] of [
    ["JSON that names no code", JSON.stringify({ message: "Unauthorized" }), "application/json"],
    ["plain text", "Authorization Required", "text/plain"],
    ["an empty reply", "", ""],
  ]) {
    test(`${id}: a chat 401 without invalid_token or a code (${what}) spends nothing and keeps the account`, async () => {
      const auth = signedIn(`${id}-codeless-chat`)
      const calls = serve({ chat: () => new Response(body, { status: 401, headers: type ? { "content-type": type } : {} }) })
      const logs = []
      const hooks = await plugin()({ client: { auth: { set: async () => {} }, app: { log: async ({ body }) => logs.push(body.message) } } })
      const opts = await hooks.auth.loader(async () => auth)
      const res = await opts.fetch(url, { method: "POST", body: JSON.stringify({ messages: [] }) })
      expect(of(calls, REFRESH)).toHaveLength(0)
      expect(res.status).toBe(401)
      expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
      expect(of(calls, CHAT_PATH)).toHaveLength(1)
      expect(logs).toHaveLength(1)
      expect(logs[0]).toContain("no refresh token was spent (a chat was answered 401 without invalid_token;")
    })
  }

  test(`${id}: a chat 401 with a WorkBuddy code still renews, and the log names the code`, async () => {
    const auth = signedIn(`${id}-coded-chat`)
    let first = true
    const calls = serve({
      chat: () => {
        if (!first) return new Response(STREAM)
        first = false
        return new Response(JSON.stringify({ code: 11140, msg: "token expired" }), { status: 401 })
      },
    })
    const logs = []
    const hooks = await plugin()({ client: { auth: { set: async () => {} }, app: { log: async ({ body }) => logs.push(body.message) } } })
    const opts = await hooks.auth.loader(async () => auth)
    const res = await opts.fetch(url, { method: "POST", body: JSON.stringify({ messages: [] }) })
    expect(res.status).toBe(200)
    expect(of(calls, REFRESH)).toHaveLength(1)
    expect(logs.join("\n")).toContain("(a chat was refused (401) with code 11140;")
  })

  test(`${id}: a chat invalid_token 401 still spends one refresh and retries once`, async () => {
    const auth = signedIn(`${id}-token-chat`)
    const calls = serve({ good: ["access-" + auth.uid + "-renewed", "new"] })
    const hooks = await plugin()({ client: { auth: { set: async () => {} } } })
    const opts = await hooks.auth.loader(async () => auth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(200)
    expect(of(calls, REFRESH)).toHaveLength(1)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${auth.access}`, "Bearer new"])
  })

  test(`${id}: a 550 followed by a bare meter 401 (edgeRefused) also spends no refresh token`, async () => {
    const auth = signedIn(`${id}-edge-bare`)
    const calls = serve({
      chat: () => new Response("", { status: 550 }),
      meter: () => bare401(),
    })
    const hooks = await plugin()({ client: {} })
    const opts = await hooks.auth.loader(async () => auth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await res.json()).error.message).toContain("It answered 550 with an empty reply")
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: a desktop sign-in's chat bare 401 rereads the app's file and recovers, spending no refresh`, async () => {
    const token0 = `desk-old-${id}`
    const token1 = `desk-new-${id}`
    const uid = `desk-uid-${id}`
    writeDesktop(id, token0, uid)
    const a = { type: "oauth", access: token0, refresh: "", expires: later(), source: "desktop", uid }
    const calls = serve({
      chat: (t) => {
        if (t === token0) {
          writeDesktop(id, token1, uid) // the app renews its file while the old token's chat fails
          return bare401()
        }
        return new Response(STREAM)
      },
    })
    const hooks = await plugin()({ client: {} })
    const opts = await hooks.auth.loader(async () => a)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(200)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${token0}`, `Bearer ${token1}`])
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: a usage bare 401 with a refresh token spends nothing and keeps signIn; next read recovers`, async () => {
    const auth = signedIn(`${id}-bare-usage`)
    let bare = true
    const calls = serve({
      meter: () => (bare ? bare401() : ok({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: "100", CycleUsedCapacity: "25" }] })),
    })
    const hooks = await plugin()({ client: {} })
    const first = await hooks.auth.usage(async () => auth)
    expect(first.signIn).toBe("kept")
    expect(first.error).toContain("invalid_token")
    expect(of(calls, REFRESH)).toHaveLength(0)

    bare = false
    const second = await hooks.auth.usage(async () => auth)
    expect(second.signIn).not.toBe("expired")
    expect(second.error).toBeUndefined()
    expect(second.windows[0].used).toBe(25)
    expect(of(calls, REFRESH)).toHaveLength(0)
    const invalid = existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")).sites?.[id]?.invalid ?? {}) : {}
    expect(invalid[_internal.invalidKey(auth)]).toBeUndefined()
  })

  test(`${id}: a usage bare 401 takes a newer sign-in already in the store and reads with it, spending nothing`, async () => {
    const auth = signedIn(`${id}-bare-saved`)
    const saved = signedIn(`${id}-bare-saved`, { access: `saved-${auth.uid}`, refresh: `saved-r-${auth.uid}` })
    let reads = 0
    const getAuth = async () => (++reads === 1 ? auth : saved)
    const calls = serve({
      meter: (t) => (t === saved.access ? ok({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: "100", CycleUsedCapacity: "40" }] }) : bare401()),
    })
    const hooks = await plugin()({ client: {} })
    const out = await hooks.auth.usage(getAuth)
    expect(out.signIn).not.toBe("expired")
    expect(out.error).toBeUndefined()
    expect(out.windows[0].used).toBe(40)
    expect(of(calls, REFRESH)).toHaveLength(0)
    const meterAuths = of(calls, SUMMARY).map((c) => c.headers.get("authorization"))
    expect(meterAuths).toEqual([`Bearer ${auth.access}`, `Bearer ${saved.access}`])
  })

  test(`${id}: a usage bare 401 never adopts the older stored token over an in-memory renewal`, async () => {
    const auth = signedIn(`${id}-stored-older`, { access: "stored-older-token", refresh: "r-stored-old", expires: Date.now() - 1000 })
    const calls = serve({
      refresh: () => ok({ accessToken: "renewed-inmem-token", refreshToken: "r-inmem", expiresIn: 28 * 86400, refreshExpiresIn: 29 * 86400 }),
      meter: (t) => (t === "renewed-inmem-token" ? bare401() : ok({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: "100", CycleUsedCapacity: "10" }] })),
    })
    const hooks = await plugin()({ client: { auth: { set: async () => {} } } })
    const out = await hooks.auth.usage(async () => auth)
    expect(out.signIn).toBe("kept")
    expect(of(calls, SUMMARY).map((c) => c.headers.get("authorization"))).toEqual(["Bearer renewed-inmem-token"])
  })

  test(`${id}: a second usage 401 on an adopted token never surfaces raw unmasked error text`, async () => {
    const auth = signedIn(`${id}-masked2`)
    const saved = signedIn(`${id}-masked2`, { access: `saved-secret-${id}`, refresh: "r-saved" })
    let reads = 0
    const getAuth = async () => (++reads === 1 ? auth : saved)
    const calls = serve({
      meter: (t) => (t === auth.access
        ? bare401()
        : new Response(JSON.stringify({ code: 0, msg: `refused Bearer ${saved.access} raw-text` }), { status: 401 })),
    })
    const hooks = await plugin()({ client: {} })
    const out = await hooks.auth.usage(getAuth)
    expect(out.signIn).toBe("kept")
    expect(out.error).toBeTruthy()
    expect(out.error).not.toContain(saved.access)
    expect(out.error).not.toContain("raw-text")
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: a desktop sign-in's usage bare 401 still uses reissued's desktop path without spending refresh`, async () => {
    const token0 = `desk-usage-old-${id}`
    const token1 = `desk-usage-new-${id}`
    const uid = `desk-usage-uid-${id}`
    writeDesktop(id, token0, uid)
    const a = { type: "oauth", access: token0, refresh: "", expires: later(), source: "desktop", uid }
    let first = true
    const calls = serve({
      meter: (t) => {
        if (t === token0 && first) {
          first = false
          writeDesktop(id, token1, uid)
          return bare401()
        }
        return t === token1 ? ok({ IsPaidUser: true, Packages: [{ CycleTotalCapacity: "100", CycleUsedCapacity: "30" }] }) : bare401()
      },
    })
    const hooks = await plugin()({ client: {} })
    const out = await hooks.auth.usage(async () => a)
    expect(out.error).toBeUndefined()
    expect(out.windows[0].used).toBe(30)
    expect(of(calls, REFRESH)).toHaveLength(0)
  })
}

for (const { id, plugin, url } of CASES) {
  test(`${id}: an HTML bare chat 401 with no refresh token keeps the existing no-refresh-token message`, async () => {
    const auth = signedIn(`${id}-no-r`, { refresh: "", refreshExpiresAt: 0 })
    const calls = serve({ chat: () => bare401() })
    const hooks = await plugin()({ client: {} })
    const opts = await hooks.auth.loader(async () => auth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect((await res.json()).error.message).toContain("there is no refresh token to renew it with")
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: a usage 401 carrying a WorkBuddy error code (12153) still goes through reissued as before`, async () => {
    const auth = signedIn(`${id}-code-usage`)
    const calls = serve({
      meter: () => new Response(JSON.stringify({ code: 12153, msg: "refresh token revoked" }), { status: 401 }),
      refresh: () => new Response(JSON.stringify({ code: 12153, msg: "refresh token failed: refresh token revoked" }), { status: 401 }),
    })
    const hooks = await plugin()({ client: {} })
    const out = await hooks.auth.usage(async () => auth)
    expect(out.signIn).toBe("expired")
    expect(of(calls, REFRESH)).toHaveLength(1)
  })

  test(`${id}: a chat bare HTML 401 adopts a newer token already saved by another process and retries once, spending no refresh`, async () => {
    const auth = signedIn(`${id}-chat-saved`)
    const saved = signedIn(`${id}-chat-saved`, { access: `saved-chat-${id}`, refresh: `saved-r-chat-${id}` })
    let refusedOnce = false
    const getAuth = async () => (refusedOnce ? saved : auth)
    const calls = serve({
      chat: (t) => {
        if (t === saved.access) return new Response(STREAM)
        refusedOnce = true // another process saves `saved` by the time the bare 401 comes back
        return bare401()
      },
    })
    const hooks = await plugin()({ client: {} })
    const opts = await hooks.auth.loader(getAuth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(200)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${auth.access}`, `Bearer ${saved.access}`])
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: after a usage bare 401 adopts a saved token, its invalid_token refusal is held by renewedRefused without another refresh`, async () => {
    const auth = signedIn(`${id}-adopted-anew`)
    const saved = signedIn(`${id}-adopted-anew`, { access: `saved-anew-${id}`, refresh: `saved-r-anew-${id}` })
    let firstBare = false
    const getAuth = async () => (firstBare ? saved : auth)
    const calls = serve({
      meter: (t) => {
        if (t === saved.access) return refusedToken()
        firstBare = true
        return bare401()
      },
    })
    const hooks = await plugin()({ client: {} })
    const first = await hooks.auth.usage(getAuth)
    expect(first.signIn).toBe("kept")
    expect(of(calls, REFRESH)).toHaveLength(0)

    // immediate follow-up read: renewedRefused's hold (anewHeld) must prevent reissued from spending a refresh
    const second = await hooks.auth.usage(async () => saved)
    expect(second.signIn).not.toBe("expired")
    expect(second.error).toContain("it refused the token renewed for it too")
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: an unchanged store on a bare usage 401 does not run the settle survey (at most 2 getAuth reads total)`, async () => {
    const auth = signedIn(`${id}-no-survey`)
    let reads = 0
    const getAuth = async () => (++reads, auth)
    serve({ meter: () => bare401() })
    const hooks = await plugin()({ client: {} })
    await hooks.auth.usage(getAuth)
    expect(reads).toBeLessThanOrEqual(2)
  })

  test(`${id}: after a chat bare 401 adopts a saved token, its invalid_token refusal is held by renewedRefused for the next chat`, async () => {
    const auth = signedIn(`${id}-chat-anew`)
    const saved = signedIn(`${id}-chat-anew`, { access: `saved-chat-anew-${id}`, refresh: `saved-r-chat-anew-${id}` })
    let refusedOnce = false
    const getAuth = async () => (refusedOnce ? saved : auth)
    const calls = serve({
      chat: (t) => {
        if (t === saved.access) return refusedToken()
        refusedOnce = true
        return bare401()
      },
    })
    const hooks = await plugin()({ client: {} })
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const opts = await hooks.auth.loader(getAuth)
    const first = await opts.fetch(url, { method: "POST", body })
    expect(first.status).toBe(401)
    expect(first.headers.get("X-Magpie-Sign-In")).toBe("kept")
    expect(of(calls, REFRESH)).toHaveLength(0)
    // immediate next chat on the refused adopted token must be held by refusedAnew, spending no refresh
    const opts2 = await hooks.auth.loader(async () => saved)
    const second = await opts2.fetch(url, { method: "POST", body })
    expect(second.status).toBe(401)
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: after a chat bare 401 adopts a saved token, a 400 prompt-rewrite retry does not spend a refresh`, async () => {
    const auth = signedIn(`${id}-chat-400`)
    const saved = signedIn(`${id}-chat-400`, { access: `saved-chat-400-${id}`, refresh: `saved-r-chat-400-${id}` })
    let refusedOnce = false
    let savedCalls = 0
    const getAuth = async () => (refusedOnce ? saved : auth)
    const calls = serve({
      chat: (t) => {
        if (t === saved.access) {
          savedCalls++
          if (savedCalls === 1) return new Response(JSON.stringify({ code: 11004, msg: "Illegal API invocation from an unapproved channel" }), { status: 400 })
          return refusedToken()
        }
        refusedOnce = true
        return bare401()
      },
    })
    const hooks = await plugin()({ client: {} })
    const opts = await hooks.auth.loader(getAuth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "system", content: "You are X." }, { role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(401)
    // the test must really reach the adopted token and retry after the 400 rewrite
    expect(savedCalls).toBeGreaterThanOrEqual(2)
    expect(of(calls, CHAT_PATH)[0].headers.get("authorization")).toBe(`Bearer ${auth.access}`)
    expect(of(calls, REFRESH)).toHaveLength(0)
  })

  test(`${id}: a 550 with a meter 401 carrying WorkBuddy code 12153 (edgeRefused) still renews and succeeds`, async () => {
    const auth = signedIn(`${id}-edge-coded`)
    const calls = serve({
      chat: (t) => (t === auth.access ? new Response("", { status: 550 }) : new Response(STREAM)),
      meter: (t) => (t === auth.access
        ? new Response(JSON.stringify({ code: 12153, msg: "refresh token revoked" }), { status: 401 })
        : ok({ IsPaidUser: false, Packages: [] })),
    })
    const hooks = await plugin()({ client: { auth: { set: async () => {} } } })
    const opts = await hooks.auth.loader(async () => auth)
    const body = JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] })
    const res = await opts.fetch(url, { method: "POST", body })
    expect(res.status).toBe(200)
    expect(of(calls, REFRESH)).toHaveLength(1)
    expect(of(calls, CHAT_PATH).map((c) => c.headers.get("authorization"))).toEqual([`Bearer ${auth.access}`, "Bearer new"])
  })
}
