// The sign-in: the console's OIDC walk with PKCE, the password sealed into
// a JWE under the platform's JWKS key, the code exchanged for a token pair.
// Everything runs against a local fake of the console, the IAM login and
// the token endpoint, with a JWKS the fake generates.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { SenseNovaAuthPlugin, _internal } from "./index.mjs"
import { _setCryptoForTests, unseal } from "./lib/dpapi.mjs"
import { fakeSenseNova, json, jwksOf } from "./fake.mjs"

let f
afterEach(() => f?.close())

// one sign-in, start to finish, against whatever the fake answers
const signIn = async () => {
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  return p.auth.methods[1].authorize({ username: "u", password: "secret", apiKey: "" }).callback()
}

// the JWKS the fake serves (a real RSA key the seal can encrypt to)
const JWKS_PATH = "/.well-known/jwks.json"
const AUTH_PATH = "/oauth2/auth"
const IAM_PATH = "/iam/authn/v1/auth/nova/login"
const TOKEN_PATH = "/oauth2/token"

// a one-hop authorize: the console's /oauth2/auth answers 302 to a URL that
// carries login_challenge, the walk the plugin follows to it. It sets the
// CSRF/session cookie a real Hydra does on the way out, which the IAM request
// must then carry back — the one thing a jar that lost its URL argument would
// silently drop.
function authRedirect(req) {
  const challenge = 'challenge-abc'
  const state = req.query.get('state')
  authState = state // kept for the IAM answer's callback
  const redirectUri = req.query.get('redirect_uri')
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectUri + '?login_challenge=' + challenge + '&state=' + state,
      'set-cookie': 'hydra_session=csrf-123; Path=/',
    },
  })
}

// IAM accepts the sealed password and answers a redirect to the callback
// that carries the authorization code (and the round-tripped state)
let authState = ''
function iamAccept(req) {
  // the password is sealed: the request body carries is_encrypt true and a
  // 5-segment JWE, never the plaintext
  expect(req.json?.is_encrypt).toBe(true)
  expect(String(req.json?.password ?? '').split('.').length).toBe(5)
  expect(req.json?.challenge).toBe('challenge-abc')
  // the cookie the authorize set on this host comes back on the IAM request
  expect(req.headers.get("cookie") ?? "").toContain("hydra_session=csrf-123")
  // the state the authorize issued, kept from its hop; the callback comes
  // back on the console's own origin, as the real redirect_uri does
  return json({ redirect: f.origin + '/callback?code=auth-code-123&state=' + authState })
}

test("a password is sealed into a JWE and the tokens come back", async () => {
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, (r) => authRedirect(r))
  f.route("POST " + IAM_PATH, (r) => iamAccept(r))
  f.route("POST " + TOKEN_PATH, (r) => {
    // the code is exchanged with the PKCE verifier, state and client id
    expect(r.form?.grant_type).toBe("authorization_code")
    expect(r.form?.code).toBe("auth-code-123")
    expect(r.form?.code_verifier).toBeTruthy()
    expect(r.form?.state).toBe(authState)
    return json({ access_token: "jwt-123", refresh_token: "r-123", expires_in: 10800 })
  })
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const m = p.auth.methods[1]
  const r = m.authorize({ username: "yiheng13", password: "secret", apiKey: "sk-abc" })
  const out = await r.callback()
  expect(out.type).toBe("success")
  expect(await unseal(out.access)).toBe("jwt-123")
  expect(await unseal(out.refresh)).toBe("r-123")
  expect(out.accountId).toBe("yiheng13")
  // the API key rides along on the account
  expect(await unseal(out.apiKey)).toBe("sk-abc")
})

test("a password sign-in with no refresh token fails instead of saving an account that cannot renew", async () => {
  // A session with no refresh token reads the credits until the access
  // token's end (three hours) and then asks the user to sign in again. The
  // browser sign-in refuses this case; the password sign-in must refuse it
  // too, or it saves an account that can never renew itself.
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, (r) => authRedirect(r))
  f.route("POST " + IAM_PATH, (r) => iamAccept(r))
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "jwt-123", expires_in: 10800 }))
  const out = await signIn()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("refresh_token")
})

