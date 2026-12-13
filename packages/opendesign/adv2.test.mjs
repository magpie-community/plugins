// Second round of adversarial cases for the reset-card spend (review of
// 8c6c80ed), against a local fake control plane (a real Bun HTTP server on a
// port the OS picks; nothing reaches open-design.ai). Each test asserts the
// SAFE outcome unless its name says it documents current behaviour.
import { afterAll, afterEach, beforeAll, beforeEach, test } from "bun:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenDesignAuthPlugin } from "./index.mjs"

// chmod does not deny access on Windows: a file set to 0o000 is still readable,
// and a directory set to 0o500 is still writable. These cases therefore cannot
// construct the failure they are about there, and would fail for that reason
// alone. They run on CI, which is Linux; on POSIX, root ignores the mode too.
const posixOnly = process.platform !== "win32" && process.getuid?.() !== 0

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const PENDING = "opendesign-reset-pending.json"
const LOCK = "opendesign-reset-pending.lock"
const SECRET = "vela_ctrl_SECRETSECRET"
const RUNTIME_SECRET = "sk-amr-RUNTIMESECRET"

let vendor
function reset(opts = {}) {
  vendor = {
    cards: new Map([["c2", { id: "c2", state: "available", expiresAt: "2099-12-05T00:00:00Z" }], ["c1", { id: "c1", state: "available", expiresAt: "2099-12-17T00:00:00Z" }]]),
    ops: new Map(),
    posts: [],
    opReads: 0,
    replay: opts.replay ?? "same",
    postStatus: opts.postStatus ?? null, // answer this status instead of handling the POST (n -> status|null)
    opAnswer: opts.opAnswer ?? null, // (rec, id) -> [status, body] | null to override the op read
    echo: opts.echo ?? false, // every error body echoes the Authorization header back
    onPost: opts.onPost ?? null,
    onCards: opts.onCards ?? null,
    holdPost: opts.holdPost ?? null, // async () => {}: the POST is in flight until it settles
  }
}
const send = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
// A promise the test settles itself. The fake resolves it when a request is
// actually there, so a test never guesses a sleep long enough for it.
const deferred = () => {
  let resolve
  const promise = new Promise((res) => { resolve = res })
  return { promise, resolve }
}
let server
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url)
      const p = u.pathname
      const auth = req.headers.get("authorization") ?? ""
      const err = (status, msg) => send(status, { error: { message: vendor.echo ? `${msg} (you sent ${auth})` : msg } })
      if (p === "/api/v1/workspaces/current") return send(200, { activeWorkspaceId: "w1" })
      if (p === "/api/v1/reset-cards" && req.method === "GET") {
        vendor.onCards?.()
        return send(200, { items: [...vendor.cards.values()].filter((c) => c.state === "available") })
      }
      let m = p.match(/^\/api\/v1\/reset-cards\/([^/]+)\/use$/)
      if (m && req.method === "POST") {
        const b = await req.json()
        vendor.posts.push({ cardId: decodeURIComponent(m[1]), ...b })
        const forced = vendor.postStatus?.(vendor.posts.length)
        if (forced) return err(forced, "upstream trouble")
        if (!b.operationId || !b.workspaceId) return err(400, "missing")
        if (!UUID.test(b.operationId)) return err(400, "operationId must be uuid")
        const prior = vendor.ops.get(b.operationId)
        if (prior) {
          if (vendor.replay === "conflict") return err(409, "reset card is no longer available")
          return send(200, prior)
        }
        const c = vendor.cards.get(decodeURIComponent(m[1]))
        if (!c) return err(404, "no card")
        if (c.state !== "available") return err(409, "reset card is no longer available")
        c.state = "used"
        const rec = { state: "used", cardId: c.id, operationId: b.operationId, workspaceId: b.workspaceId, windows: [{ name: "5 hours" }, { name: "7 days" }] }
        vendor.ops.set(b.operationId, rec)
        await vendor.onPost?.()
        await vendor.holdPost?.()
        return send(200, rec)
      }
      m = p.match(/^\/api\/v1\/reset-operations\/([^/]+)$/)
      if (m) {
        vendor.opReads++
        const id = decodeURIComponent(m[1])
        const rec = vendor.ops.get(id)
        const o = vendor.opAnswer?.(rec, id)
        if (o) return o[0] >= 400 ? err(o[0], o[1]) : send(o[0], o[1])
        if (!rec) return err(404, "not found")
        return send(200, rec)
      }
      return err(404, `unexpected ${req.method} ${p}`)
    },
  })
})
afterAll(() => server.stop(true))

