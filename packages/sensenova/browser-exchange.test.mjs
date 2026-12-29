// The browser sign-in's code exchange. The console's /oauth2/token refuses an
// authorization_code grant with no state, 400 invalid_request "one nonempty
// state required" (platform.sensenova.cn, 2026-11-26, a made-up code: the
// same request with a state gets past that check). The password sign-in's
// token host (signin.sensecore.cn) and the console's refresh_token grant
// don't ask for it. The exchange tests and real Chromium capture use separate sessions.
import "./nonet.mjs"
import { findBrowser, startLoginCapture } from "./lib/browser.mjs"
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "bun:test"
import { SenseNovaAuthPlugin, _internal } from "./index.mjs"
import { unseal } from "./lib/dpapi.mjs"
import { exchangeCode, refreshTokens } from "./lib/protocol.mjs"
import { fakeSenseNova, json, jwtOf } from "./fake.mjs"

const TOKEN_PATH = "/oauth2/token"
const saved = { capture: _internal.startLoginCapture, available: _internal.browserAvailable }

let f
afterEach(() => {
  f?.close()
  _internal.startLoginCapture = saved.capture
  _internal.browserAvailable = saved.available
})

// the console's token endpoint as it answers
const consoleToken = (r) => {
  if (r.form?.grant_type === "authorization_code" && !r.form?.state) {
    return json({ error: "invalid_request", error_description: "one nonempty state required" }, 400)
  }
  return json({
    access_token: jwtOf({ ext: { username: "nova-user" }, sub: "uid-1" }),
    refresh_token: "r-1",
    expires_in: 10800,
  })
}

test("the code is exchanged with the state it came back with", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, consoleToken)
  const tokens = await exchangeCode({ code: "c-1", verifier: "v-1", state: "s-1" })
  expect(tokens.refresh_token).toBe("r-1")
  const form = f.seen.find((r) => r.path === TOKEN_PATH).form
  expect(form).toMatchObject({ grant_type: "authorization_code", code: "c-1", code_verifier: "v-1", state: "s-1" })
})

test("a refresh sends no state", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, consoleToken)
  await refreshTokens("r-0")
  const form = f.seen.find((r) => r.path === TOKEN_PATH).form
  expect(form.grant_type).toBe("refresh_token")
  expect("state" in form).toBe(false)
})

test("the browser named in the plugin's options opens the sign-in, with no question which (#2844)", async () => {
  const thorium = "D:\\普通软件\\Thorium\\Thorium\\thorium.exe"
  let opened = ""
  _internal.startLoginCapture = async ({ browserPath }) => {
    opened = browserPath
    return { result: new Promise(() => {}), close: async () => {} }
  }
  const p = await SenseNovaAuthPlugin(
    { client: { auth: { set: async () => {} } } },
    { browser: thorium, browserCandidates: () => ["/opt/chromium/chrome", "/opt/edge/msedge"] },
  )
  expect(p.auth.methods[0].prompts.filter((x) => x.key === "browser")).toEqual([])
  // on Linux without a display nothing can be opened, whatever is named
  const display = process.env.DISPLAY
  process.env.DISPLAY = display || ":0"
  try {
    await p.auth.methods[0].authorize({})
  } finally {
    if (display === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = display
  }
  expect(opened).toBe(thorium)
})

test("the browser sign-in opens the browser the user picked", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, consoleToken)
  let picked = ""
  _internal.browserAvailable = () => true
  _internal.startLoginCapture = async ({ authorizeUrl, expectedState, browserPath }) => {
    picked = browserPath
    const state = new URL(authorizeUrl).searchParams.get("state")
    expect(expectedState).toBe(state)
    return { result: Promise.resolve({ code: "c-pick", state, redirectUrl: "" }), close: async () => {} }
  }
  const p = await SenseNovaAuthPlugin(
    { client: { auth: { set: async () => {} } } },
    { create_key: false, browserCandidates: () => ["/opt/chromium/chrome", "/opt/edge/msedge"] },
  )
  expect(p.auth.methods[0].prompts?.[0]).toMatchObject({ type: "select", key: "browser" })
  expect(p.auth.methods[0].prompts[0].options).toEqual([
    { label: "Chrome", value: "/opt/chromium/chrome", hint: "/opt/chromium/chrome" },
    { label: "Edge", value: "/opt/edge/msedge", hint: "/opt/edge/msedge" },
  ])
  const out = await (await p.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })).callback()
  expect(out.type).toBe("success")
  expect(picked).toBe("/opt/edge/msedge")
})

