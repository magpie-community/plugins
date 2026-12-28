// A renewal that cannot reach the vendor must not cost the sign-in: the
// request never left, so the stored refresh token was not spent and is still
// good, while a headless recovery on the same broken route (a proxy that is
// down, a VPN that just switched) only stalls the request for half a minute.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { SenseNovaAuthPlugin, _internal } from "./index.mjs"
import { ENDPOINTS, TOKEN_TIMEOUT_MS, refreshTokens } from "./lib/protocol.mjs"

afterEach(() => {})

// a loopback port nothing listens on: the connection is refused before the
// request leaves, as a proxy that is down refuses it
async function closedOrigin() {
  const { createServer } = await import("node:net")
  const srv = createServer()
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok))
  const { port } = srv.address()
  await new Promise((ok) => srv.close(ok))
  return `http://127.0.0.1:${port}`
}

async function offRoute(fn) {
  const console_ = ENDPOINTS.console
  ENDPOINTS.console = await closedOrigin()
  try {
    return await fn()
  } finally {
    ENDPOINTS.console = console_
  }
}

test("a token exchange is given a minute to answer, so a slow route cannot abort it part-way", () => {
  expect(TOKEN_TIMEOUT_MS).toBe(60_000)
})

test("a renewal that never reached the vendor is unspent", async () => {
  const e = await offRoute(() => refreshTokens("r1").catch((x) => x))
  expect(e.message).toContain("token endpoint")
  expect(e.unspent).toBe(true)
})

test("a renewal that could not connect launches no browser and keeps the sign-in", async () => {
  const sealed = (v) => _internal.seal(v, { log() {} })
  const stored = {
    type: "oauth",
    access: await sealed("access"),
    refresh: await sealed("r1"),
    expires: Date.now() + 1000,
    tokenHost: "browser",
    accountId: "a",
    uid: "u",
    browserSession: await sealed(JSON.stringify([
      { name: "oauth2_authentication_session", value: "s", domain: "platform.sensenova.cn", path: "/" },
    ])),
  }
  const launches = []
  const start = _internal.startLoginCapture
  _internal.startLoginCapture = async () => {
    launches.push(1)
    return null
  }
  try {
    const p = await SenseNovaAuthPlugin({ client: { auth: { set: async () => {} } } })
    const began = Date.now()
    const e = await offRoute(() => p.auth.refresh(stored).catch((x) => x))
    expect(launches).toEqual([])
    expect(e.message).toContain("token endpoint")
    expect(e.dead).toBeFalsy()
    expect(e.signIn).toBeUndefined()
    expect(Date.now() - began).toBeLessThan(5000)
  } finally {
    _internal.startLoginCapture = start
  }
})