let realFetch, lose
beforeEach(() => {
  realFetch = globalThis.fetch
  lose = () => false
  let n = 0
  globalThis.fetch = async (url, init = {}) => {
    const local = String(url).replace("https://amr-api.open-design.ai", `http://127.0.0.1:${server.port}`)
    if (!local.includes("127.0.0.1")) throw new Error("test tried the network: " + url)
    const res = await realFetch(local, init)
    if ((init.method ?? "GET") === "POST" && lose(++n)) {
      await res.text()
      throw new TypeError("fetch failed: socket closed")
    }
    return res
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const dirs = []
const dir = () => { const d = mkdtempSync(join(tmpdir(), "od-adv2-")); dirs.push(d); return d }
afterAll(() => { for (const d of dirs) { try { chmodSync(d, 0o700) } catch {} rmSync(d, { recursive: true, force: true }) } })

const messages = [] // every message a click returned or threw, for the secret scan
const signedIn = async () => ({ type: "oauth", access: RUNTIME_SECRET, control: SECRET, accountId: "a@b.c", email: "a@b.c", uid: "u1" })
const pasted = (key) => async () => ({ type: "api", key })
const spent = () => [...vendor.cards.values()].filter((c) => c.state === "used").map((c) => c.id).sort()
const opIds = () => [...new Set(vendor.posts.map((p) => p.operationId))]
const host = (d) => OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
const click = (h, auth = signedIn) => h.auth.action(auth, {}, { id: "use-reset" }).then(
  (r) => { messages.push(r.message); return { ok: r.message } },
  (e) => { messages.push(e.message); return { err: e.message } },
)
const pendingOf = (d) => JSON.parse(readFileSync(join(d, PENDING), "utf8")).pending

// ---- 1. two hosts at once ----------------------------------------------------

test("1a: CLI host and resident host click together, every answer lost, op read down: one card, one operation", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  const gui = await host(d)
  const cli = await host(d)
  const [r1, r2] = await Promise.all([click(cli), click(gui)])
  assert.deepEqual(spent(), ["c2"], JSON.stringify({ r1, r2, posts: vendor.posts }))
  assert.equal(opIds().length, 1, JSON.stringify(vendor.posts))
  // and once the op read is back, a click settles without a POST
  vendor.opAnswer = null
  lose = () => false
  const before = vendor.posts.length
  const r3 = await click(gui)
  assert.ok(r3.ok, JSON.stringify(r3))
  assert.equal(vendor.posts.length, before)
  assert.deepEqual(pendingOf(d), [])
}, 20_000)

test("1b: a second host's click that arrives while the first is spending is not quietly queued into a second card (README: 'two clicks cannot both spend a card')", async () => {
  const inPost = deferred()
  const releasePost = deferred()
  reset({ holdPost: async () => { inPost.resolve(); await releasePost.promise } })
  const d = dir()
  const gui = await host(d)
  const cli = await host(d)
  const first = click(cli)
  await inPost.promise // the CLI holds the lock and its POST is in flight
  // answer the first click while the second is still inside its own click. A
  // second click that queued on the live lock would take it the moment the
  // first releases, read the record the first has just settled empty, and spend
  // a second card. This is an ordering guarantee, not a wait: the second click
  // is started before the answer is released, and its path to the lock check is
  // microtasks and synchronous file calls only -- the test's getAuth resolves
  // immediately, and a live lock is refused without awaiting. The answer has to
  // come back over the event loop's I/O, which cannot run until that microtask
  // queue has drained, so the check happens while the lock is still held. If
  // the sign-in read or the lock decision ever becomes asynchronous before it
  // decides, gate the release on a signal from the second click instead.
  const waiting = click(gui)
  releasePost.resolve()
  const r1 = await first
  const r2 = await waiting
  assert.ok(r1.ok, JSON.stringify({ r1, r2, posts: vendor.posts }))
  assert.match(r2.err ?? "", /Another reset is running/, JSON.stringify({ r1, r2 }))
  assert.equal(vendor.posts.length, 1)
  assert.deepEqual(spent(), ["c2"], `both clicks spent a card: r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`)
}, 20_000)

test("1c: a second host's click while the first is still spending is refused while the first still holds the lock", async () => {
  const inPost = deferred()
  const releasePost = deferred()
  reset({ holdPost: async () => { inPost.resolve(); await releasePost.promise } })
  const d = dir()
  const gui = await host(d)
  const cli = await host(d)
  const first = click(cli)
  await inPost.promise // the first click is inside its POST, holding the lock
  // Await the refusal here, before the answer is released: the test does not get
  // past this line if the second click waits for the first to finish. It does
  // not measure how long the refusal took, so a click that waits out a budget
  // and then refuses still passes; 1b is the one that catches a click that
  // queues on the lock and then spends.
  const r2 = await click(gui)
  assert.match(r2.err ?? "", /Another reset is running/)
  assert.equal(vendor.posts.length, 1) // the refused click never reached the fake
  releasePost.resolve()
  const r1 = await first
  assert.ok(r1.ok, JSON.stringify(r1))
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

test("1d: a host whose lock was taken over does not delete the new holder's lock on release", async () => {
  const inPost = deferred()
  const releasePost = deferred()
  reset({ holdPost: async () => { inPost.resolve(); await releasePost.promise } })
  const d = dir()
  const h = await host(d)
  const p = click(h)
  await inPost.promise // the click is inside its POST, holding the lock
  writeFileSync(join(d, LOCK), `${process.pid} someone-else`) // a second host in this process took it over (same pid, different nonce)
  releasePost.resolve()
  const r = await p
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(readFileSync(join(d, LOCK), "utf8"), `${process.pid} someone-else`)
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

test("1e: a click whose lock was taken over (reclaimed as stale) while it read the cards does not POST", async () => {
  reset()
  const d = dir()
  vendor.onCards = () => writeFileSync(join(d, LOCK), `${process.pid} reclaimer`)
  const r = await click(await host(d))
  assert.equal(vendor.posts.length, 0, JSON.stringify(r))
  assert.match(r.err ?? "", /took over/)
}, 20_000)

// ---- 2. a lock left by a crashed process -----------------------------------

test("2a: a lock left by a dead process is reclaimed once it is stale, and the click then spends one card", async () => {
  reset()
  const d = dir()
  writeFileSync(join(d, LOCK), "424242 crashed")
  const old = (Date.now() - 10 * 60_000) / 1000
  utimesSync(join(d, LOCK), old, old)
  const r = await click(await host(d))
  assert.ok(r.ok, JSON.stringify(r))
  assert.deepEqual(spent(), ["c2"])
  assert.ok(!existsSync(join(d, LOCK)), "lock left behind after the click")
  assert.deepEqual(readdirSync(d).filter((f) => f.startsWith(LOCK + ".")), [], "an aside file was left behind")
}, 20_000)

test("2b: a fresh lock (a host that may be spending right now) is never reclaimed: no POST, and the lock is untouched", async () => {
  reset()
  const d = dir()
  writeFileSync(join(d, LOCK), "424242 alive")
  const t = Date.now()
  const r = await click(await host(d))
  assert.match(r.err ?? "", /Another reset is running/)
  assert.ok(Date.now() - t < 6000)
  assert.equal(vendor.posts.length, 0)
  assert.equal(readFileSync(join(d, LOCK), "utf8"), "424242 alive")
}, 20_000)

test("2c: a lock 100s old is still under the stale bar (135s): no POST", async () => {
  reset()
  const d = dir()
  writeFileSync(join(d, LOCK), "424242 slow")
  const t = (Date.now() - 100_000) / 1000
  utimesSync(join(d, LOCK), t, t)
  const r = await click(await host(d))
  assert.match(r.err ?? "", /Another reset is running/)
  assert.equal(vendor.posts.length, 0)
}, 20_000)

test("2d: a second host's click while a stale lock is being reclaimed, answers lost: one card, one operation", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  writeFileSync(join(d, LOCK), "424242 crashed")
  const old = (Date.now() - 10 * 60_000) / 1000
  utimesSync(join(d, LOCK), old, old)
  // Both clicks see the same stale lock. reclaimStale is synchronous: the first
  // to rename it takes it, the other's rename finds nothing and retries after
  // 100ms. So this pins the record and the create-after-reclaim path, not a
  // simultaneous rename, which a click cannot produce deterministically.
  const [a, b] = [await host(d), await host(d)]
  const [r1, r2] = await Promise.all([click(a), click(b)])
  assert.deepEqual(spent(), ["c2"], JSON.stringify({ r1, r2 }))
  assert.equal(opIds().length, 1)
}, 20_000)

// ---- 3. a partial or corrupt record ----------------------------------------

for (const [name, body] of [
  ["an empty file", ""],
  ["a truncated entry", '{"pending":[{"ids":["a@b.c"],"cardId":"c2","operat'],
  ["pending not a list", '{"pending":{}}'],
  ["null", "null"],
]) {
  test(`3: ${name} stops the click before any POST, and the message names the file`, async () => {
    reset()
    const d = dir()
    writeFileSync(join(d, PENDING), body)
    const r = await click(await host(d))
    assert.equal(vendor.posts.length, 0, JSON.stringify(r))
    assert.ok((r.err ?? "").includes(join(d, PENDING)), JSON.stringify(r))
    assert.equal(readFileSync(join(d, PENDING), "utf8"), body, "the damaged record was rewritten")
  }, 20_000)
}

test("3e: an entry missing its account ids (but naming a landed operation) is not dropped: no second card, and the entry stays on disk", async () => {
  reset()
  const d = dir()
  // c2 was spent at op X, the answer lost; the record on disk has lost its ids
  const X = crypto.randomUUID()
  vendor.cards.get("c2").state = "used"
  vendor.ops.set(X, { state: "used", cardId: "c2", operationId: X, workspaceId: "w1", windows: [] })
  writeFileSync(join(d, PENDING), JSON.stringify({ pending: [{ cardId: "c2", operationId: X, workspaceId: "w1", at: 1 }] }))
  const r = await click(await host(d))
  assert.deepEqual(spent(), ["c2"], JSON.stringify({ r, file: readFileSync(join(d, PENDING), "utf8") }))
  assert.equal(vendor.posts.length, 0)
  assert.ok(readFileSync(join(d, PENDING), "utf8").includes(X), "the entry was erased from the file")
}, 20_000)

test("3f: an entry missing its cardId whose operation landed is unknown, not a reason to pick a new card", async () => {
  reset()
  const d = dir()
  const X = crypto.randomUUID()
  vendor.cards.get("c2").state = "used"
  vendor.ops.set(X, { state: "used", cardId: "c2", operationId: X, workspaceId: "w1", windows: [] })
  writeFileSync(join(d, PENDING), JSON.stringify({ pending: [{ ids: ["a@b.c"], operationId: X, workspaceId: "w1", at: 1 }] }))
  const r = await click(await host(d))
  assert.deepEqual(spent(), ["c2"], JSON.stringify(r))
  assert.equal(vendor.posts.length, 0)
}, 20_000)

test.skipIf(!posixOnly)("3g: a record file that exists but can't be read (EACCES) stops the click before any POST", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  const h = await host(d)
  await click(h) // landed, answer lost, record on disk
  lose = () => false
  vendor.opAnswer = null
  chmodSync(join(d, PENDING), 0o000)
  const posts = vendor.posts.length
  const r = await click(await host(d))
  chmodSync(join(d, PENDING), 0o600)
  assert.equal(vendor.posts.length, posts, JSON.stringify(r))
  assert.deepEqual(spent(), ["c2"])
  assert.ok((r.err ?? "").includes(join(d, PENDING)), JSON.stringify(r))
}, 20_000)

// ---- 4. an operationId mismatch --------------------------------------------

for (const state of ["used", "failed"]) {
  test(`4: the op read answers '${state}' about another operation: unknown both clicks, no second card, record kept`, async () => {
    reset({ opAnswer: (rec) => (rec ? [200, { ...rec, state, operationId: crypto.randomUUID() }] : null) })
    lose = () => true
    const d = dir()
    const h = await host(d)
    const r1 = await click(h)
    lose = () => false
    const r2 = await click(h)
    assert.match(r1.err ?? "", /not confirmed/)
    assert.match(r2.err ?? "", /not confirmed/)
    assert.deepEqual(spent(), ["c2"])
    assert.equal(pendingOf(d).length, 1)
  }, 20_000)
}

test("4c: the op read names this operation but another card or workspace: unknown, no second card", async () => {
  reset({ opAnswer: (rec) => (rec ? [200, { ...rec, cardId: "c1" }] : null) })
  lose = () => true
  const d = dir()
  const h = await host(d)
  await click(h)
  lose = () => false
  const r2 = await click(h)
  assert.match(r2.err ?? "", /not confirmed/)
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

// ---- 5. a 5xx on readOperation --------------------------------------------

for (const status of [500, 502, 503, 504, 429]) {
  test(`5: the op read answers ${status} on a resume: no POST, record kept, and it settles once the read is back`, async () => {
    reset()
    lose = () => true
    const d = dir()
    const h = await host(d)
    vendor.opAnswer = () => [status, "trouble"]
    const r1 = await click(h)
    lose = () => false
    const posts = vendor.posts.length
    const r2 = await click(h)
    assert.match(r2.err ?? "", /not confirmed/, JSON.stringify({ r1, r2 }))
    assert.equal(vendor.posts.length, posts)
    vendor.opAnswer = null
    const r3 = await click(h)
    assert.ok(r3.ok, JSON.stringify(r3))
    assert.equal(vendor.posts.length, posts)
    assert.deepEqual(spent(), ["c2"])
  }, 20_000)
}

test("5f: every POST 503 (never landed), op read 404: unconfirmed, then the next click re-asks the SAME op and card", async () => {
  reset({ postStatus: (n) => (n <= 3 ? 503 : null) })
  const d = dir()
  const h = await host(d)
  const r1 = await click(h)
  assert.match(r1.err ?? "", /not confirmed/)
  const r2 = await click(h)
  assert.ok(r2.ok, JSON.stringify(r2))
  assert.equal(opIds().length, 1)
  assert.deepEqual([...new Set(vendor.posts.map((p) => p.cardId))], ["c2"])
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

test("5g: a resume whose op read answers 401 keeps the record: after signing in again, no second card", async () => {
  reset()
  lose = () => true
  const d = dir()
  const h = await host(d)
  vendor.opAnswer = () => [503, "down"]
  await click(h) // landed, answer lost
  lose = () => false
  const posts = vendor.posts.length
  vendor.opAnswer = () => [401, "expired"]
  const r2 = await click(h)
  assert.match(r2.err ?? "", /sign in again/)
  vendor.opAnswer = null
  const r3 = await click(h)
  assert.ok(r3.ok, JSON.stringify(r3))
  assert.equal(vendor.posts.length, posts)
  assert.equal(opIds().length, 1)
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

// ---- 6. a write that fails after the spend landed ---------------------------

test.skipIf(!posixOnly)("6a: answer received but the settle can't be written: no second card on later clicks", async () => {
  reset()
  const d = dir()
  vendor.onPost = () => chmodSync(d, 0o500)
  const h = await host(d)
  const r1 = await click(h)
  vendor.onPost = null
  const r2 = await click(h) // still read-only
  chmodSync(d, 0o700)
  const r3 = await click(h)
  console.log("6a:", JSON.stringify({ r1, r2, r3 }))
  assert.equal(vendor.posts.length, 1)
  assert.deepEqual(spent(), ["c2"])
  // the record stays and the lock is left behind until it is stale (135s):
  // no second card, which is what matters here
}, 20_000)

test.skipIf(!posixOnly)("6b: answer lost and the directory turns read-only: unconfirmed, and no second POST on the next click", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  vendor.onPost = () => chmodSync(d, 0o500)
  const h = await host(d)
  const r1 = await click(h)
  vendor.onPost = null
  lose = () => false
  const posts = vendor.posts.length
  const r2 = await click(h)
  chmodSync(d, 0o700)
  assert.match(r1.err ?? "", /not confirmed/)
  assert.equal(vendor.posts.length, posts, JSON.stringify(r2))
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

test.skipIf(!posixOnly)("6c: a resume (op 404) whose record can't be rewritten does not POST", async () => {
  reset({ postStatus: (n) => (n <= 3 ? 503 : null) })
  const d = dir()
  const h = await host(d)
  await click(h) // never landed, record kept
  chmodSync(d, 0o500)
  const posts = vendor.posts.length
  const r2 = await click(h)
  chmodSync(d, 0o700)
  assert.equal(vendor.posts.length, posts, JSON.stringify(r2))
}, 20_000)

test.skipIf(!posixOnly)("6e: the lock is taken, then the record can't be written (directory turns read-only before the POST): no POST", async () => {
  reset()
  const d = dir()
  vendor.onCards = () => chmodSync(d, 0o500)
  const r = await click(await host(d))
  chmodSync(d, 0o700)
  assert.equal(vendor.posts.length, 0, JSON.stringify(r))
  assert.match(r.err ?? "", /could not be written/)
}, 20_000)

test("6d: a refusal to a re-ask whose op reads LANDED is unconfirmed, and the next click settles without a POST", async () => {
  reset({ replay: "conflict" })
  lose = (n) => n === 1
  const d = dir()
  const h = await host(d)
  const r1 = await click(h)
  assert.match(r1.err ?? "", /not confirmed/)
  lose = () => false
  const posts = vendor.posts.length
  const r2 = await click(h)
  assert.ok(r2.ok, JSON.stringify(r2))
  assert.equal(vendor.posts.length, posts)
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

// ---- 7. secrets -------------------------------------------------------------

test("7: no key in any message, record or lock, with the vendor echoing the Authorization header everywhere", async () => {
  const d = dir()
  // a refusal, a 5xx read, a card list failure, a pasted control key
  reset({ echo: true, postStatus: () => 409 })
  await click(await host(d))
  reset({ echo: true, opAnswer: () => [500, "boom"] })
  lose = () => true
  await click(await host(d), pasted(SECRET))
  lose = () => false
  await click(await host(d), pasted(SECRET))
  const all = [...messages, ...readdirSync(d).map((f) => { try { return readFileSync(join(d, f), "utf8") } catch { return "" } })].join("\n")
  assert.ok(!all.includes("SECRETSECRET"), all)
  assert.ok(!all.includes("RUNTIMESECRET"), all)
}, 20_000)

// ---- 8. identity ------------------------------------------------------------

test("8a: a record the window wrote (oauth) is found by a pasted copy of the same control key", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  await click(await host(d))
  lose = () => false
  const r2 = await click(await host(d), pasted(SECRET))
  assert.match(r2.err ?? "", /not confirmed/)
  assert.deepEqual(spent(), ["c2"])
}, 20_000)

test("8b: the same Open Design account under a different control key and no shared id spends a second card [documents current behaviour]", async () => {
  reset({ opAnswer: () => [503, "down"] })
  lose = () => true
  const d = dir()
  await click(await host(d))
  lose = () => false
  const r2 = await click(await host(d), pasted("vela_ctrl_ANOTHERKEY"))
  console.log("8b:", JSON.stringify({ r2, spent: spent() }))
}, 20_000)

test("every message seen in this file is free of keys", () => {
  const all = messages.join("\n")
  assert.ok(!all.includes("SECRETSECRET") && !all.includes("RUNTIMESECRET"), all)
}, 20_000)
