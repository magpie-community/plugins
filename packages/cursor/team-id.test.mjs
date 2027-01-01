// Team ID (x-cursor-team-id header) is sent when cli-config.json has
// authInfo.activeTeamId for the account that signed in (token's sub matches
// authInfo.authId). Without it Cursor uses the token's default team, which
// may have on-demand spend off ("Team budget limit reached"). Tests run in
// a sandbox HOME so the real ~/.cursor/cli-config.json is not read.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import http2 from "node:http2"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CursorAuthPlugin, _internal } from "./index.mjs"
import { NATIVE_LIMITS, nativeSessions } from "./native-session.mjs"

const real = globalThis.fetch
const realEnv = { ...process.env }
const limits = { ...NATIVE_LIMITS }
afterEach(async () => {
  await nativeSessions.clear()
  Object.assign(NATIVE_LIMITS, limits)
  globalThis.fetch = real
  process.env = { ...realEnv }
  _internal.resetTeam()
})

// jwt builds a token with the given subject and expiry
const jwt = (sub, exp) => {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(JSON.stringify({ sub, exp })).toString("base64url")
  return `${header}.${payload}.sig`
}

const tok1 = jwt("auth0|user_abc", Math.floor(Date.now() / 1000) + 3600)
const tok2 = jwt("auth0|user_xyz", Math.floor(Date.now() / 1000) + 3600)
let n = 0
const fresh = (sub) => ({ type: "oauth", access: jwt(sub, Math.floor(Date.now() / 1000) + 3600 + ++n), refresh: "", expires: 0, accountId: "a@b.c" })
const auth1 = { type: "oauth", access: tok1, refresh: "", expires: 0, accountId: "a@b.c" }
const auth2 = { type: "oauth", access: tok2, refresh: "", expires: 0, accountId: "x@y.z" }

const PERIOD = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage"
const PLAN = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo"

async function run(a, configDir, configContent) {
  if (configContent !== undefined) {
    await writeFile(join(configDir, "cli-config.json"), JSON.stringify(configContent))
  }
  process.env.CURSOR_CONFIG_DIR = configDir
  _internal.expireTeam() // force re-read of cli-config.json
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init.method, headers: init.headers, body: init.body })
    if (String(url) === PLAN) return Response.json({ planInfo: { planName: "Pro" } })
    return Response.json({ billingCycleEnd: "1792833042000", planUsage: { autoPercentUsed: 10, apiPercentUsed: 20, totalPercentUsed: 15 } })
  }
  const hooks = await CursorAuthPlugin()
  await hooks.auth.usage(async () => a, { models: {} })
  return seen
}

