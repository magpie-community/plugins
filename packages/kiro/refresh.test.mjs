// magpie renews a sign-in kept here ahead of its end through auth.refresh,
// under the same lock as a request's own refresh, so one refresh token is
// never spent twice; OpenCode, which doesn't call it, still refreshes
// before a request.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

let plugin, internal
beforeAll(async () => {
  // Bun reads HOME once, at start: run as HOME=$(mktemp -d) bun test, so
  // no real sign-in (~/.kiro, ~/.aws, kiro-cli's) is ever read or written
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ KiroAuthPlugin: plugin, _internal: internal } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const PROFILE = "arn:aws:codewhisperer:us-east-1:111111111111:profile/TEST"
const REFRESH = "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken"
const signIn = (over = {}) => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 5 * 60_000, method: "social",
  region: "us-east-1", profileArn: PROFILE, accountId: "me@example.com", ...over })

// kiro answers the refresh with the given status (and a new token when
// 200), and every request to Kiro's API with a 500; it notes both.
function kiro(status = 200, wait = 0) {
  const seen = { refreshes: [], sent: [] }
  globalThis.fetch = async (url, init) => {
    if (String(url) === REFRESH) {
      seen.refreshes.push(JSON.parse(init.body))
      if (wait) await new Promise((r) => setTimeout(r, wait))
      if (status !== 200) return new Response("{}", { status })
      return Response.json({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
    }
    // the experiment read before a chat (plugins#842) is no request's send
    if (new URL(String(url)).pathname !== "/featureConfiguration") seen.sent.push(new Headers(init.headers).get("Authorization"))
    return new Response(JSON.stringify({ message: "boom" }), { status: 500 })
  }
  return seen
}
const hooksWith = async () => {
  const saves = []
  const hooks = await plugin({ client: { auth: { set: async (r) => void saves.push(r) } } })
  return { hooks, saves }
}
// serve reads the account's models: the sign-in is in use from then on, and
// magpie renews a sign-in that is used (plugins#2001). The access token is one
// of its own, so the list read leaves the credentials under test alone.
const serve = async (hooks, auth) => {
  await hooks.provider.models({ models: [] }, { auth: { ...auth, access: "served" } })
}

test("magpie renews a sign-in ahead of its end; magpie saves what it gives", async () => {
  const seen = kiro()
  const { hooks, saves } = await hooksWith()
  expect(hooks.auth.refreshLead).toBeGreaterThanOrEqual(2 * 60_000)
  await serve(hooks, signIn())
  const got = await hooks.auth.refresh(signIn())
  expect(got).toEqual({ access: "new", refresh: "r2", expires: expect.any(Number) })
  expect(got.expires).toBeGreaterThan(Date.now() + 50 * 60_000)
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
  expect(saves).toEqual([])
})

test("a request's refresh and magpie's renewal spend the refresh token once", async () => {
  const seen = kiro(200, 50)
  const { hooks } = await hooksWith()
  const stored = signIn({ expires: Date.now() - 1000 }) // the store keeps the old one throughout
  await serve(hooks, signIn())
  const l = await hooks.auth.loader(async () => stored)
  const ask = () => l.fetch("https://kiro.invalid/v1/messages", { method: "POST", body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] }) })
  const [res, got] = await Promise.all([ask(), hooks.auth.refresh(stored)])
  expect(res.status).toBe(500)
  expect(got).toMatchObject({ access: "new", refresh: "r2" })
  expect(seen.refreshes.length).toBe(1)
  // the renewal not yet saved, a request goes on with its token
  await ask()
  expect(seen.refreshes.length).toBe(1)
  expect(seen.sent).toEqual(["Bearer served", "Bearer new", "Bearer new"]) // the list read first
  // and asked again before magpie saved it, the same is given
  expect(await hooks.auth.refresh(stored)).toMatchObject({ access: "new", refresh: "r2" })
  expect(seen.refreshes.length).toBe(1)
})

// a refusal marks the account for a new sign-in, as auth.usage does
// (plugins#1716); backoff.test.mjs has what follows it
test("a refresh token Kiro refused is thrown marked expired", async () => {
  for (const status of [400, 401, 403]) {
    kiro(status)
    const { hooks } = await hooksWith()
    await serve(hooks, signIn())
    const e = await hooks.auth.refresh(signIn()).catch((e) => e)
    expect(e.message).toBe("Kiro's sign-in has expired; sign in again with `kiro-cli login` or the Kiro IDE")
    expect(e.signIn).toBe("expired")
  }
})

