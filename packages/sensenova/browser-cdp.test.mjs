// The external CDP browser: each account's sign-in lives in its own isolated
// BrowserContext, and after the Chromium behind the endpoint restarts, the
// account's saved session re-establishes that context. Everything here talks
// to a real Chromium and a loopback issuer; nothing reaches SenseNova.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openBrowser } from "./browser-runtime.mjs"
import { findBrowser } from "./lib/browser.mjs"
import { SenseNovaAuthPlugin, _internal } from "./index.mjs"
import { jwtPayload } from "./lib/protocol.mjs"
import { fakeSenseNova, json, jwtOf } from "./fake.mjs"
import usage from "./testdata/pool-usage.json"

const chromium = process.env.BROWSER_TEST
const real = test.skipIf(!chromium)

async function withBrowser(run) {
  const dir = mkdtempSync(join(tmpdir(), "sensenova-cdp-"))
  const service = fakeSenseNova()
  const previous = process.env.SENSENOVA_BROWSER_CDP
  let browser
  const launch = async () => {
    await browser?.close()
    browser = await openBrowser({
      browser: ["1", "true"].includes(chromium) ? findBrowser() : chromium,
      profile: dir,
      headless: true,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])],
    })
    const port = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]
    process.env.SENSENOVA_BROWSER_CDP = `http://127.0.0.1:${port}`
    // Another account's session in the default context: no sign-in may read or write it.
    await browser.send("Storage.setCookies", { cookies: [{ url: service.origin, name: "sid", value: "default" }] })
    return browser
  }
  try {
    await run(await launch(), service, launch)
  } finally {
    if (previous === undefined) delete process.env.SENSENOVA_BROWSER_CDP
    else process.env.SENSENOVA_BROWSER_CDP = previous
    service.close()
    await browser?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const encoded = (auth) => JSON.parse(JSON.stringify(auth))

// A loopback issuer: the console's authorize endpoint redirects a browser that
// already holds a session, and only shows the login page without one. A normal
// sign-in asks for `prompt=login`, so it names the account; the silent recovery
// URL omits it and the session cookie decides.
function issuer(service) {
  const codes = new Map()
  const grants = new Set()
  const state = { user: "A", deadRefresh: false, refuseUsage: false }
  service.route("GET /oauth2/auth", ({ query, headers: requestHeaders }) => {
    const silent = !query.get("prompt")
    const sid = /(?:^|; )sid=([^;]*)/.exec(requestHeaders.get("cookie") ?? "")?.[1] ?? ""
    if (silent && !sid) {
      return new Response("<!doctype html><title>Sign in</title>", { status: 200, headers: { "content-type": "text/html" } })
    }
    const code = randomUUID()
    codes.set(code, {
      user: silent ? sid : state.user,
      state: query.get("state"),
      challenge: query.get("code_challenge"),
    })
    const redirect = new URL(query.get("redirect_uri"))
    redirect.search = new URLSearchParams({ code, state: query.get("state") })
    const headers = { location: redirect.href }
    if (!silent) headers["set-cookie"] = `sid=${state.user}; Path=/; HttpOnly`
    return new Response(null, { status: 302, headers })
  })
  service.route("POST /oauth2/token", ({ form }) => {
    if (form.grant_type === "refresh_token") {
      if (state.deadRefresh) return json({ error: "invalid_grant" }, 400)
      return json(tokensOf(state.user))
    }
    const grant = codes.get(form.code)
    codes.delete(form.code)
    if (!grant || grant.state !== form.state || grant.challenge !== createHash("sha256").update(form.code_verifier).digest("base64url")) {
      return json({ error: "invalid_grant" }, 400)
    }
    return json(tokensOf(grant.user))
  })
  service.route("GET /lite/console/v1/tokenplan/pool-usage", ({ headers }) => {
    if (state.refuseUsage || !grants.has(headers.get("authorization"))) return new Response(null, { status: 401 })
    return json(usage)
  })
  const tokensOf = (user) => {
    const access_token = jwtOf({ sub: user, ext: { username: state.username ?? "same-name" }, jti: randomUUID() })
    grants.add(`Bearer ${access_token}`)
    return { access_token, refresh_token: randomUUID(), expires_in: 10800 }
  }
  return state
}

function client() {
  const sets = []
  return {
    sets,
    client: { app: { log: async () => {} }, auth: { set: async ({ body }) => { sets.push(encoded(body)) } } },
  }
}

async function login(host) {
  const plugin = await SenseNovaAuthPlugin({ client: host.client }, { create_key: false, loginTimeoutMs: 3000 })
  const method = plugin.auth.methods[0]
  expect(method.prompts).toEqual([])
  const flow = await method.authorize({ browser: "/missing/local/browser" })
  expect(flow.opened).toBe(true)
  const result = await flow.callback()
  expect(result).toMatchObject({ type: "success", tokenHost: "browser" })
  return { ...result, type: "oauth" }
}

const contexts = async (browser) => (await browser.send("Target.getBrowserContexts")).browserContextIds.sort()
const session = async (browser, browserContextId) =>
  (await browser.send("Storage.getCookies", { browserContextId })).cookies.find(c => c.name === "sid")?.value
// The targets a profile outside every isolated context shows: the default
// context's tabs.
const defaultPages = async (browser) =>
  (await browser.send("Target.getTargets")).targetInfos
    .filter(t => t.type === "page" && !t.browserContextId)
    .map(t => t.url)
    .sort()

real("two external sign-ins keep separate contexts and never touch the default profile", async () => {
  await withBrowser(async (browser, service) => {
    const site = issuer(service)
    const host = client()
    const pages = await defaultPages(browser)
    const a = await login(host)
    site.user = "B"
    const b = await login(host)
    const ids = [a.metadata.browserContextId, b.metadata.browserContextId]
    expect(a.accountId).not.toBe(b.accountId)
    expect(ids[0]).not.toBe(ids[1])
    expect(await contexts(browser)).toEqual([...ids].sort())
    expect(await session(browser, ids[0])).toBe("A")
    expect(await session(browser, ids[1])).toBe("B")
    expect(await session(browser, undefined)).toBe("default")
    expect(await defaultPages(browser)).toEqual(pages)
    expect(a.metadata).toEqual({ browserContextId: ids[0] })
    expect(Object.keys(a.metadata)).toEqual(["browserContextId"])
    const material = JSON.parse(await _internal.unseal(a.browserSession))
    expect(material).toHaveLength(1)
    expect(material[0]).toMatchObject({ name: "sid", value: "A" })
    const authorize = service.seen.filter(r => r.path === "/oauth2/auth")
    expect(authorize.map(r => r.headers.get("cookie"))).toEqual([null, null])
    expect(authorize.map(r => r.query.get("prompt"))).toEqual(["login", "login"])
  })
}, 30_000)

real("a restarted external Chromium recovers the account's own saved session into a new context", async () => {
  await withBrowser(async (browser, service, relaunch) => {
    const site = issuer(service)
    const first = client()
    const a = await login(first)
    site.user = "B"
    const b = await login(first)
    const oldA = a.metadata.browserContextId
    const oldB = b.metadata.browserContextId
    expect(await contexts(browser)).toEqual([oldA, oldB].sort())

    // A context that still exists needs no recovery: the saved tokens refresh
    // and no sign-in tab is opened.
    const intact = client()
    const same = await (await SenseNovaAuthPlugin({ client: intact.client }, { create_key: false })).auth.refresh(encoded(a))
    expect(same.access).toBeTruthy()
    expect(await contexts(browser)).toEqual([oldA, oldB].sort())
    expect(intact.sets).toEqual([])
    expect(service.seen.filter(r => r.path === "/oauth2/auth" && !r.query.get("prompt"))).toEqual([])

    browser = await relaunch()
    expect(await contexts(browser)).toEqual([])
    const recovered = client()
    const plugin = await SenseNovaAuthPlugin({ client: recovered.client }, { create_key: false, loginTimeoutMs: 3000 })
    const [out, concurrent] = await Promise.all([plugin.auth.refresh(encoded(a)), plugin.auth.refresh(encoded(a))])
    expect(concurrent).toEqual(out)
    expect(out.access).not.toBe(a.access)
    expect(out.refresh).not.toBe(a.refresh)
    const next = recovered.sets.at(-1)
    const newId = next.metadata.browserContextId
    expect(newId).toBeTruthy()
    expect(newId).not.toBe(oldA)
    expect(await contexts(browser)).toEqual([newId])
    expect(await session(browser, newId)).toBe("A")
    expect(await session(browser, undefined)).toBe("default")
    const silent = service.seen.filter(r => r.path === "/oauth2/auth" && !r.query.get("prompt"))
    expect(silent.map(r => r.headers.get("cookie"))).toEqual(["sid=A"])
    expect(jwtPayload(await _internal.unseal(out.access)).sub).toBe("A")
  })
}, 40_000)

real("recovery refuses a saved session that belongs to another account and falls back to the refresh token", async () => {
  await withBrowser(async (browser, service, relaunch) => {
    const site = issuer(service)
    const first = client()
    const a = await login(first)
    browser = await relaunch()
    site.username = a.uid
    const tampered = {
      ...encoded(a),
      // the saved session material now belongs to account B
      browserSession: await _internal.seal(JSON.stringify([{ name: "sid", value: "B", domain: "127.0.0.1", path: "/" }])),
    }
    const recovered = client()
    const plugin = await SenseNovaAuthPlugin({ client: recovered.client }, { create_key: false, loginTimeoutMs: 3000 })
    const out = await plugin.auth.refresh(tampered)
    expect(out.access).toBeTruthy()
    expect(jwtPayload(await _internal.unseal(out.access)).sub).toBe("A")
    // the recovered context was disposed, and the stale saved id was not replaced
    expect(await contexts(browser)).toEqual([])
    expect(recovered.sets).toEqual([])
    expect(await session(browser, undefined)).toBe("default")
  })
}, 40_000)

real("recovery that the server will not verify rolls back, and a dead refresh token asks to sign in again", async () => {
  await withBrowser(async (browser, service, relaunch) => {
    const site = issuer(service)
    const first = client()
    const a = await login(first)
    browser = await relaunch()
    const unavailable = await SenseNovaAuthPlugin({ client: { auth: { set: async () => ({ data: false }) } } }, { create_key: false })
    expect((await unavailable.auth.refresh(encoded(a))).metadata).toBeUndefined()
    expect(await contexts(browser)).toEqual([])
    site.refuseUsage = true
    site.deadRefresh = true
    const plugin = await SenseNovaAuthPlugin({ client: client().client }, { create_key: false, loginTimeoutMs: 3000 })
    await expect(plugin.auth.refresh(encoded(a))).rejects.toMatchObject({ signIn: "expired" })
    expect(await contexts(browser)).toEqual([])
    expect(await session(browser, undefined)).toBe("default")
  })
}, 40_000)

real("a local account never opens the external browser", async () => {
  await withBrowser(async (browser, service) => {
    issuer(service)
    const plugin = await SenseNovaAuthPlugin({ client: client().client }, { create_key: false, loginTimeoutMs: 3000 })
    const stored = {
      type: "oauth", tokenHost: "password", accountId: "local", uid: "local",
      access: "old", refresh: "old-r", expires: Date.now() + 1000,
    }
    const out = await plugin.auth.refresh(stored)
    expect(out.access).toBeTruthy()
    expect(await contexts(browser)).toEqual([])
    expect(service.seen.filter(r => r.path === "/oauth2/auth")).toEqual([])
  })
}, 30_000)

test("SENSENOVA_BROWSER_CDP rejects an endpoint with a bad scheme or embedded credentials", async () => {
  const previous = process.env.SENSENOVA_BROWSER_CDP
  try {
    for (const bad of ["ftp://127.0.0.1:9", "http://user:pw@127.0.0.1:9"]) {
      process.env.SENSENOVA_BROWSER_CDP = bad
      const plugin = await SenseNovaAuthPlugin({ client: client().client }, { create_key: false })
      await expect(plugin.auth.methods[0].authorize({})).rejects.toThrow(/SENSENOVA_BROWSER_CDP/)
    }
  } finally {
    if (previous === undefined) delete process.env.SENSENOVA_BROWSER_CDP
    else process.env.SENSENOVA_BROWSER_CDP = previous
  }
})
