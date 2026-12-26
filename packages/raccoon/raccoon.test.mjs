import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { RaccoonAuthPlugin, _internal } from "./index.mjs"

function fakeJwt(claims) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url")
  return `${h}.${p}.sig`
}

let server = null
let tempDir = null
let topDir = null

// No test may reach the real network: a test that starts no server points at a
// port nothing listens on.
// (accountPhoneOf reads user_info; pointing at the real site made the suite
// depend on the network — review #486, point 1.)
beforeEach(() => {
  process.env.RACCOON_MAIN_SITE_URL = "http://127.0.0.1:9"
  // the top balance a past host saw is kept on disk: never the real ~/.config
  topDir = mkdtempSync(join(tmpdir(), "raccoon-top-"))
  process.env.RACCOON_TOP_BALANCE_FILE = join(topDir, "raccoon-top-balance.json")
})

afterEach(() => {
  server?.stop(true)
  server = null
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
  delete process.env.RACCOON_MAIN_SITE_URL
  delete process.env.RACCOON_BOX_AGENT_CONFIG_DIR
  delete process.env.RACCOON_TOP_BALANCE_FILE
  if (topDir) rmSync(topDir, { recursive: true, force: true })
  topDir = null
  _internal.topBalance.clear()
  _internal.claimWaiting.clear()
  _internal.deniedCooldowns.clear()
  _internal.renewed.clear()
  _internal.renewing.clear()
  _internal.unsaved.clear()
})

// The fake listens below the common default range of ports handed out for
// ":0". Under load, a client connection's local port and the next fake's
// listening port overlapped, and the check-in's setting_info read failed to
// connect (plugins#2473). Keeping the fake below those defaults leaves the
// client's source ports to the OS.
//
// It binds 127.0.0.1, the address the plugin is pointed at. Bound to every
// address (Bun.serve's default), macOS still lets another listener bind
// 127.0.0.1 on the same port, and that listener then takes every request: a
// neighbour that freed a port and listens on it again (plugins#2155, #2543,
// #2544: Malformed_HTTP_Response, a check-in read "failed").
const FAKE_PORT_FIRST = 20000
const FAKE_PORT_LAST = 30000
let fakePortNext = FAKE_PORT_FIRST + Math.floor(Math.random() * (FAKE_PORT_LAST - FAKE_PORT_FIRST))

function nextFakePort() {
  const port = fakePortNext
  fakePortNext = port + 1 >= FAKE_PORT_LAST ? FAKE_PORT_FIRST : port + 1
  return port
}

function startServer(routes) {
  let refusal
  for (let attempt = 0; attempt < 1000; attempt++) {
    const port = nextFakePort()
    try {
      server = Bun.serve({
        port,
        hostname: "127.0.0.1",
        async fetch(req) {
          const u = new URL(req.url)
          const key = `${req.method} ${u.pathname}`
          const handler = routes[key] || routes[u.pathname]
          if (!handler) return new Response(JSON.stringify({ code: 404, message: "not found" }), { status: 404 })
          return handler(req, u)
        },
      })
    } catch (e) {
      refusal = e
      if (e?.code !== "EADDRINUSE") throw e
      continue
    }
    process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
    return server
  }
  throw new Error(`the fake server found no free loopback port: ${refusal?.message ?? refusal}`)
}

test("decodes JWT claims and converts hex user id to decimal", () => {
  const tok = fakeJwt({ iss: "74350b", name: "RaccoonMason", exp: 1800000000 })
  const claims = _internal.decodeJwtClaims("Bearer " + tok)
  expect(_internal.extractUserId(claims)).toBe("7615755")
  expect(_internal.extractDisplayName(claims)).toBe("RaccoonMason")
  expect(_internal.jwtExpiryMs(tok)).toBe(1800000000 * 1000)
})

test("parses model_catalog entries with effective multiplier and limited_free", () => {
  const models = _internal.parseCatalog({
    code: 0,
    data: {
      categories: [
        {
          type: "chat",
          models: [
            {
              name: "raccoon-8c4485",
              description: "Raccoon-Work",
              tags: ["general", "code", "vision", "reasoning"],
              params: { context_window: 1000000, max_tokens: 100000 },
              billing_multiplier: 1,
              billing_effective_multiplier: 1,
            },
            {
              name: "sn-sensenova-6-8-flash",
              description: "SenseNova-6.8-Flash",
              tags: ["general", "vision", "fast"],
              params: { context_window: 256000, max_tokens: 63999 },
              billing_multiplier: 0.5,
              billing_effective_multiplier: 0,
              billing_status: "limited_free",
            },
          ],
        },
      ],
    },
  })
  expect(models.find((m) => m.id === "raccoon-8c4485")).toMatchObject({
    id: "raccoon-8c4485",
    name: "Raccoon-Work",
    context: 1000000,
    output: 100000,
    images: true,
    free: false,
    rate: 1,
  })
  expect(models.find((m) => m.id === "sn-sensenova-6-8-flash")).toMatchObject({
    id: "sn-sensenova-6-8-flash",
    name: "SenseNova-6.8-Flash",
    images: true,
    free: true,
    rate: 0,
    rateWas: 0.5,
  })
})

test("parses callback URL and direct tokens", () => {
  expect(_internal.parseCallbackInput("office-raccoon://auth/callback?code=abc123&state=s1", "s1")).toEqual({
    code: "abc123",
  })
  expect(() => _internal.parseCallbackInput("office-raccoon://auth/callback?code=abc123&state=wrong", "s1")).toThrow()
  const tok = fakeJwt({ iss: "74350b", exp: 1800000000 })
  expect(_internal.parseCallbackInput(tok, "s1")).toEqual({
    direct: { access: tok, refresh: "" },
  })
})

test("rewrites SSE chunk model name and normalizes CRLF endings", async () => {
  const body = 'data: {"id":"1","model":"internal-raccoon","choices":[{"delta":{"content":"hi"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'
  const orig = new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
  const rewritten = await _internal.rewriteSseModel(orig, "sn-glm-5-3", "kept")
  expect(rewritten.headers.get("x-magpie-sign-in")).toBe("kept")
  const text = await rewritten.text()
  expect(text).toContain('"model":"sn-glm-5-3"')
  expect(text).not.toContain("\r")
  expect(text).toContain("data: [DONE]")
})

test("refresh 400 params_invalid_error marks signIn expired and uses details", async () => {
  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      new Response(
        JSON.stringify({
          code: 100002,
          message: "params_invalid_error",
          details: "refresh token is invalid or expired",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const staleTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) - 10 })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: staleTok,
    refresh: "bad-rt",
    expires: Date.now() - 10_000,
  }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("refresh token is invalid or expired")
})

test("desktop sign-in is read-only and never writes or refreshes auth.json", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const staleTok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) - 10 })
  const originalContent = JSON.stringify({ access_token: staleTok, refresh_token: "D1" }, null, 2)
  writeFileSync(authFile, originalContent)

  let refreshCalled = false
  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalled = true
      return Response.json({ code: 0, data: { access_token: "x", refresh_token: "D2" } })
    },
  })

  // a seat with no token of its own, as one added before the seat's own
  // token was saved: the app's stale account is read, never written
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const res = await hooks.auth.usage(async () => ({ type: "oauth", source: "desktop" }))
  expect(refreshCalled).toBe(false)
  expect(res.signIn).toBe("expired")
  expect(await Bun.file(authFile).text()).toBe(originalContent)
})

test("a desktop seat is named by its phone, not by the app's `name`", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  writeFileSync(join(tempDir, "auth.json"), JSON.stringify({
    access_token: fakeJwt({ iss: "74350b", name: "raccoon-pu-01a1365c", exp: Math.floor(Date.now() / 1000) + 3600 }),
    refresh_token: "D1",
  }))
  startServer({
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000", name: "RaccoonBenjamin" } }),
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const method = hooks.auth.methods.find((m) => m.label?.includes("desktop") || m.label?.includes("桌面"))
  const flow = await method.authorize()
  const res = await flow.callback()
  expect(res.type).toBe("success")
  // accountId stays main's computation (the app's name); the phone is a record field
  expect(res.accountId).toBe("raccoon-pu-01a1365c")
  expect(res.phone).toBe("138****8000")
  expect(res.cardName).toBe("138****8000")
  expect(res.uid).toBeTruthy()
})

// Where Raccoon desktop 1.1.3 keeps auth.json, read from its app.asar:
// clientProfile.ts puts the box-agent home at <profile>/agent, the profile at
// app.getPath("appData")/office-raccoon on macOS and at ~/.office-raccoon on
// Windows; older installs keep ~/.box-agent/config/auth.json.
test("desktop auth.json candidates follow each OS's profile layout", () => {
  const home = "/h"
  expect(_internal.desktopAuthCandidates(home, "darwin", {})).toEqual([
    join(home, "Library", "Application Support", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "win32", {})).toEqual([
    join(home, ".office-raccoon", "agent", "config", "auth.json"),
    join(home, "AppData", "Roaming", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "win32", { APPDATA: "/ad" })[1]).toBe(
    join("/ad", "office-raccoon", "agent", "config", "auth.json"),
  )
  expect(_internal.desktopAuthCandidates(home, "linux", {})).toEqual([
    join(home, ".config", "office-raccoon", "agent", "config", "auth.json"),
    join(home, ".box-agent", "config", "auth.json"),
  ])
  expect(_internal.desktopAuthCandidates(home, "darwin", { BOX_AGENT_CONFIG_DIR: "/custom" })).toEqual([
    join("/custom", "auth.json"),
  ])
})

test("desktop auth.json is found at both the current and the legacy layout", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-home-"))
  const tok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  const body = JSON.stringify({ access_token: tok, office_identity: "personal" })
  const candidates = _internal.desktopAuthCandidates(tempDir, "darwin", {})
  const [current, legacy] = candidates

  expect(_internal.desktopAuthPath(candidates)).toBe(current) // neither: the first, read as signed out

  // the box-agent build keeps the file here
  mkdirSync(dirname(legacy), { recursive: true })
  writeFileSync(legacy, body)
  expect(_internal.desktopAuthPath(candidates)).toBe(legacy)

  // the profile build writes here instead; it wins when both exist
  mkdirSync(dirname(current), { recursive: true })
  writeFileSync(current, body)
  expect(_internal.desktopAuthPath(candidates)).toBe(current)

  // and the sign-in reads it, through the env override this file's other
  // desktop tests use (Bun's homedir() can't be moved after start)
  const prev = process.env.RACCOON_BOX_AGENT_CONFIG_DIR
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = dirname(current)
  try {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const method = hooks.auth.methods.find((m) => m.label.includes("桌面端"))
    const res = await (await method.authorize()).callback()
    expect(res.type).toBe("success")
    expect(res.access).toBe(tok)
  } finally {
    if (prev === undefined) delete process.env.RACCOON_BOX_AGENT_CONFIG_DIR
    else process.env.RACCOON_BOX_AGENT_CONFIG_DIR = prev
  }
})

test("usage does not invent 300/9000 floors when bills do not cover balance", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 500, daily_points: 0, reward_points: 500, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
  }))
  expect(u.balance).toBe("500 credits")
  expect(u.windows).toEqual([])
})

test("usage exposes dailyClaim from claimWaiting without an extra request", async () => {
  const today = _internal.beijingTodayKey()
  const account = "Raccoon-daily-claim"
  _internal.claimWaiting.set(account, today)
  const calls = []
  startServer({
    "GET /api/web/points/v1/balance": () => {
      calls.push("balance")
      return Response.json({ code: 0, data: { available_points: 500, daily_points: 0 } })
    },
    "GET /api/web/auth/v1/entitlement_info": () => {
      calls.push("entitlement")
      return Response.json({ code: 0, data: {} })
    },
    "GET /api/web/points/v2/bills": () => {
      calls.push("bills")
      return Response.json({ code: 0, data: { items: [] } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 }),
    accountId: account,
    expires: Date.now() + 3_600_000,
  }))
  expect(u.dailyClaim).toMatchObject({
    status: "claimable",
    date: today,
    deadline: `${today}T15:59:59.999Z`,
    url: "https://www.xiaohuanxiong.com/work",
    source: "claimWaiting",
  })
  expect(Number.isFinite(Date.parse(u.dailyClaim.checkedAt))).toBe(true)
  expect(calls.sort()).toEqual(["balance", "bills", "entitlement"])
})

test("usage dailyClaim reads today's grant from bills and keeps accounts isolated", async () => {
  const today = _internal.beijingTodayKey()
  const accountA = "Raccoon-claim-a"
  const accountB = "Raccoon-claim-b"
  _internal.claimWaiting.set(accountA, today)
  _internal.claimWaiting.set(accountB, today)
  const tokenA = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const tokenB = fakeJwt({ iss: "74350c", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 500, daily_points: 0 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v2/bills": (req) => Response.json({
      code: 0,
      data: {
        items: req.headers.get("authorization") === `Bearer ${tokenA}`
          ? [{ bill_id: "today", biz_type: "daily_grant", points: 300, created_at: `${today}T08:00:00+08:00` }]
          : [],
      },
    }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const authFor = (access, accountId) => async () => ({ type: "oauth", access, accountId, expires: Date.now() + 3_600_000 })
  const a = await hooks.auth.usage(authFor(tokenA, accountA))
  const b = await hooks.auth.usage(authFor(tokenB, accountB))
  expect(a.dailyClaim).toMatchObject({ status: "claimed", date: today, source: "bills" })
  expect(b.dailyClaim).toMatchObject({ status: "claimable", date: today, source: "claimWaiting" })
  expect(_internal.claimWaiting.get(accountA)).toBe("")
  expect(_internal.claimWaiting.get(accountB)).toBe(today)
})

test("usage dailyClaim is unknown when neither bills nor a prior check-in knows", async () => {
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 500, daily_points: 0 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v2/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 }),
    accountId: "Raccoon-unknown-claim",
    expires: Date.now() + 3_600_000,
  }))
  expect(u.dailyClaim).toMatchObject({ status: "unknown", source: "unknown" })
})

test("the name usage puts on the card is the phone, not the JWT's name (review #486)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "RaccoonBenjamin", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 500, daily_points: 0, reward_points: 500, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  // magpie shows usage's user as the card's name; the JWT's name is on the
  // record too, and the phone must win
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
    accountId: "Raccoon-7615755",
    phone: "138****8000",
    cardName: "138****8000",
    name: "RaccoonBenjamin",
  }))
  expect(u.user).toBe("138****8000")
})

test("usage reports Credits window when unexpired bills account for total granted", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9519, daily_points: 519, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "b1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-18T23:59:59+08:00" },
            { bill_id: "b2", biz_type: "daily_grant", points: 300, expire_at: "2029-10-17T23:59:59+08:00" },
            { bill_id: "b3", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "rt1",
    expires: Date.now() + 3600_000,
  }))
  expect(u.balance).toBeUndefined()
  // the daily pool (daily_points: 519) is reported on its own line first,
  // a detail (aside); the aggregate beside it is what routing judges
  // (plugins #2152). Of 519, b1 (expiring last) holds
  // its 300 and b2 the 219 left, so 219 runs out on 10-17, not b2's face
  // value of 300 (plugins #1776). Its limit is the two live daily grants
  // (600), not 2,100: 81 of them is spent, not 1,581 (plugins #1807)
  expect(u.windows.length).toBe(2)
  expect(u.windows[0]).toMatchObject({
    name: "Daily pool",
    amount: 81,
    limit: 600,
    display: "81 / 600",
    unit: "credits",
    aside: true,
    runsOutAt: "2029-10-17T15:59:59.000Z",
    runsOut: 219,
  })
  expect(u.windows[1]).toMatchObject({
    name: "Credits",
    amount: 81,
    limit: 9600,
    display: "81 / 9600",
    unit: "credits",
    runsOutAt: "2029-10-17T15:59:59.000Z",
    runsOut: 219,
  })
  expect(u.windows[1].aside).toBeUndefined()
})

test("usage asks for income bills so a busy account keeps its Credits window", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  // A page holds the newest 100 rows: 1200 spends push every grant out of it
  const spends = []
  for (let i = 0; i < 1200; i++) spends.push({ bill_id: `s${i}`, biz_type: "consume", points: -1 })
  const grants = [
    { bill_id: "g1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-24T23:59:59+08:00" },
    { bill_id: "g2", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g3", biz_type: "reward_grant", points: 3000 },
  ]
  const asked = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": (req, u) => {
      const type = u.searchParams.get("type")
      const limit = Number(u.searchParams.get("paging.limit"))
      asked.push({ type, limit })
      return Response.json({ code: 0, data: { items: type === "income" ? grants : spends.slice(0, limit) } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 1200, limit: 6300, display: "1200 / 6300" })
  expect(asked).toEqual([{ type: "income", limit: 200 }])
})