test("a browser sign-in signs in with the state its authorize URL issued", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, consoleToken)
  let issued = ""
  _internal.browserAvailable = () => true
  _internal.startLoginCapture = async ({ authorizeUrl, expectedState }) => {
    issued = new URL(authorizeUrl).searchParams.get("state")
    expect(expectedState).toBe(issued)
    return { result: Promise.resolve({ code: "c-2", state: issued, redirectUrl: "" }), close: async () => {} }
  }
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, { create_key: false })
  const out = await (await p.auth.methods[0].authorize({})).callback()
  expect(out.type).toBe("success")
  expect(out.accountId).toBe("nova-user")
  expect(await unseal(out.refresh)).toBe("r-1")
  expect(issued).toBeTruthy()
  expect(f.seen.find((r) => r.path === TOKEN_PATH).form.state).toBe(issued)
})

test("browser select deduplicates alternatives and suffixes same-name entries", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "browser-a-"))
  const dirB = mkdtempSync(join(tmpdir(), "browser-b-"))
  try {
    const chromeA = join(dirA, "chrome")
    const chromeLink = join(dirA, "google-chrome")
    const chromeB = join(dirB, "chrome")
    writeFileSync(chromeA, "")
    symlinkSync(chromeA, chromeLink)
    writeFileSync(chromeB, "")
    const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, { browserCandidates: () => [chromeA, chromeLink, chromeB] })
    const m = p.auth.methods.find((m) => m.prompts?.[0]?.key === "browser")
    expect(m).toBeTruthy()
    expect(m.prompts[0].options).toEqual([
      { label: "Chrome 1", value: chromeA, hint: chromeA },
      { label: "Chrome 2", value: chromeB, hint: chromeB },
    ])
  } finally {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test("browser select resolves two names of one real binary to the first candidate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-realpath-"))
  const other = mkdtempSync(join(tmpdir(), "browser-other-"))
  try {
    const chromium = join(dir, "chromium")
    const googleChrome = join(dir, "google-chrome")
    const edge = join(other, "msedge")
    writeFileSync(chromium, "")
    writeFileSync(edge, "")
    symlinkSync(chromium, googleChrome, "file")
    expect(_internal.browserName(googleChrome)).toBe("Chrome")
    expect(_internal.browserName(chromium)).toBe("Chromium")
    // google-chrome and chromium are one file: one candidate, so no prompt.
    const one = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, { browserCandidates: () => [googleChrome, chromium] })
    expect(one.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")).toEqual([])
    // With another browser installed, the first name is the one kept.
    const two = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, { browserCandidates: () => [googleChrome, chromium, edge] })
    const methods = two.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")
    expect(methods[0].prompts[0].options).toEqual([
      { label: "Chrome", value: googleChrome, hint: googleChrome },
      { label: "Edge", value: edge, hint: edge },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})