test("a password the platform refuses is a failed sign-in, its reason kept", async () => {
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, (r) => authRedirect(r))
  f.route("POST " + IAM_PATH, () =>
    json({ message: "InvalidArgument", details: [{ "@type": "x", reason: "invalidAccountOrPassword" }] }, 400),
  )
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const m = p.auth.methods[1]
  const r = m.authorize({ username: "yiheng13", password: "wrong", apiKey: "" })
  const out = await r.callback()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("invalidAccountOrPassword")
})

test("a refresh token is renewed, and the new one replaces the old", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, (r) => {
    expect(r.form?.grant_type).toBe("refresh_token")
    expect(r.form?.refresh_token).toBe("old-r")
    // Hydra rotates the refresh token: a new one comes back
    return json({ access_token: "jwt-2", refresh_token: "new-r", expires_in: 10800 })
  })
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  expect(p.auth.rotating).toBe(true)
  const renewed = await p.auth.refresh({ type: "oauth", access: "old", refresh: "old-r", expires: Date.now() + 1000 })
  expect(await unseal(renewed.access)).toBe("jwt-2")
  expect(await unseal(renewed.refresh)).toBe("new-r")
})

test("a refresh token the platform has revoked says the sign-in is gone", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, () => json({ error: "invalid_grant" }, 400))
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  // the host only marks an account signed-out on an error that says so
  // (host.js: e?.signIn === "expired"); without it the dead token is retried
  // every RENEW_RETRY (30 s) and the account never asks to be signed in again
  const err = await p
    .auth.refresh({ type: "oauth", access: "old", refresh: "dead", expires: Date.now() + 1000, tokenHost: "password" })
    .then(() => null, (e) => e)
  expect(err).toBeInstanceOf(Error)
  expect(err.dead).toBe(true)
  expect(err.signIn).toBe("expired")
  // the message says what ended it and what to do, not a bare "sign in
  // again": the plugin keeps no password, so it cannot sign in by itself
  expect(err.message).toContain("sign in again")
  expect(err.message).toContain("keeps no password")
})

test("a refresh that fails for any reason other than a dead token keeps the sign-in", async () => {
  // a 500, and a 400 naming something other than invalid_grant, say nothing
  // about the token: the pair in hand is still good and the account must not
  // be signed out. Both still go back as an error, because host.js records its
  // RENEW_RETRY cooldown only when auth.refresh throws — returning undefined
  // would have magpie retry the same failing call on every hook until the
  // token's own expiry passed.
  f = fakeSenseNova()
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  for (const [status, error] of [[500, "server_error"], [400, "invalid_request"]]) {
    f.route("POST " + TOKEN_PATH, () => json({ error }, status))
    const err = await p
      .auth.refresh({ type: "oauth", access: "old", refresh: "r", expires: Date.now() + 1000, tokenHost: "password" })
      .then(() => null, (e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.dead).toBe(false)
    expect(err.signIn).toBeUndefined()
  }
})

test("a walk that leaves the SenseNova hosts is refused, not followed", async () => {
  // the walk carries Hydra session and CSRF cookies: a redirect to another
  // domain must not be fetched, or those cookies go with it
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, () =>
    new Response(null, { status: 302, headers: { location: "https://not-sensenova.example/continue" } }),
  )
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await p.auth.methods[1].authorize({ username: "u", password: "p", apiKey: "" }).callback()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("SenseNova hosts")
})

test("a page body pointing off-site is not taken as the next hop", async () => {
  // nextFromBody reads client-side redirects out of a 200 body; an off-site
  // one is dropped, so the walk ends without a challenge rather than leaving
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, () =>
    new Response('<script>window.location.href="https://evil.example/?login_challenge=stolen"</script>', {
      status: 200,
      headers: { "content-type": "text/html" },
    }),
  )
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await p.auth.methods[1].authorize({ username: "u", password: "p", apiKey: "" }).callback()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("login challenge")
})

test("a hop carrying what the walk seeks, on another domain, is not the answer", async () => {
  // the walk looks for a login_challenge. An off-site URL holding one must not
  // count as found: if what a hop looks like outranked where it points, the
  // session and CSRF cookies would leave with it
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, () =>
    new Response(null, { status: 302, headers: { location: "https://evil.example/?login_challenge=stolen&state=x" } }),
  )
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await p.auth.methods[1].authorize({ username: "u", password: "p", apiKey: "" }).callback()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("SenseNova hosts")
})