test("the daily pool reads used / limit like the aggregate, and a swept-late grant shows in it", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    // daily_points (1,956) also holds remainders of grants past expire_at
    // that the vendor has not swept yet; the bills only know about the live ones
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9500, daily_points: 1956, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now + day) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  // remaining 1,956 of 2,100: 144 used, same direction as the Credits line
  expect(u.windows[0]).toMatchObject({
    name: "Daily pool",
    amount: 144,
    limit: 2100,
    display: "144 / 2100",
    unit: "credits",
    runsOutAt: new Date(Date.parse(iso(now + day))).toISOString(),
    runsOut: 300,
  })
})

test("a daily_points over 2,100 raises the pool's limit instead of reading negative", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    // a vendor granting 500/day (2,500 after 5 days) would break a hard 2,100
    "GET /api/web/points/v1/balance": () =>
      Response.json({
        code: 0,
        data: { available_points: 9500, daily_points: 2500, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d1", biz_type: "daily_grant", points: 500, expire_at: iso(Date.now() + day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.windows[0]).toMatchObject({
    name: "Daily pool",
    amount: 0,
    limit: 2500,
    display: "0 / 2500",
  })
})

test("no daily_points in the balance keeps the card as it was (Credits only, no aside)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 9519 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: { items: [{ bill_id: "r1", biz_type: "reward_grant", points: 9600 }] },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 81, limit: 9600 })
  expect(u.windows[0].aside).toBeUndefined()
})

test("usage falls back to paged bills when the vendor refuses type=income (plugins #223)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  // newest first, as the endpoint answers: 1200 spends, then the grants
  const items = []
  for (let i = 0; i < 1200; i++) items.push({ bill_id: `s${i}`, biz_type: "consume", points: -1 })
  items.push({ bill_id: "g1", biz_type: "daily_grant", points: 300, expire_at: "2029-10-24T23:59:59+08:00" })
  items.push({ bill_id: "g2", biz_type: "reward_grant", points: 3000 })
  items.push({ bill_id: "g3", biz_type: "reward_grant", points: 3000 })
  const asked = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": (req, u) => {
      if (u.searchParams.get("type")) {
        return new Response(JSON.stringify({ code: 100002, message: "params_invalid_error" }), { status: 400 })
      }
      // offset is ignored and total is always 0, as plugins #223 found
      const limit = Number(u.searchParams.get("paging.limit"))
      asked.push(limit)
      return Response.json({ code: 0, data: { items: items.slice(0, limit), paging: { offset: 0, limit, total: 0 } } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 1200, limit: 6300, display: "1200 / 6300" })
  expect(asked).toEqual([1000, 5000])
})

// plugins #520: balance and entitlement_info answer 403 to every account,
// the vendor's own web page too; setting_info still carries the balance.
function forbidden() {
  return new Response(JSON.stringify({ code: 403, message: "Forbidden" }), { status: 403 })
}

test("usage reads the balance from setting_info when balance answers 403 (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, message: "success", data: { available_points: 9599 } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.error).toBeUndefined()
  expect(u.balance).toBe("9599 credits")
  // entitlement_info was not read, so the plan is not known to be Free
  expect(u.plan).toBeUndefined()
})

test("usage reuses a setting_info fallback for dailyClaim without another request", async () => {
  const today = _internal.beijingTodayKey()
  let settingCalls = 0
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => {
      settingCalls += 1
      return Response.json({
        code: 0,
        data: { available_points: 500, daily_point_claim: { enabled: true, status: "claimable" } },
      })
    },
    "GET /api/web/points/v2/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 }),
    accountId: "Raccoon-setting-claim",
    expires: Date.now() + 3_600_000,
  }))
  expect(u.dailyClaim).toMatchObject({ status: "claimable", date: today, source: "setting_info" })
  expect(settingCalls).toBe(1)
})

test("setting_info's balance fills the Credits window the bills account for (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9519 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: [{ bill_id: "b1", biz_type: "reward_grant", points: 9600 }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.plan).toBe("Free")
  // the fallback path has no daily_points: Credits stays the only window and
  // keeps its routing weight (no aside)
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 81, limit: 9600 })
  expect(u.windows[0].aside).toBeUndefined()
})

// The balance in plugins #936's screenshot (9,623 credits) is more than the
// grants not yet past their expire_at: the vendor takes an expired grant's
// remainder some time after expire_at, so the newest expired grant is still in it.
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00")
const day = 86_400_000

test("a grant past expire_at the balance still holds keeps the Credits window (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9623 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d4", biz_type: "daily_grant", points: 300, expire_at: iso(now + 5 * day) },
            { bill_id: "d3", biz_type: "daily_grant", points: 300, expire_at: iso(now + 4 * day) },
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now - 3_600_000) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - 2 * day) },
            { bill_id: "r1", biz_type: "reward_grant", points: 9000 },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  // d2 (expired an hour ago) is counted back; d1 is not needed and stays out
  expect(u.windows[0]).toMatchObject({
    name: "Credits",
    amount: 277,
    limit: 9900,
    display: "277 / 9900",
    runsOutAt: new Date(Date.parse(iso(now + 4 * day))).toISOString(),
    runsOut: 300,
  })
})

test("expired grants that cannot make up the balance leave it balance-only (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const now = Date.now()
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 5270 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d2", biz_type: "daily_grant", points: 300, expire_at: iso(now + day) },
            { bill_id: "d1", biz_type: "daily_grant", points: 300, expire_at: iso(now - day) },
          ],
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBe("5270 credits")
  expect(u.windows).toEqual([])
})

// plugins #936's second reply: the reporter's income bills, as pasted
// (three grants with no expire_at, none expired), sum to 9,600 while the
// balance is 9,623.
test("a balance a little over every listed grant keeps the Credits window (plugins #936)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: { office: { pro_enable: false } } }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { available_points: 9623 } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({
        code: 0,
        message: "success",
        data: {
          items: [
            { biz_id: "19966029", points: 3000 },
            { biz_id: "19692994", points: 300, expire_at: "2099-11-15T23:59:59+08:00" },
            { biz_id: "19659600", points: 3000 },
            { biz_id: "19659491", points: 300, expire_at: "2099-11-14T23:59:59+08:00" },
            { biz_id: "activity:1", points: 3000 },
          ],
          has_more: false,
          next_cursor: "",
        },
      }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 0, limit: 9623, display: "0 / 9623", runsOut: 300 })
})

// plugins #1030: the same reporter's income bills, as pasted (six grants,
// 9,900), under a balance of 9,965 and then 9,964 after one call. What was
// spent is counted from the highest balance seen; a new grant starts over.
test("spending under a balance over every grant counts as used (plugins #1030)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let avail = 9965
  const grants = [
    { bill_id: "g6", biz_type: "daily_grant", points: 300, expire_at: "2099-11-17T23:59:59+08:00" },
    { bill_id: "g5", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g4", biz_type: "daily_grant", points: 300, expire_at: "2099-11-15T23:59:59+08:00" },
    { bill_id: "g3", biz_type: "reward_grant", points: 3000 },
    { bill_id: "g2", biz_type: "daily_grant", points: 300, expire_at: "2099-11-14T23:59:59+08:00" },
    { bill_id: "g1", biz_type: "reward_grant", points: 3000 },
  ]
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: avail } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: grants } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const read = () =>
    hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "Raccoon-1030" }))
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 9965, display: "0 / 9965" })
  avail = 9964
  expect((await read()).windows[0]).toMatchObject({ amount: 1, limit: 9965, display: "1 / 9965" })
  avail = 9940
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965, display: "25 / 9965" })
  // another account with the same grants is counted on its own
  const other = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "Raccoon-other" }))
  expect(other.windows[0]).toMatchObject({ amount: 0, limit: 9940 })
  // the next day's grant starts the count again
  grants.unshift({ bill_id: "g7", biz_type: "daily_grant", points: 300, expire_at: "2099-11-18T23:59:59+08:00" })
  avail = 10240
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 10240 })
})

// plugins #1182: what was spent read 0 again after every restart, since the
// highest balance seen was kept in memory only.
test("what was spent survives a restart (plugins #1182)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let avail = 9965
  const grants = [
    { bill_id: "g2", biz_type: "daily_grant", points: 300, expire_at: "2099-11-17T23:59:59+08:00" },
    { bill_id: "g1", biz_type: "reward_grant", points: 9600 },
  ]
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: avail } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: grants } }),
  })
  const read = async (accountId = "Raccoon-1182") => {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    return hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId }))
  }
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 9965 })
  avail = 9940
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965 })
  _internal.topBalance.clear() // the host restarts
  expect((await read()).windows[0]).toMatchObject({ amount: 25, limit: 9965, display: "25 / 9965" })
  // another account is still counted on its own
  expect((await read("Raccoon-other")).windows[0]).toMatchObject({ amount: 0, limit: 9940 })
  // a new grant starts the count again, on disk too
  grants.unshift({ bill_id: "g3", biz_type: "daily_grant", points: 300, expire_at: "2099-11-18T23:59:59+08:00" })
  avail = 10240
  expect((await read()).windows[0]).toMatchObject({ amount: 0, limit: 10240 })
  avail = 10230
  _internal.topBalance.clear()
  expect((await read()).windows[0]).toMatchObject({ amount: 10, limit: 10240 })
})

test("an unreadable top-balance file starts from the balance read (plugins #1182)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(process.env.RACCOON_TOP_BALANCE_FILE, "{not json")
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 9965 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: [{ bill_id: "g1", biz_type: "reward_grant", points: 9900 }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000, accountId: "A" }))
  expect(u.windows[0]).toMatchObject({ amount: 0, limit: 9965 })
})

test("a readable balance asks setting_info nothing (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let asked = 0
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 500 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/office/v3/setting_info": () => {
      asked++
      return Response.json({ code: 0, data: { available_points: 1 } })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBe("500 credits")
  expect(asked).toBe(0)
})

// A clean read is the token requests use working now, so it says "renewed"
// and takes off a lapse magpie marked before (a request's 401, a refresh
// that failed), as agy-cli (plugins#2309) and agy-tui (0.1.96) do. It said
// "kept" unless it had just refreshed, which leaves magpie's mark as it is:
// the account stayed signed out while its credits read fine.
test("a clean read with an unexpired token says renewed, so magpie's signed-out mark goes; a failed one keeps it", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let balance = () => Response.json({ code: 0, data: { available_points: 500 } })
  let refreshed = 0
  startServer({
    "GET /api/web/points/v1/balance": () => balance(),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { theme: "light" } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/auth/v1/refresh": () => {
      refreshed++
      return new Response("no", { status: 500 })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const auth = async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 })
  const u = await hooks.auth.usage(auth)
  expect(u.error).toBeUndefined()
  expect(u.balance).toBe("500 credits")
  expect(refreshed).toBe(0)
  expect(u.signIn).toBe("renewed")
  // the balance unreadable: kept, as before
  balance = () => new Response("busy", { status: 503 })
  const failed = await hooks.auth.usage(auth)
  expect(failed.error).toBeDefined()
  expect(failed.signIn).toBe("kept")
})

test("with neither balance read, usage says the error, not 0 credits (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: { theme: "light" } }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(u.balance).toBeUndefined()
  expect(u.error).toBe("Forbidden")
  expect(u.signIn).toBe("kept")
})

test("an expired balance read is a sign-in to renew, not a setting_info read (plugins #520)", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let asked = 0
  startServer({
    "GET /api/web/points/v1/balance": () => new Response("unauthorized", { status: 401 }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/office/v3/setting_info": () => {
      asked++
      return Response.json({ code: 0, data: { available_points: 1 } })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  // a record with no refresh token is not renewed, so the expiry comes back as said
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: validTok, expires: Date.now() + 3600_000 }))
  expect(u.signIn).toBe("expired")
  expect(asked).toBe(0)
})

test("checkin preserves renewed tokens, claims once, and returns done on second call", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  const billItems = []

  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "C2" } }),
    "GET /api/web/office/v3/setting_info": () => {
      if (!billItems.some((b) => b.bill_id === "daily-1")) {
        billItems.push({
          bill_id: "daily-1",
          biz_type: "daily_grant",
          event_name: "每日积分发放",
          points: 300,
          created_at: `${today}T08:00:00+08:00`,
        })
      }
      return Response.json({ code: 0, data: {} })
    },
    "POST /api/web/desktop/v1/login/points/grant": () =>
      Response.json({ code: 0, data: { granted: false } }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 0, data: { items: billItems } }),
  })

  const saves = []
  let stored = {
    type: "oauth",
    access: staleTok,
    refresh: "C1",
    expires: Date.now() - 5000,
  }
  const client = {
    auth: {
      set: async ({ body }) => {
        saves.push(body)
        stored = body
      },
    },
  }
  const hooks = await RaccoonAuthPlugin({ client })

  const r1 = await hooks.auth.checkin(async () => stored)
  expect(r1).toMatchObject({ outcome: "claimed", credit: 300 })
  expect(saves.at(-1).access).toBe(freshTok)
  expect(saves.at(-1).refresh).toBe("C2")
  expect(saves.at(-1).onboardingSettled).toBe(true)

  const r2 = await hooks.auth.checkin(async () => stored)
  expect(r2).toMatchObject({ outcome: "done" })
})

test("checkin returns failed instead of throwing when upstream errors", async () => {
  const validTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/office/v3/setting_info": () => new Response("unauthorized", { status: 401 }),
    "GET /api/web/points/v1/bills": () => new Response("unauthorized", { status: 401 }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "",
    expires: Date.now() + 3600_000,
    onboardingSettled: true,
  }))
  expect(r.outcome).toBe("failed")
  expect(r.reason).toBe("auth_expired")
})

test("check-in classifies empty 403 and 200114 without claiming or retrying", async () => {
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const auth = {
    type: "oauth",
    access: fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 }),
    expires: Date.now() + 3_600_000,
    onboardingSettled: true,
  }
  for (const [body, reason] of [
    ["", "upstream_edge_403"],
    [JSON.stringify({ error: { code: 200114, message: "当前请求无权访问模型服务" } }), "upstream_model_service_denied"],
  ]) {
    let claimCalls = 0
    startServer({
      "GET /api/web/points/v2/bills": () => Response.json({ code: 0, data: { items: [] } }),
      "GET /api/web/office/v3/setting_info": () => new Response(body, { status: 403 }),
      "POST /api/web/points/v2/daily-claim/prepare": () => {
        claimCalls += 1
        return Response.json({ code: 0, data: {} })
      },
      "POST /api/web/points/v2/daily-claim": () => {
        claimCalls += 1
        return Response.json({ code: 0, data: {} })
      },
    })
    const r = await hooks.auth.checkin(async () => auth)
    expect(r.outcome).toBe("failed")
    expect(r.reason).toBe(reason)
    expect(claimCalls).toBe(0)
    server.stop(true)
    server = null
  }
})

// a failed check-in says the status and what the reply's body said
// (plugins#2342): the words of a body that isn't JSON, an HTML page's tags
// dropped, a token-like run masked. A JSON body's message, and an empty
// body, read as before.
test("a failed check-in says what the reply's body said, not only the status", async () => {
  const validTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const auth = { type: "oauth", access: validTok, refresh: "", expires: Date.now() + 3600_000, onboardingSettled: true }
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const failed = async (body, a = auth) => {
    startServer({
      "GET /api/web/office/v3/setting_info": () => new Response(body, { status: 502 }),
      "GET /api/web/points/v2/bills": () => new Response(body, { status: 502 }),
      "GET /api/web/points/v1/bills": () => new Response(body, { status: 502 }),
    })
    return await hooks.auth.checkin(async () => a)
  }
  // a JWT that isn't the account's access token
  const otherJwt = fakeJwt({ iss: "other", exp: Math.floor(Date.now() / 1000) + 3600 })

  const plain = await failed("upstream connect error or disconnect/reset before headers")
  expect(plain.outcome).toBe("failed")
  expect(plain.message).toBe("HTTP 502：upstream connect error or disconnect/reset before headers")

  const page = await failed("<html><body><h1>502 Bad Gateway</h1>\n<p>积分网关超时</p></body></html>")
  expect(page.message).toBe("HTTP 502：502 Bad Gateway 积分网关超时")

  const said = await failed('{"code":500,"message":"积分服务繁忙"}')
  expect(said.message).toBe("积分服务繁忙")

  const empty = await failed("")
  expect(empty.message).toBe("HTTP 502")

  // a token-like run in the reply never goes into the message
  const leaked = await failed(`refused Bearer s3cr3t-value and ${validTok}`)
  expect(leaked.message).toBe("HTTP 502：refused Bearer … and …")
  expect(leaked.message).not.toContain(validTok)
  expect(leaked.message).not.toContain("s3cr3t-value")

  // each mask on its own: the account's access token when it isn't a JWT, and
  // a JWT that isn't the account's
  const mine = await failed("token at-1234567890 refused", { ...auth, access: "at-1234567890" })
  expect(mine.message).toBe("HTTP 502：token … refused")
  const other = await failed(`refused ${otherJwt}`)
  expect(other.message).toBe("HTTP 502：refused …")
  expect(other.message).not.toContain(otherJwt)

  const long = await failed("x".repeat(400))
  expect(long.message).toBe("HTTP 502：" + "x".repeat(200) + "…")
})

