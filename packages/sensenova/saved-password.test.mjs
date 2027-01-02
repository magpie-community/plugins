// A password the user chose to save (plugins#2922): the console ends the
// session, and the plugin signs in again with it, once, by itself. Not chosen,
// nothing is saved and nothing is signed in.
import "./nonet.mjs"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { SenseNovaAuthPlugin } from "./index.mjs"
import { _setCryptoForTests, unseal } from "./lib/dpapi.mjs"
import { fakeSenseNova, json, jwksOf } from "./fake.mjs"

const IAM = "POST /iam/authn/v1/auth/nova/login"
const TOKEN = "POST /oauth2/token"
const POOL = "GET /lite/console/v1/tokenplan/pool-usage"

let f
afterEach(() => {
  setSystemTime()
  _setCryptoForTests(undefined)
  f?.close()
})

// a console that ended every refresh token; `iam` answers the password
function consoleOf(iam) {
  const seen = { logins: 0, dead: 0 }
  let state = ""
  f = fakeSenseNova()
  f.route("GET /.well-known/jwks.json", () => json(jwksOf()))
  f.route("GET /oauth2/auth", (r) => {
    state = r.query.get("state")
    const back = r.query.get("redirect_uri")
    return new Response(null, { status: 302, headers: { location: `${back}?login_challenge=c&state=${state}` } })
  })
  f.route(IAM, (r) => {
    seen.logins++
    seen.body = JSON.stringify(r.body ?? "")
    return iam?.(seen.logins) ?? json({ redirect: `https://platform.sensenova.cn/callback?code=code-1&state=${state}` })
  })
  f.route(TOKEN, (r) => {
    if (r.form?.grant_type !== "refresh_token") return json({ access_token: "jwt-again", refresh_token: "r-again", expires_in: 10800 })
    seen.dead++
    return json({ error: "invalid_grant" }, 400)
  })
  return seen
}

const plugin = (auth = {}) => SenseNovaAuthPlugin({ client: { auth: { set: async () => {}, ...auth } } })
const method = (p) => p.auth.methods.find((m) => /password/i.test(m.label))
const stored = (more) => ({
  type: "oauth",
  access: "old",
  refresh: "dead",
  expires: Date.now() + 1000,
  username: "u",
  accountId: "u",
  tokenHost: "password",
  ...more,
})
const failing = (p, auth) => p.auth.refresh(auth).then(() => null, (e) => e)

test("the sign-in asks whether to save the password, and not saving comes first", async () => {
  const ask = method(await plugin()).prompts.find((x) => x.key === "savePassword")
  expect(ask.options.map((o) => o.value)).toEqual(["no", "yes"])
  expect(ask.message).toMatch(process.platform === "win32" ? /encrypted/ : /plain text/)
  expect(ask.messages.zh).toMatch(process.platform === "win32" ? /Windows/ : /明文/)
})

test("the password is saved only when the user chose it", async () => {
  consoleOf()
  // kept as it is, as off Windows: Windows' own encryption refuses in a session
  // without the user's key (over ssh), and what is kept then is the next test's
  _setCryptoForTests(null)
  const p = await plugin()
  // as on macOS and Linux: whether a Windows running the tests can encrypt
  // is that session's (one over SSH can't)
  _setCryptoForTests(null)
  const run = (savePassword) => method(p).authorize({ username: "u", password: "s3cret-pass", apiKey: "", savePassword }).callback()
  for (const no of [undefined, "", "no"]) {
    const r = await run(no)
    expect(r.type).toBe("success")
    expect(JSON.stringify(r)).not.toContain("s3cret-pass")
    expect(r).not.toHaveProperty("savedPassword")
  }
  const r = await run("yes")
  expect(await unseal(r.savedPassword)).toBe("s3cret-pass")
})

// the question says Windows keeps it encrypted: where it can't, the password
// isn't kept in plain text instead, and isn't sent for a sign-in that fails
test("a password Windows can't encrypt is not saved, and not sent", async () => {
  const denied = () => {
    throw new Error("Access is denied")
  }
  for (const crypt of [{ protect: denied, unprotect: denied }, { loadError: "crypt32.dll failed to load" }]) {
    const seen = consoleOf()
    const logs = []
    const p = await SenseNovaAuthPlugin({
      client: { auth: { set: async () => {} }, app: { log: async (l) => void logs.push(l) } },
    })
    _setCryptoForTests(crypt)
    const r = await method(p).authorize({ username: "u", password: "s3cret-pass", apiKey: "", savePassword: "yes" }).callback()
    expect(r.type).toBe("failed")
    expect(r.error).toContain("Don't save")
    expect(JSON.stringify([r, logs])).not.toContain("s3cret-pass")
    expect(seen.logins).toBe(0)
    // not saved, the sign-in works there as it did
    const plain = await method(p).authorize({ username: "u", password: "s3cret-pass", apiKey: "", savePassword: "no" }).callback()
    expect(plain.type).toBe("success")
    expect(JSON.stringify(plain)).not.toContain("s3cret-pass")
    f.close()
  }
})

