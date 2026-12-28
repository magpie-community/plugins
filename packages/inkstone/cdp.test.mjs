import "./nonet.mjs"
import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openBrowser } from "./browser-runtime.mjs"
import { InkStoneAuthPlugin } from "./index.mjs"
import { requireBrowser } from "./lib/browser.mjs"
import { ENDPOINTS } from "./lib/protocol.mjs"
import { jwtOf, ok } from "./fake.mjs"

const chromium = process.env.BROWSER_TEST
const real = test.skipIf(!chromium)
const soon = Math.floor(Date.now() / 1000) + 300
const later = Math.floor(Date.now() / 1000) + 3600
const a = jwtOf({ exp: soon, jti: "a" })
const aNew = jwtOf({ exp: later, jti: "a-new" })
const b = jwtOf({ exp: soon, jti: "b" })
const bNew = jwtOf({ exp: later, jti: "b-new" })
const accounts = new Map([
  [a, { name: "张三", phone: "12345678901" }],
  [aNew, { name: "张三", phone: "12345678901" }],
  [b, { name: "张三", phone: "12345678902" }],
  [bNew, { name: "张三", phone: "12345678902" }],
])

async function withBrowser(run) {
  const dir = mkdtempSync(join(tmpdir(), "inkstone-cdp-"))
  const previous = { ...ENDPOINTS }
  const old = process.env.INKSTONE_BROWSER_CDP
  const site = { login: "", visits: [] }
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/token-plan/home") {
        const cookie = req.headers.get("cookie")
        site.visits.push(cookie)
        const token = site.login || (cookie === `uaa-token=${a}` ? aNew : cookie === `uaa-token=${b}` ? bNew : "")
        const headers = token ? { "set-cookie": `uaa-token=${token}; Path=/` } : {}
        return new Response("console", { headers })
      }
      if (path === "/v1/models") return Response.json({ data: [] })
      const user = accounts.get(req.headers.get("authorization")?.slice(7))
      if (!user) return new Response(null, { status: 401 })
      if (path === "/api/tokenplan/v1/users/validate") return ok(user)
      return new Response(null, { status: 404 })
    },
  })
  ENDPOINTS.console = server.url.origin
  ENDPOINTS.api = `${server.url.origin}/v1`
  let runtime
  async function start() {
    await runtime?.close()
    runtime = await openBrowser({
      browser: ["1", "true"].includes(chromium) ? requireBrowser() : chromium,
      profile: dir, headless: true,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    })
    const port = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]
    process.env.INKSTONE_BROWSER_CDP = `http://127.0.0.1:${port}`
    return runtime
  }
  try {
    await run({ site, start, dir })
  } finally {
    if (old === undefined) delete process.env.INKSTONE_BROWSER_CDP
    else process.env.INKSTONE_BROWSER_CDP = old
    Object.assign(ENDPOINTS, previous)
    server.stop(true)
    await runtime?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const contexts = async (runtime) => (await runtime.send("Target.getBrowserContexts")).browserContextIds.sort()
const jar = async (runtime, browserContextId) => (await runtime.send("Storage.getCookies", { browserContextId })).cookies.map(c => c.value)
async function login(site, token) {
  site.login = token
  const { auth } = await InkStoneAuthPlugin({}, { browser: "/missing/inkstone-browser", loginTimeoutMs: 3000 })
  const flow = await auth.methods[1].authorize({ apiKey: "sk-reused" })
  expect(flow).toMatchObject({ opened: true, method: "auto" })
  return flow.callback()
}

real("CDP sign-ins with the same display name and pasted key keep separate console sessions", async () => {
  await withBrowser(async ({ site, start }) => {
    const runtime = await start()
    await runtime.send("Storage.setCookies", { cookies: [{ name: "uaa-token", value: "default-sentinel", url: ENDPOINTS.console }] })
    const first = await login(site, a)
    const second = await login(site, b)
    expect(first).toMatchObject({ type: "success", access: "sk-reused", uaaToken: a })
    expect(second).toMatchObject({ type: "success", access: "sk-reused", uaaToken: b })
    expect(first.accountId).not.toBe(second.accountId)
    const ids = [first, second].map(account => {
      expect(account.metadata).toEqual({ browserContextId: expect.any(String) })
      return account.metadata.browserContextId
    })
    expect(ids[0]).not.toBe(ids[1])
    expect(await contexts(runtime)).toEqual([...ids].sort())
    expect(await jar(runtime, ids[0])).toEqual([a])
    expect(await jar(runtime, ids[1])).toEqual([b])
    expect(site.visits).toEqual([null, null])
    expect((await runtime.cookies()).map(c => c.value)).toEqual(["default-sentinel"])
  })
}, 30_000)

real("a restart restores both InkStone accounts and rejects a different user with the same display name", async () => {
  await withBrowser(async ({ site, start, dir }) => {
    await start()
    const first = { ...await login(site, a), type: "oauth" }
    const second = { ...await login(site, b), type: "oauth" }
    const runtime = await start()
    const store = account => join(dir, `${account.accountId}.json`)
    const client = { auth: { set: async ({ body }) => writeFileSync(store(body), JSON.stringify(body)) } }
    const plugin = () => InkStoneAuthPlugin({ client }, { loginTimeoutMs: 3000 })
    for (const token of [bNew, "unrecognized"]) {
      site.login = token
      const { auth } = await plugin()
      await auth.usage(async () => first)
      expect(await contexts(runtime)).toEqual([])
      expect(existsSync(store(first))).toBe(false)
    }
    site.login = ""
    const { auth } = await plugin()
    await Promise.all([first, second].map(async account => {
      await auth.usage(async () => account)
    }))
    expect(await contexts(runtime)).toHaveLength(2)
    expect(site.visits.slice(-2).sort()).toEqual([`uaa-token=${a}`, `uaa-token=${b}`].sort())
    for (const [account, token] of [[first, aNew], [second, bNew]]) {
      const saved = JSON.parse(readFileSync(store(account), "utf8"))
      expect(saved.metadata.browserContextId).not.toBe(account.metadata.browserContextId)
      expect(saved.uaaToken).toBe(token)
      expect(await jar(runtime, saved.metadata.browserContextId)).toEqual([token])
    }
    expect(await runtime.cookies()).toEqual([])
    delete process.env.INKSTONE_BROWSER_CDP
    const detached = await plugin()
    await detached.auth.usage(async () => first)
    expect(JSON.parse(readFileSync(store(first), "utf8")).uaaToken).toBe(aNew)
  })
}, 30_000)

real("an existing context renews without creating a replacement and a refused sign-in leaves no context", async () => {
  await withBrowser(async ({ site, start, dir }) => {
    const runtime = await start()
    expect((await login(site, "rejected")).type).toBe("failed")
    expect(await contexts(runtime)).toEqual([])
    const first = { ...await login(site, a), type: "oauth" }
    const second = { ...await login(site, b), type: "oauth" }
    site.login = ""
    const path = join(dir, "account.json")
    const client = { auth: { set: async ({ body }) => writeFileSync(path, JSON.stringify(body)) } }
    const { auth } = await InkStoneAuthPlugin({ client }, { loginTimeoutMs: 3000 })
    await auth.usage(async () => first)
    const saved = JSON.parse(readFileSync(path, "utf8"))
    expect(saved.metadata).toEqual(first.metadata)
    expect(saved.uaaToken).toBe(aNew)
    expect(await jar(runtime, second.metadata.browserContextId)).toEqual([b])
    expect(await contexts(runtime)).toHaveLength(2)
  })
}, 30_000)
