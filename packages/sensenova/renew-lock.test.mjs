// client.auth.lock: a renewal the plugin makes itself (a usage read turned
// away) is made holding magpie's renewal lock of the account, and a sign-in
// another host renewed and saved meanwhile is read with, not spent again.
// Hydra spends a refresh token once, and one coming again revokes the
// sign-in (plugins#332, plugins#2156, yetone/magpie#8763). Everything runs
// against the local fake.
import "./nonet.mjs"
import { afterEach, beforeAll, expect, test } from "bun:test"
import { fakeSenseNova, json } from "./fake.mjs"

// two hosts of one magpie: the plugin loaded twice, sharing nothing but the
// vendor, the stored sign-in and the lock
let hostA, hostB
beforeAll(async () => {
  hostA = await import("./index.mjs?host=a")
  hostB = await import("./index.mjs?host=b")
})

let f
afterEach(() => f?.close())

const ID = "sensenova-token-plan"
const signIn = () => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 3600e3, accountId: "yiheng13" })

// vendor rotates the refresh token on each use; a spent one coming again
// revokes the sign-in, every token it gave included
function vendor(gate) {
  f = fakeSenseNova()
  const v = { live: "r1", access: "old", n: 1, revoked: false, spent: [], reads: [] }
  f.route("POST /oauth2/token", async (r) => {
    const t = r.form.refresh_token
    v.spent.push(t)
    if (gate) await gate
    if (v.revoked || t !== v.live) {
      v.revoked = true
      return json({ error: "invalid_grant", error_description: "The refresh token was revoked" }, 400)
    }
    v.n++
    v.live = `r${v.n}`
    v.access = `tok${v.n}`
    return json({ access_token: v.access, refresh_token: v.live, expires_in: 3600 })
  })
  f.route("GET /lite/console/v1/tokenplan/pool-usage", (r) => {
    const bearer = r.headers.get("authorization")
    v.reads.push(bearer)
    if (v.revoked || bearer !== "Bearer " + v.access) return json({ code: 16, message: "Unauthenticated" }, 401)
    return json({ plan: { name: "P" }, pools: [] })
  })
  // the account was used a while ago: the token it holds is turned away
  v.access = "tok-unseen"
  return v
}

// magpie's side: plugin-auth.json and the account's renewal lock, shared by
// every host
function magpie() {
  const m = { stored: signIn(), sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    app: { log: async () => {} },
    auth: {
      set: async ({ body }) => {
        m.sets++
        m.stored = { ...m.stored, ...body }
      },
      lock: async (opts, fn) => {
        expect(opts.path.id).toBe(ID)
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

async function usage(host, client, stored) {
  const p = await host.SenseNovaAuthPlugin({ client })
  return p.auth.usage(async () => stored)
}

test("two hosts renewing one sign-in after a usage read turned away spend its refresh token once", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  // each host read the sign-in before either renewed it
  const seen = { ...m.stored }
  const a = usage(hostA, m.client(), { ...seen })
  const b = usage(hostB, m.client(), { ...seen })
  await new Promise((ok) => setTimeout(ok, 50))
  open()
  const [ua, ub] = await Promise.all([a, b])
  expect(v.spent).toEqual(["r1"])
  expect(v.revoked).toBe(false)
  expect(ua.error).toBeUndefined()
  expect(ub.error).toBeUndefined()
  expect(ua.plan).toBe("P")
  expect(ub.plan).toBe("P")
  expect(m.stored.refresh).toBe("r2")
  expect(m.sets).toBe(1)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const v = vendor()
  const sets = []
  // a client proxy answers every method it lacks this way
  const client = { app: { log: async () => {} }, auth: { set: async ({ body }) => sets.push(body), lock: async () => ({ data: undefined }) } }
  const u = await usage(hostA, client, signIn())
  expect(u.error).toBeUndefined()
  expect(u.signIn).toBe("renewed")
  expect(v.spent).toEqual(["r1"])
  expect(sets.length).toBe(1)
  expect(sets[0].refresh).toBe("r2")
})

test("a lock that fails before fn runs renews nothing", async () => {
  const v = vendor()
  const sets = []
  const client = { app: { log: async () => {} }, auth: { set: async ({ body }) => sets.push(body), lock: async () => { throw new Error("no such route") } } }
  // a failed renewal, as a network error is: thrown, not a sign-in gone
  await expect(usage(hostB, client, signIn())).rejects.toThrow("no such route")
  expect(v.spent).toEqual([])
  expect(sets.length).toBe(0)
})

test("a read that isn't turned away takes no lock", async () => {
  const v = vendor()
  v.access = "old"
  const m = magpie()
  const u = await usage(hostA, m.client(), signIn())
  expect(u.error).toBeUndefined()
  expect(v.spent).toEqual([])
  expect(m.locks).toBe(0)
})
