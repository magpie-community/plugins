// client.auth.lock: a renewal inside a request is made holding magpie's
// renewal lock of the account, and a sign-in another host renewed and
// saved meanwhile is taken, not spent again. WorkBuddy spends a refresh
// token once and revokes the whole sign-in when it comes again (12153
// "refresh token revoked": plugins#332, plugins#2156, yetone/magpie#8763).
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

// two hosts of one magpie: the same plugin loaded twice, sharing nothing
// but the vendor, the stored sign-in and the lock
let hostA, hostB
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => homedir().startsWith(t))) throw new Error("run with HOME=$(mktemp -d) bun test")
  hostA = await import("./index.mjs?host=a")
  hostB = await import("./index.mjs?host=b")
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => {
  globalThis.fetch = offline
  for (const h of [hostA, hostB]) {
    h._internal.renewing.clear()
    h._internal.refusedRefresh.clear()
    h._internal.renewed.clear()
    h._internal.aheadHeld.clear()
    h._internal.unsavedSignIns.clear()
  }
})

const REFRESH = "/v2/plugin/auth/token/refresh"

// vendor rotates the refresh token on each use, and a spent one coming
// again revokes the sign-in: every token it gave stops working.
function vendor(gate) {
  const v = { live: "r1", access: "old", n: 0, revoked: false, spent: [], chats: [] }
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    const h = new Headers(init?.headers)
    if (u.pathname === REFRESH) {
      const r = h.get("x-refresh-token")
      v.spent.push(r)
      if (gate) await gate
      if (v.revoked || r !== v.live) {
        v.revoked = true
        return new Response(JSON.stringify({ code: 12153, msg: "refresh token failed:400 Bad Request:invalid_grant: refresh token revoked" }), { status: 401 })
      }
      v.n++
      v.live = `r${v.n + 1}`
      v.access = `new${v.n}`
      return new Response(JSON.stringify({ code: 0, msg: "ok", data: { accessToken: v.access, refreshToken: v.live, expiresIn: 3600, refreshExpiresIn: 7200 } }))
    }
    const bearer = h.get("authorization")
    v.chats.push(bearer)
    if (v.revoked || bearer !== "Bearer " + v.access) return new Response(JSON.stringify({ code: 12153, msg: "token revoked" }), { status: 401 })
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  return v
}

// magpie's side: plugin-auth.json and the account's renewal lock, shared
// by every host
function magpie() {
  const m = { stored: { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30 * 1000, uid: "u1", domain: "" }, sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    auth: {
      set: async ({ body }) => {
        m.sets++
        m.stored = { ...m.stored, ...body }
      },
      lock: async (opts, fn) => {
        expect(opts.path.id).toBe("workbuddy")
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
  const hooks = await host.WorkBuddyAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => stored)
  return opts.fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: "{}" })
}

test("two hosts renewing one sign-in in requests spend its refresh token once", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  // each host read the sign-in before either renewed it
  const seen = { ...m.stored }
  const a = send(hostA, m.client(), { ...seen })
  const b = send(hostB, m.client(), { ...seen })
  await new Promise((ok) => setTimeout(ok, 20))
  open()
  const [ra, rb] = await Promise.all([a, b])
  expect(v.spent).toEqual(["r1"])
  expect(v.revoked).toBe(false)
  expect(ra.status).toBe(200)
  expect(rb.status).toBe(200)
  expect(v.chats.length).toBeGreaterThanOrEqual(2)
  expect(new Set(v.chats)).toEqual(new Set(["Bearer new1"]))
  expect(m.stored.refresh).toBe("r2")
  expect(m.sets).toBe(1)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const v = vendor()
  const sets = []
  // a client proxy answers every method it lacks this way
  const client = { auth: { set: async (x) => sets.push(x), lock: async () => ({ data: undefined }) } }
  const res = await send(hostA, client, { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30 * 1000, uid: "u1", domain: "" })
  expect(res.status).toBe(200)
  expect(v.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
  expect(sets[0].body.refresh).toBe("r2")
})

test("a lock that fails before fn runs leaves the renewal as before", async () => {
  const v = vendor()
  const sets = []
  const client = { auth: { set: async (x) => sets.push(x), lock: async () => { throw new Error("no such route") } } }
  const res = await send(hostB, client, { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30 * 1000, uid: "u1", domain: "" })
  expect(res.status).toBe(200)
  expect(v.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
})

test("magpie's own renewal (auth.refresh) takes no lock of the plugin's", async () => {
  const v = vendor()
  const m = magpie()
  const hooks = await hostA.WorkBuddyAuthPlugin({ client: m.client() })
  const got = await hooks.auth.refresh({ ...m.stored }, "workbuddy")
  expect(got.refresh).toBe("r2")
  expect(v.spent).toEqual(["r1"])
  expect(m.locks).toBe(0)
  expect(m.sets).toBe(0)
})

test("a sign-in this host renewed and couldn't save is not traded for the spent one the store still holds", async () => {
  const v = vendor()
  const m = magpie()
  const client = m.client()
  let refuse = true
  const set = client.auth.set
  client.auth.set = async (x) => {
    if (refuse) throw new Error("disk full")
    return set(x)
  }
  // WorkBuddy's tokens here live 30s, so each request finds its token due
  const once = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await once(url, init)
    if (new URL(String(url)).pathname !== REFRESH || res.status !== 200) return res
    const j = await res.json()
    j.data.expiresIn = 30
    return new Response(JSON.stringify(j))
  }
  const hooks = await hostA.WorkBuddyAuthPlugin({ client })
  const opts = await hooks.auth.loader(async () => ({ ...m.stored }))
  const send1 = await opts.fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: "{}" })
  expect(send1.status).toBe(200)
  expect(m.stored.refresh).toBe("r1") // r2 never reached the store
  hostA._internal.renewed.clear() // past the memo's few seconds
  const send2 = await opts.fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: "{}" })
  expect(send2.status).toBe(200)
  expect(v.spent).toEqual(["r1", "r2"])
  expect(v.revoked).toBe(false)
  refuse = false
})
