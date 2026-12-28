// A reply that can't be read is "unknown", not a sign-in gone (plugins#2071):
// a 502 page or a cut-off body keeps the account's sign-in, and only a clear
// refusal (Xiaomi's sign-in page, or the server's 401) asks for a new one.
// The MiMo server and account.xiaomi.com are one local fake, reached by the
// real fetch; nothing here leaves this computer.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { createServer } from "node:http"
import { MimoAuthPlugin } from "./index.mjs"

const real = globalThis.fetch
let server, port, fake

// what the fake answers; each test sets the parts it is about
const plain = () => ({
  passToken: "pt-good", // the one account.xiaomi.com takes
  me: null, // overrides /api/user/xiaomi/me once signed on: (res) => void
  pages: {}, // overrides a page: path -> (res) => void
  signOns: 0, // passes through /sts
  hits: [],
})

const html502 = (res) => {
  res.writeHead(502, { "Content-Type": "text/html" })
  res.end("<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>")
}
// a JSON reply whose connection drops partway: the header promises more
const dropped = (res) => {
  res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "200" })
  res.write('{"code":0,"data":{"userId":"4')
  setTimeout(() => res.socket.destroy(), 10)
}
// a JSON reply cut short by whatever sent it, complete as HTTP
const cutShort = (res) => {
  res.writeHead(200, { "Content-Type": "application/json" })
  res.end('{"code":0,"data":{"perc')
}

const cookiesOf = (req) => Object.fromEntries(String(req.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]))

beforeEach(async () => {
  fake = plain()
  server = createServer((req, res) => {
    const u = new URL(req.url, "http://x")
    const c = cookiesOf(req)
    fake.hits.push(u.pathname)
    const self = `http://127.0.0.1:${port}`
    // account.xiaomi.com, reached through fetch below
    if (u.pathname === "/xiaomi/pass/serviceLogin") {
      if (c.passToken === fake.passToken) {
        res.writeHead(302, { Location: u.searchParams.get("callback") })
        return res.end()
      }
      res.writeHead(200, { "Content-Type": "text/html" })
      return res.end("<html><title>Xiaomi Account</title><body>Sign in</body></html>")
    }
    if (u.pathname === "/api/sts") {
      fake.signOns++
      res.writeHead(302, { Location: `${self}/api/user/xiaomi/me`, "Set-Cookie": `serviceToken=st-${fake.signOns}; Path=/` })
      return res.end()
    }
    const signed = c.serviceToken?.startsWith("st-")
    if (!signed) {
      // no session (or a stale one): off to Xiaomi's sign-in, as the server does
      const q = new URLSearchParams({ sid: "mimosgp", callback: `${self}/api/sts` })
      res.writeHead(302, { Location: `https://account.xiaomi.com/pass/serviceLogin?${q}` })
      return res.end()
    }
    if (u.pathname === "/api/user/xiaomi/me") {
      if (fake.me) return fake.me(res)
      res.writeHead(200, { "Content-Type": "application/json" })
      return res.end(JSON.stringify({ code: 0, data: { userId: "42" } }))
    }
    if (fake.pages[u.pathname]) return fake.pages[u.pathname](res)
    res.writeHead(200, { "Content-Type": "application/json" })
    if (u.pathname === "/api/user/xiaomi/subscription/self") return res.end(JSON.stringify({ code: 0, data: { current: { title: "MiMo 高阶" } } }))
    if (u.pathname === "/api/user/usage") return res.end(JSON.stringify({ code: 0, data: { percent: 70, resetDate: "2026-10-05" } }))
    if (u.pathname === "/api/route/chat/completions") return res.end(JSON.stringify({ choices: [] }))
    res.end(JSON.stringify({ code: 404 }))
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  port = server.address().port
  // account.xiaomi.com is the fake's /xiaomi; the open platform has no
  // Token Plan to read; anything else would be the network
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.host === "account.xiaomi.com") return real(`http://127.0.0.1:${port}/xiaomi${u.pathname}${u.search}`, init)
    if (u.host === "platform.xiaomimimo.com") return new Response('{"code":401}', { status: 401 })
    if (u.host !== `127.0.0.1:${port}`) throw new Error(`test reached the network: ${u.host}`)
    return real(url, init)
  }
})

