// Adversarial cases for the reset-card spend, against a local fake control
// plane (a real Bun HTTP server on a port the OS picks). Each test asserts the
// SAFE outcome: a failure here is a way one click spends more than one card.
//
// These came from the reviewer of this change, written before the code was
// fixed to answer them, and are kept as the outside view of it: a second fake
// control plane, built from the vendor's contract rather than from this
// plugin's code, so a shared mistake in both would still be visible here.
import { afterAll, afterEach, beforeAll, beforeEach, test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenDesignAuthPlugin } from "./index.mjs"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
let vendor // the fake's state
function reset(opts = {}) {
  vendor = {
    cards: new Map([["c2", { id: "c2", state: "available", expiresAt: "2099-12-05T00:00:00Z" }], ["c1", { id: "c1", state: "available", expiresAt: "2099-12-17T00:00:00Z" }]]),
    ops: new Map(), // operationId -> record
    posts: [],
    opReads: 0,
    // how the operation endpoint shows a landed spend
    opView: opts.opView ?? ((r) => r),
    // state of an op right after it lands, before it settles (reads until "used")
    settleAfterReads: opts.settleAfterReads ?? 0,
    // a re-POST of an op already done: "same" (idempotent) or "conflict"
    replay: opts.replay ?? "same",
    opDown: false, // the operation endpoint answers 503 while set
  }
}
const send = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
let server
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url)
      const p = u.pathname
      if (p === "/api/v1/workspaces/current") return send(200, { activeWorkspaceId: "w1" })
      if (p === "/api/v1/reset-cards" && req.method === "GET") {
        return send(200, { items: [...vendor.cards.values()].filter((c) => c.state === "available") })
      }
      let m = p.match(/^\/api\/v1\/reset-cards\/([^/]+)\/use$/)
      if (m && req.method === "POST") {
        const b = await req.json()
        vendor.posts.push({ cardId: decodeURIComponent(m[1]), ...b })
        if (!b.operationId || !b.workspaceId) return send(400, { error: { message: "missing" } })
        if (!UUID.test(b.operationId)) return send(400, { error: { message: "operationId must be uuid" } })
        const prior = vendor.ops.get(b.operationId)
        if (prior) {
          if (vendor.replay === "conflict") return send(409, { error: { message: "reset card is no longer available" } })
          return send(200, vendor.opView(prior))
        }
        const c = vendor.cards.get(decodeURIComponent(m[1]))
        if (!c) return send(404, { error: { message: "no card" } })
        if (c.state !== "available") return send(409, { error: { message: "reset card is no longer available" } })
        c.state = "used"
        const rec = { state: vendor.settleAfterReads ? "processing" : "used", cardId: c.id, operationId: b.operationId, workspaceId: b.workspaceId, windows: [{ name: "5 hours" }, { name: "7 days" }], reads: 0 }
        vendor.ops.set(b.operationId, rec)
        return send(200, vendor.opView(rec))
      }
      m = p.match(/^\/api\/v1\/reset-operations\/([^/]+)$/)
      if (m) {
        vendor.opReads++
        if (vendor.opDown) return send(503, { error: { message: "upstream unavailable" } })
        const rec = vendor.ops.get(decodeURIComponent(m[1]))
        if (!rec) return send(404, { error: { message: "not found" } })
        rec.reads++
        if (rec.state === "processing" && rec.reads > vendor.settleAfterReads) rec.state = "used"
        return send(200, vendor.opView(rec))
      }
      return send(404, { error: { message: `unexpected ${req.method} ${p}` } })
    },
  })
})
afterAll(() => server.stop(true))

// The plugin's fetch goes to the fake; `lose` decides per POST whether the
// answer is lost AFTER the server has handled it (the spend landed).
let realFetch, lose
beforeEach(() => {
  realFetch = globalThis.fetch
  lose = () => false
  let n = 0
  globalThis.fetch = async (url, init = {}) => {
    const local = String(url).replace("https://amr-api.open-design.ai", `http://127.0.0.1:${server.port}`)
    const res = await realFetch(local, init)
    if ((init.method ?? "GET") === "POST" && lose(++n)) {
      await res.text()
      throw new TypeError("fetch failed: socket closed")
    }
    return res
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const signedIn = async () => ({ type: "oauth", access: "sk-amr-x", control: "vela_ctrl_x", accountId: "a@b.c" })
const spent = () => [...vendor.cards.values()].filter((c) => c.state === "used").map((c) => c.id)
const dirs = []
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "od-adv-"))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const click = (h, auth = signedIn) => h.auth.action(auth, {}, { id: "use-reset" }).then((r) => ({ ok: r.message }), (e) => ({ err: e.message }))

test("baseline: a clean spend spends one card, at a v4 UUID", async () => {
  reset()
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir() })
  const r = await click(h)
  assert.ok(r.ok, JSON.stringify(r))
  assert.deepEqual(spent(), ["c2"])
  assert.match(vendor.posts[0].operationId, UUID)
})