test("a local browser sign-in keeps the console cookies for recovery", async () => {
  // the local capture now exposes cookies(); the sign-in seals the platform
  // ones (other hosts' cookies stay out) so a later dead refresh can recover
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, consoleToken)
  _internal.browserAvailable = () => true
  _internal.startLoginCapture = async ({ authorizeUrl, expectedState }) => {
    const state = new URL(authorizeUrl).searchParams.get("state")
    expect(expectedState).toBe(state)
    return {
      result: Promise.resolve({ code: "c-cookie", state, redirectUrl: "" }),
      close: async () => {},
      cookies: async () => [
        { name: "sso", value: "v1", domain: "127.0.0.1", path: "/", expires: 1893456000, httpOnly: true, secure: true },
        { name: "other", value: "x", domain: "example.com", path: "/" },
      ],
    }
  }
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } }, { create_key: false })
  const out = await (await p.auth.methods[0].authorize({})).callback()
  expect(out.type).toBe("success")
  expect(out.browserSession).toBeTruthy()
  const savedCookies = JSON.parse(await unseal(out.browserSession))
  expect(savedCookies.map((c) => c.name)).toEqual(["sso"])
})

test("a dead refresh token recovers through the local browser's saved cookies", async () => {
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, (r) => {
    if (r.form?.grant_type === "refresh_token") {
      return json({ error: "invalid_grant", error_description: "dead" }, 400)
    }
    expect(r.form?.grant_type).toBe("authorization_code")
    expect(r.form?.state).toBeTruthy()
    return json({
      access_token: jwtOf({ ext: { username: "nova-user" }, sub: "uid-1" }),
      refresh_token: "r-new",
      expires_in: 10800,
    })
  })
  f.route("GET /lite/console/v1/tokenplan/pool-usage", () =>
    json({
      pools: [
        {
          name: "通用积分池",
          pool_type: "default",
          model_ids: ["glm-5.3"],
          window_5h: { limit: "120000", used: "0", remaining: "120000", reset_at: "1893456000" },
          window_7d: { limit: "1200000", used: "0", remaining: "1200000", reset_at: "1893456000" },
        },
      ],
    }),
  )
  _internal.browserAvailable = () => true
  let seeded
  _internal.startLoginCapture = async (opts) => {
    seeded = opts
    const state = new URL(opts.authorizeUrl).searchParams.get("state")
    return {
      result: Promise.resolve({ code: "c-recover", state, redirectUrl: "" }),
      close: async () => {},
      cookies: async () => [
        { name: "sso", value: "v2", domain: "127.0.0.1", path: "/", expires: 1893456000 },
      ],
    }
  }
  const savedRenewals = []
  const p = await SenseNovaAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          savedRenewals.push(body)
          return {}
        },
      },
    },
  })
  const browserSession = await _internal.seal(
    JSON.stringify([{ name: "sso", value: "v1", domain: "127.0.0.1", path: "/", expires: 1893456000 }]),
  )
  const stored = {
    type: "oauth",
    access: "old-a",
    refresh: "dead-r",
    expires: Date.now() + 1000,
    tokenHost: "browser",
    browserSession,
    uid: "uid-1",
    username: "nova-user",
    accountId: "nova-user",
  }
  const renewed = await p.auth.refresh(stored)
  expect(seeded.headless).toBe(true)
  expect(seeded.cookies?.[0]?.name).toBe("sso")
  expect(seeded.authorizeUrl).not.toContain("prompt=login")
  expect(await unseal(renewed.access)).toContain("e30")
  expect(await unseal(renewed.refresh)).toBe("r-new")
  expect(savedRenewals.length).toBeGreaterThan(0)
  const rotated = JSON.parse(await unseal(renewed.browserSession))
  expect(rotated[0].value).toBe("v2")
})

test("local browser renewal tries the refresh token before any headless recovery", async () => {
  // a live refresh token renews at once; the saved session cookies are only
  // for a dead one, so no browser is launched on the normal path
  f = fakeSenseNova()
  f.route("POST " + TOKEN_PATH, (r) => {
    expect(r.form?.grant_type).toBe("refresh_token")
    return json({
      access_token: jwtOf({ ext: { username: "nova-user" }, sub: "uid-1" }),
      refresh_token: "r-live-2",
      expires_in: 10800,
    })
  })
  _internal.browserAvailable = () => true
  let launches = 0
  _internal.startLoginCapture = async () => {
    launches++
    throw new Error("headless recovery must not run")
  }
  const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
  const browserSession = await _internal.seal(
    JSON.stringify([{ name: "sso", value: "v1", domain: "127.0.0.1", path: "/", expires: 1893456000 }]),
  )
  const renewed = await p.auth.refresh({
    type: "oauth",
    access: "old-a",
    refresh: "r-live-1",
    expires: Date.now() + 1000,
    tokenHost: "browser",
    browserSession,
    uid: "uid-1",
    username: "nova-user",
    accountId: "nova-user",
  })
  expect(launches).toBe(0)
  expect(await unseal(renewed.refresh)).toBe("r-live-2")
})