test("activeTeamId sent in the header, the body left {}, when authId matches token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }
    const seen = await run(auth1, dir, config)
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBe("42")
    expect(JSON.parse(period.body)).toEqual({})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when authId does not match token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }
    const seen = await run(auth2, dir, config) // auth2 has different sub
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
    expect(JSON.parse(period.body)).toEqual({})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when authId is missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { activeTeamId: 42 } } // no authId
    const seen = await run(auth1, dir, config)
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
    expect(JSON.parse(period.body)).toEqual({})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when only teamId exists (no activeTeamId)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { authId: "auth0|user_abc", teamId: 99 } }
    const seen = await run(auth1, dir, config)
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
    expect(JSON.parse(period.body)).toEqual({})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when activeTeamId is not a safe integer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { authId: "auth0|user_abc", activeTeamId: "42" } }
    const seen = await run(auth1, dir, config)
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when activeTeamId is zero or negative", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const config = { authInfo: { authId: "auth0|user_abc", activeTeamId: 0 } }
    const seen = await run(auth1, dir, config)
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("no team header when cli-config.json does not exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const seen = await run(auth1, dir, undefined) // no file written
    const period = seen.find((r) => r.url === PERIOD)
    expect(period.headers["x-cursor-team-id"]).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a half-written cli-config.json keeps the last team; a deleted one clears it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    const file = join(dir, "cli-config.json")
    const header = async () => (await run(auth1, dir, undefined)).find((r) => r.url === PERIOD).headers["x-cursor-team-id"]
    await writeFile(file, JSON.stringify({ authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }))
    expect(await header()).toBe("42")
    await writeFile(file, '{"authInfo":{"authId":"auth0|us') // cursor-agent mid-write
    expect(await header()).toBe("42")
    await rm(file)
    expect(await header()).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// A chat turn's Run is the request that meets "Team budget limit reached",
// so it carries the team too: over the native session (runNative) and, with
// no room for one, the stateless Run (runOnce). The agent API is an HTTP/2
// server here that notes each Run's headers and answers "hi".
const { pb, frame } = _internal
const update = (num, body) => frame(pb().bytes(1, pb().bytes(num, body)).done())
const endFrame = () => {
  const f = frame(Buffer.from("{}"))
  f[0] = 2
  return f
}
async function chat(a, configDir, config, { stateless = false } = {}) {
  await writeFile(join(configDir, "cli-config.json"), JSON.stringify(config))
  process.env.CURSOR_CONFIG_DIR = configDir
  _internal.expireTeam()
  if (stateless) NATIVE_LIMITS.perProcess = 0
  const runs = []
  const server = http2.createServer()
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {})
    runs.push(headers)
    stream.respond({ ":status": 200, "content-type": "application/connect+proto" })
    let buf = Buffer.alloc(0)
    stream.on("data", (c) => {
      buf = Buffer.concat([buf, c])
      if (buf.length < 5 || buf.length < 5 + buf.readUInt32BE(1)) return
      stream.write(update(1, pb().str(1, "hi").done()))
      stream.write(update(14, pb().varint(1, 0).done()))
      stream.end(endFrame())
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}`
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith("/aiserver.v1.ServerConfigService/GetServerConfig")) return Response.json({ agentUrlConfig: { agentUrl: base } })
    if (u.endsWith("/agent.v1.AgentService/GetUsableModels")) return Response.json({ models: [{ modelId: "team-model", displayName: "Team" }] })
    if (u.endsWith("/aiserver.v1.DashboardService/GetFilteredUsageEvents")) return Response.json({ usageEventsDisplay: [] })
    throw new Error("the test asked " + u)
  }
  try {
    const hooks = await CursorAuthPlugin()
    const l = await hooks.auth.loader(async () => a)
    const res = await l.fetch(base + "/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "team-model", messages: [{ role: "user", content: "hello" }] }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("hi")
    return runs
  } finally {
    await nativeSessions.clear()
    await new Promise((r) => server.close(r))
  }
}

for (const stateless of [false, true]) {
  const path = stateless ? "stateless Run (runOnce)" : "native Run (runNative)"

  test(`a chat turn's ${path} carries the team when authId matches token`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
    try {
      const runs = await chat(fresh("auth0|user_abc"), dir, { authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }, { stateless })
      expect(runs.length).toBeGreaterThan(0)
      for (const h of runs) expect(h["x-cursor-team-id"]).toBe("42")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(`a chat turn's ${path} carries no team when authId does not match token`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
    try {
      const runs = await chat(fresh("auth0|user_xyz"), dir, { authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }, { stateless })
      expect(runs.length).toBeGreaterThan(0)
      for (const h of runs) expect(h["x-cursor-team-id"]).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(`a chat turn's ${path} sends x-cursor-timezone, connect-es user-agent, and allowed-tools`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "cursor-headers-"))
    const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    try {
      const runs = await chat(fresh("auth0|user_hdr"), dir, {}, { stateless })
      expect(runs.length).toBeGreaterThan(0)
      for (const h of runs) {
        if (expectedTz) expect(h["x-cursor-timezone"]).toBe(expectedTz)
        else expect(h["x-cursor-timezone"]).toBeUndefined()
        expect(h["user-agent"]).toBe("connect-es/1.6.1")
        expect(h["x-cursor-agent-allowed-tools"]).toBeTruthy()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(`a chat turn's ${path} omits x-cursor-timezone when timezone is unavailable`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "cursor-notz-"))
    const origDateTimeFormat = Intl.DateTimeFormat
    Intl.DateTimeFormat = () => ({ resolvedOptions: () => ({ timeZone: "" }) })
    try {
      const runs = await chat(fresh("auth0|user_notz"), dir, {}, { stateless })
      expect(runs.length).toBeGreaterThan(0)
      for (const h of runs) expect(Object.hasOwn(h, "x-cursor-timezone")).toBe(false)
    } finally {
      Intl.DateTimeFormat = origDateTimeFormat
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test("unary ConnectRPC requests send x-cursor-timezone and connect-es user-agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-unary-hdr-"))
  const expectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  try {
    const seen = await run(auth1, dir, {})
    const period = seen.find((r) => r.url === PERIOD)
    if (expectedTz) expect(period.headers["x-cursor-timezone"]).toBe(expectedTz)
    else expect(Object.hasOwn(period.headers, "x-cursor-timezone")).toBe(false)
    expect(period.headers["user-agent"]).toBe("connect-es/1.6.1")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("unary ConnectRPC requests omit x-cursor-timezone when Intl.DateTimeFormat throws", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-unary-notz-"))
  const origDateTimeFormat = Intl.DateTimeFormat
  Intl.DateTimeFormat = () => {
    throw new Error("no icu")
  }
  try {
    const seen = await run(auth1, dir, {})
    const period = seen.find((r) => r.url === PERIOD)
    expect(Object.hasOwn(period.headers, "x-cursor-timezone")).toBe(false)
    expect(period.headers["user-agent"]).toBe("connect-es/1.6.1")
  } finally {
    Intl.DateTimeFormat = origDateTimeFormat
    await rm(dir, { recursive: true, force: true })
  }
})

test("exchange_user_api_key sends only Content-Type and Authorization", async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers })
    if (String(url).endsWith("/auth/exchange_user_api_key")) return Response.json({ accessToken: "e30.e30.sig" })
    return Response.json({})
  }
  const key = "key-" + Math.random()
  const hooks = await CursorAuthPlugin()
  await hooks.auth.usage(async () => ({ type: "api", key }), { models: {} }).catch(() => {})
  const ex = seen.find((r) => r.url.endsWith("/auth/exchange_user_api_key"))
  expect(ex).toBeDefined()
  expect(ex.headers).toEqual({ "Content-Type": "application/json", Authorization: `Bearer ${key}` })
  expect(ex.headers["user-agent"]).toBeUndefined()
  expect(ex.headers["x-cursor-timezone"]).toBeUndefined()
  expect(ex.headers["Connect-Protocol-Version"]).toBeUndefined()
  expect(ex.headers["x-cursor-client-version"]).toBeUndefined()
  expect(ex.headers["x-cursor-client-type"]).toBeUndefined()
  expect(ex.headers["x-ghost-mode"]).toBeUndefined()
  expect(ex.headers["x-cursor-team-id"]).toBeUndefined()
  expect(Object.hasOwn(ex.headers, "user-agent")).toBe(false)
  expect(Object.hasOwn(ex.headers, "x-cursor-timezone")).toBe(false)
  expect(Object.hasOwn(ex.headers, "x-cursor-client-version")).toBe(false)
  expect(Object.hasOwn(ex.headers, "x-cursor-client-type")).toBe(false)
  expect(Object.hasOwn(ex.headers, "x-ghost-mode")).toBe(false)
  expect(Object.hasOwn(ex.headers, "x-cursor-team-id")).toBe(false)
})

test("exchange_user_api_key omits x-cursor-team-id even when cli-config has an active team for the key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-exchange-team-"))
  try {
    await writeFile(join(dir, "cli-config.json"), JSON.stringify({ authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }))
    process.env.CURSOR_CONFIG_DIR = dir
    _internal.expireTeam() // force re-read of cli-config.json
    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), headers: init?.headers })
      if (String(url).endsWith("/auth/exchange_user_api_key")) return Response.json({ accessToken: "e30.e30.sig" })
      return Response.json({})
    }
    // a JWT-shaped key whose sub matches the config's authId: the old
    // headersFor-based exchange sent x-cursor-team-id: "42" for it
    const key = jwt("auth0|user_abc", Math.floor(Date.now() / 1000) + 3600)
    const hooks = await CursorAuthPlugin()
    await hooks.auth.usage(async () => ({ type: "api", key }), { models: {} }).catch(() => {})
    const ex = seen.find((r) => r.url.endsWith("/auth/exchange_user_api_key"))
    expect(ex).toBeDefined()
    expect(ex.headers).toEqual({ "Content-Type": "application/json", Authorization: `Bearer ${key}` })
    expect(ex.headers["x-cursor-team-id"]).toBeUndefined()
    expect(Object.hasOwn(ex.headers, "x-cursor-team-id")).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("/auth/poll sends only Content-Type", async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method, headers: init?.headers })
    if (String(url).includes("/auth/poll?")) return Response.json({ accessToken: tok1, refreshToken: "" })
    return Response.json({})
  }
  const hooks = await CursorAuthPlugin()
  const browser = hooks.auth.methods.find((m) => m.label === "Cursor (browser)")
  expect(browser).toBeDefined()
  const flow = await browser.authorize()
  const res = await flow.callback()
  expect(res.type).toBe("success")
  const poll = seen.find((r) => r.url.includes("/auth/poll?"))
  expect(poll).toBeDefined()
  expect(poll.headers).toEqual({ "Content-Type": "application/json" })
  expect(poll.headers["Authorization"]).toBeUndefined()
  expect(poll.headers["user-agent"]).toBeUndefined()
  expect(poll.headers["x-cursor-timezone"]).toBeUndefined()
  expect(poll.headers["Connect-Protocol-Version"]).toBeUndefined()
  expect(poll.headers["x-cursor-client-version"]).toBeUndefined()
  expect(poll.headers["x-cursor-client-type"]).toBeUndefined()
  expect(poll.headers["x-ghost-mode"]).toBeUndefined()
  expect(poll.headers["x-cursor-team-id"]).toBeUndefined()
  expect(Object.hasOwn(poll.headers, "Authorization")).toBe(false)
  expect(Object.hasOwn(poll.headers, "user-agent")).toBe(false)
  expect(Object.hasOwn(poll.headers, "x-cursor-timezone")).toBe(false)
  expect(Object.hasOwn(poll.headers, "Connect-Protocol-Version")).toBe(false)
  expect(Object.hasOwn(poll.headers, "x-cursor-client-version")).toBe(false)
  expect(Object.hasOwn(poll.headers, "x-cursor-client-type")).toBe(false)
  expect(Object.hasOwn(poll.headers, "x-ghost-mode")).toBe(false)
  expect(Object.hasOwn(poll.headers, "x-cursor-team-id")).toBe(false)
})

