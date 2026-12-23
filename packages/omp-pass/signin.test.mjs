// The browser sign-in: omp's stencil.so OAuth (auth/stencil.kdl), PKCE
// S256 back to 127.0.0.1, and its address pasted into magpie from another
// computer (magpie's pluginsignin_paste.go, openPastedCallback). Every
// token here is synthetic; auth.stencil.so is faked in-process.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let mod
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  mod = await import("./index.mjs")
})
const real = globalThis.fetch
const offline = async () => { throw new Error("no network in tests") }
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const NOW = 1800000000000
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"]

// loopbackPorts is magpie's: the ports a page's address sends the browser
// back to, as a redirect address on localhost names them.
function loopbackPorts(page) {
  const ports = []
  for (const [, v] of new URL(page).searchParams) {
    try {
      const r = new URL(v)
      if (r.protocol === "http:" && LOOPBACK.includes(r.hostname) && !ports.includes(r.port || "80")) ports.push(r.port || "80")
    } catch {}
  }
  return ports
}

// paste is magpie's openPastedCallback: an http address on loopback at one
// of the sign-in's ports, opened on 127.0.0.1, its redirect not followed.
async function paste(ports, raw) {
  const u = new URL(raw.trim())
  if (u.protocol !== "http:" || !LOOPBACK.includes(u.hostname) || !ports.includes(u.port || "80")) return { refused: true }
  const r = await real(`http://127.0.0.1:${u.port}${u.pathname}${u.search}`, { redirect: "manual" })
  return { status: r.status, body: await r.text(), close: r.headers.get("connection") }
}

// stencil is auth.stencil.so's token and userinfo endpoints
function stencil({ token = () => json({ access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600, token_type: "Bearer" }), who = () => json({ sub: "user-7", email: "me@example.com" }), wait } = {}) {
  const seen = { token: [], who: [] }
  const request = async (input, init = {}) => {
    const url = String(input)
    if (url === "https://auth.stencil.so/oauth/token") {
      seen.token.push({ headers: new Headers(init.headers), form: Object.fromEntries(new URLSearchParams(init.body)), redirect: init.redirect })
      if (wait) await wait
      return token()
    }
    if (url === "https://auth.stencil.so/oauth/userinfo") {
      seen.who.push(new Headers(init.headers))
      return who()
    }
    throw new Error("unexpected " + url)
  }
  return { seen, request }
}

// a sign-in on a free port, so tests never meet omp's own 54547
async function start(fake, extra = {}) {
  const auth = mod.createAuth({}, { now: () => NOW, request: fake.request, port: 0, ...extra })
  const a = await auth.authorize()
  const u = new URL(a.url)
  return { a, u, q: u.searchParams, redirect: u.searchParams.get("redirect_uri"), ports: loopbackPorts(a.url), result: a.callback() }
}

test("the address is omp's: stencil.so, client omp, its scopes, PKCE S256, a state of 16 bytes", async () => {
  const fake = stencil()
  const { a, u, q, redirect, ports, result } = await start(fake)
  expect(u.origin + u.pathname).toBe("https://auth.stencil.so/oauth/authorize")
  expect(q.get("client_id")).toBe("omp")
  expect(q.get("response_type")).toBe("code")
  expect(q.get("scope")).toBe("openid profile email offline_access")
  expect(q.get("code_challenge_method")).toBe("S256")
  expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(q.get("state")).toMatch(/^[0-9a-f]{32}$/)
  expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  expect(a.method).toBe("auto")
  expect(a.instructions).toMatch(/paste the final redirect URL/)
  expect(ports).toHaveLength(1)

  // the browser comes back with the code: the verifier is the challenge's
  const r = await paste(ports, `${redirect}?code=the-code&state=${q.get("state")}`)
  expect(r.status).toBe(200)
  expect(r.close).toBe("close")
  const done = await result
  expect(done).toEqual({ type: "success", access: "acc-1", refresh: "ref-1", expires: NOW + 3600e3, accountId: "me@example.com", uid: "user-7", email: "me@example.com", sub: "user-7" })
  const form = fake.seen.token[0].form
  expect(form).toMatchObject({ grant_type: "authorization_code", client_id: "omp", code: "the-code", redirect_uri: redirect })
  expect(createHash("sha256").update(form.code_verifier).digest("base64url")).toBe(q.get("code_challenge"))
  expect(fake.seen.token[0].headers.get("content-type")).toBe("application/x-www-form-urlencoded")
  expect(fake.seen.token[0].redirect).toBe("error")
  expect(fake.seen.who[0].get("authorization")).toBe("Bearer acc-1")
})