test("browser sign-in with a pasted API key reuses it without creating a new key", async () => {
  f = fakeSenseNova()
  let createCalls = 0
  let probeAuth = ""
  f.route("GET /models", (r) => {
    probeAuth = r.headers.get("authorization") ?? ""
    return json({ data: [] })
  })
  f.route("POST " + TOKEN_PATH, () => json({ access_token: "a-reuse", refresh_token: "r-reuse", expires_in: 3600 }))
  f.route("POST /lite/console/v1/metered/api-keys", () => {
    createCalls++
    return json({ api_key_plain: "sk-should-not-create" })
  })
  _internal.browserAvailable = () => true
  const origLaunch = _internal.startLoginCapture
  _internal.startLoginCapture = async ({ authorizeUrl, expectedState }) => {
    const state = new URL(authorizeUrl).searchParams.get("state")
    expect(expectedState).toBe(state)
    return { result: Promise.resolve({ code: "c-reuse", state, redirectUrl: "" }), close: async () => {} }
  }
  try {
    const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
    const out = await (await p.auth.methods[0].authorize({ apiKey: "sk-existing-123" })).callback()
    expect(out.type).toBe("success")
    expect(await unseal(out.apiKey)).toBe("sk-existing-123")
    expect(probeAuth).toBe("Bearer sk-existing-123")
    expect(createCalls).toBe(0)
  } finally {
    _internal.startLoginCapture = origLaunch
  }
})

test("browser sign-in rejects a refused pasted API key before launching the browser", async () => {
  f = fakeSenseNova()
  let launched = false
  f.route("GET /models", () => json({ error: "unauthorized" }, 401))
  _internal.browserAvailable = () => true
  const origLaunch = _internal.startLoginCapture
  _internal.startLoginCapture = async () => {
    launched = true
    return { result: Promise.resolve({ code: "x", state: "y" }), close: async () => {} }
  }
  try {
    const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
    await expect(p.auth.methods[0].authorize({ apiKey: "sk-bad-key" })).rejects.toThrow("API key was refused")
    expect(launched).toBe(false)
  } finally {
    _internal.startLoginCapture = origLaunch
  }
})

const chromium = process.env.BROWSER_TEST
test.skipIf(!chromium)("SenseNova lets another state pass but captures this sign-in before Chromium sends the callback", async () => {
  const browser = ["1", "true"].includes(chromium) ? findBrowser() : chromium
  const requests = []
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const { pathname, search } = new URL(req.url)
      if (pathname === "/favicon.ico") return new Response(null, { status: 204 })
      requests.push(pathname + search)
      if (pathname === "/login") return Response.redirect(new URL("/callback?code=old&state=other", req.url))
      if (search === "?code=old&state=other") return Response.redirect(new URL("/callback?code=current&state=mine", req.url))
      return new Response("ok")
    },
  })
  let session
  try {
    session = await startLoginCapture({
      browserPath: `"${browser}"`, headless: true, authorizeUrl: new URL("/login", server.url).href,
      callbackHost: server.url.hostname, expectedState: "mine", timeoutMs: 5000,
    })
    expect(await session.result).toMatchObject({ code: "current", state: "mine" })
    expect(requests).toEqual(["/login", "/callback?code=old&state=other"])
  } finally {
    await session?.close()
    server.stop(true)
  }
  expect(existsSync(session.profileDir)).toBe(false)
}, 30_000)