afterEach(async () => {
  globalThis.fetch = real
  server.closeAllConnections?.()
  await new Promise((r) => server.close(r))
})

const BASE = () => `http://127.0.0.1:${port}/api`
// the account as saved: a session (unless none), expiring at expires
const account = (expires, cookies = { serviceToken: "st-0", userId: "42" }) => ({
  type: "oauth",
  refresh: JSON.stringify({ userId: "42", passToken: "pt-good", deviceId: "pc_1", region: "SGP", base: BASE() }),
  access: JSON.stringify(cookies),
  expires,
  accountId: "42",
})

// the plugin, and what it saved; usage(auth) reads the store as magpie's
// does, auth until the plugin saves another
async function plugin() {
  const saves = []
  let store
  const hooks = await MimoAuthPlugin({ client: { auth: { set: async ({ body }) => saves.push((store = body)) } } })
  const usage = (auth) => {
    store = auth
    return hooks.auth.usage(async () => store)
  }
  return { hooks, saves, usage }
}

const chat = async (hooks, auth) => {
  const l = await hooks.auth.loader(async () => auth)
  return l.fetch(l.baseURL + "/chat/completions", { method: "POST", body: '{"model":"mimo-pro","messages":[]}' })
}

// ---- signing on again (session) ---------------------------------------------