test("60s renewed cache persists tokens via save without calling /refresh twice", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCount = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCount += 1
      return Response.json({ code: 0, data: { access_token: freshTok, refresh_token: `RT-${refreshCount}` } })
    },
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 300 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const savesA = []
  const hooksA = await RaccoonAuthPlugin({
    client: { auth: { set: async ({ body }) => savesA.push(body) } },
  })
  const initialAuth = { type: "oauth", access: staleTok, refresh: "RT-0", expires: Date.now() - 5000 }

  // First path renews RT-0 -> RT-1
  const u1 = await hooksA.auth.usage(async () => initialAuth)
  expect(u1.signIn).toBe("renewed")
  expect(refreshCount).toBe(1)
  expect(savesA.at(-1)?.refresh).toBe("RT-1")

  // Second path (e.g. auth.refresh or another caller still holding RT-0 within 60s)
  // must reuse the cached renewal, persist it, and NOT call /refresh a second time.
  const savesB = []
  const hooksB = await RaccoonAuthPlugin({
    client: { auth: { set: async ({ body }) => savesB.push(body) } },
  })
  const refreshed = await hooksB.auth.refresh(initialAuth)
  expect(refreshCount).toBe(1)
  expect(refreshed?.access).toBe(freshTok)
  expect(refreshed?.refresh).toBe("RT-1")
  expect(savesB.at(-1)?.refresh).toBe("RT-1")
})

// A browser sign-in's refresh token is its access token, and /refresh answers
// 200 with that same token, its end unmoved (chenjianli1994, plugins#2827).
test("a refresh that hands the same token back is no renewal: used to its end, then sign in again", async () => {
  const token = (left) => fakeJwt({ iss: "xiaohuanxiong.com/iam", name: "Mason", exp: Math.floor(Date.now() / 1000) + left })
  let asked = 0
  startServer({
    "POST /api/web/auth/v1/refresh": async (req) => {
      asked++
      const { refresh_token } = await req.json()
      return Response.json({ code: 0, data: { access_token: refresh_token, refresh_token } })
    },
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 300 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const saved = []
  const hooks = await RaccoonAuthPlugin({ client: { auth: { set: async ({ body }) => saved.push(body) } } })
  const signIn = (left) => {
    const t = token(left)
    return { type: "oauth", access: t, refresh: t, expires: jwtEnd(t) }
  }
  const jwtEnd = (t) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).exp * 1000

  // four minutes left, when magpie asks for a renewal: none to report
  expect(await hooks.auth.refresh(signIn(240))).toBeUndefined()
  expect(asked).toBe(1)

  // half a minute left: still used, asked for once and not at each read
  const late = signIn(30)
  for (let i = 0; i < 3; i++) {
    const u = await hooks.auth.usage(async () => late)
    expect(u.error).toBeUndefined()
    expect(u.balance).toBe("300 credits")
  }
  expect(asked).toBe(2)
  expect(saved).toEqual([])

  // over: said as a sign-in that ended, not renewed, by the renewal, the card
  // and a request alike
  const over = signIn(-5)
  const why = await hooks.auth.refresh(over).then(() => null, (e) => e)
  expect(why?.signIn).toBe("expired")
  expect(why.message).toContain("请重新登录")
  const u = await hooks.auth.usage(async () => over)
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("无法自动续期")
  expect(saved).toEqual([])
})

test("SenseNova 6.8 Flash chat drops only reasoning, keeps reasoning_content (magpie#7668)", async () => {
  const token = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const model = "sn-sensenova-6-8-flash-p"
  const sse = "data: " + JSON.stringify({ model: "upstream", choices: [{ delta: { content: "2" } }] }) + String.fromCharCode(10,10) + "data: [DONE]" + String.fromCharCode(10,10)
  let seen
  let seenHeaders
  let rawBody
  startServer({
    "POST /api/web/llm/v2/chat/completions": async (req) => {
      rawBody = await req.text()
      seen = JSON.parse(rawBody)
      seenHeaders = req.headers
      return seen.stream
        ? new Response(sse, { headers: { "content-type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "2" } }] })
    },
    "POST /api/web/llm/v2/models": async (req) => {
      rawBody = await req.text()
      seen = JSON.parse(rawBody)
      return Response.json({ data: [] })
    },
  })
  const loader = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => ({ type: "oauth", access: token, expires: Date.now() + 3600_000 }))
  const cases = [
    [{ reasoning: "x", reasoning_content: "x" }, "assistant", true],
    [{ reasoning: "x", reasoning_content: "different" }, "assistant", false],
    [{ reasoning: { text: "x" }, reasoning_content: { text: "x" } }, "assistant", true],
    [{ reasoning: 1, reasoning_content: 1 }, "assistant", false],
  ]
  for (const [extra, role, stream] of cases) {
    const message = { role, content: "c", ...extra }
    const result = await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model, stream, messages: [message] }),
    })
    expect(result.status).toBe(200)
    expect(Object.hasOwn(seen.messages[0], "reasoning")).toBe(false)
    expect(seen.messages[0].reasoning_content).toEqual(extra.reasoning_content)
    expect(seenHeaders.get("authorization")).toBe(`Bearer ${token}`)
    expect(seenHeaders.get("content-type")).toContain("application/json")
    const cl = seenHeaders.get("content-length")
    if (cl !== null) expect(Number(cl)).toBe(Buffer.byteLength(rawBody, "utf8"))
  }
  // standalone reasoning is real thinking text: keep it, including on an
  // assistant tool-call turn, and keep reasoning_details untouched.
  const toolTurn = { role: "assistant", content: "", reasoning: "plan A: call get_number",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "get_number", arguments: "{}" } }] }
  for (const [msg, label] of [
    [{ role: "assistant", content: "c", reasoning: "x" }, "lone reasoning"],
    [{ role: "assistant", content: "c", reasoning_content: "x" }, "lone reasoning_content"],
    [{ role: "assistant", content: "c", reasoning_details: [{ text: "x" }] }, "reasoning_details"],
    [{ role: "tool", tool_call_id: "c1", content: "result", reasoning: "x", reasoning_content: "x" }, "tool message"],
    [toolTurn, "assistant tool-call turn"],
  ]) {
    await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model, stream: false, messages: [msg] }),
    })
    expect(seen.messages[0]).toEqual(msg)
  }

  // negative: ids that merely contain the parts, and a non-flash id, are
  // untouched - the match is exact (yetone's review).
  const untouched = { role: "assistant", content: "c", reasoning: "x", reasoning_content: "x" }
  for (const other of ["sn-sensenova-6-8-flash-lite-p", "sn-sensenova-6-5-flash", "sn-glm-5-3-flash", "sn-kimi-k3"]) {
    await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: other, stream: true, messages: [untouched] }),
    })
    expect(seen.messages[0]).toEqual(untouched)
  }
  // positive: both measured ids get the rewrite
  for (const exact of ["sn-sensenova-6-8-flash", "sn-sensenova-6-8-flash-lite"]) {
    const msg = { role: "assistant", content: "c", reasoning: "x", reasoning_content: "x" }
    await loader.fetch(`${loader.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: exact, stream: true, messages: [msg] }),
    })
    expect(seen.messages[0].reasoning).toBeUndefined()
    expect(seen.messages[0].reasoning_content).toEqual("x")
  }
  // the rewrite is scoped to chat-completions: the same model on another
  // path reaches fetch with its body untouched.
  const otherPath = { role: "assistant", content: "c", reasoning: "x", reasoning_content: "x" }
  const otherBody = JSON.stringify({ model: "sn-sensenova-6-8-flash", messages: [otherPath] })
  await loader.fetch(`${loader.baseURL}/models`, { method: "POST", body: otherBody })
  expect(seen).toEqual(JSON.parse(otherBody))
})

test("a relative URL input bypasses the optional rewrite safely and reaches fetch unchanged", async () => {
  // The reasoning hook calls new URL() on the request path. A relative/odd
  // input must not throw there: the request continues on the normal path
  // with its original input and init untouched.
  const token = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const loader = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => ({ type: "oauth", access: token, expires: Date.now() + 3600_000 }))
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ input, init })
    return Response.json({ choices: [] })
  }
  try {
    const input = "http://[not-a-valid-url"
    const body = JSON.stringify({ model: "sn-sensenova-6-8-flash-lite", messages: [
      { role: "assistant", content: "x", reasoning: "a", reasoning_content: "b" },
    ] })
    const init = { method: "POST", body, headers: { "content-type": "application/json" } }
    const res = await loader.fetch(input, init)
    expect(res.status).toBe(200)
    const chat = calls.find((c) => c.input === input)
    expect(chat).toBeDefined()
    // The malformed URL cannot be parsed, so the hook leaves the body alone
    // rather than throwing or rewriting it.
    expect(chat.init.body).toBe(body)
    // The normal fetch path builds the desktop headers; only require that
    // the caller's Content-Type survived and the request was not corrupted.
    expect(new Headers(chat.init.headers).get("content-type")).toBe("application/json")
    expect(chat.init.method).toBe("POST")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("loader refreshes on 401, strips x-api-key, rewrites split SSE stream, and passes 402 through", async () => {
  const tok1 = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const tok2 = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 7200 })
  const seenHeaders = []
  let chatCalls = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: tok2, refresh_token: "R2" } }),
    "POST /api/web/llm/v2/chat/completions": async (req) => {
      chatCalls += 1
      seenHeaders.push({
        auth: req.headers.get("authorization"),
        apiKey: req.headers.get("x-api-key"),
      })
      if (chatCalls === 1) {
        return Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 })
      }
      if (chatCalls === 2) {
        const enc = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"id":"1","model":"internal-m"'))
            controller.enqueue(enc.encode(',"choices":[{"delta":{"content":"ok"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        })
      }
      return Response.json({ error: { message: "insufficient quota" } }, { status: 402 })
    },
  })

  let stored = { type: "oauth", access: tok1, refresh: "R1", expires: Date.now() + 3600_000 }
  const hooks = await RaccoonAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          stored = body
        },
      },
    },
  })
  const loaded = await hooks.auth.loader(async () => stored)

  const res = await loaded.fetch(`${ loaded.baseURL }/chat/completions`, {
    method: "POST",
    headers: { "x-api-key": "should-be-dropped", "content-type": "application/json" },
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("x-magpie-sign-in")).toBe("renewed")
  expect(seenHeaders[0]).toEqual({ auth: `Bearer ${tok1}`, apiKey: null })
  expect(seenHeaders[1]).toEqual({ auth: `Bearer ${tok2}`, apiKey: null })
  const text = await res.text()
  expect(text).toContain('"model":"sn-kimi-k3"')
  expect(text).toContain("data: [DONE]")

  const res402 = await loaded.fetch(`${ loaded.baseURL }/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [] }),
  })
  expect(res402.status).toBe(402)
  expect(res402.headers.get("x-magpie-sign-in")).toBe("kept")
})

// plugins#1839: the reporter's words, as Raccoon answers a chat on an
// account its risk control restricted.
const RESTRICTED_SAID = "检测到异常调用或非官方客户端访问，账号已临时限制使用，限制将在几小时后自动解除，期间不支持提前恢复"

async function chatAnswered(answer) {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({ "POST /api/web/llm/v2/chat/completions": answer })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: tok, expires: Date.now() + 3600_000 }))
  return loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
}

function startChatVendor(answer) {
  const calls = { chat: 0, catalog: 0, refresh: 0 }
  startServer({
    "GET /api/web/llm/v2/model_catalog": () => {
      calls.catalog += 1
      return Response.json({ code: 0, data: { categories: [{ type: "chat", models: [{ name: "sn-kimi-k3" }] }] } })
    },
    "POST /api/web/llm/v2/chat/completions": (req) => {
      calls.chat += 1
      return answer(req, calls)
    },
    "POST /api/web/auth/v1/refresh": () => {
      calls.refresh += 1
      return Response.json({ code: 0, data: { access_token: "synthetic-renewed", refresh_token: "synthetic-refresh" } })
    },
  })
  return calls
}

const deniedAuth = (accountId = "Raccoon-denied") => ({
  type: "oauth",
  access: fakeJwt({ iss: "74350b", name: accountId, exp: Math.floor(Date.now() / 1000) + 3600 }),
  accountId,
  expires: Date.now() + 3_600_000,
})

const askChat = (loaded, model = "sn-kimi-k3") => loaded.fetch(`${loaded.baseURL}/chat/completions`, {
  method: "POST",
  body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], stream: true }),
})

test("an empty 403 is upstream_edge_denied, stays 403, and never refreshes or retries", async () => {
  const calls = startChatVendor(() => new Response("", {
    status: 403,
    headers: { "x-request-id": "req-12345678" },
  }))
  const auth = deniedAuth()
  const loaded = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const res = await askChat(loaded)
  expect(res.status).toBe(403)
  expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  expect(res.headers.get("retry-after")).toBeNull()
  const body = await res.json()
  expect(body.error).toMatchObject({
    category: "upstream_edge_denied",
    type: "upstream_edge_denied",
    code: "upstream_edge_denied",
    request_id: "req-12345678",
  })
  expect(body.error.message).toContain("空响应")
  expect(body.error.message.length).toBeLessThan(300)
  expect(body.error.message).not.toContain(auth.access)
  expect(calls).toMatchObject({ chat: 1, catalog: 1, refresh: 0 })

  const cooled = await askChat(loaded)
  expect(cooled.status).toBe(403)
  expect(cooled.headers.get("retry-after")).toBeNull()
  const cooledBody = await cooled.json()
  expect(cooledBody.error.category).toBe("upstream_edge_denied")
  expect(cooledBody.error.cooldown_remaining_ms).toBeGreaterThan(0)
  expect(calls).toMatchObject({ chat: 1, catalog: 1, refresh: 0 })
})

test("a 200114 keeps its wording and rests only that account for five minutes", async () => {
  const calls = startChatVendor(() => Response.json({
    error: { code: "200114", message: "当前请求无权访问模型服务", type: "invalid_request_error" },
  }, { status: 403 }))
  const auth = deniedAuth("Raccoon-model-denied")
  const loaded = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => auth)
  const res = await askChat(loaded)
  expect(res.status).toBe(403)
  expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  expect(res.headers.get("retry-after")).toBeNull()
  const body = await res.json()
  expect(body.error).toMatchObject({
    category: "upstream_model_service_denied",
    code: 200114,
    upstream_code: 200114,
  })
  expect(body.error.message).toBe("HTTP 403 [200114] 上游拒绝模型服务：当前请求无权访问模型服务（账号冷却中，约 300 秒后可探测）")
  const kept = _internal.deniedCooldowns.get(_internal.accountKeyOf(auth))
  expect(kept.cooldownMs).toBe(5 * 60_000)
  expect(calls).toMatchObject({ chat: 1, catalog: 1, refresh: 0 })
})

test("classified 403 messages strip HTML, mask credentials, stay bounded and reject unsafe request ids", async () => {
  const secret = "synthetic-access-token-123456"
  const otherJwt = fakeJwt({ iss: "other", exp: Math.floor(Date.now() / 1000) + 3600 })
  const inner = `${secret} ${otherJwt} ${"长".repeat(400)}`
  for (const said of [`<html><body>${inner}</body></html>`, `&lt;html&gt;&lt;body&gt;${inner}&lt;/body&gt;&lt;/html&gt;`]) {
    const denied = await _internal.classify403(Response.json({
      error: { code: 200114, message: said },
    }, { status: 403, headers: { "x-request-id": "req-abcdef12" } }), secret)
    expect(denied.category).toBe("upstream_model_service_denied")
    expect(denied.requestId).toBe("req-abcdef12")
    expect(denied.message).not.toContain(secret)
    expect(denied.message).not.toContain(otherJwt)
    expect(denied.message).not.toMatch(/<[a-z/]/i)
    expect(denied.message.length).toBeLessThanOrEqual(300)
  }

  const unsafe = await _internal.classify403(new Response("", {
    status: 403,
    headers: { "x-request-id": otherJwt },
  }), secret)
  expect(unsafe.requestId).toBeUndefined()
})

