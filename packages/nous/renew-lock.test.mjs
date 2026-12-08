// client.auth.lock: a renewal inside a request is made, and saved, holding
// magpie's renewal lock of the account, and a sign-in another host renewed
// and saved meanwhile is taken, not spent again. Nous Portal answers a
// refresh token spent twice with refresh_token_reused, the sign-in gone
// (plugins#332).
import { test } from "node:test"
import assert from "node:assert/strict"
import { tmpdir, homedir } from "node:os"
import { relative, isAbsolute } from "node:path"
import { createAuth, metadata, ID, PORTAL, INFERENCE, LEAD, SCOPE } from "./oauth.mjs"

const home = relative(tmpdir(), homedir())
assert.ok(home && home !== ".." && !home.startsWith(".." + "/") && !home.startsWith(".." + "\\") && !isAbsolute(home), "Run with an isolated HOME under the temporary directory")
const NOW = 1800000000000
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const jwt = (c = {}) => ["eyJhbGciOiJSUzI1NiJ9", Buffer.from(JSON.stringify({ sub: "test-account", scope: SCOPE, exp: (NOW + 3600000) / 1000, ...c })).toString("base64url"), "test-signature"].join(".")
const refreshOf = (token) => JSON.stringify({ version: 1, token, scope: SCOPE, tokenType: "Bearer", baseURL: INFERENCE })
const expiring = () => ({ type: "oauth", access: jwt({ exp: (NOW + LEAD - 1) / 1000, n: 0 }), expires: NOW + LEAD - 1, refresh: refreshOf("r1") })
const opts = (request) => ({ now: () => NOW, clock: () => NOW, sleep: async () => {}, request })

// vendor rotates the refresh token on each use, and a spent one coming
// again revokes the sign-in
function vendor(gate) {
  const v = { live: "r1", n: 0, revoked: false, spent: [], clock: () => NOW }
  v.request = async (url, init) => {
    assert.equal(url, PORTAL + "/api/oauth/token")
    const r = init.headers["x-nous-refresh-token"]
    v.spent.push(r)
    if (gate) await gate
    if (v.revoked || r !== v.live) {
      v.revoked = true
      return json({ error: "refresh_token_reused" }, 400)
    }
    v.n++
    v.live = `r${v.n + 1}`
    return json({ access_token: jwt({ n: v.n, exp: v.clock() / 1000 + 3600 }), refresh_token: v.live, expires_in: 3600, scope: SCOPE, token_type: "Bearer", inference_base_url: INFERENCE })
  }
  return v
}

// magpie: plugin-auth.json and the account's renewal lock, shared by every
// host
function magpie() {
  const m = { stored: expiring(), sets: 0, locks: 0 }
  let tail = Promise.resolve()
  m.client = () => ({
    auth: {
      set: async ({ path, body }) => {
        assert.equal(path.id, ID)
        m.sets++
        m.stored = structuredClone(body)
        return {}
      },
      lock: async (o, fn) => {
        assert.equal(o.path.id, ID)
        m.locks++
        const prev = tail
        let release
        tail = new Promise((ok) => (release = ok))
        await prev
        try {
          return await fn(structuredClone(m.stored))
        } finally {
          release()
        }
      },
    },
  })
  m.get = async () => structuredClone(m.stored)
  return m
}

test("two hosts renewing one sign-in in requests spend its refresh token once", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  // two hosts of one magpie: separate state, one store and one lock
  const a = createAuth(m.client(), opts(v.request)).fresh(m.get)
  const b = createAuth(m.client(), opts(v.request)).fresh(m.get)
  await new Promise((ok) => setTimeout(ok, 20))
  open()
  const [ra, rb] = await Promise.all([a, b])
  assert.deepEqual(v.spent, ["r1"])
  assert.equal(v.revoked, false)
  assert.equal(metadata(ra).token, "r2")
  assert.equal(metadata(rb).token, "r2")
  assert.equal(ra.access, rb.access)
  assert.equal(metadata(m.stored).token, "r2")
  assert.equal(m.sets, 1)
})

test("two hosts refused on one token renew it once", async () => {
  const v = vendor()
  const m = magpie()
  m.stored = { ...expiring(), access: jwt({ n: 0 }), expires: NOW + 3600000 }
  const rejected = m.stored.access
  const [ra, rb] = await Promise.all([createAuth(m.client(), opts(v.request)).fresh(m.get, rejected), createAuth(m.client(), opts(v.request)).fresh(m.get, rejected)])
  assert.deepEqual(v.spent, ["r1"])
  assert.equal(ra.access, rb.access)
  assert.notEqual(ra.access, rejected)
})

test("a fresh sign-in takes no lock", async () => {
  const v = vendor()
  const m = magpie()
  m.stored = { ...expiring(), access: jwt(), expires: NOW + 3600000 }
  await createAuth(m.client(), opts(v.request)).fresh(m.get)
  assert.deepEqual(v.spent, [])
  assert.equal(m.locks, 0)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
  const v = vendor()
  const m = magpie()
  const client = m.client()
  client.auth.lock = async () => ({ data: undefined })
  const a = await createAuth(client, opts(v.request)).fresh(m.get)
  assert.deepEqual(v.spent, ["r1"])
  assert.equal(metadata(a).token, "r2")
  assert.equal(m.sets, 1)
})

test("a lock that fails before fn runs leaves the renewal as before", async () => {
  const v = vendor()
  const m = magpie()
  const client = m.client()
  client.auth.lock = async () => { throw new Error("no such route") }
  const a = await createAuth(client, opts(v.request)).fresh(m.get)
  assert.deepEqual(v.spent, ["r1"])
  assert.equal(metadata(a).token, "r2")
})

test("magpie's renewal, holding the account's lock, and a request waiting on it spend the token once", async () => {
  let open
  const v = vendor(new Promise((ok) => (open = ok)))
  const m = magpie()
  const client = m.client()
  const flow = createAuth(client, opts(v.request))
  // magpie's renewLocked: the lock held while the hook runs, what it gives saved
  const hook = client.auth.lock({ path: { id: ID } }, async (stored) => {
    const got = await flow.refresh(stored)
    m.stored = { ...m.stored, ...got }
  })
  await new Promise((ok) => setTimeout(ok, 5))
  const req = createAuth(m.client(), opts(v.request)).fresh(m.get)
  await new Promise((ok) => setTimeout(ok, 20))
  open()
  const [a] = await Promise.all([req, hook])
  assert.deepEqual(v.spent, ["r1"])
  assert.equal(metadata(a).token, "r2")
})

test("a renewal this host couldn't save is not traded for the spent token the store still holds", async () => {
  const v = vendor()
  let t = NOW
  v.clock = () => t
  const m = magpie()
  const client = m.client()
  const set = client.auth.set
  let refuse = true
  client.auth.set = async (x) => {
    if (refuse) throw new Error("disk full")
    return set(x)
  }
  const flow = createAuth(client, { ...opts(v.request), now: () => t, clock: () => t })
  await assert.rejects(flow.fresh(m.get))
  assert.equal(metadata(m.stored).token, "r1") // r2 never reached the store
  refuse = false
  t += 3600000 - LEAD + 1000 // r2 is due now
  const a = await flow.fresh(m.get)
  assert.deepEqual(v.spent, ["r1", "r2"])
  assert.equal(v.revoked, false)
  assert.equal(metadata(a).token, "r3")
})
