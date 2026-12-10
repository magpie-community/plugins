// client.auth.lock: a renewal inside a request is made holding magpie's
// renewal lock of the account, and a sign-in another host renewed and
// saved meanwhile is taken, not spent again. A refresh token is spent once
// and a spent one coming again ends the sign-in (plugins#332).
import { afterEach, beforeAll, expect, test } from "bun:test"

// two hosts of one magpie: the same plugin loaded twice, sharing nothing
// but Qoder, the stored sign-in and the lock
let hostA, hostB
beforeAll(async () => {
  hostA = await import("./index.mjs?host=a")
  hostB = await import("./index.mjs?host=b")
  // a refused refresh waits for another process's save: not long here
  for (const h of [hostA, hostB]) h._internal.settleMs = [5, 5]
})
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } })

const SITES = [
  { name: "qoder", plugin: (h) => h.QoderAuthPlugin, openapi: "openapi.qoder.sh" },
  { name: "qoder-cn", plugin: (h) => h.QoderCNAuthPlugin, openapi: "openapi.qoder.com.cn" },
]

const account = (over = {}) => ({
  type: "oauth",
  access: "jt-1",
  refresh: "jrt-1",
  expires: Date.now() + 60_000, // within the lead: a request renews it
  accountId: "one@x",
  uid: "u1",
  machineId: "m1",
  deviceToken: "dt-1",
  deviceRefresh: "drt-1",
  ...over,
})

// qoder rotates the job refresh token on each use, and a spent one coming
// again ends the sign-in: every token it gave stops working. Any other call
// (the chat) is a 500, enough for a request's refresh.
function qoder(site, gate) {
  const v = { live: "jrt-1", n: 0, revoked: false, spent: [] }
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.host === site.openapi && u.pathname === "/api/v1/jobToken/refresh") {
      const r = JSON.parse(init.body).refresh_token
      v.spent.push(r)
      if (gate) await gate
      if (v.revoked || r !== v.live) {
        v.revoked = true
        return new Response("", { status: 401 })
      }
      v.n++
      v.live = `jrt-${v.n + 1}`
      return json({ token: `jt-${v.n + 1}`, refresh_token: v.live, expires_in: 3_600_000 })
    }
    return new Response("", { status: 500 })
  }
  return v
}

// magpie's side: plugin-auth.json and the account's renewal lock, shared
// by every host
function magpie(site) {
  const m = { stored: account(), sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    auth: {
      set: async ({ path, body }) => {
        expect(path.id).toBe(site.name)
        m.sets++
        m.stored = body
      },
      lock: async (opts, fn) => {
        expect(opts.path.id).toBe(site.name)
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
  return m
}

const chat = { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) }
// send makes one request on host, whose getAuth gives the sign-in as it
// was read when the request began
async function send(site, host, client, seen) {
  const hooks = await site.plugin(host)({ client })
  const opts = await hooks.auth.loader(async () => ({ ...seen }))
  return opts.fetch("https://x/chat/completions", chat)
}

for (const site of SITES) {
  test(`${site.name}: two hosts renewing one sign-in in requests spend its refresh token once`, async () => {
    let open
    const v = qoder(site, new Promise((ok) => (open = ok)))
    const m = magpie(site)
    const seen = { ...m.stored }
    const a = send(site, hostA, m.client(), seen)
    const b = send(site, hostB, m.client(), seen)
    await new Promise((ok) => setTimeout(ok, 20))
    open()
    await Promise.all([a, b])
    expect(v.spent).toEqual(["jrt-1"])
    expect(v.revoked).toBe(false)
    expect(m.stored).toMatchObject({ access: "jt-2", refresh: "jrt-2" })
    expect(m.sets).toBe(1)
  })

  test(`${site.name}: a magpie without the lock answers with a stub that never runs fn: the renewal is made as before`, async () => {
    const v = qoder(site)
    const sets = []
    // a client proxy answers every method it lacks this way
    const client = { auth: { set: async ({ body }) => sets.push(body), lock: async () => ({ data: undefined }) } }
    await send(site, hostA, client, account())
    expect(v.spent).toEqual(["jrt-1"])
    expect(sets.map((s) => s.refresh)).toEqual(["jrt-2"])
  })

  test(`${site.name}: a lock that fails before fn runs leaves the renewal as before`, async () => {
    const v = qoder(site)
    const sets = []
    const client = { auth: { set: async ({ body }) => sets.push(body), lock: async () => { throw new Error("no such route") } } }
    await send(site, hostB, client, account())
    expect(v.spent).toEqual(["jrt-1"])
    expect(sets.map((s) => s.refresh)).toEqual(["jrt-2"])
  })

  test(`${site.name}: a sign-in still live takes no lock`, async () => {
    const v = qoder(site)
    const m = magpie(site)
    await send(site, hostA, m.client(), account({ expires: Date.now() + 3_600_000 }))
    expect(v.spent).toEqual([])
    expect(m.locks).toBe(0)
  })

  // magpie calls auth.refresh holding the account's lock, and the hook
  // waits on the plugin's own lock: a request must never hold that one while
  // it waits on magpie's, or neither ever ends
  test(`${site.name}: a request waiting on magpie's lock while magpie's renewal holds it ends, the token spent once`, async () => {
    const v = qoder(site)
    const m = magpie(site)
    const client = m.client()
    const hooks = await site.plugin(hostB)({ client })
    const opts = await hooks.auth.loader(async () => account())
    let req
    await client.auth.lock({ path: { id: site.name } }, async () => {
      req = opts.fetch("https://x/chat/completions", chat)
      await new Promise((ok) => setTimeout(ok, 20))
      const got = await Promise.race([hooks.auth.refresh(account(), { id: site.name }), new Promise((ok) => setTimeout(() => ok("stuck"), 2000))])
      expect(got).not.toBe("stuck")
      // magpie saves what the hook gave before it lets the lock go
      m.stored = { ...m.stored, ...got }
    })
    await req
    expect(v.spent).toEqual(["jrt-1"])
    expect(v.revoked).toBe(false)
  })

  test(`${site.name}: magpie's own renewal (auth.refresh) takes no lock of the plugin's`, async () => {
    const v = qoder(site)
    const m = magpie(site)
    const hooks = await site.plugin(hostA)({ client: m.client() })
    const got = await hooks.auth.refresh(account(), { id: site.name })
    expect(got).toMatchObject({ refresh: "jrt-2" })
    expect(v.spent).toEqual(["jrt-1"])
    expect(m.locks).toBe(0)
    expect(m.sets).toBe(0)
  })
}