test("a 403 whose body cannot be read has its own classification", async () => {
  const broken = {
    status: 403,
    headers: new Headers(),
    clone() { throw new Error("synthetic read failure") },
  }
  const denied = await _internal.classify403(broken, "synthetic-secret")
  expect(denied.category).toBe("upstream_body_unreadable")
  expect(denied.message).toContain("无法读取上游响应正文")
  expect(denied.message).not.toContain("synthetic read failure")
})

test("the loader returns the unreadable-body 403 classification without retrying", async () => {
  const realFetch = globalThis.fetch
  let chatCalls = 0
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/model_catalog")) {
      return Response.json({ code: 0, data: { categories: [{ type: "chat", models: [{ name: "sn-kimi-k3" }] }] } })
    }
    chatCalls += 1
    return {
      status: 403,
      ok: false,
      headers: new Headers(),
      body: null,
      clone() { throw new Error("synthetic read failure") },
    }
  }
  try {
    const loaded = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => deniedAuth("Raccoon-unreadable"))
    const res = await askChat(loaded)
    expect(res.status).toBe(403)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
    expect(res.headers.get("retry-after")).toBeNull()
    expect((await res.json()).error.category).toBe("upstream_body_unreadable")
    expect(chatCalls).toBe(1)
    expect(_internal.deniedCooldowns.size).toBe(0)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("cooldown expires into one probe, success clears it, and SSE stays intact", async () => {
  const sse = 'data: {"id":"1","model":"internal-m","choices":[{"delta":{"content":"ok"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'
  const calls = startChatVendor((req, seen) => {
    if (seen.chat === 1) return new Response("", { status: 403 })
    if (seen.chat === 2) {
      const enc = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(sse.slice(0, 31)))
          controller.enqueue(enc.encode(sse.slice(31)))
          controller.close()
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    }
    return Response.json({ id: "3", choices: [] })
  })
  const auth = deniedAuth("Raccoon-probe")
  const loaded = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => auth)
  expect((await askChat(loaded)).status).toBe(403)
  const key = _internal.accountKeyOf(auth)
  _internal.deniedCooldowns.get(key).until = Date.now() - 1

  const streamed = await askChat(loaded)
  expect(streamed.status).toBe(200)
  expect(streamed.headers.get("x-magpie-sign-in")).toBe("kept")
  const text = await streamed.text()
  expect(text).toContain('"model":"sn-kimi-k3"')
  expect(text).toContain("data: [DONE]")
  expect(_internal.deniedCooldowns.has(key)).toBe(false)
  expect((await askChat(loaded)).status).toBe(200)
  expect(calls).toMatchObject({ chat: 3, catalog: 1, refresh: 0 })
})

test("a denial cooldown is isolated per account", async () => {
  const authA = deniedAuth("Raccoon-denied-a")
  const authB = deniedAuth("Raccoon-denied-b")
  const seen = []
  const calls = startChatVendor((req) => {
    const authorization = req.headers.get("authorization")
    seen.push(authorization)
    return authorization === `Bearer ${authA.access}`
      ? new Response("", { status: 403 })
      : Response.json({ id: "ok", choices: [] })
  })
  let current = authA
  const loaded = await (await RaccoonAuthPlugin({ client: {} })).auth.loader(async () => current)
  expect((await askChat(loaded)).status).toBe(403)
  current = authB
  expect((await askChat(loaded)).status).toBe(200)
  current = authA
  expect((await askChat(loaded)).status).toBe(403)
  expect(seen).toEqual([`Bearer ${authA.access}`, `Bearer ${authB.access}`])
  expect(calls.chat).toBe(2)
  expect(_internal.deniedCooldowns.has(_internal.accountKeyOf(authA))).toBe(true)
  expect(_internal.deniedCooldowns.has(_internal.accountKeyOf(authB))).toBe(false)
})

test("a 200109 restriction says it is back in three hours, in Raccoon's words (plugins#1839)", async () => {
  for (const [name, answer] of [
    ["its {code, message}", () => Response.json({ code: 200109, message: RESTRICTED_SAID }, { status: 429 })],
    ["under error, the code a string", () => Response.json({ error: { code: "200109", message: RESTRICTED_SAID } }, { status: 429 })],
    ["the code in its words", () => Response.json({ message: `${RESTRICTED_SAID} [200109]` }, { status: 429 })],
  ]) {
    const before = Math.floor(Date.now() / 1000)
    const res = await chatAnswered(answer)
    const after = Math.ceil(Date.now() / 1000)
    expect(res.status, name).toBe(429)
    expect(res.headers.get("retry-after"), name).toBe("10800")
    expect(res.headers.get("x-magpie-sign-in"), name).toBe("kept")
    const { error } = await res.json()
    // magpie rests the account until resets_at (a Retry-After alone is
    // held to an hour there)
    expect(error.resets_at, name).toBeGreaterThanOrEqual(before + 10800)
    expect(error.resets_at, name).toBeLessThanOrEqual(after + 10800)
    expect(error.code, name).toBe(200109)
    expect(error.message.startsWith(RESTRICTED_SAID), name).toBe(true)
    expect(error.message.split("200109").length - 1, name).toBe(1)
    server.stop(true)
    server = null
  }
})

test("any other 429 goes on as Raccoon said it, with no rest added (plugins#1839)", async () => {
  const body = JSON.stringify({ code: 200108, message: "请求过于频繁，请稍后再试" })
  const res = await chatAnswered(() => new Response(body, { status: 429, headers: { "content-type": "application/json" } }))
  expect(res.status).toBe(429)
  expect(res.headers.get("retry-after")).toBeNull()
  expect(await res.text()).toBe(body)
})

// plugins#2792: the reporter's words, as Raccoon answers a chat on an account
// whose credits do not cover the request. The catalog may mark the model free
// (billing_effective_multiplier 0) and the vendor still refuses it.
const CREDITS_SAID = "积分余额不足，请充值后重试"

test("a 1000007 refusal says the credits are short, on a free model too (#2792)", async () => {
  for (const [name, answer] of [
    ["its {code, message}", () => Response.json({ code: 1000007, message: CREDITS_SAID }, { status: 400 })],
    ["under error, the code a string", () => Response.json({ error: { code: "1000007", message: CREDITS_SAID } }, { status: 400 })],
    ["the code in its words", () => Response.json({ message: `${CREDITS_SAID} [1000007]` }, { status: 400 })],
  ]) {
    const res = await chatAnswered(answer)
    expect(res.status, name).toBe(400)
    // the sign-in is not what failed: this account is neither signed out nor
    // banned, so the sign-in is kept
    expect(res.headers.get("x-magpie-sign-in"), name).toBe("kept")
    const body = await res.json()
    expect(body.error?.code, name).toBe(1000007)
    const message = String(body.error?.message ?? "")
    // the vendor's own words are still there
    expect(message, name).toContain(CREDITS_SAID)
    // and the plugin's: what it means, for a free model as well
    expect(message, name).toMatch(/积分|credits/i)
    expect(message, name).toMatch(/免费|限免|free/i)
    expect(message.length, name).toBeGreaterThan(CREDITS_SAID.length)
    // never a bare vendor string, and never a lapsed or banned sign-in
    expect(message, name).not.toBe(CREDITS_SAID)
    expect(message, name).not.toMatch(/封禁|封号|已失效|已过期|退出登录|登录已过期|banned|lapsed|sign[- ]?in/i)
    server.stop(true)
    server = null
  }
})

test("another 400 goes on as Raccoon said it (#2792)", async () => {
  const body = JSON.stringify({ code: 200111, message: "参数不合法" })
  const res = await chatAnswered(() => new Response(body, { status: 400, headers: { "content-type": "application/json" } }))
  expect(res.status).toBe(400)
  expect(await res.text()).toBe(body)
})

test("a 200109 restriction with a non-JSON or credential-echoing body strips HTML tags, masks tokens and caps length (#2400)", async () => {
  const opaqueAccess = "rac_opaque_access_token_987654"
  const otherJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJyYWMifQ", "c2ln"].join(".")
  startServer({
    "POST /api/web/llm/v2/chat/completions": () =>
      new Response(
        `<html><body><h1>受限 [200109]</h1><p>token=${opaqueAccess} ${otherJwt} Bearer secretBearer888 ${"长".repeat(260)}</p></body></html>`,
        { status: 429, headers: { "content-type": "text/html" } },
      ),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: opaqueAccess, expires: Date.now() + 3600_000 }))
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  expect(res.status).toBe(429)
  const { error } = await res.json()
  expect(error.code).toBe(200109)
  expect(error.message).toContain("受限 [200109]")
  expect(error.message).toContain("Bearer …")
  expect(error.message).not.toContain(opaqueAccess)
  expect(error.message).not.toContain("eyJzdWIi")
  expect(error.message).not.toContain("secretBearer888")
  expect(error.message).not.toMatch(/<[a-z/]/i)
  expect(error.message.length).toBeLessThanOrEqual(240)
  server.stop(true)
  server = null
})

test("a 200109 restriction masks URL-encoded, HTML-entity and \\/-escaped tokens, including across the cut (#2400)", async () => {
  const b64Access = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const encoded = encodeURIComponent(b64Access)
  const cases = [
    `${"x".repeat(155)} [200109] cb?access_token=${encoded} tail`,
    `<html><body><h1>受限 [200109]</h1><p>Zq9&#43;fK3&#x2F;xYw7mN2pQ8rT5v&#61;&#61;</p></body></html>`,
    `受限 [200109] {"callback":"https:\\/\\/x\\/Zq9+fK3\\/xYw7mN2pQ8rT5v=="}`,
  ]
  for (const body of cases) {
    startServer({
      "POST /api/web/llm/v2/chat/completions": () =>
        new Response(body, { status: 429, headers: { "content-type": "text/html" } }),
    })
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: b64Access, expires: Date.now() + 3600_000 }))
    const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }], stream: true }),
    })
    const { error } = await res.json()
    expect(error.code).toBe(200109)
    expect(error.message).not.toContain("Zq9")
    expect(error.message).not.toContain("xYw7")
    server.stop(true)
    server = null
  }
})

test("vendorSaid masks echoed credentials in JSON failure messages on refresh and API reads (#2400)", async () => {
  const b64Refresh = "Zq9+fK3/xYw7mN2pQ8rT5v=="
  const b64Access = "Ac8+gL4/yZx8nO3qR9sU6w=="
  const otherJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJyYWMifQ", "c2ln"].join(".")
  const expiredTok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) - 60 })
  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json(
        { code: 100002, message: "params_invalid_error", details: `rejected ${b64Refresh} and ${otherJwt}` },
        { status: 400 },
      ),
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 500, message: `balance failed for ${b64Access}` }, { status: 500 }),
    "GET /api/web/office/v3/setting_info": () =>
      Response.json({ code: 500, message: `setting failed for ${b64Access}` }, { status: 500 }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u1 = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: expiredTok,
    refresh: b64Refresh,
    expires: Date.now() - 60_000,
  }))
  expect(u1.error).toContain("rejected")
  expect(u1.error).not.toContain("Zq9")
  expect(u1.error).not.toContain("eyJzdWIi")

  const u2 = await hooks.auth.usage(async () => ({
    type: "oauth",
    access: b64Access,
    refresh: "rt-unused",
    expires: Date.now() + 3600_000,
  }))
  expect(u2.error).toContain("balance failed for")
  expect(u2.error).not.toContain("Ac8")
  server.stop(true)
  server = null
})

test("a chat goes with the desktop client's headers, not the agent's (plugins#2290)", async () => {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let seen = null
  startServer({
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen = Object.fromEntries(req.headers.entries())
      return Response.json({ id: "1", choices: [{ message: { content: "ok" } }] })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: tok,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: "Mason",
  }))
  // what an agent's request reaches the plugin with: its own User-Agent and
  // SDK headers, and the AI SDK's placeholder key
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "user-agent": "claude-cli/2.1.0 (external, cli)",
      "x-stainless-lang": "js",
      "x-stainless-package-version": "0.60.0",
      "anthropic-beta": "fine-grained-tool-streaming-2025-05-14",
      authorization: "Bearer raccoon",
      "x-api-key": "raccoon",
      "content-type": "application/json",
      accept: "*/*",
    },
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "hi" }] }),
  })
  expect(seen).not.toBeNull()
  const want = _internal.clientChatHeaders()
  for (const [k, v] of Object.entries(want)) expect(seen[k.toLowerCase()], k).toBe(v)
  expect(seen["user-agent"]).toBe("AsyncOpenAI/Python 2.8.0")
  expect(seen["x-stainless-lang"]).toBe("python")
  expect(seen["x-client-name"]).toBe("@raccoon/office-desktop")
  expect(seen["x-client-version"]).toBe("v1.3.0")
  expect(seen["x-client-channel"]).toBe("official")
  expect(seen.accept).toBe("application/json")
  expect(seen.authorization).toBe(`Bearer ${tok}`)
  expect(seen["x-api-key"]).toBeUndefined()
  expect(seen["anthropic-beta"]).toBeUndefined()
  expect(seen["x-raccoon-call-kind"]).toBe("session_turn")
  expect(seen["x-raccoon-session-id"]).toMatch(/^[0-9a-f-]{36}$/)
})

test("the client's platform and system names are the desktop app's", () => {
  expect(_internal.clientPlatform("darwin", "arm64")).toBe("desktop-macos-arm64")
  expect(_internal.clientPlatform("win32", "x64")).toBe("desktop-windows-x64")
  expect(_internal.clientPlatform("linux", "ia32")).toBe("desktop-linux-x86")
  const win = _internal.clientChatHeaders("win32", "x64")
  expect(win["X-Stainless-OS"]).toBe("Windows")
  expect(win["X-Stainless-Arch"]).toBe("x64")
  expect(win["x-client-platform"]).toBe("desktop-windows-x64")
  if (process.platform === "darwin") {
    // macOS's own version (sw_vers'), as major.minor.patch, never the Darwin
    // kernel's (25.x on macOS 26)
    const plist = readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8")
    const product = /<key>ProductVersion<\/key>\s*<string>([0-9.]+)<\/string>/.exec(plist)[1]
    const v = _internal.clientChatHeaders()["x-client-os-version"]
    expect(v).toMatch(/^\d+\.\d+\.\d+$/)
    expect(`${v}.`.startsWith(`${product}.`)).toBe(true)
  }
})

