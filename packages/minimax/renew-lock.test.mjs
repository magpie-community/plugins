// client.auth.lock: a renewal inside a request is made holding magpie's
// renewal lock of the account, and a sign-in another host renewed and
// saved meanwhile is taken, not spent again. MiniMax spends a refresh
// token once, and the spent one asked again is invalid_grant, which signs
// the account out (plugins#332).
import "./nonet.mjs"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { json } from "./fake.mjs"

// two hosts of one magpie: the plugin loaded twice, sharing nothing but
// the vendor, the stored sign-in and the lock
let hostA, hostB
let server, v
beforeAll(async () => {
  hostA = await import("./index.mjs?host=a")
  hostB = await import("./index.mjs?host=b")
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => v.fetch(req) })
  const origin = `http://127.0.0.1:${server.port}`
  for (const h of [hostA, hostB]) {
    for (const s of Object.values(h._internal.SITES)) Object.assign(s, { account: origin, llm: origin, agent: origin, platform: origin, ...(s.agentFallback ? { agentFallback: origin } : {}) })
  }
})
afterAll(() => server?.stop(true))
afterEach(() => {
  for (const h of [hostA, hostB]) {
    h._internal.renewing.clear()
    h._internal.renewed.clear()
  }
})

// vendor rotates the refresh token on each use, and a spent one coming
// again revokes the sign-in: every token it gave stops working.
function vendor(gate) {
  const w = { live: "r1", access: "old", n: 0, revoked: false, spent: [], chats: [] }
  w.fetch = async (req) => {
    const url = new URL(req.url)
    if (url.pathname === "/oauth2/token") {
      const r = new URLSearchParams(await req.text()).get("refresh_token")
      w.spent.push(r)
      if (gate) await gate
      if (w.revoked || r !== w.live) {
        w.revoked = true
        return json({ error: "invalid_grant", error_description: "refresh token revoked" }, 400)
      }
      w.n++
      w.live = `r${w.n + 1}`
      w.access = `new${w.n}`
      return json({ access_token: w.access, refresh_token: w.live, token_type: "Bearer", expires_in: 3600 })
    }
    const bearer = req.headers.get("authorization")
    w.chats.push(bearer)
    if (w.revoked || bearer !== "Bearer " + w.access) return json({ error: { message: "token revoked" } }, 401)
    return json({ type: "message", content: [] })
  }
  v = w
  return w
}

const signIn = () => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 10_000, accountId: "a@example.com" })

// magpie's side: plugin-auth.json and the account's renewal lock, shared
// by every host
function magpie() {
  const m = { stored: signIn(), sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    auth: {
      set: async ({ body }) => {
        m.sets++
        m.stored = { ...body }
      },
      lock: async (opts, fn) => {
        expect(opts.path.id).toBe("minimax-code")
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

async function send(host, client, stored) {
  const hooks = await host.MiniMaxCodeAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => stored)
  return opts.fetch(opts.baseURL + "/messages", { method: "POST", headers: { "content-type": "application/json" }, body: '{"model":"MiniMax-M3","messages":[]}' })
}

test("two hosts renewing one sign-in in requests spend its refresh token once", async () => {
  let open
  const w = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  // each host read the sign-in before either renewed it
  const seen = { ...m.stored }
  const a = send(hostA, m.client(), { ...seen })
  const b = send(hostB, m.client(), { ...seen })
  await Bun.sleep(30)
  open()
  const [ra, rb] = await Promise.all([a, b])
  expect(w.spent).toEqual(["r1"])
  expect(w.revoked).toBe(false)
  expect(ra.status).toBe(200)
  expect(rb.status).toBe(200)
  expect(w.chats).toEqual(["Bearer new1", "Bearer new1"])
  expect(m.stored.refresh).toBe("r2")
  expect(m.sets).toBe(1)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const w = vendor()
  const sets = []
  // a client proxy answers every method it lacks this way
  const client = { auth: { set: async (x) => sets.push(x), lock: async () => ({ data: undefined }) } }
  const res = await send(hostA, client, signIn())
  expect(res.status).toBe(200)
  expect(w.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
  expect(sets[0].body.refresh).toBe("r2")
})

test("a lock that fails before fn runs leaves the renewal as before", async () => {
  const w = vendor()
  const sets = []
  const client = { auth: { set: async (x) => sets.push(x), lock: async () => { throw new Error("no such route") } } }
  const res = await send(hostB, client, signIn())
  expect(res.status).toBe(200)
  expect(w.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
})

test("magpie's own renewal (auth.refresh) takes no lock of the plugin's", async () => {
  const w = vendor()
  const m = magpie()
  const hooks = await hostA.MiniMaxCodeAuthPlugin({ client: m.client() })
  const got = await hooks.auth.refresh({ ...m.stored })
  expect(got.refresh).toBe("r2")
  expect(w.spent).toEqual(["r1"])
  expect(m.locks).toBe(0)
  expect(m.sets).toBe(0)
})
