// client.auth.lock: a renewal inside a request (or a usage read) is made
// holding magpie's renewal lock of the account, and a sign-in another host
// renewed and saved meanwhile is taken, not spent again. WorkOS spends a
// refresh token once; one spent twice signs the account out (plugins#332).
import { afterEach, expect, test } from "bun:test"

// two hosts of one magpie: the plugin loaded twice, sharing nothing but the
// vendor, the stored sign-in and the lock
const hostA = await import("./index.mjs?host=a")
const hostB = await import("./index.mjs?host=b")

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const jwt = (n) => "h." + Buffer.from(JSON.stringify({ exp: Math.floor((Date.now() + 3_600_000) / 1000), n })).toString("base64url") + ".s"
const CHAT = "https://api.factory.ai/api/llm/o/v1/responses"

// vendor is WorkOS and Factory: the refresh token rotates on each use, and
// a spent one coming again revokes the sign-in, every token it gave too
function vendor(gate) {
  const v = { live: "r1", access: "tok-old", n: 0, revoked: false, spent: [], chats: [] }
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith("/authenticate")) {
      const r = new URLSearchParams(String(init?.body ?? "")).get("refresh_token")
      v.spent.push(r)
      if (gate) await gate
      if (v.revoked || r !== v.live) {
        v.revoked = true
        return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Refresh token already exchanged." }), { status: 400 })
      }
      v.n++
      v.live = `r${v.n + 1}`
      v.access = jwt(v.n)
      return new Response(JSON.stringify({ access_token: v.access, refresh_token: v.live }))
    }
    const bearer = new Headers(init?.headers).get("authorization")
    if (u.pathname.endsWith("/whoami")) return new Response(JSON.stringify({ orgId: "fac_A", region: "" }))
    v.chats.push(bearer)
    if (v.revoked || bearer !== "Bearer " + v.access) return new Response(JSON.stringify({ detail: "invalid token" }), { status: 401 })
    return new Response("{}", { status: 200 })
  }
  return v
}

const due = () => ({ type: "oauth", access: "tok-old", refresh: "r1", expires: Date.now() + 60_000, accountId: "ada", activeOrganizationId: "fac_A", region: "", premBaseHost: "" })

// magpie: plugin-auth.json and the account's renewal lock, shared by every
// host
function magpie() {
  const m = { stored: due(), sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    auth: {
      set: async ({ path, body }) => {
        expect(path.id).toBe("factory")
        m.sets++
        m.stored = { ...body }
      },
      lock: async (opts, fn) => {
        expect(opts.path.id).toBe("factory")
        m.locks++
        const prev = tail
        let release
        tail = new Promise((ok) => (release = ok))
        await prev
        try {
          return await fn({ ...m.stored })
        } finally {
          release()
        }
      },
    },
  })
  m.getAuth = async () => ({ ...m.stored })
  return m
}

async function send(host, client, getAuth) {
  const hooks = await host.FactoryAuthPlugin({ client })
  const l = await hooks.auth.loader(getAuth)
  return l.fetch(CHAT, { method: "POST", body: "{}" })
}

test("two hosts renewing one sign-in in requests spend its refresh token once", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  const a = send(hostA, m.client(), m.getAuth)
  const b = send(hostB, m.client(), m.getAuth)
  await new Promise((ok) => setTimeout(ok, 30))
  open()
  const [ra, rb] = await Promise.all([a, b])
  expect(v.spent).toEqual(["r1"])
  expect(v.revoked).toBe(false)
  expect(ra.status).toBe(200)
  expect(rb.status).toBe(200)
  expect(new Set(v.chats)).toEqual(new Set(["Bearer " + v.access]))
  expect(m.stored.refresh).toBe("r2")
  expect(m.sets).toBe(1)
})

test("a fresh sign-in takes no lock", async () => {
  const v = vendor()
  const m = magpie()
  m.stored = { ...due(), access: (v.access = jwt(0)), expires: Date.now() + 3_600_000 }
  const res = await send(hostA, m.client(), m.getAuth)
  expect(res.status).toBe(200)
  expect(v.spent).toEqual([])
  expect(m.locks).toBe(0)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const v = vendor()
  let auth = due()
  const sets = []
  const client = { auth: { set: async ({ body }) => (sets.push(body), (auth = body)), lock: async () => ({ data: undefined }) } }
  const res = await send(hostA, client, async () => auth)
  expect(res.status).toBe(200)
  expect(v.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
  expect(sets[0].refresh).toBe("r2")
})

test("a lock that fails before fn runs renews nothing", async () => {
  const v = vendor()
  let auth = due()
  const sets = []
  const client = { auth: { set: async ({ body }) => (sets.push(body), (auth = body)), lock: async () => { throw new Error("no such route") } } }
  // a failed renewal, as a network error is: thrown, the sign-in kept
  await expect(send(hostB, client, async () => auth)).rejects.toThrow("no such route")
  expect(auth.refresh).toBe("r1")
  expect(v.spent).toEqual([])
  expect(sets.length).toBe(0)
})

test("magpie's own renewal (auth.refresh) takes no lock of the plugin's", async () => {
  const v = vendor()
  const m = magpie()
  const hooks = await hostA.FactoryAuthPlugin({ client: m.client() })
  const got = await hooks.auth.refresh(due(), "factory")
  expect(got.refresh).toBe("r2")
  expect(v.spent).toEqual(["r1"])
  expect(m.locks).toBe(0)
  expect(m.sets).toBe(0)
})

test("magpie's renewal, holding the account's lock, and a request waiting on it spend the token once", async () => {
  const v = vendor()
  const m = magpie()
  const client = m.client()
  const hooks = await hostA.FactoryAuthPlugin({ client })
  const l = await hooks.auth.loader(m.getAuth)
  // magpie's renewLocked: the lock held while the hook runs, what it gives
  // saved. The hook is called once the request waits on the lock: a
  // request holding the plugin's own lock meanwhile would never let it in.
  let req
  const hook = client.auth.lock({ path: { id: "factory" } }, async (stored) => {
    req = l.fetch(CHAT, { method: "POST", body: "{}" })
    for (let i = 0; i < 200 && m.locks < 2; i++) await new Promise((ok) => setTimeout(ok, 5))
    expect(m.locks).toBe(2)
    const got = await hooks.auth.refresh(stored, "factory")
    m.stored = { ...m.stored, ...got }
  })
  await hook
  const res = await req
  expect(res.status).toBe(200)
  expect(v.spent).toEqual(["r1"])
}, 5000)

// a host whose read of plugin-auth.json lags (getAuth) still takes what the
// lock read: the sign-in as saved now
test("a request whose own read is behind takes the sign-in the lock read", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  const seen = m.stored
  const a = send(hostA, m.client(), async () => ({ ...seen }))
  const b = send(hostB, m.client(), async () => ({ ...seen }))
  await new Promise((ok) => setTimeout(ok, 30))
  open()
  const [ra, rb] = await Promise.all([a, b])
  expect(v.spent).toEqual(["r1"])
  expect(ra.status).toBe(200)
  expect(rb.status).toBe(200)
})