test("loader names the conversation and turn as the desktop client does", async () => {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  startServer({
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push({
        session: req.headers.get("x-raccoon-session-id"),
        turn: req.headers.get("x-raccoon-turn-id"),
        kind: req.headers.get("x-raccoon-call-kind"),
        private: req.headers.get("x-magpie-raccoon-session"),
      })
      return Response.json({ id: "1", choices: [{ message: { content: "ok" } }] })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: tok,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: "Mason",
  }))

  const out = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID: "sess-1" }, out)
  expect(out.headers["x-magpie-raccoon-session"]).toBe("sess-1")

  const send = (body) =>
    loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify(body),
    })

  const first = { model: "sn-kimi-k3", messages: [{ role: "user", content: "hello there" }] }
  await send(first)
  // the tool steps answering one message repeat its user messages
  const withTool = {
    model: first.model,
    messages: [
      ...first.messages,
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "result" },
    ],
  }
  await send(withTool)
  const next = {
    model: first.model,
    messages: [
      ...withTool.messages,
      { role: "assistant", content: "answer" },
      { role: "user", content: "second question" },
    ],
  }
  await send(next)

  expect(seen[0].session).toBe("sess-1")
  expect(seen[0].kind).toBe("session_turn")
  expect(seen[0].private).toBe(null)
  expect(seen[0].turn).toMatch(/-turn-\d+$/)
  expect(seen[1].turn).toBe(seen[0].turn)
  expect(seen[2].turn).not.toBe(seen[0].turn)

  // no session header: the first user message names the conversation
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [{ role: "user", content: "a longer first message" }] }),
  })
  expect(seen[3].session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test("two host sessions with the same first user message stay apart", async () => {
  const tok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  startServer({
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push({
        session: req.headers.get("x-raccoon-session-id"),
        turn: req.headers.get("x-raccoon-turn-id"),
      })
      return Response.json({ id: "1", choices: [{ message: { content: "ok" } }] })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const loaded = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: tok,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: "Mason",
  }))

  // Codex opens every conversation with the same first user message (# AGENTS.md
  // instructions for the repo): the host's own session id keeps them apart.
  const agents = "# AGENTS.md instructions for /home/u/repo\n\n<INSTRUCTIONS>be brief</INSTRUCTIONS>"
  for (const [sessionID, ask] of [["codex-conv-1", "fix the parser"], ["codex-conv-2", "write the README"]]) {
    const out = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID }, out)
    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: agents }, { role: "user", content: ask }] }),
    })
  }
  expect(seen.map((s) => s.session)).toEqual(["codex-conv-1", "codex-conv-2"])
  expect(seen.map((s) => s.turn)).toEqual(["codex-conv-1-turn-2", "codex-conv-2-turn-2"])

  // no host session: derived from the first user message, so the same first
  // message yields the same id on every send and a different one differs
  const derive = async (sessionID, first) => {
    const out = { headers: {} }
    await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID }, out)
    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      headers: out.headers,
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: first }] }),
    })
    return seen.at(-1).session
  }
  const one = await derive(undefined, "hello there")
  const again = await derive(undefined, "hello there")
  const other = await derive(undefined, "a different first message")
  expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(again).toBe(one)
  expect(other).not.toBe(one)

  // magpie's synthetic session names no conversation: it is ignored, and the
  // id derived from the first user message is used instead
  const out = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "raccoon" }, sessionID: "magpie-" + "0123456789abcdef01234567" }, out)
  expect(out.headers["x-magpie-raccoon-session"]).toBeUndefined()
})

test("desktop sign-in marks expired when desktop app switches to another account", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const otherUserTok = fakeJwt({ iss: "888888", name: "OtherUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: otherUserTok, refresh_token: "D1" }))

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({
    type: "oauth",
    source: "desktop",
    uid: "7615755",
    accountId: "RaccoonMason",
  }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("切换为其他账号")
})

// The desktop app is signed in to one account at a time: a seat added for the
// first account must keep its own token after the app switched to the second,
// instead of being expired or answered with the second account's token
// (plugins #166: the seat was billed to the wrong account, silently).
test("a desktop seat keeps its own account after the app switches to another", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seen = []
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))

  const hooks = await RaccoonAuthPlugin({ client: {} })
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 300 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seatA).toMatchObject({ type: "success", source: "desktop", uid: "7615755", accountId: "AccountA" })
  expect(seatA.access).toBe(aTok) // the seat's own record, not "" as before

  // the app signs in to the second account: auth.json is overwritten
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  let stored = seatA
  const client = { auth: { set: async ({ body }) => { stored = body } } }
  const hooks2 = await RaccoonAuthPlugin({ client })
  const u = await hooks2.auth.usage(async () => ({ ...stored, type: "oauth" }))
  expect(u.signIn).toBe("renewed")
  expect(u.user).toBe("AccountA")
  expect(u.balance).toBe("300 credits")

  // and its own token is spent on requests, not the app's current one
  const loaded = await hooks2.auth.loader(async () => ({ ...stored, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${aTok}`])
})

// The desktop app signs in to one account at a time, and signing in to the
// second revokes the first account's session on the vendor's side (#166,
// measured on a real pair of accounts): the first seat's token is answered
// 401 / 200003 by the credits and check-in endpoints, and 404 by refresh, its
// exp notwithstanding. The seat must then ask to be signed in again, and must
// never fall back to the account the app holds now.
test("a desktop seat asks to sign in again once the vendor revokes its token", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()

  // the app signs in to the second account, and the vendor revokes the first
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  const seen = []
  startServer({
    // what the vendor answers a revoked token with, on every endpoint
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "GET /api/web/auth/v1/entitlement_info": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "GET /api/web/points/v1/bills": () =>
      Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 200003, message: "authorization_verify_error" }, { status: 401 })
    },
  })

  const u = await hooks.auth.usage(async () => ({ ...seatA, type: "oauth" }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("authorization_verify_error")

  const loaded = await hooks.auth.loader(async () => ({ ...seatA, type: "oauth" }))
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(res.status).toBe(401)
  expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  // the app's account is never spent for this seat
  expect(seen).toEqual([`Bearer ${aTok}`])
})

test("a desktop seat asks to sign in again once its own token expires", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const bTok = fakeJwt({ iss: "888888", name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seatA = await (await hooks.auth.methods[1].authorize()).callback()

  // the app switched, and the seat's own token has since ended
  writeFileSync(authFile, JSON.stringify({ access_token: bTok, refresh_token: "D2" }))
  const u = await hooks.auth.usage(async () => ({ ...seatA, type: "oauth", access: aTok, expires: Date.now() - 60_000 }))
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("切换为其他账号")
})

test("a uid-less desktop seat takes the app's newer token for the same account (review #486, 2)", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const noUid = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: noUid, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("")
  // the same account (same name); the app now holds a newer token
  const newer = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 7200 })
  writeFileSync(authFile, JSON.stringify({ access_token: newer, refresh_token: "D2" }))
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 321 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("renewed")
  expect(u.balance).toBe("321 credits")
})

test("a desktop seat never takes the app's account when its own uid is unknown", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  // a token whose uid cannot be read: the seat names no account it can prove
  const noUid = fakeJwt({ name: "NoUid", exp: Math.floor(Date.now() / 1000) + 3600 })
  const otherTok = fakeJwt({ iss: "888888", name: "OtherUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: noUid, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("")

  writeFileSync(authFile, JSON.stringify({ access_token: otherTok, refresh_token: "D2" }))
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 123 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("renewed")
  expect(u.user).toBe("NoUid")
  expect(u.balance).toBe("123 credits")
})

// The seat names an account (its uid), and the app now holds a token whose uid
// cannot be read at all. That token is not the seat's account: the seat keeps
// its own, rather than being answered with credentials it cannot be shown to
// own (plugins #166, the "kept / user=B with B's Bearer" case).
test("a desktop seat with a uid is not handed a uid-less app token", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const aTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  // the app signed in to an account whose token carries no readable uid
  const noUidTok = fakeJwt({ name: "AccountB", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: aTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()
  expect(seat.uid).toBe("7615755")

  writeFileSync(authFile, JSON.stringify({ access_token: noUidTok, refresh_token: "D2" }))
  const seen = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 77 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const u = await hooks.auth.usage(async () => ({ ...seat, type: "oauth" }))
  expect(u.signIn).toBe("renewed")
  expect(u.user).toBe("AccountA")
  expect(u.balance).toBe("77 credits")

  const loaded = await hooks.auth.loader(async () => ({ ...seat, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${aTok}`]) // the app's token is never spent
})

test("a desktop seat takes the app's newer token for its own account", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const oldTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 3600 })
  const newTok = fakeJwt({ iss: "74350b", name: "AccountA", exp: Math.floor(Date.now() / 1000) + 7200 })
  writeFileSync(authFile, JSON.stringify({ access_token: oldTok, refresh_token: "D1" }))
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const seat = await (await hooks.auth.methods[1].authorize()).callback()

  // the app refreshed its own token while the seat was idle: same account,
  // newer token, and the seat's record is updated to it
  writeFileSync(authFile, JSON.stringify({ access_token: newTok, refresh_token: "D1" }))
  const saves = []
  const client = { auth: { set: async ({ body }) => { saves.push(body) } } }
  const hooks2 = await RaccoonAuthPlugin({ client })
  const seen = []
  startServer({
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 42 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ code: 0, data: {} })
    },
  })
  const loaded = await hooks2.auth.loader(async () => ({ ...seat, type: "oauth" }))
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: "{}" })
  expect(seen).toEqual([`Bearer ${newTok}`])
  expect(saves.at(-1)).toMatchObject({ access: newTok, source: "desktop" })
})
test("renewToken cache hit inside 60s invokes save with merged tokens", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCalls = 0

  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalls += 1
      return Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "RT-NEW" } })
    },
  })

  const saves1 = []
  const a1 = { access: staleTok, refresh: "RT-COMMON", expires: Date.now() - 5000 }
  const r1 = await _internal.renewToken(a1, async (s) => saves1.push(s))
  expect(refreshCalls).toBe(1)
  expect(saves1.length).toBe(1)
  expect(r1.refresh).toBe("RT-NEW")

  const saves2 = []
  const a2 = { access: staleTok, refresh: "RT-COMMON", expires: Date.now() - 5000, extra: "preserved" }
  const r2 = await _internal.renewToken(a2, async (s) => saves2.push(s))
  expect(refreshCalls).toBe(1)
  expect(saves2.length).toBe(1)
  expect(saves2[0]).toMatchObject({ access: freshTok, refresh: "RT-NEW", extra: "preserved" })
  expect(r2).toMatchObject({ access: freshTok, refresh: "RT-NEW", extra: "preserved" })
})

test("checkin returns done instead of claimed when before-snapshot bills fail", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  let opened = false

  startServer({
    "GET /api/web/office/v3/setting_info": () => {
      opened = true
      return Response.json({
        code: 0,
        data: { point_grant_popups: { points: 300 } },
      })
    },
    "GET /api/web/points/v1/bills": () => {
      if (!opened) {
        // the snapshot fails, the income filter and the paged read both
        return new Response("gateway timeout", { status: 504 })
      }
      return Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "b1", biz_type: "daily_grant", points: 300, created_at: `${today}T08:00:00+08:00` },
          ],
        },
      })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const res = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "",
    expires: Date.now() + 3600_000,
    onboardingSettled: true,
  }))
  expect(res.outcome).toBe("done")
})

test("billKey does not depend on list index when new bills are prepended", () => {
  const itemOld = { created_at: "2026-10-12T08:00:00+08:00", points: 300, event_name: "每日积分发放" }
  const key1 = _internal.billKey(itemOld)
  const itemNew = { created_at: "2026-10-12T09:00:00+08:00", points: 100, event_name: "补充积分" }
  const key2 = _internal.billKey(itemOld)
  expect(key1).toBe(key2)
  expect(_internal.billKey(itemNew)).not.toBe(key1)
})

test("desktop checkin requests onboarding grant only once across runs", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  const authFile = join(tempDir, "auth.json")
  const deskTok = fakeJwt({ iss: "74350b", name: "DeskUser", exp: Math.floor(Date.now() / 1000) + 3600 })
  writeFileSync(authFile, JSON.stringify({ access_token: deskTok, refresh_token: "D1" }))
  _internal.desktopOnboardingSettled.clear()

  let grantCalls = 0
  startServer({
    "POST /api/web/desktop/v1/login/points/grant": () => {
      grantCalls += 1
      return Response.json({ code: 0, data: { granted: false } })
    },
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })
  const authInput = { type: "oauth", source: "desktop", uid: "7615755" }

  await hooks.auth.checkin(async () => authInput)
  expect(grantCalls).toBe(1)

  await hooks.auth.checkin(async () => authInput)
  expect(grantCalls).toBe(1) // Second call must NOT POST onboarding grant again
})

test("failed onboarding grant (500) is not marked settled and retries on next checkin", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  _internal.desktopOnboardingSettled.clear()
  let grantCalls = 0

  startServer({
    "POST /api/web/desktop/v1/login/points/grant": () => {
      grantCalls += 1
      if (grantCalls === 1) {
        return new Response("internal server error", { status: 500 })
      }
      if (grantCalls === 2) {
        return Response.json({ code: 0, data: {} })
      }
      return Response.json({ code: 0, data: { granted: true, popup: { points: 3000 } } })
    },
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  // 1. Browser sign-in: 500 on first try must NOT save onboardingSettled: true
  const saves = []
  let browserStored = { type: "oauth", access: validTok, refresh: "R1", expires: Date.now() + 3600_000 }
  const hooks = await RaccoonAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          saves.push(body)
          browserStored = body
        },
      },
    },
  })

  // no daily grant in the bills: not checked in (plugins #1809)
  const r1 = await hooks.auth.checkin(async () => browserStored)
  expect(r1.outcome).toBe("inactive")
  expect(grantCalls).toBe(1)
  expect(saves.length).toBe(0)
  expect(browserStored.onboardingSettled).toBeUndefined()

  // 2. Desktop sign-in: 500 on try #2 must NOT add to desktopOnboardingSettled
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  writeFileSync(join(tempDir, "auth.json"), JSON.stringify({ access_token: validTok, refresh_token: "D1" }))
  const deskAuth = { type: "oauth", source: "desktop", uid: "7615755", access: validTok, expires: Date.now() + 3600_000 }

  const r2 = await hooks.auth.checkin(async () => deskAuth)
  expect(r2.outcome).toBe("inactive")
  expect(grantCalls).toBe(2)
  expect(_internal.desktopOnboardingSettled.has("7615755")).toBe(false)

  // 3. Next browser checkin succeeds (200 granted: true) -> claims +3000 and saves onboardingSettled: true
  const r3 = await hooks.auth.checkin(async () => browserStored)
  expect(r3).toMatchObject({ outcome: "claimed", credit: 3000 })
  expect(grantCalls).toBe(3)
  expect(browserStored.onboardingSettled).toBe(true)

  // 4. Next desktop checkin succeeds -> claims +3000 and marks desktopOnboardingSettled
  const r4 = await hooks.auth.checkin(async () => deskAuth)
  expect(r4).toMatchObject({ outcome: "claimed", credit: 3000 })
  expect(grantCalls).toBe(4)
  expect(_internal.desktopOnboardingSettled.has("7615755")).toBe(true)
})

test("checkin reports claimed onboarding grant when before-snapshot fails, and sums daily + onboarding without double-counting", async () => {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const today = _internal.beijingTodayKey()
  let scenario = "snapshot-fails"
  let billCallInScenario = 0

  startServer({
    "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: {} }),
    "POST /api/web/desktop/v1/login/points/grant": () =>
      Response.json({ code: 0, data: { granted: true, popup: { points: 3000 } } }),
    "GET /api/web/points/v1/bills": () => {
      billCallInScenario += 1
      if (scenario === "snapshot-fails") {
        return new Response("bad gateway", { status: 502 })
      }
      if (billCallInScenario === 1) {
        return Response.json({ code: 0, data: { items: [] } })
      }
      if (scenario === "both-land-no-reward-bill") {
        return Response.json({
          code: 0,
          data: {
            items: [
              { bill_id: "d1", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, created_at: `${today}T08:00:00+08:00` },
            ],
          },
        })
      }
      return Response.json({
        code: 0,
        data: {
          items: [
            { bill_id: "d1", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, created_at: `${today}T08:00:00+08:00` },
            { bill_id: "r1", biz_type: "reward_grant", event_name: "新人礼", points: 3000, created_at: `${today}T08:00:01+08:00` },
          ],
        },
      })
    },
  })

  const hooks = await RaccoonAuthPlugin({ client: {} })

  // Sub-case 1: before-snapshot fails, but onboarding grant succeeded (+3000)
  const res1 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res1).toMatchObject({ outcome: "claimed", credit: 3000 })

  // Sub-case 2: both daily (+300) and onboarding (+3000) land, and bills only has daily_grant -> sum is 3300
  scenario = "both-land-no-reward-bill"
  billCallInScenario = 0
  const res2 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res2).toMatchObject({ outcome: "claimed", credit: 3300 })

  // Sub-case 3: bills already includes the new reward_grant (+3000) -> no double count (still 3300)
  scenario = "both-land-with-reward-bill"
  billCallInScenario = 0
  const res3 = await hooks.auth.checkin(async () => ({
    type: "oauth",
    access: validTok,
    refresh: "R1",
    expires: Date.now() + 3600_000,
  }))
  expect(res3).toMatchObject({ outcome: "claimed", credit: 3300 })
})

// plugins #1809 (PanXinglin): setting_info answers code 0 with empty
// point_grant_popups whether or not a daily credit came, and accounts with
// no daily_grant today read "今日已签到". The bills below are the shapes of
// the income bills the report read (/points/v1/bills?type=income).
function raccoon1809Server({ bills, failBillsBeforeOpen = false, failBillsAfterOpen = false, onOpen } = {}) {
  let opened = false
  const calls = { settingInfo: 0, bills: [] }
  startServer({
    "GET /api/web/office/v3/setting_info": () => {
      opened = true
      calls.settingInfo += 1
      onOpen?.()
      return Response.json({ code: 0, message: "success", data: { point_grant_popups: [] } })
    },
    "POST /api/web/desktop/v1/login/points/grant": () => Response.json({ code: 0, data: { granted: false } }),
    "GET /api/web/points/v1/bills": (_req, u) => {
      calls.bills.push(u.search)
      if ((!opened && failBillsBeforeOpen) || (opened && failBillsAfterOpen)) {
        return new Response("gateway timeout", { status: 504 })
      }
      return Response.json({ code: 0, data: { items: bills() } })
    },
  })
  return calls
}