test("any other failure is thrown plainly, to be tried again", async () => {
  kiro(503)
  let { hooks } = await hooksWith()
  await serve(hooks, signIn())
  let e = await hooks.auth.refresh(signIn()).catch((e) => e)
  expect(e.message).toBe("refreshing Kiro's sign-in: 503 Service Unavailable")
  expect(e.signIn).toBeUndefined()
  ;({ hooks } = await hooksWith())
  await serve(hooks, signIn())
  globalThis.fetch = offline
  e = await hooks.auth.refresh(signIn()).catch((e) => e)
  expect(e.message).toBe("refreshing Kiro's sign-in: no network in tests")
  expect(e.signIn).toBeUndefined()
})

test("nothing to renew with is nothing renewed", async () => {
  const seen = kiro()
  const { hooks } = await hooksWith()
  expect(await hooks.auth.refresh(signIn({ refresh: "" }))).toBeUndefined()
  expect(await hooks.auth.refresh({ type: "api", key: "ksk_x" })).toBeUndefined()
  // kiro-cli's and the IDE's sign-ins are their owners' to refresh
  expect(await hooks.auth.refresh({ type: "oauth", access: "", refresh: "", expires: 0, source: "kiro-cli" })).toBeUndefined()
  expect(await hooks.auth.refresh({ type: "oauth", access: "a", refresh: "r", expires: 1, source: "kiro-ide" })).toBeUndefined()
  expect(seen.refreshes).toEqual([])
})