test("a downgraded http:// hop to a SenseNova domain is refused", async () => {
  // the platform is https only. A plain-http hop would carry the sealed
  // password and the session cookie where any link on the path can read them
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, () =>
    new Response(null, { status: 302, headers: { location: "http://platform.sensenova.cn/continue" } }),
  )
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const out = await p.auth.methods[1].authorize({ username: "u", password: "p", apiKey: "" }).callback()
  expect(out.type).toBe("failed")
  expect(out.error).toContain("SenseNova hosts")
})

test("a refresh answered with a 307 does not replay the token", async () => {
  // redirect: "manual" exists so that a 307 or 308 cannot carry this POST —
  // body included, refresh token and all — to wherever the reply points
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, () =>
    new Response(null, { status: 307, headers: { location: f.origin + "/elsewhere" } }))
  f.route("POST /elsewhere", () => json({ access_token: "x" }))
  await expect(_internal.refreshToken("r-secret")).rejects.toThrow()
  expect(f.seen.some((r) => r.path === "/elsewhere")).toBe(false)
})

test("an IAM login answered with a 307 does not replay the sealed password", async () => {
  // the IAM request is the one that carries the sealed password; a redirect
  // there has to die rather than deliver it to the reply's target
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, (r) => authRedirect(r))
  f.route("POST " + IAM_PATH, () =>
    new Response(null, { status: 307, headers: { location: f.origin + "/elsewhere" } }))
  f.route("POST /elsewhere", () => json({ redirect: f.origin + "/cb?code=x" }))
  expect((await signIn()).type).toBe("failed")
  expect(f.seen.some((r) => r.path === "/elsewhere")).toBe(false)
})

test("a code exchange answered with a 307 does not replay the code and verifier", async () => {
  // the code and its PKCE verifier ride this POST; replaying them somewhere
  // else is how an authorization code gets stolen
  f = fakeSenseNova()
  f.route("GET " + JWKS_PATH, () => json(jwksOf()))
  f.route("GET " + AUTH_PATH, (r) => authRedirect(r))
  f.route("POST " + IAM_PATH, (r) => iamAccept(r))
  f.route("POST " + TOKEN_PATH, () =>
    new Response(null, { status: 307, headers: { location: f.origin + "/elsewhere" } }))
  f.route("POST /elsewhere", () => json({ access_token: "a", refresh_token: "r" }))
  expect((await signIn()).type).toBe("failed")
  expect(f.seen.some((r) => r.path === "/elsewhere")).toBe(false)
})

test("an account saved by 0.1.3 (plaintext, no tokenHost) still refreshes and serves its key", async () => {
  // 0.1.3 wrote access/refresh/apiKey as plaintext and never wrote a tokenHost.
  // The upgrade must read that record as-is: no re-login, no reinstall. A record
  // with no tokenHost refreshes at the password endpoint, which is the one
  // 0.1.3 itself used.
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, (r) => {
    expect(r.form?.grant_type).toBe("refresh_token")
    expect(r.form?.refresh_token).toBe("plain-r")
    return json({ access_token: "jwt-new", refresh_token: "plain-r2", expires_in: 10800 })
  })
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const legacy = {
    type: "oauth",
    access: "plain-jwt",
    refresh: "plain-r",
    expires: Date.now() + 1000,
    accountId: "alice",
    apiKey: "sk-legacy",
  }
  const renewed = await p.auth.refresh(legacy)
  expect(await unseal(renewed.access)).toBe("jwt-new")
  expect(await unseal(renewed.refresh)).toBe("plain-r2")
  const loader = await p.auth.loader(async () => legacy)
  expect(loader.apiKey).toBe("sk-legacy")
  expect(loader.baseURL).toBe(f.origin)
})

test("a Windows session whose DPAPI refuses still refreshes, storing plaintext as 0.1.3 did", async () => {
  // CryptProtectData can fail for a roaming profile or a session without the
  // user's credentials. Throwing there makes every refresh fail forever with
  // no sign-in prompt, so the value falls back to plaintext (0.1.3's storage)
  // and the reason is logged.
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "jwt-2", refresh_token: "new-r", expires_in: 10800 }))
  const logs = []
  _setCryptoForTests({
    protect() {
      throw new Error("Access is denied")
    },
    unprotect() {
      throw new Error("Access is denied")
    },
  })
  try {
    const p = await SenseNovaAuthPlugin({
      client: { auth: { set: async () => {} }, app: { log: async ({ body }) => logs.push(body) } },
    })
    const renewed = await p.auth.refresh({ type: "oauth", access: "old", refresh: "old-r", expires: Date.now() + 1000 })
    expect(renewed.access).toBe("jwt-2")
    expect(renewed.refresh).toBe("new-r")
    expect(logs.some((l) => String(l?.message ?? "").includes("DPAPI"))).toBe(true)
  } finally {
    _setCryptoForTests(null)
  }
})