const raccoonAuth1809 = () => ({
  type: "oauth",
  access: fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 }),
  refresh: "R1",
  expires: Date.now() + 3600_000,
  onboardingSettled: true,
})

const beijingDayBefore = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10)

const dailyGrant = (id, day) => ({
  bill_id: id,
  biz_type: "daily_grant",
  event_name: "每日积分发放",
  points: 300,
  created_at: `${day}T08:00:00+08:00`,
  expire_at: `${day}T23:59:59+08:00`,
})

test("setting_info 200 with no daily_grant today is not 今日已签到 (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  // the last grant is yesterday's
  const calls = raccoon1809Server({ bills: () => [dailyGrant("d-y", yesterday)] })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const before = Date.now()
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(calls.settingInfo).toBe(1)
  expect(r.outcome).toBe("inactive")
  expect(r.message).not.toContain("已签到")
  expect(r.message).toContain("未入账")
  // asked again in 30 minutes: the grant can come later in the day
  const until = Date.parse(r.until)
  expect(until).toBeGreaterThanOrEqual(before + 30 * 60_000)
  expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60_000)
  // read through the income filter, as the usage read reads them
  expect(calls.bills.every((q) => q.includes("type=income"))).toBe(true)
})

test("bills unread before the call, setting_info 200: never 今日已签到 (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const hooks = await RaccoonAuthPlugin({ client: {} })

  // read after the call, with no grant today: not checked in
  raccoon1809Server({ bills: () => [dailyGrant("d-y", yesterday)], failBillsBeforeOpen: true })
  const r1 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r1.outcome).toBe("inactive")
  expect(r1.message).not.toContain("已签到")
  server.stop(true)

  // read neither before nor after: unknown, a failure tried again later
  raccoon1809Server({ bills: () => [dailyGrant("d-y", yesterday)], failBillsBeforeOpen: true, failBillsAfterOpen: true })
  const r2 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r2.outcome).toBe("failed")
  expect(r2.message).toContain("无法确认")
  expect(r2.message).not.toContain("今日已签到")
})

test("a daily_grant today from another client reads done (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  raccoon1809Server({ bills: () => [dailyGrant("d-t", today), dailyGrant("d-y", yesterday)] })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r).toMatchObject({ outcome: "done", message: "今日已签到" })
  expect(r.until).toBeUndefined()
})

test("a daily_grant that lands after a chat turns the next check-in done (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const items = [dailyGrant("d-y", yesterday)]
  raccoon1809Server({ bills: () => items })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r1 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r1.outcome).toBe("inactive")
  // a chat in the desktop client, and the day's grant is in the bills
  items.unshift(dailyGrant("d-t", today))
  const r2 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r2).toMatchObject({ outcome: "done", message: "今日已签到" })
})

test("a chat with still no income keeps it not checked in (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  // the report's accounts: desktop LLM spends today, no grant today
  const items = [dailyGrant("d-y", yesterday)]
  raccoon1809Server({ bills: () => items })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r1 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r1.outcome).toBe("inactive")
  items.unshift({ bill_id: "e1", biz_type: "llm_consume", event_name: "桌面端LLM对话消耗", client_type: "desktop", points: -12, created_at: `${today}T09:30:00+08:00` })
  const r2 = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r2.outcome).toBe("inactive")
  expect(r2.message).not.toContain("已签到")
})

test("a busy account's grant is found past its spends (plugins #1809)", async () => {
  const today = _internal.beijingTodayKey()
  const spends = Array.from({ length: 40 }, (_, i) => ({
    bill_id: `e${i}`,
    biz_type: "llm_consume",
    event_name: "桌面端LLM对话消耗",
    points: -5,
    created_at: `${today}T10:${String(i).padStart(2, "0")}:00+08:00`,
  }))
  let granted = false
  startServer({
    "GET /api/web/office/v3/setting_info": () => {
      granted = true
      return Response.json({ code: 0, message: "success", data: { point_grant_popups: [] } })
    },
    "GET /api/web/points/v1/bills": (_req, u) => {
      const grants = granted ? [dailyGrant("d-t", today)] : []
      const limit = Number(u.searchParams.get("paging.limit")) || 20
      // the newest first: spends, then the grant
      const items = u.searchParams.get("type") === "income" ? grants : [...spends, ...grants]
      return Response.json({ code: 0, data: { items: items.slice(0, limit) } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r).toMatchObject({ outcome: "claimed", credit: 300 })
})

test("X-Client-Platform header derives desktop-mac on darwin and desktop-windows otherwise", async () => {
  expect(_internal.desktopPlatform("darwin")).toBe("desktop-mac")
  expect(_internal.desktopPlatform("win32")).toBe("desktop-windows")
  expect(_internal.desktopPlatform("linux")).toBe("desktop-windows")

  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const seenPlatforms = []
  startServer({
    "GET /api/web/office/v3/setting_info": (req) => {
      seenPlatforms.push(req.headers.get("x-client-platform"))
      return Response.json({ code: 0, data: {} })
    },
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })

  const origDesc = Object.getOwnPropertyDescriptor(process, "platform")
  try {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const authObj = { type: "oauth", access: validTok, refresh: "R1", expires: Date.now() + 3600_000, onboardingSettled: true }

    Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
    await hooks.auth.checkin(async () => authObj)

    Object.defineProperty(process, "platform", { value: "win32", configurable: true })
    await hooks.auth.checkin(async () => authObj)

    expect(seenPlatforms).toEqual(["desktop-mac", "desktop-windows"])
  } finally {
    if (origDesc) Object.defineProperty(process, "platform", origDesc)
  }
})

test("a 0.1.4-style record keeps its accountId on renewal and shows the phone (review #486, 3)", async () => {
  tempDir = mkdtempSync(join(tmpdir(), "raccoon-test-"))
  process.env.RACCOON_BOX_AGENT_CONFIG_DIR = tempDir
  startServer({
    "POST /api/web/auth/v1/refresh": () =>
      Response.json({ code: 0, data: { access_token: "new-tok", refresh_token: "rt-new", expires_in: 86400 } }),
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000", name: "RaccoonBenjamin" } }),
    "GET /api/web/points/v1/balance": () => Response.json({ code: 0, data: { available_points: 100 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": () => Response.json({ code: 0, data: { items: [] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const old = {
    type: "oauth",
    access: "old-tok",
    refresh: "rt-old",
    expires: Date.now() + 1_000,
    accountId: "Raccoon-pu-abc123",
    uid: "7615755",
  }
  const renewed = await hooks.auth.refresh(old)
  // the identity does not move: a renewal gives no accountId
  expect(renewed.accountId).toBeUndefined()
  expect(renewed.cardName).toBe("138****8000")
  const u = await hooks.auth.usage(async () => ({ ...old, ...renewed, access: "new-tok", expires: Date.now() + 86_400_000 }))
  expect(u.user).toBe("138****8000")
})

test("a desktop seat's refresh gives nothing, even when user_info answers a phone (review #486, 2)", async () => {
  startServer({
    "/api/web/auth/v1/user_info": () => Response.json({ code: 0, data: { phone: "13800138000" } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const got = await hooks.auth.refresh({
    type: "oauth",
    source: "desktop",
    access: "tok-desktop",
    refresh: "D1",
    expires: Date.now() + 1_000,
  })
  expect(got).toBeUndefined()
})

// bitssly on X: a list the vendor didn't give for the account is marked as
// fallen back, so magpie never routes by the plugin's defaults as if they
// were the account's plan (they lack sn-kimi-k3-1-pro).
test("a model list the vendor refused is marked fallen back", async () => {
  startServer({
    "/api/web/llm/v2/model_catalog": () => Response.json({ code: 200001, message: "forbidden" }, { status: 403 }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const given = { "sn-kimi-k3": { id: "sn-kimi-k3" } }
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const got = await hooks.provider.models({ models: given }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(Object.keys(got)).toEqual(["sn-kimi-k3"])
  expect(got[Symbol.for("magpie.fellBack")]).toBe(true)
})

// plugins#2917: on 2026-12-23 Raccoon stopped serving the model list to six
// accounts and to its own desktop client with 200114, HTTP 403, while the
// balance, the sign-in and its other routes all answered 200. Bare "HTTP 403"
// read as the plugin failing, and every listing asked again; the line now names
// the code and Raccoon's own words, once.
test("a 200114 refusal names the vendor code and its words, once", async () => {
  let calls = 0
  startServer({
    "/api/web/llm/v2/model_catalog": () => {
      calls += 1
      return Response.json({ error: { code: 200114, message: "当前请求无权访问模型服务", type: "invalid_request_error" } }, { status: 403 })
    },
  })
  const said = []
  const warn = console.warn
  console.warn = (line) => said.push(String(line))
  try {
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const given = { "sn-kimi-k3": { id: "sn-kimi-k3" } }
    const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
    const auth = { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 }
    const got = await hooks.provider.models({ models: given }, { auth })
    expect(got[Symbol.for("magpie.fellBack")]).toBe(true)
    await hooks.provider.models({ models: given }, { auth })
    expect(_internal.deniedCooldowns.get(_internal.accountKeyOf(auth)).cooldownMs).toBe(5 * 60_000)
  } finally {
    console.warn = warn
  }
  expect(said.length).toBe(1)
  expect(said[0]).toContain("200114")
  expect(said[0]).toContain("当前请求无权访问模型服务")
  expect(calls).toBe(1)
})

test("a model list the vendor gave is the account's own", async () => {
  startServer({
    "/api/web/llm/v2/model_catalog": () =>
      Response.json({ code: 0, data: { categories: [{ type: "chat", models: [{ name: "sn-kimi-k3-1-pro", description: "Kimi-K3.1-Pro", billing_multiplier: 1 }] }] } }),
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const tok = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  const got = await hooks.provider.models({ models: {} }, { auth: { type: "oauth", access: tok, refresh: "r", expires: Date.now() + 3_600_000 } })
  expect(Object.keys(got)).toContain("sn-kimi-k3-1-pro")
  expect(got[Symbol.for("magpie.fellBack")]).toBeUndefined()
})

// plugins #1776 (PanXinglin): runsOut was an income bill's face value capped
// by the whole balance, so a daily batch already spent still read "300 即将过期"
// and weighed in `expiring` and `pace-drain` routing. The bills carry no
// remainder, so it is derived: spending is taken to draw on the grant that
// expires first, so the balance sits in the grants that expire last.
// The reporter's account: 300 a day, each grant good for 7 days, so seven
// unexpired daily grants of 300 (2,100) behind a daily_points of 2,100 - used.
function weekOfDailyGrants(now) {
  const items = []
  for (let k = 6; k >= 0; k--) {
    items.push({ bill_id: `d${k}`, biz_type: "daily_grant", event_name: "每日积分发放", points: 300, expire_at: iso(now + 3_600_000 + k * day) })
  }
  return items
}

function raccoonUsage({ balance, setting, items, bills }) {
  const validTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  startServer({
    "GET /api/web/points/v1/balance": balance ? () => Response.json({ code: 0, data: balance }) : forbidden,
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    ...(setting ? { "GET /api/web/office/v3/setting_info": () => Response.json({ code: 0, data: setting }) } : {}),
    "GET /api/web/points/v1/bills": bills || (() => Response.json({ code: 0, data: { items } })),
  })
  return RaccoonAuthPlugin({ client: {} }).then((hooks) =>
    hooks.auth.usage(async () => ({ type: "oauth", access: validTok, refresh: "rt1", expires: Date.now() + 3_600_000 })),
  )
}

const at = (ms) => new Date(Date.parse(iso(ms))).toISOString()

test("an oldest daily grant already spent is not reported as running out (plugins #1776)", async () => {
  const now = Date.now()
  const items = [...weekOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: 9000 }]
  // daily_points 1,800: the grant expiring in an hour is spent, the six after it are whole
  const u = await raccoonUsage({
    balance: { available_points: 10800, daily_points: 1800, reward_points: 9000, monthly_points: 0, topup_points: 0 },
    items,
  })
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 300, limit: 2100 })
  // what runs out next is the next grant that still holds credits, a day later
  expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000 + day))
  expect(u.windows[0].runsOut).toBe(300)
  expect(u.windows[0].aside).toBe(true)
  expect(u.windows[1]).toMatchObject({ name: "Credits" })
  expect(u.windows[1].aside).toBeUndefined()
  expect(u.windows[1].runsOutAt).toBe(at(now + 3_600_000 + day))
  expect(u.windows[1].runsOut).toBe(300)
})

test("the soonest daily grant runs out with what is left of it, not its face value (plugins #1776)", async () => {
  // the reporter's five accounts, each with its Daily pool's used amount
  for (const used of [187, 23, 3, 30, 54]) {
    const now = Date.now()
    const items = [...weekOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: 9000 }]
    const u = await raccoonUsage({
      balance: { available_points: 9000 + 2100 - used, daily_points: 2100 - used, reward_points: 9000, monthly_points: 0, topup_points: 0 },
      items,
    })
    expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: used, limit: 2100, display: `${used} / 2100` })
    expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000))
    expect(u.windows[0].runsOut).toBe(300 - used)
    expect(u.windows[1]).toMatchObject({ name: "Credits", amount: used, runsOutAt: at(now + 3_600_000), runsOut: 300 - used })
    server.stop(true)
    server = null
  }
})

test("a spent daily pool leaves nothing running out (plugins #1776)", async () => {
  const now = Date.now()
  // every daily grant spent, the reward untouched: nothing that lapses is left
  const items = [...weekOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: 9000 }]
  const u = await raccoonUsage({
    balance: { available_points: 9000, daily_points: 0, reward_points: 9000, monthly_points: 0, topup_points: 0 },
    items,
  })
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 2100, limit: 11100 })
  expect(u.windows[0].runsOutAt).toBeUndefined()
  expect(u.windows[0].runsOut).toBeUndefined()
})

test("with the balance from setting_info, grants that never lapse hold the balance last (plugins #1776)", async () => {
  const now = Date.now()
  // no daily_points on this path: 9,000 of reward that never lapses and 1,913
  // of daily credits (187 spent), which sit in the grants expiring last
  const items = [...weekOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: 9000 }]
  const u = await raccoonUsage({ setting: { available_points: 10913 }, items })
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", amount: 187, limit: 11100 })
  expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000))
  expect(u.windows[0].runsOut).toBe(113)
})

// plugins #1807 (PanXinglin): the Daily pool's limit was forced up to 2,100
// (7 x 300). On a day whose grant isn't claimed yet only six daily grants are
// live (1,800), so the unclaimed 300 read as spent. The reporter's bills, read
// with type=income: six live daily_grant bills of 300 (the soonest expiring
// today), and grants from earlier days already past expire_at, which the
// vendor's daily_expire bill swept at 23:59:59 on their day.
function sixDaysOfDailyGrants(now) {
  const items = []
  for (let k = 5; k >= 0; k--) {
    items.push({ bill_id: `d${k}`, biz_type: "daily_grant", event_name: "每日积分发放", points: 300, expire_at: iso(now + 3_600_000 + k * day) })
  }
  // expired grants are listed too and count for nothing
  for (let k = 1; k <= 2; k++) {
    items.push({ bill_id: `x${k}`, biz_type: "daily_grant", event_name: "每日积分发放", points: 300, expire_at: iso(now - k * day) })
  }
  return items
}

test("an unclaimed day's grant is not read as spent (plugins #1807, account A)", async () => {
  const now = Date.now()
  const u = await raccoonUsage({
    balance: { available_points: 1466, daily_points: 1466, reward_points: 0, monthly_points: 0, topup_points: 0 },
    items: sixDaysOfDailyGrants(now),
  })
  // 1,800 live less 1,466 left: 334 used, not 634 of 2,100
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 334, limit: 1800, display: "334 / 1800" })
  // first to expire, first spent: today's 300 is spent and passed over, and
  // tomorrow's holds 1,466 less the four whole grants after it (266)
  expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000 + day))
  expect(u.windows[0].runsOut).toBe(266)
  expect(u.windows[1]).toMatchObject({ name: "Credits", amount: 334, limit: 1800 })
  expect(u.windows[1].aside).toBeUndefined()
})