// plugins#1547: the Kiro IDE signed in through a company's own identity
// provider (Entra ID) is renewed by that provider, with the client and
// scopes the IDE keeps; Kiro's desktop service turns its refresh token down
test("an external IdP sign-in from the Kiro IDE is renewed by the IdP, with its scopes, and written back", async () => {
  const dir = join(homedir(), ".aws", "sso", "cache")
  const file = join(dir, "kiro-auth-token.json")
  const TOKEN = "https://login.microsoftonline.com/tenant/oauth2/v2.0/token"
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, JSON.stringify({ accessToken: "old", refreshToken: "idp-r1", expiresAt: "2020-01-01T00:00:00Z",
    authMethod: "external_idp", provider: "ExternalIdp", clientId: "entra-client", tokenEndpoint: TOKEN,
    scopes: ["api://kiro/codewhisperer:completions", "offline_access"], profileArn: PROFILE, region: "us-east-1" }))
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), type: new Headers(init.headers).get("Content-Type"), body: Object.fromEntries(new URLSearchParams(init.body)) })
    return Response.json({ access_token: "idp-new", refresh_token: "idp-r2", expires_in: 3600 })
  }
  try {
    const c = await internal.readIDE()
    expect(c.method).toBe("external-idp")
    const n = await internal.refresh(c)
    expect(sent).toEqual([{ url: TOKEN, type: "application/x-www-form-urlencoded", body: { grant_type: "refresh_token",
      client_id: "entra-client", refresh_token: "idp-r1", scope: "api://kiro/codewhisperer:completions offline_access" } }])
    expect(n).toMatchObject({ access: "idp-new", refresh: "idp-r2", method: "external-idp" })
    const saved = JSON.parse(readFileSync(file, "utf8"))
    expect(saved).toMatchObject({ accessToken: "idp-new", refreshToken: "idp-r2", authMethod: "external_idp", tokenEndpoint: TOKEN })
    expect(Date.parse(saved.expiresAt)).toBeGreaterThan(Date.now() + 50 * 60_000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// plugins#1909: two processes of magpie's spend one refresh token at once;
// Kiro turns the late one away while the other saves what it got. The
// store is read again for a while before the sign-in is taken as gone.
const FREE = { subscriptionInfo: { subscriptionTitle: "KIRO FREE" }, userInfo: { email: "me@example.com" },
  usageBreakdownList: [{ displayName: "Credit", displayNamePlural: "Credits", currentUsageWithPrecision: 1, usageLimitWithPrecision: 50,
    nextDateReset: 1790000000 }] }
function kiroUsage(refreshStatus) {
  const seen = { refreshes: [], sent: [] }
  globalThis.fetch = async (url, init) => {
    if (String(url) === REFRESH) {
      seen.refreshes.push(JSON.parse(init.body))
      if (refreshStatus !== 200) return new Response("{}", { status: refreshStatus })
      return Response.json({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
    }
    seen.sent.push(new Headers(init.headers).get("Authorization"))
    return Response.json(FREE)
  }
  return seen
}

test("a refresh token turned away while another process saves its renewal goes on with theirs (plugins#1909)", async () => {
  const seen = kiroUsage(400)
  let stored = signIn({ expires: Date.now() - 1000 })
  const timer = setTimeout(() => (stored = signIn({ access: "theirs", refresh: "r3", expires: Date.now() + 3600_000 })), 300)
  try {
    const { hooks, saves } = await hooksWith()
    const u = await hooks.auth.usage(async () => stored)
    expect(u.signIn).toBe("renewed")
    expect(u.error).toBeUndefined()
    expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
    expect(seen.sent).toEqual(["Bearer theirs"])
    expect(saves).toEqual([])
  } finally {
    clearTimeout(timer)
  }
})

test("a renewal whose save fails is said in the log and saved at the next use (plugins#1909)", async () => {
  const seen = kiroUsage(200)
  const stored = signIn({ expires: Date.now() - 1000 })
  const was = JSON.stringify(stored)
  let busy = true
  const tries = [], saves = [], logs = []
  const client = {
    auth: { set: async (r) => {
      tries.push(r)
      if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
      saves.push(r)
    } },
    app: { log: async (r) => void logs.push(r.body) },
  }
  const hooks = await plugin({ client })
  const usage = () => hooks.auth.usage(async () => stored)
  expect((await usage()).signIn).toBe("renewed")
  expect(tries.length).toBe(3)
  expect(logs.length).toBe(1)
  expect(logs[0]).toMatchObject({ service: "kiro", level: "error" })
  expect(logs[0].message).toContain("EBUSY")
  expect(JSON.stringify(stored)).toBe(was)
  expect(seen.sent).toEqual(["Bearer new"])
  busy = false
  expect((await usage()).signIn).toBe("renewed")
  expect(saves.length).toBe(1)
  expect(saves[0].body).toMatchObject({ access: "new", refresh: "r2" })
  expect((await usage()).signIn).toBe("renewed")
  expect(saves.length).toBe(1)
  expect(seen.refreshes.length).toBe(1)
  expect(logs.length).toBe(1)
})

// plugins#1909: a renewal whose save failed leaves the spent refresh token
// in the store, and magpie may renew from it before the next use saves it
// again. auth.refresh gives the kept renewal, or renews from its token.
async function unsavedRenewal(expiresIn) {
  const seen = { refreshes: [] }
  const answers = [{ accessToken: "new", refreshToken: "r2", expiresIn }, { accessToken: "newer", refreshToken: "r3", expiresIn: 3600 }]
  globalThis.fetch = async (url, init) => {
    if (String(url) === REFRESH) {
      seen.refreshes.push(JSON.parse(init.body))
      return Response.json(answers[seen.refreshes.length - 1])
    }
    return Response.json(FREE)
  }
  const stored = signIn({ expires: Date.now() - 1000 })
  const client = { auth: { set: async () => { throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'") } }, app: { log: async () => {} } }
  const hooks = await plugin({ client })
  expect((await hooks.auth.usage(async () => stored)).signIn).toBe("renewed")
  await serve(hooks, signIn())
  return { seen, hooks, stored }
}

test("auth.refresh with a spent token gives the renewal whose save failed (plugins#1909)", async () => {
  const { seen, hooks, stored } = await unsavedRenewal(3600)
  const got = await hooks.auth.refresh(stored)
  expect(got).toMatchObject({ access: "new", refresh: "r2" })
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
})

test("auth.refresh renews a kept renewal near its end from its own token (plugins#1909)", async () => {
  const { seen, hooks, stored } = await unsavedRenewal(300)
  const got = await hooks.auth.refresh(stored)
  expect(got).toMatchObject({ access: "newer", refresh: "r3" })
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }, { refreshToken: "r2" }])
})

test("refresh falls back to the refresh token when execFile throws synchronously (plugins#2604)", async () => {
  const { _internal } = await import("./index.mjs")
  const seen = kiro()
  const got = await _internal.refresh(
    { ...signIn(), dbKey: "kirocli:social:token", method: "social", region: "us-east-1" },
    {
      which: () => "kiro-cli.cmd",
      run: () => { throw Object.assign(new Error("spawn EINVAL"), { code: "EINVAL" }) },
    },
  )
  expect(got).toMatchObject({ access: "new", refresh: "r2" })
  expect(seen.refreshes).toEqual([{ refreshToken: "r1" }])
})