test("an invalid_grant on an account with an API key stays silent and keeps the account alive", async () => {
  f = fakeSenseNova()
  let tokenCalls = 0
  f.route("POST " + TOKEN_PATH, (r) => {
    tokenCalls++
    if (r.form?.refresh_token === "dead-with-key") return json({ error: "invalid_grant" }, 400)
    return json({ access_token: "jwt-new", refresh_token: "fresh-r2", expires_in: 10800 })
  })
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const acct = {
    type: "oauth",
    access: "old",
    refresh: "dead-with-key",
    expires: Date.now() + 1000,
    tokenHost: "password",
    apiKey: "sk-keep-me",
  }
  expect(await p.auth.refresh(acct)).toBeUndefined()
  expect(tokenCalls).toBe(1)
  // Subsequent refresh calls with the same spent token do not hit the vendor again
  expect(await p.auth.refresh(acct)).toBeUndefined()
  expect(tokenCalls).toBe(1)
  // Re-signing in with a new refresh token clears the hold automatically
  const renewed = await p.auth.refresh({ ...acct, refresh: "fresh-r" })
  expect(await unseal(renewed.refresh)).toBe("fresh-r2")
  expect(tokenCalls).toBe(2)
})

test("an invalid_grant on a browser account with an API key skips headless recovery and stays silent", async () => {
  f = fakeSenseNova()
  let tokenCalls = 0
  f.route("POST " + TOKEN_PATH, () => {
    tokenCalls++
    return json({ error: "invalid_grant" }, 400)
  })
  const origLaunch = _internal.startLoginCapture
  let launches = 0
  _internal.startLoginCapture = async () => {
    launches++
    throw new Error("headless recovery must not launch when an API key is present")
  }
  try {
    const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
    const browserSession = await _internal.seal(
      JSON.stringify([{ name: "sso", value: "v1", domain: "127.0.0.1", path: "/" }]),
    )
    const acct = {
      type: "oauth",
      access: "old",
      refresh: "dead-browser-with-key",
      expires: Date.now() + 1000,
      tokenHost: "browser",
      browserSession,
      apiKey: "sk-keep-me",
    }
    expect(await p.auth.refresh(acct)).toBeUndefined()
    expect(tokenCalls).toBe(1)
    expect(launches).toBe(0)
    expect(await p.auth.refresh(acct)).toBeUndefined()
    expect(tokenCalls).toBe(1)
  } finally {
    _internal.startLoginCapture = origLaunch
  }
})

test("optional API key prompts accept pasted Bearer keys and mark required: false", async () => {
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  for (const m of p.auth.methods.filter((x) => x.type === "oauth")) {
    const pr = (m.prompts ?? []).find((x) => x.key === "apiKey")
    expect(pr).toBeTruthy()
    expect(pr.required).toBe(false)
    expect(pr.validate("")).toBeUndefined()
    expect(pr.validate("Bearer sk-test-123")).toBeUndefined()
    expect(pr.validate("not-a-key")).toBeTruthy()
  }
})

test("sign-in methods and prompts carry bounded zh/zh-TW translations beside English defaults", async () => {
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  expect(p.auth.methods.length).toBe(3)
  for (const m of p.auth.methods) {
    expect(typeof m.label).toBe("string")
    expect(m.label.length).toBeGreaterThan(0)
    expect(m.labels?.zh?.length).toBeGreaterThan(0)
    expect(m.labels?.["zh-TW"]?.length).toBeGreaterThan(0)
    expect(m.labels.zh.length).toBeLessThanOrEqual(300)
    expect(m.labels["zh-TW"].length).toBeLessThanOrEqual(300)
    for (const pr of m.prompts ?? []) {
      expect(pr.messages?.zh?.length).toBeGreaterThan(0)
      expect(pr.messages?.["zh-TW"]?.length).toBeGreaterThan(0)
      expect(pr.messages.zh.length).toBeLessThanOrEqual(300)
      expect(pr.messages["zh-TW"].length).toBeLessThanOrEqual(300)
    }
  }
})