test("an unclaimed day's grant is not read as spent (plugins #1807, account B)", async () => {
  // daily_points went from 1,598 to 1,578 as the reporter used it
  for (const left of [1598, 1578]) {
    const now = Date.now()
    const u = await raccoonUsage({
      balance: { available_points: left, daily_points: left, reward_points: 0, monthly_points: 0, topup_points: 0 },
      items: sixDaysOfDailyGrants(now),
    })
    const used = 1800 - left
    expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: used, limit: 1800, display: `${used} / 1800` })
    // today's batch is not spent yet: it is what runs out next, with what is left of it
    expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000))
    expect(u.windows[0].runsOut).toBe(300 - used)
    server.stop(true)
    server = null
  }
})

test("claiming the day's grant raises the limit and leaves what is used alone (plugins #1807)", async () => {
  const now = Date.now()
  // account A once today's 300 is claimed: seven live grants, 1,766 left
  const u = await raccoonUsage({
    balance: { available_points: 1766, daily_points: 1766, reward_points: 0, monthly_points: 0, topup_points: 0 },
    items: [{ bill_id: "d6", biz_type: "daily_grant", event_name: "每日积分发放", points: 300, expire_at: iso(now + 3_600_000 + 6 * day) }, ...sixDaysOfDailyGrants(now)],
  })
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 334, limit: 2100, display: "334 / 2100" })
  expect(u.windows[0].runsOutAt).toBe(at(now + 3_600_000 + day))
  expect(u.windows[0].runsOut).toBe(266)
})

test("unread bills fall back to 2,100, not to a pool of 0 (plugins #1807)", async () => {
  const u = await raccoonUsage({
    balance: { available_points: 1466, daily_points: 1466, reward_points: 0, monthly_points: 0, topup_points: 0 },
    bills: () => new Response("upstream error", { status: 502 }),
  })
  expect(u.windows.length).toBe(2)
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 634, limit: 2100, aside: true })
  expect(u.windows[0].runsOutAt).toBeUndefined()
  // the pool is a detail: the balance is what routing reads (plugins #2152)
  expect(u.windows[1]).toEqual({ name: "Credits", balance: 1466, unit: "credits" })
})

test("a full page of income bills may have left grants out, so the pool falls back to 2,100 (plugins #1807)", async () => {
  const now = Date.now()
  // 200 rows is the most a page holds and paging.offset is ignored: the six
  // daily grants it shows may not be every one
  const items = sixDaysOfDailyGrants(now)
  for (let i = items.length; i < 200; i++) items.push({ bill_id: `r${i}`, biz_type: "reward_grant", points: 1 })
  const u = await raccoonUsage({
    balance: { available_points: 1660, daily_points: 1466, reward_points: 194, monthly_points: 0, topup_points: 0 },
    items,
  })
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 634, limit: 2100 })
})

test("a daily pool over the live daily grants the bills list falls back to 2,100 (plugins #1807)", async () => {
  const now = Date.now()
  // 1,850 left against six live grants (1,800): 50 of a grant past expire_at
  // not swept yet, so the bills don't account for the pool
  const u = await raccoonUsage({
    balance: { available_points: 1850, daily_points: 1850, reward_points: 0, monthly_points: 0, topup_points: 0 },
    items: sixDaysOfDailyGrants(now),
  })
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 250, limit: 2100 })
})

// plugins #2152 (harry-aks): with a Daily pool on the card, Credits was
// set aside, so magpie judged the account by the pool alone. The reporter's
// two accounts, used / limit: A's pool 1,623 / 1,800 and Credits 3,041 /
// 12,300 (9,259 left) read 90% used; B's 1,681 / 1,800 and 3,425 / 10,800
// read 93%. Each has six live daily grants (1,800) and long-term credits
// that make up the rest of Credits' limit.
const accountsOf2152 = {
  A: { daily: 1800 - 1623, rest: 12300 - 1800, avail: 12300 - 3041 },
  B: { daily: 1800 - 1681, rest: 10800 - 1800, avail: 10800 - 3425 },
}

// routedUsed is the share magpie judges an account by: the fullest of the
// windows not set aside (provider.Allowance.For over allowanceOf), a
// wallet's balance read as used up at 0.
function routedUsed(u) {
  const routed = u.windows.filter((w) => !w.aside)
  if (routed.length === 0) return null
  return Math.max(...routed.map((w) => (w.balance !== undefined ? (w.balance > 0 ? 0 : 100) : w.used)))
}

test("Credits, not the Daily pool, is what routing judges (plugins #2152)", async () => {
  for (const [name, acct, credits, pool, judged] of [
    ["A", accountsOf2152.A, "3041 / 12300", "1623 / 1800", 24.72],
    ["B", accountsOf2152.B, "3425 / 10800", "1681 / 1800", 31.71],
  ]) {
    const now = Date.now()
    const u = await raccoonUsage({
      balance: { available_points: acct.avail, daily_points: acct.daily, reward_points: acct.rest, monthly_points: 0, topup_points: 0 },
      items: [...sixDaysOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: acct.rest }],
    })
    expect(u.balance).toBeUndefined()
    expect(u.windows.length).toBe(2)
    // the pool stays on the card as a detail, 90.2% and 93.4% as reported
    expect(u.windows[0]).toMatchObject({ name: "Daily pool", display: pool, limit: 1800, aside: true })
    expect(u.windows[1]).toMatchObject({ name: "Credits", display: credits })
    expect(u.windows[1].aside).toBeUndefined()
    expect(routedUsed(u)).toBeCloseTo(judged, 1)
    // what lapses first still reaches routing (plugins #1178): the pool's
    // balance sits in its last grant, and Credits carries it, so Use before
    // expiry and Free quota by expiry still spend it first
    const lapse = { runsOutAt: at(now + 3_600_000 + 5 * day), runsOut: acct.daily }
    expect(u.windows[0]).toMatchObject(lapse)
    expect(u.windows[1]).toMatchObject(lapse)
    server.stop(true)
    server = null
  }
})

test("a Daily pool of 0 leaves Credits alone, judged as before (plugins #2152)", async () => {
  const now = Date.now()
  const acct = accountsOf2152.A
  const u = await raccoonUsage({
    balance: { available_points: acct.avail - acct.daily, daily_points: 0, reward_points: acct.rest, monthly_points: 0, topup_points: 0 },
    items: [...sixDaysOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: acct.rest }],
  })
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", display: "3218 / 12300" })
  expect(u.windows[0].aside).toBeUndefined()
  expect(u.windows[0].runsOutAt).toBeUndefined()
})

test("unread bills judge the account by its balance, not the Daily pool (plugins #2152)", async () => {
  const acct = accountsOf2152.A
  const u = await raccoonUsage({
    balance: { available_points: acct.avail, daily_points: acct.daily, reward_points: acct.rest, monthly_points: 0, topup_points: 0 },
    bills: () => new Response("upstream error", { status: 502 }),
  })
  expect(u.balance).toBeUndefined()
  expect(u.windows.length).toBe(2)
  // the bills can't say the pool's grants: 2,100 less 177 left
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 1923, limit: 2100, aside: true })
  expect(u.windows[1]).toEqual({ name: "Credits", balance: 9259, unit: "credits" })
  expect(routedUsed(u)).toBe(0)
})

test("the setting_info balance has no Daily pool and Credits is judged alone (plugins #2152)", async () => {
  const now = Date.now()
  const acct = accountsOf2152.A
  const u = await raccoonUsage({
    setting: { available_points: acct.avail },
    items: [...sixDaysOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: acct.rest }],
  })
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", display: "3041 / 12300" })
  expect(u.windows[0].aside).toBeUndefined()
  expect(routedUsed(u)).toBeCloseTo(24.72, 1)
})

test("a balance of 0 is judged used up (plugins #2152)", async () => {
  const now = Date.now()
  const acct = accountsOf2152.A
  const u = await raccoonUsage({
    balance: { available_points: 0, daily_points: 0, reward_points: 0, monthly_points: 0, topup_points: 0 },
    items: [...sixDaysOfDailyGrants(now), { bill_id: "r1", biz_type: "reward_grant", points: acct.rest }],
  })
  expect(u.windows.length).toBe(1)
  expect(u.windows[0]).toMatchObject({ name: "Credits", display: "12300 / 12300" })
  expect(u.windows[0].aside).toBeUndefined()
  expect(routedUsed(u)).toBe(100)
})

// plugins #1833 (sixsixdog): /points/v1/bills answers 403 to every oauth
// sign-in (42 of 42 accounts, with or without a device id or the desktop
// client's headers), so every check-in read "读不到积分账单，无法确认今日是否已
// 签到：HTTP 403" while the day's daily_grant (+300, the 00:27 batch) was in
// /points/v2/bills. The vendor's desktop client reads v2: paging.limit, type
// and cursor in, items and next_cursor out. v1 here answers as the report
// found it; v2 answers in the report's shape.
function raccoon1833Server({ pages, onOpen, v2 } = {}) {
  let opened = false
  const calls = { v1: 0, v2: [] }
  startServer({
    "GET /api/web/points/v1/balance": forbidden,
    "GET /api/web/auth/v1/entitlement_info": forbidden,
    "GET /api/web/office/v3/setting_info": () => {
      opened = true
      onOpen?.()
      return Response.json({ code: 0, message: "success", data: { available_points: 1466, point_grant_popups: [] } })
    },
    "POST /api/web/desktop/v1/login/points/grant": () => Response.json({ code: 0, data: { granted: false } }),
    "GET /api/web/points/v1/bills": () => {
      calls.v1 += 1
      return forbidden()
    },
    "GET /api/web/points/v2/bills": (req, u) => {
      calls.v2.push(Object.fromEntries(u.searchParams))
      if (v2) return v2(req, u, opened)
      const p = pages(opened)
      const i = u.searchParams.get("cursor") ? Number(u.searchParams.get("cursor")) : 0
      return Response.json({ code: 0, data: { items: p[i], ...(i + 1 < p.length ? { next_cursor: String(i + 1) } : {}) } })
    },
  })
  return calls
}

const grant0027 = (id, day) => ({
  bill_id: id,
  biz_type: "daily_grant",
  event_name: "每日积分发放",
  points: 300,
  created_at: `${day}T00:27:00+08:00`,
  expire_at: `${day}T23:59:59+08:00`,
})

test("check-in reads the bills from v2 when v1 answers 403 (plugins #1833)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const calls = raccoon1833Server({ pages: () => [[grant0027("d-t", today), grant0027("d-y", yesterday)]] })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r).toMatchObject({ outcome: "done", message: "今日已签到" })
  // read as the desktop client reads them: income, a page size, no cursor on the first page
  expect(calls.v2[0]).toEqual({ type: "income", "paging.limit": "100" })
  // v2 answered, so v1 was never asked
  expect(calls.v1).toBe(0)
})

test("a v2 grant that lands with setting_info is claimed (plugins #1833)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  raccoon1833Server({
    pages: (opened) => [opened ? [grant0027("d-t", today), grant0027("d-y", yesterday)] : [grant0027("d-y", yesterday)]],
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r).toMatchObject({ outcome: "claimed", credit: 300 })
})

test("check-in follows v2's next_cursor to a grant past the first page (plugins #1833)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  // a page of reward grants from earlier days, then today's grant on the next page
  const earlier = Array.from({ length: 100 }, (_, i) => ({ bill_id: `r${i}`, biz_type: "reward_grant", points: 1, created_at: `${yesterday}T10:00:00+08:00` }))
  const calls = raccoon1833Server({ pages: () => [earlier, [grant0027("d-t", today)]] })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r).toMatchObject({ outcome: "done", message: "今日已签到" })
  expect(calls.v2.map((q) => q.cursor)).toContain("1")
})

test("usage builds the Daily pool from v2's pages when v1 answers 403 (plugins #1833)", async () => {
  const now = Date.now()
  const items = sixDaysOfDailyGrants(now)
  let pagesRead = 0
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 0, data: { available_points: 1466, daily_points: 1466, reward_points: 0, monthly_points: 0, topup_points: 0 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": forbidden,
    // three grants a page, the next page named by next_cursor
    "GET /api/web/points/v2/bills": (_req, u) => {
      pagesRead += 1
      const from = Number(u.searchParams.get("cursor") || 0)
      const page = items.slice(from, from + 3)
      return Response.json({ code: 0, data: { items: page, ...(from + 3 < items.length ? { next_cursor: String(from + 3) } : {}) } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: raccoonAuth1809().access, refresh: "rt1", expires: Date.now() + 3600_000 }))
  // the six live grants are on two pages, the expired ones on a third
  expect(pagesRead).toBe(3)
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 334, limit: 1800, display: "334 / 1800" })
  expect(u.windows[0].runsOut).toBe(266)
})

test("a v2 cursor the vendor ignores ends the read, marked full (plugins #1833)", async () => {
  const now = Date.now()
  let pagesRead = 0
  startServer({
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 0, data: { available_points: 1466, daily_points: 1466, reward_points: 0, monthly_points: 0, topup_points: 0 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
    "GET /api/web/points/v1/bills": forbidden,
    // the same page and the same next_cursor whatever cursor is sent
    "GET /api/web/points/v2/bills": () => {
      pagesRead += 1
      return Response.json({ code: 0, data: { items: sixDaysOfDailyGrants(now), next_cursor: "c1" } })
    },
  })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => ({ type: "oauth", access: raccoonAuth1809().access, refresh: "rt1", expires: Date.now() + 3600_000 }))
  expect(pagesRead).toBe(2)
  // what was read may leave grants out: the pool falls back to 2,100, and no grant is counted twice
  expect(u.windows[0]).toMatchObject({ name: "Daily pool", amount: 634, limit: 2100 })
  expect(u.windows[1]).toMatchObject({ name: "Credits", limit: 1800 })
})

test("an expired sign-in on v2 is said, not read from v1 (plugins #1833)", async () => {
  const calls = raccoon1833Server({ v2: () => new Response(JSON.stringify({ code: 200001, message: "token expired" }), { status: 200 }) })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({ ...raccoonAuth1809(), refresh: "" }))
  expect(r.outcome).toBe("failed")
  expect(calls.v1).toBe(0)
})

// plugins#1909: the words Raccoon turned a spent refresh token away with, as
// the issue's log has them
const SPENT = () => Response.json({ code: 200003, message: "authorization verify failed" }, { status: 401 })

test("a refresh token spent by another process takes the renewal it saves (plugins#1909)", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const theirTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCalls = 0
  const seen = []
  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalls += 1
      return SPENT()
    },
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ id: "1", choices: [] })
    },
  })
  let stored = { type: "oauth", access: staleTok, refresh: "R0", expires: Date.now() - 5000 }
  // the other process saves what it got a moment after
  setTimeout(() => (stored = { type: "oauth", access: theirTok, refresh: "R1", expires: Date.now() + 3600_000 }), 300)
  const hooks = await RaccoonAuthPlugin({ client: { auth: { set: async ({ body }) => (stored = body) } } })
  const loaded = await hooks.auth.loader(async () => stored)
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-kimi-k3", messages: [] }),
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("x-magpie-sign-in")).not.toBe("expired")
  expect(seen).toEqual([`Bearer ${theirTok}`])
  expect(refreshCalls).toBe(1)
  expect(stored.refresh).toBe("R1")
})

test("a renewal whose save failed is said, and saved at the next use (plugins#1909)", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  let refreshCalls = 0
  const seen = []
  startServer({
    "POST /api/web/auth/v1/refresh": () => {
      refreshCalls += 1
      return Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "R1" } })
    },
    "POST /api/web/llm/v2/chat/completions": (req) => {
      seen.push(req.headers.get("authorization"))
      return Response.json({ id: "1", choices: [] })
    },
  })
  let stored = { type: "oauth", access: staleTok, refresh: "R0", expires: Date.now() - 5000 }
  let busy = true
  let tries = 0
  const logs = []
  const client = {
    auth: {
      set: async ({ body }) => {
        tries++
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = body
      },
    },
    app: { log: async ({ body }) => logs.push(body) },
  }
  const hooks = await RaccoonAuthPlugin({ client })
  const loaded = await hooks.auth.loader(async () => stored)
  const ask = () => loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "sn-kimi-k3", messages: [] }) })

  expect((await ask()).status).toBe(200)
  expect(tries).toBe(3)
  expect(logs.length).toBe(1)
  expect(logs[0].level).toBe("error")
  expect(logs[0].message).toContain("EBUSY")
  expect(stored.refresh).toBe("R0")

  // past the 60s memo too: the renewal is kept until it is saved
  _internal.renewed.clear()
  busy = false
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(4)
  expect(stored).toMatchObject({ access: freshTok, refresh: "R1" })
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(4)
  expect(refreshCalls).toBe(1)
  expect(seen).toEqual([`Bearer ${freshTok}`, `Bearer ${freshTok}`, `Bearer ${freshTok}`])
  expect(logs.length).toBe(1)
})