for (const [name, me, said] of [
  ["a 502 page", html502, /502 Bad Gateway/],
  ["a JSON body cut short", cutShort, /^Xiaomi MiMo sign-in: 200 OK: \{"code":0/],
  ["a connection dropped mid-body", dropped, /^Xiaomi MiMo sign-in: /],
]) {
  test(`${name} from the server after the sign-on keeps the sign-in`, async () => {
    fake.me = me
    const { hooks, saves, usage } = await plugin()

    // magpie's auth.refresh: a plain failure, not signIn expired
    const e = await hooks.auth.refresh(account(Date.now() + 60_000)).catch((e) => e)
    expect(e).toBeInstanceOf(Error)
    expect(e.signIn).toBeUndefined()
    expect(e.message).toMatch(said)
    expect(e.message).not.toContain("sign in again")

    // a request with the day-old session in hand goes on with it, unmarked
    let res = await chat(hooks, account(0))
    expect(res.status).toBe(200)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")

    // with no session to fall back on, the request fails as a thrown fetch
    // (magpie's 502, the account unmarked), not the expired 502
    await expect(chat(hooks, account(0, {}))).rejects.toThrow(said)

    // usage: the error, the sign-in kept
    const u = await usage(account(0, {}))
    expect(u.signIn).toBe("kept")
    expect(u.error).toMatch(said)
    expect(saves).toEqual([])
    expect(fake.signOns).toBeGreaterThan(0) // the passToken itself was taken every time
  })
}

test("a 502 page from account.xiaomi.com keeps the sign-in", async () => {
  const { hooks } = await plugin()
  // account.xiaomi.com answering 502 in place of its sign-in page
  const was = globalThis.fetch
  globalThis.fetch = async (url, init) => (new URL(String(url)).host === "account.xiaomi.com" ? new Response("<html>502 Bad Gateway</html>", { status: 502 }) : was(url, init))
  const e = await hooks.auth.refresh(account(Date.now() + 60_000)).catch((e) => e)
  expect(e.signIn).toBeUndefined()
  expect(e.message).toBe("Xiaomi MiMo sign-in: account.xiaomi.com answered 502 Bad Gateway")
})

test("a passToken Xiaomi refuses (its sign-in page) asks for a new sign-in everywhere", async () => {
  fake.passToken = "pt-new" // the saved pt-good no longer signs on
  const { hooks, usage } = await plugin()

  const e = await hooks.auth.refresh(account(Date.now() + 60_000)).catch((e) => e)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("sign in again")

  const res = await chat(hooks, account(0))
  expect(res.status).toBe(502)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  expect((await res.json()).error.message).toBe("42: the Xiaomi MiMo sign-in has expired — sign in again")

  expect(await usage(account(0, {}))).toEqual({ error: "42: the Xiaomi MiMo sign-in has expired — sign in again", signIn: "expired" })
  expect(fake.signOns).toBe(0)
})

test("the server's 401 after the sign-on asks for a new sign-in", async () => {
  fake.me = (res) => {
    res.writeHead(401, { "Content-Type": "application/json" })
    res.end('{"code":401,"msg":"未登录"}')
  }
  const { hooks } = await plugin()
  const e = await hooks.auth.refresh(account(Date.now() + 60_000)).catch((e) => e)
  expect(e.signIn).toBe("expired")
})

test("any other code from the server is its word, the sign-in kept", async () => {
  fake.me = (res) => {
    res.writeHead(500, { "Content-Type": "application/json" })
    res.end('{"code":500,"msg":"系统繁忙"}')
  }
  const { hooks } = await plugin()
  const e = await hooks.auth.refresh(account(Date.now() + 60_000)).catch((e) => e)
  expect(e.signIn).toBeUndefined()
  expect(e.message).toBe("Xiaomi MiMo sign-in: 系统繁忙")
})

// ---- the account's pages (usage) --------------------------------------------

for (const [name, page, said] of [
  ["a 502 page", html502, "Xiaomi MiMo /user/xiaomi/subscription/self: 502 Bad Gateway"],
  ["a JSON body cut short", cutShort, /^Xiaomi MiMo \/user\/xiaomi\/subscription\/self: 200 OK: \{"code":0/],
  ["a connection dropped mid-body", dropped, /./],
]) {
  test(`${name} for the plan's page keeps the sign-in, not signing on again`, async () => {
    fake.pages["/api/user/xiaomi/subscription/self"] = page
    const { usage } = await plugin()
    const u = await usage(account(Date.now() + 3_600_000, { serviceToken: "st-0" }))
    expect(u.signIn).toBe("kept")
    if (typeof said === "string") expect(u.error).toBe(said)
    else expect(u.error).toMatch(said)
    expect(fake.signOns).toBe(0)
  })
}

test("a page that sends a stale session to Xiaomi's sign-in signs on again; refused there, the sign-in has expired", async () => {
  // a stale session: the server sends it to sign in, the passToken signs on
  let { usage, saves } = await plugin()
  let u = await usage(account(Date.now() + 3_600_000, { serviceToken: "stale" }))
  expect(u).toEqual({ plan: "MiMo 高阶", windows: [{ name: "7 days", used: 30, span: 604800, resetsAt: "2026-10-04T16:00:00.000Z" }], signIn: "renewed" })
  expect(fake.signOns).toBe(1)
  expect(saves.map((a) => JSON.parse(a.access))).toEqual([{ serviceToken: "st-1" }])

  // the same, with the passToken refused too
  fake.passToken = "pt-new"
  ;({ usage } = await plugin())
  u = await usage(account(Date.now() + 3_600_000, { serviceToken: "stale" }))
  expect(u).toEqual({ error: "42: the Xiaomi MiMo sign-in has expired — sign in again", signIn: "expired" })
})

test("a page's 401, twice with a session just signed on, has the sign-in expired", async () => {
  fake.pages["/api/user/xiaomi/subscription/self"] = (res) => {
    res.writeHead(401, { "Content-Type": "application/json" })
    res.end('{"code":401,"msg":"未登录"}')
  }
  const { usage } = await plugin()
  const u = await usage(account(Date.now() + 3_600_000, { serviceToken: "st-0" }))
  expect(u).toEqual({ error: "42: the Xiaomi MiMo sign-in has expired — sign in again", signIn: "expired" })
  expect(fake.signOns).toBe(1)
})