test("each sign-in has its own state and verifier", async () => {
  const one = await start(stencil())
  const two = await start(stencil())
  expect(one.q.get("state")).not.toBe(two.q.get("state"))
  expect(one.q.get("code_challenge")).not.toBe(two.q.get("code_challenge"))
  // the second replaced the first
  expect((await one.result).type).toBe("failed")
  await paste(two.ports, `${two.redirect}?error=access_denied&state=${two.q.get("state")}`)
  await two.result
})

test("an address that isn't this sign-in's is a 404 that ends nothing; the right one is taken once", async () => {
  const fake = stencil()
  const { q, redirect, ports, result } = await start(fake)
  const state = q.get("state")
  expect((await paste(ports, `${redirect}?code=x&state=not-${state}`)).status).toBe(404)
  expect((await paste(ports, `${redirect}?code=x`)).status).toBe(404)
  expect((await paste(ports, `${redirect.replace("/callback", "/other")}?code=x&state=${state}`)).status).toBe(404)
  // another computer's port is refused by magpie itself
  expect((await paste(ports, `http://127.0.0.1:1/callback?code=x&state=${state}`)).refused).toBe(true)
  expect(fake.seen.token).toHaveLength(0)
  expect((await paste(ports, `${redirect}?code=good&state=${state}`)).status).toBe(200)
  expect((await result).type).toBe("success")
  // once over, the same address is a 404 (or the port is closed)
  const again = await paste(ports, `${redirect}?code=good&state=${state}`).catch(() => ({ status: 404 }))
  expect(again.status).toBe(404)
  expect(fake.seen.token).toHaveLength(1)
})

test("while the code is being exchanged, a second paste is a 409 and spends nothing", async () => {
  let release
  const wait = new Promise((r) => (release = r))
  const fake = stencil({ wait })
  const { q, redirect, ports, result } = await start(fake)
  const url = `${redirect}?code=good&state=${q.get("state")}`
  const first = paste(ports, url)
  while (fake.seen.token.length === 0) await new Promise((r) => setTimeout(r, 5))
  expect((await paste(ports, url)).status).toBe(409)
  release()
  expect((await first).status).toBe(200)
  expect((await result).type).toBe("success")
  expect(fake.seen.token).toHaveLength(1)
})

test("Stencil's refusal ends the sign-in with its reason", async () => {
  const { q, redirect, ports, result } = await start(stencil())
  await paste(ports, `${redirect}?error=access_denied&error_description=User%20denied&state=${q.get("state")}`)
  expect(await result).toEqual({ type: "failed", error: "Stencil refused the sign-in: User denied" })
})

test("a refused exchange fails without the vendor's body; no refresh token is no sign-in", async () => {
  const bad = await start(stencil({ token: () => json({ error: "invalid_grant", error_description: "secret-detail" }, 400) }))
  await paste(bad.ports, `${bad.redirect}?code=c&state=${bad.q.get("state")}`)
  const r = await bad.result
  expect(r.type).toBe("failed")
  expect(r.error).not.toContain("secret-detail")
  const half = await start(stencil({ token: () => json({ access_token: "a", expires_in: 3600 }) }))
  await paste(half.ports, `${half.redirect}?code=c&state=${half.q.get("state")}`)
  expect((await half.result).error).toMatch(/no_refresh_token/)
})

test("userinfo failing still signs in, named by nothing", async () => {
  const { q, redirect, ports, result } = await start(stencil({ who: () => json({}, 500) }))
  await paste(ports, `${redirect}?code=c&state=${q.get("state")}`)
  expect(await result).toEqual({ type: "success", access: "acc-1", refresh: "ref-1", expires: NOW + 3600e3 })
})

test("userinfo names the account by email, else name, preferred_username or username", async () => {
  const signIn = async (who) => {
    const { q, redirect, ports, result } = await start(stencil({ who: () => json(who) }))
    await paste(ports, `${redirect}?code=c&state=${q.get("state")}`)
    return result
  }
  expect(await signIn({ sub: "user-7", email: "me@example.com", name: "Chen" })).toMatchObject({ accountId: "me@example.com", email: "me@example.com", sub: "user-7" })
  expect(await signIn({ sub: "user-7", name: "Chen", preferred_username: "chen-p", username: "chen-u" })).toMatchObject({ accountId: "Chen", sub: "user-7" })
  expect(await signIn({ sub: "user-7", preferred_username: "chen-p", username: "chen-u" })).toMatchObject({ accountId: "chen-p" })
  expect(await signIn({ sub: "user-7", username: "chen-u" })).toMatchObject({ accountId: "chen-u" })
  expect(await signIn({ sub: "user-7" })).toMatchObject({ accountId: "user-7" })
})