test("auth.refresh handed the spent token of a renewal whose save failed gives that renewal, past the 60s memo (plugins#1909)", async () => {
  const staleTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) - 5 })
  const freshTok = fakeJwt({ iss: "74350b", name: "Mason", exp: Math.floor(Date.now() / 1000) + 3600 })
  const asked = []
  startServer({
    "POST /api/web/auth/v1/refresh": async (req) => {
      const { refresh_token } = await req.json()
      asked.push(refresh_token)
      return asked.length > 1 ? SPENT() : Response.json({ code: 0, data: { access_token: freshTok, refresh_token: "R1" } })
    },
    "POST /api/web/llm/v2/chat/completions": () => Response.json({ id: "1", choices: [] }),
  })
  let stored = { type: "oauth", access: staleTok, refresh: "R0", expires: Date.now() - 5000 }
  let busy = true
  let tries = 0
  const client = {
    auth: {
      set: async ({ body }) => {
        tries++
        if (busy) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
        stored = body
      },
    },
    app: { log: async () => {} },
  }
  const hooks = await RaccoonAuthPlugin({ client })
  const loaded = await hooks.auth.loader(async () => stored)
  const ask = () => loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "sn-kimi-k3", messages: [] }) })
  await ask() // renewed to R1, not saved
  expect(stored.refresh).toBe("R0")

  // magpie's hook, handed the store as it is: the renewal, not R0 again
  _internal.renewed.clear()
  const got = await hooks.auth.refresh(stored)
  expect(got).toMatchObject({ access: freshTok, refresh: "R1" })
  expect(asked).toEqual(["R0"])

  // magpie saves it; the next use saves nothing more
  stored = { ...stored, ...got }
  busy = false
  expect((await ask()).status).toBe(200)
  expect(tries).toBe(3)
  expect(asked).toEqual(["R0"])
})

// plugins #2211 (bitssly): from 2026-12-09 Raccoon's daily credits are
// claimed by hand, behind an Aliyun captcha. setting_info says how the day
// stands in daily_point_claim, the field client 1.3.0 reads to open its
// claim popup; the claim itself (/points/v2/daily-claim/prepare, then
// /points/v2/daily-claim with captcha_param) is never asked.
function raccoon2211Server({ claim, bills, failBillsAfterOpen = false, granted = false }) {
  let opened = false
  const calls = { settingInfo: 0, claimAsked: [], all: [] }
  const refuseClaim = (req) => {
    calls.claimAsked.push(new URL(req.url).pathname)
    return Response.json({ code: 0, data: { claim_token: "T", points: 300, status: "claimed", granted_points: 300, available_points: 1 } })
  }
  // every request the plugin sends is in calls.all, for what a click sends (none)
  const counted = (routes) =>
    Object.fromEntries(Object.entries(routes).map(([k, h]) => [k, (req, u) => (calls.all.push(k), h(req, u))]))
  startServer(counted({
    "GET /api/web/office/v3/setting_info": () => {
      opened = true
      calls.settingInfo += 1
      return Response.json({ code: 0, message: "success", data: { point_grant_popups: [], daily_point_claim: claim } })
    },
    "POST /api/web/desktop/v1/login/points/grant": () =>
      Response.json({ code: 0, data: granted ? { granted: true, popup: { points: 3000 } } : { granted: false } }),
    "POST /api/web/points/v2/daily-claim/prepare": refuseClaim,
    "POST /api/web/points/v2/daily-claim": refuseClaim,
    "GET /api/web/points/v2/bills": () => {
      if (opened && failBillsAfterOpen) return new Response("gateway timeout", { status: 504 })
      return Response.json({ code: 0, data: { items: bills() } })
    },
    // the usage read's
    "GET /api/web/points/v1/balance": () =>
      Response.json({ code: 0, data: { available_points: 600, daily_points: 0, reward_points: 600, monthly_points: 0, topup_points: 0 } }),
    "GET /api/web/auth/v1/entitlement_info": () => Response.json({ code: 0, data: {} }),
  }))
  return calls
}

const claimable = () => ({ enabled: true, status: "claimable", business_date_timestamp: Date.now() })

// plugins#2473: a fake's listening port and a client's local port overlapped
// under load, and the check-in's setting_info read failed to connect. The fake
// now stays below the common default ":0" ranges and answers on its own port.
test("the check-in fake avoids the ports ':0' hands out, and answers there (plugins#2473)", async () => {
  // below the common default start of the ":0" range
  const ephemeralFirst = 32768
  for (let round = 0; round < 5; round++) {
    const calls = raccoon2211Server({ claim: claimable(), bills: () => [] })
    const port = server.port
    expect(port).toBeGreaterThanOrEqual(1024)
    expect(port).toBeLessThan(ephemeralFirst)
    const res = await fetch(`http://127.0.0.1:${port}/api/web/office/v3/setting_info`)
    expect(res.status).toBe(200)
    // the request reached this instance, not one still shutting down
    expect(calls.all).toEqual(["GET /api/web/office/v3/setting_info"])
    server.stop(true)
  }
})

test("credits waiting to be claimed read captcha, with where to claim them, and are never claimed (plugins #2211)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const calls = raccoon2211Server({ claim: claimable(), bills: () => [dailyGrant("d-y", yesterday)] })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(calls.settingInfo).toBe(1)
  expect(r.outcome).toBe("captcha")
  expect(r.reason).toBe("captcha_required")
  expect(r.message).toContain("待领取")
  expect(r.message).toContain("24:00")
  expect(r.message).toContain("资源用量 › 积分明细")
  expect(r.message).toContain("https://www.xiaohuanxiong.com/work")
  expect(r.message).not.toContain("已签到")
  expect(calls.claimAsked).toEqual([])
})

test("credits claimed in Raccoon read done (plugins #2211)", async () => {
  const today = _internal.beijingTodayKey()
  const hooks = await RaccoonAuthPlugin({ client: {} })
  // claimed, and the grant is in the bills
  let calls = raccoon2211Server({ claim: { enabled: true, status: "claimed" }, bills: () => [dailyGrant("d-t", today)] })
  expect(await hooks.auth.checkin(async () => raccoonAuth1809())).toMatchObject({ outcome: "done", reason: "daily_claim_done" })
  expect(calls.claimAsked).toEqual([])
  server.stop(true)
  // claimed, the bills not showing it yet: Raccoon's word decides
  calls = raccoon2211Server({ claim: { enabled: true, status: "claimed" }, bills: () => [] })
  expect(await hooks.auth.checkin(async () => raccoonAuth1809())).toMatchObject({ outcome: "done", reason: "daily_claim_done", message: "今日每日积分已领取" })
  expect(calls.claimAsked).toEqual([])
})

test("claimable decides the day when the bills can't be read (plugins #2211)", async () => {
  const calls = raccoon2211Server({ claim: claimable(), bills: () => [], failBillsAfterOpen: true })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => raccoonAuth1809())
  expect(r.outcome).toBe("captcha")
  expect(r.reason).toBe("captcha_required")
  expect(r.message).toContain("待领取")
  expect(calls.claimAsked).toEqual([])
})

test("the onboarding grant on a day whose credits wait still says where to claim them (plugins #2211)", async () => {
  const calls = raccoon2211Server({ claim: claimable(), bills: () => [], granted: true })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({ ...raccoonAuth1809(), onboardingSettled: false }))
  // captcha, not claimed: a claimed row keeps the message in its tooltip (plugins #2226)
  expect(r).toMatchObject({ outcome: "captcha", reason: "captcha_required", credit: 3000 })
  expect(r.message).toContain("待领取")
  expect(calls.claimAsked).toEqual([])
})

// plugins #2226 (yetone): a claimed check-in's daily-claim hint showed only
// in a tooltip. magpie's card row puts a plugin's message beside a captcha
// row, but a claimed row keeps the message in its tooltip alone, so a day
// whose credits wait was read as "Checked in today +N" and the user was never
// told the day's credits still wait for their captcha. The check-in reads
// captcha while they wait (plugins #2211), with the credit it did claim, so
// the row says where.
test("a claimed check-in still reads captcha while the day's credits wait, so the hint reaches the row (plugins #2226)", async () => {
  const calls = raccoon2211Server({ claim: claimable(), bills: () => [], granted: true })
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const r = await hooks.auth.checkin(async () => ({ ...raccoonAuth1809(), onboardingSettled: false }))
  // captcha, not claimed: a claimed row keeps the message in its tooltip
  expect(r.outcome).toBe("captcha")
  // the onboarding grant was credited, and the day's credits still wait
  expect(r.credit).toBe(3000)
  expect(r.message).toContain("待领取")
  expect(r.message).toContain("24:00")
  expect(calls.claimAsked).toEqual([])
  server.stop(true)

  // the same when the bills can't be read: the day's grant is unknown, the
  // onboarding grant came
  const calls2 = raccoon2211Server({ claim: claimable(), bills: () => [], granted: true, failBillsAfterOpen: true })
  const r2 = await hooks.auth.checkin(async () => ({ ...raccoonAuth1809(), onboardingSettled: false }))
  expect(r2.outcome).toBe("captcha")
  expect(r2.credit).toBe(3000)
  expect(r2.message).toContain("待领取")
  expect(calls2.claimAsked).toEqual([])
})

test("an account whose credits aren't claimed by hand reads the bills as before (plugins #2211)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const hooks = await RaccoonAuthPlugin({ client: {} })
  for (const claim of [undefined, { enabled: false, status: "claimable" }, { enabled: true, status: "something-new" }]) {
    raccoon2211Server({ claim, bills: () => [dailyGrant("d-y", yesterday)] })
    const r = await hooks.auth.checkin(async () => raccoonAuth1809())
    expect(r.outcome).toBe("inactive")
    expect(r.reason).toBe("daily_grant_missing")
    expect(r.message).toContain("未入账")
    server.stop(true)
    raccoon2211Server({ claim, bills: () => [dailyGrant("d-t", today)] })
    expect(await hooks.auth.checkin(async () => raccoonAuth1809())).toMatchObject({ outcome: "done", reason: "daily_grant_present", message: "今日已签到" })
    server.stop(true)
  }
})

test("dailyClaimOf reads only enabled claims it knows (plugins #2211)", () => {
  expect(_internal.dailyClaimOf({ daily_point_claim: { enabled: true, status: "claimable" } })).toBe("claimable")
  expect(_internal.dailyClaimOf({ daily_point_claim: { enabled: true, status: "claimed" } })).toBe("claimed")
  expect(_internal.dailyClaimOf({ daily_point_claim: { enabled: false, status: "claimable" } })).toBe("")
  expect(_internal.dailyClaimOf({ daily_point_claim: { enabled: "true", status: "claimable" } })).toBe("")
  expect(_internal.dailyClaimOf({ daily_point_claim: null })).toBe("")
  expect(_internal.dailyClaimOf({})).toBe("")
  expect(_internal.dailyClaimOf(null)).toBe("")
})

test("accountKeyOf keeps a JWT-named account stable across token renewal", () => {
  const before = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 60 })
  const after = fakeJwt({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })
  expect(_internal.accountKeyOf({ access: before })).toBe("7615755")
  expect(_internal.accountKeyOf({ access: after })).toBe("7615755")
})

test("accountHintOf masks phones and account labels", () => {
  expect(_internal.accountHintOf({ phone: "13812345678" })).toMatch(/^\d{3}\*{4}\d{4}$/)
  expect(_internal.accountHintOf({ cardName: "138****8000" })).toBe("138****8000")
  expect(_internal.accountHintOf({ accountId: "Raccoon-2290" })).toBe("Raccoon-…2290")
  expect(_internal.accountHintOf({ name: "Mason" })).toBe("M…n")
  expect(_internal.accountHintOf({})).toBe("当前账号")
})

// plugins #2290 (ospfx): the captcha is the user's to answer, in Raccoon's
// own page. While the day's credits wait, the card has a button that opens
// that page in the user's browser; the plugin sends nothing for it.
const raccoonAuth2290 = () => ({ ...raccoonAuth1809(), accountId: "Raccoon-2290" })

test("credits waiting to be claimed put a button on the card that opens Raccoon's page and sends nothing (plugins #2290)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  const items = [dailyGrant("d-y", yesterday)]
  const calls = raccoon2211Server({ claim: claimable(), bills: () => items })
  const hooks = await RaccoonAuthPlugin({ client: {}, magpie: { cardActions: true } })
  // not before the check-in has seen them wait
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
  expect((await hooks.auth.checkin(async () => raccoonAuth2290())).outcome).toBe("captcha")
  const u = await hooks.auth.usage(async () => raccoonAuth2290())
  expect(u.error).toBeUndefined()
  expect(u.actions).toEqual([_internal.CLAIM_ACTION])
  expect(u.actions[0]).toMatchObject({ id: "daily-claim", labels: { zh: "领取每日积分" } })

  // the click: Raccoon's own page, opened in the browser, and no request
  const sent = calls.all.length
  const r = await hooks.auth.action(async () => ({ ...raccoonAuth2290(), phone: "13812345678" }), {}, { id: "daily-claim" })
  expect(r.url).toBe("https://www.xiaohuanxiong.com/work")
  expect(r.account).toMatch(/^\d{3}\*{4}\d{4}$/)
  expect(r.accountHint).toBe(r.account)
  expect(r.message).toContain(r.account)
  expect(r.message).not.toContain("13812345678")
  expect(r.messages.zh).toContain("领取积分")
  expect(r.messages.zh).toContain(r.account)
  expect(r.message).toContain("browser")
  expect(calls.all.length).toBe(sent)
  expect(calls.claimAsked).toEqual([])
  await expect(hooks.auth.action(async () => raccoonAuth2290(), {}, { id: "claim-it" })).rejects.toThrow("no action")

  // a restarted host still shows it: magpie asks a captcha's check-in no more that day
  _internal.claimWaiting.clear()
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toEqual([_internal.CLAIM_ACTION])

  // claimed in Raccoon: the day's grant is in the bills, and the button goes
  items.unshift(dailyGrant("d-t", today))
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
  _internal.claimWaiting.clear()
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
  expect(calls.claimAsked).toEqual([])
})

test("no claim button for a magpie without card buttons, credits claimed, or a day gone by (plugins #2290)", async () => {
  const today = _internal.beijingTodayKey()
  const yesterday = beijingDayBefore(today)
  // OpenCode and an older magpie: no magpie input
  raccoon2211Server({ claim: claimable(), bills: () => [] })
  let hooks = await RaccoonAuthPlugin({ client: {} })
  expect((await hooks.auth.checkin(async () => raccoonAuth2290())).outcome).toBe("captcha")
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
  server.stop(true)

  // claimed in Raccoon, the bills not showing it yet
  hooks = await RaccoonAuthPlugin({ client: {}, magpie: { cardActions: true } })
  raccoon2211Server({ claim: { enabled: true, status: "claimed" }, bills: () => [] })
  expect((await hooks.auth.checkin(async () => raccoonAuth2290())).outcome).toBe("done")
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
  server.stop(true)

  // yesterday's wait, read back by a restarted host
  writeFileSync(join(topDir, "raccoon-daily-claim.json"), JSON.stringify({ "Raccoon-2290": yesterday }))
  _internal.claimWaiting.clear()
  raccoon2211Server({ claim: claimable(), bills: () => [] })
  expect((await hooks.auth.usage(async () => raccoonAuth2290())).actions).toBeUndefined()
})

test("the site is www.xiaohuanxiong.com, which a WAF serves where it turns the bare domain away (plugins#2429)", async () => {
  delete process.env.RACCOON_MAIN_SITE_URL
  const hooks = await RaccoonAuthPlugin({ client: {} })
  const config = {}
  await hooks.config(config)
  expect(config.provider.raccoon.api).toBe("https://www.xiaohuanxiong.com/api/web/llm/v2")
  expect(_internal.CLAIM_PAGE).toBe("https://www.xiaohuanxiong.com/work")
  // the override still wins
  process.env.RACCOON_MAIN_SITE_URL = "https://xiaohuanxiong.com/"
  const again = {}
  await hooks.config(again)
  expect(again.provider.raccoon.api).toBe("https://xiaohuanxiong.com/api/web/llm/v2")
})