test("where Windows encrypts, the saved password is the encrypted one", async () => {
  consoleOf()
  const p = await plugin()
  _setCryptoForTests({
    protect: (t) => Buffer.from(t).map((b) => b ^ 0x5a),
    unprotect: (b) => Buffer.from(b).map((x) => x ^ 0x5a),
  })
  const r = await method(p).authorize({ username: "u", password: "s3cret-pass", apiKey: "", savePassword: "yes" }).callback()
  expect(r.savedPassword).toStartWith("dpapi:")
  expect(JSON.stringify(r)).not.toContain("s3cret-pass")
  expect(await unseal(r.savedPassword)).toBe("s3cret-pass")
})

test("a session the console ended is signed in again with the saved password", async () => {
  const seen = consoleOf()
  const p = await plugin()
  const r = await p.auth.refresh(stored({ savedPassword: "s3cret-pass" }))
  expect(await unseal(r.access)).toBe("jwt-again")
  expect(await unseal(r.refresh)).toBe("r-again")
  expect(r.expires).toBeGreaterThan(Date.now() + 3600_000)
  expect(seen.logins).toBe(1)
  // sealed on the wire, as at the first sign-in
  expect(seen.body).not.toContain("s3cret-pass")
})

test("with no password saved, or for a browser sign-in, nothing signs in", async () => {
  const seen = consoleOf()
  const p = await plugin()
  for (const auth of [stored(), stored({ refresh: "dead-2", tokenHost: "browser", savedPassword: "x" })]) {
    const e = await failing(p, auth)
    expect(e.signIn).toBe("expired")
    expect(e.message).toContain("keeps no password")
  }
  expect(seen.logins).toBe(0)
})

test("a saved password the console refuses is sent once, and the account asks for a sign-in", async () => {
  const seen = consoleOf(() => json({ details: [{ reason: "invalidAccountOrPassword" }] }, 400))
  const p = await plugin()
  const auth = stored({ savedPassword: "s3cret-pass" })
  for (let i = 0; i < 3; i++) {
    if (i) setSystemTime(new Date(Date.now() + 3 * 3600_000))
    const e = await failing(p, auth)
    expect(e.signIn).toBe("expired")
    expect(e.message).toContain("invalidAccountOrPassword")
    expect(e.message).not.toContain("s3cret-pass")
  }
  expect(seen).toMatchObject({ logins: 1, dead: 1 })
})

for (const [name, answer] of [
  ["locked", () => json({ details: [{ reason: "accountLocked" }] }, 400)],
  ["a server error", () => new Response("bad gateway", { status: 502 })],
  ["a page instead of an answer", () => new Response("<html>", { status: 200 })],
])
  test(`${name}: the sign-in is kept, and tried again no sooner than 30 minutes later`, async () => {
    const seen = consoleOf((n) => (n === 1 ? answer() : undefined))
    const p = await plugin()
    const auth = stored({ savedPassword: "s3cret-pass" })
    for (let i = 0; i < 3; i++) {
      const e = await failing(p, auth)
      expect(e).toBeInstanceOf(Error)
      expect(e.signIn).toBeUndefined()
    }
    expect(seen).toMatchObject({ logins: 1, dead: 1 })
    setSystemTime(new Date(Date.now() + 31 * 60_000))
    expect(await unseal((await p.auth.refresh(auth)).access)).toBe("jwt-again")
    // the dead token was sent once, before the first try
    expect(seen).toMatchObject({ logins: 2, dead: 1 })
  })

test("two renewals at once sign in once", async () => {
  const seen = consoleOf()
  const p = await plugin()
  const auth = stored({ savedPassword: "s3cret-pass" })
  const got = await Promise.all([p.auth.refresh(auth), p.auth.refresh(auth)])
  for (const r of got) expect(await unseal(r.access)).toBe("jwt-again")
  expect(seen.logins).toBe(1)
})

test("a credit read whose session the console ended signs in again and saves it", async () => {
  const seen = consoleOf()
  f.route(POOL, (r) => {
    const ok = /jwt-again/.test(r.headers.get("authorization") ?? "")
    return ok ? json({ data: { pools: [] } }) : json({ code: 16, message: "Unauthenticated" }, 401)
  })
  let now = stored({ savedPassword: "s3cret-pass" })
  const p = await plugin({ set: async ({ body }) => void (now = body) })
  const u = await p.auth.usage(async () => now)
  expect(u.signIn).toBe("renewed")
  expect(await unseal(now.refresh)).toBe("r-again")
  // kept for the next time the console ends it
  expect(now.savedPassword).toBe("s3cret-pass")
  expect(seen.logins).toBe(1)
})

test("a credit read says why the saved password didn't sign in", async () => {
  consoleOf(() => json({ details: [{ reason: "invalidAccountOrPassword" }] }, 400))
  f.route(POOL, () => json({ code: 16, message: "Unauthenticated" }, 401))
  const auth = stored({ savedPassword: "s3cret-pass" })
  const u = await (await plugin()).auth.usage(async () => auth)
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("invalidAccountOrPassword")
})