test("/auth/poll keeps sending only Content-Type across retries even when cli-config has an active team", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cursor-poll-team-"))
  try {
    await writeFile(join(dir, "cli-config.json"), JSON.stringify({ authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } }))
    process.env.CURSOR_CONFIG_DIR = dir
    _internal.expireTeam()
    const seen = []
    let polls = 0
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), headers: init?.headers })
      if (String(url).includes("/auth/poll?")) {
        if (++polls === 1) return new Response("", { status: 404 })
        return Response.json({ accessToken: tok1, refreshToken: "ref" })
      }
      if (String(url).endsWith("/GetMe")) return Response.json({ email: "a@b.c" })
      if (String(url).endsWith("/GetPlanInfo")) return Response.json({ planInfo: { planName: "Teams" } })
      return Response.json({})
    }
    const hooks = await CursorAuthPlugin()
    const browser = hooks.auth.methods.find((m) => m.label === "Cursor (browser)")
    const flow = await browser.authorize()
    const res = await flow.callback()
    expect(res).toMatchObject({ type: "success", access: tok1, refresh: "ref", accountId: "a@b.c", plan: "Teams" })
    const pollCalls = seen.filter((r) => r.url.includes("/auth/poll?"))
    expect(pollCalls).toHaveLength(2)
    for (const poll of pollCalls) {
      expect(poll.headers).toEqual({ "Content-Type": "application/json" })
      expect(Object.hasOwn(poll.headers, "x-cursor-client-version")).toBe(false)
      expect(Object.hasOwn(poll.headers, "x-cursor-client-type")).toBe(false)
      expect(Object.hasOwn(poll.headers, "x-cursor-team-id")).toBe(false)
    }
    const me = seen.find((r) => r.url.endsWith("/GetMe"))
    expect(me).toBeDefined()
    expect(me.headers["x-cursor-team-id"]).toBe("42")
    expect(me.headers["x-cursor-client-type"]).toBe("cli")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// usage-summary answers for the account's default web team unless the team