test("reading usage never POSTs", async () => {
  reset()
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir() })
  for (let i = 0; i < 3; i++) await h.auth.usage(signedIn)
  assert.equal(vendor.posts.length, 0)
})

test("A: an operation still settling ('processing') when the next click reads it is not a reason to spend another card", async () => {
  reset({ settleAfterReads: 5 })
  lose = () => true // every POST's answer lost, all landed
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir() })
  const r1 = await click(h)
  const r2 = await click(h)
  assert.deepEqual(spent(), ["c2"], `second click spent another card; r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`)
})

test("B: an operation body in a shape the plugin doesn't expect is unknown, not 'did not spend'", async () => {
  // e.g. the real endpoint wraps the record; the PR says the shape was never seen
  reset({ opView: (r) => ({ operation: { ...r } }) })
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir() })
  const r1 = await click(h) // landed, answer not recognised -> "not confirmed"
  const r2 = await click(h)
  assert.deepEqual(spent(), ["c2"], `second click spent another card; r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`)
})

test("C: an unreadable pending file is unknown, not 'nothing pending'", async () => {
  reset()
  const d = dir()
  lose = () => true
  const h1 = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
  vendor.opDown = true
  const r1 = await click(h1) // landed, answer lost, op read down: unconfirmed, pending written
  vendor.opDown = false
  assert.match(r1.err ?? "", /may already be spent/)
  const f = join(d, "opendesign-reset-pending.json")
  writeFileSync(f, readFileSync(f, "utf8").slice(0, 20)) // a damaged file
  lose = () => false
  const h2 = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
  const r2 = await click(h2)
  assert.deepEqual(spent(), ["c2"], `fresh host with damaged file spent another card; r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`)
})

test("D: a long-lived host (the GUI) sees a spend the CLI's host left pending", async () => {
  reset()
  const d = dir()
  const gui = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d }) // started earlier
  lose = () => true
  const cli = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
  vendor.opDown = true
  const r1 = await click(cli) // landed, answer lost, op read down: pending on disk
  vendor.opDown = false
  assert.match(r1.err ?? "", /may already be spent/)
  lose = () => false
  const r2 = await click(gui)
  const after = JSON.parse(readFileSync(join(d, "opendesign-reset-pending.json"), "utf8"))
  assert.deepEqual(spent(), ["c2"], `GUI click spent another card; r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)} pending=${JSON.stringify(after)}`)
})

test("E: a re-ask that the vendor answers 409 (card already used, by this very op) is not reported as refused", async () => {
  reset({ replay: "conflict" })
  lose = (n) => n === 1 // first attempt landed, answer lost; retry gets 409
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir() })
  const r1 = await click(h)
  lose = () => false
  const r2 = await click(h)
  assert.deepEqual(spent(), ["c2"], `r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`)
})

test("F: a pending record that can't be written stops the spend before the POST", async () => {
  reset()
  const d = dir()
  const notDir = join(d, "file")
  writeFileSync(notDir, "x") // the config dir is unwritable (a file where a dir should be)
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: notDir })
  const r = await click(h)
  assert.equal(vendor.posts.length, 0, `posted with no record on disk; r=${JSON.stringify(r)}`)
})

test("G: the control key never lands in the pending file", async () => {
  reset()
  const d = dir()
  lose = () => true
  const h = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: d })
  vendor.opDown = true
  const r1 = await click(h, async () => ({ type: "api", key: "vela_ctrl_SECRETSECRET" }))
  vendor.opDown = false
  assert.match(r1.err ?? "", /may already be spent/)
  const f = join(d, "opendesign-reset-pending.json")
  const body = existsSync(f) ? readFileSync(f, "utf8") : ""
  assert.ok(!body.includes("vela_ctrl_SECRET"), body)
})