test("two accounts with the same display name keep different uids", async () => {
  const signIn = async (sub, name) => {
    const { q, redirect, ports, result } = await start(stencil({ who: () => json({ sub, name }) }))
    await paste(ports, `${redirect}?code=c&state=${q.get("state")}`)
    return result
  }
  const one = await signIn("user-1", "Chen")
  const two = await signIn("user-2", "Chen")
  expect(one).toMatchObject({ accountId: "Chen", uid: "user-1", sub: "user-1" })
  expect(two).toMatchObject({ accountId: "Chen", uid: "user-2", sub: "user-2" })
  expect(one.uid).not.toBe(two.uid)
})

test("an aborted callback closes the sign-in's server and ends the wait at once", async () => {
  const auth = mod.createAuth({}, { now: () => NOW, request: stencil().request, port: 0, timeout: 60_000 })
  const a = await auth.authorize()
  const redirect = new URL(a.url).searchParams.get("redirect_uri")
  const ctl = new AbortController()
  const result = a.callback(undefined, { signal: ctl.signal })
  ctl.abort()
  expect(await result).toEqual({ type: "failed", error: "The sign-in was cancelled." })
  await expect(real(redirect)).rejects.toThrow()
})

test("an aborted authorize signal closes its server and ends the wait at once", async () => {
  const auth = mod.createAuth({}, { now: () => NOW, request: stencil().request, port: 0, timeout: 60_000 })
  const ctl = new AbortController()
  const a = await auth.authorize(undefined, { signal: ctl.signal })
  const redirect = new URL(a.url).searchParams.get("redirect_uri")
  const result = a.callback()
  ctl.abort()
  expect(await result).toEqual({ type: "failed", error: "The sign-in was cancelled." })
  await expect(real(redirect)).rejects.toThrow()
})

test("omp's port taken, the sign-in listens on another", async () => {
  const busy = createServer()
  await new Promise((r) => busy.listen(0, "127.0.0.1", r))
  const taken = busy.address().port
  try {
    const { redirect, q, ports, result } = await start(stencil(), { port: taken })
    expect(redirect).not.toBe(`http://127.0.0.1:${taken}/callback`)
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    await paste(ports, `${redirect}?code=c&state=${q.get("state")}`)
    expect((await result).type).toBe("success")
  } finally { busy.close() }
  expect(mod.CALLBACK_PORT).toBe(54547)
})

test("a sign-in left alone times out and frees its port", async () => {
  const { redirect, result } = await start(stencil(), { timeout: 30 })
  expect(await result).toEqual({ type: "failed", error: "The sign-in timed out; start it again." })
  await new Promise((r) => setTimeout(r, 100))
  await expect(real(redirect)).rejects.toThrow()
})

test("the package's callbackPort option is the first port tried; host options never reach the test hooks", async () => {
  const probe = createServer()
  await new Promise((r) => probe.listen(0, "127.0.0.1", r))
  const free = probe.address().port
  await new Promise((r) => probe.close(r))
  // magpie calls a plugin with (input, the user's options)
  const p = await mod.OmpPassAuthPlugin({ client: {} }, { callbackPort: free, request: () => { throw new Error("not a hook") } })
  const a = await p.auth.methods[0].authorize()
  const redirect = new URL(a.url).searchParams.get("redirect_uri")
  expect(redirect).toBe(`http://127.0.0.1:${free}/callback`)
  const done = a.callback()
  await paste([String(free)], `${redirect}?error=access_denied&state=${new URL(a.url).searchParams.get("state")}`)
  expect((await done).type).toBe("failed")
})

test("API key sign-in validates the key against /v1/models before saving", async () => {
  const okPlugin = await mod.createPlugin({ client: {} }, {
    request: async (url, init) => {
      expect(String(url)).toBe("https://cloud.stencil.so/v1/models")
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk-omp-synthetic")
      return json({ data: [{ id: "deepseek/deepseek-v4.1-flash" }] })
    },
  })
  const apiMethod = okPlugin.auth.methods[1]
  expect(apiMethod.type).toBe("api")
  expect(apiMethod.prompts[0].validate("")).toBe("API key is required")
  expect(apiMethod.prompts[0].validate("sk-omp-x")).toBeUndefined()
  expect(await apiMethod.authorize({ apiKey: "  sk-omp-synthetic  " })).toEqual({ type: "success", key: "sk-omp-synthetic" })

  const badPlugin = await mod.createPlugin({ client: {} }, { request: async () => json({ error: "unauthenticated" }, 401) })
  const failed = await badPlugin.auth.methods[1].authorize({ apiKey: "sk-omp-bad" })
  expect(failed.type).toBe("failed")
  expect(failed.error).toContain("401")

  const emptyPlugin = await mod.createPlugin({ client: {} }, { request: async () => json({ data: [] }) })
  expect((await emptyPlugin.auth.methods[1].authorize({ apiKey: "sk-omp-empty" })).type).toBe("failed")
})