// rides in the query (plugins#2951). An Enterprise account in two teams had
// its card read from the other team's spend and showed as used up.
const SUMMARY = "https://cursor.com/api/usage-summary"
async function enterpriseCard(configContent) {
  const dir = await mkdtemp(join(tmpdir(), "cursor-team-"))
  try {
    await writeFile(join(dir, "cli-config.json"), JSON.stringify(configContent))
    process.env.CURSOR_CONFIG_DIR = dir
    _internal.expireTeam()
    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), method: init.method, headers: init.headers })
      if (String(url) === PLAN) return Response.json({ planInfo: { planName: "Enterprise" } })
      if (String(url).startsWith(SUMMARY)) {
        return Response.json({
          membershipType: "enterprise",
          individualUsage: { overall: { enabled: true, used: 8153, limit: 25000 } },
          teamUsage: { onDemand: { enabled: false, used: 0, limit: 0 } },
        })
      }
      return Response.json({ billingCycleEnd: "1792833042000" })
    }
    const hooks = await CursorAuthPlugin()
    const u = await hooks.auth.usage(async () => auth1, { models: {} })
    return { u, asked: seen.filter((r) => r.url.startsWith(SUMMARY)).map((r) => r.url) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("the enterprise allowance is read for the team requests are billed to", async () => {
  const { u, asked } = await enterpriseCard({ authInfo: { authId: "auth0|user_abc", activeTeamId: 42 } })
  expect(asked).toEqual([SUMMARY + "?teamId=42"])
  expect(u.windows[0]).toMatchObject({ name: "Enterprise", display: "$81.53 / $250.00", amount: 81.53, limit: 250 })
})

test("without a team in cli-config, the enterprise allowance is asked as before", async () => {
  const { u, asked } = await enterpriseCard({ authInfo: { authId: "auth0|user_abc" } })
  expect(asked).toEqual([SUMMARY])
  expect(u.windows[0]).toMatchObject({ name: "Enterprise", display: "$81.53 / $250.00" })
})
