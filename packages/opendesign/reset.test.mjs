// The reset cards: reading them, choosing the one that runs out first, and
// spending one at an operation id that outlives the click that started it.
//
// Every answer here is canned. The shapes are the vendor's own, as its console
// reads them: a card list under `items`, and one answer to both a spend and an
// operation read — `state: "used"` with the card, the operation, the workspace
// and the windows it cleared.
import { afterEach, beforeEach, test } from "bun:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { OpenDesignAuthPlugin, _internal } from "./index.mjs"

const { cardsOf, cardToSpend, clearedMessage, readOperation, spendCard, usedBy } = _internal

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const card = (id, expiresAt, state = "available") => ({ id, state, issuedAt: "2026-11-17T13:01:36.820Z", expiresAt, sourceLabel: "Invite reward" })
const nap = async () => {}

// The answer the vendor gives a spend that landed.
const used = (op, cardId, workspaceId, windows = [{ name: "5 hours" }, { name: "7 days" }]) =>
  ({ state: "used", cardId, operationId: op, workspaceId, windows })

let calls
let realFetch

// stub answers every request from `router`, and records what was asked.
function stub(router) {
  calls = []
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url).replace("https://amr-api.open-design.ai", ""),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(init.body) : null,
    }
    calls.push(call)
    return router(call, calls.length)
  }
  return calls
}

const spends = () => calls.filter((c) => c.method === "POST")
const reads = (path) => calls.filter((c) => c.method === "GET" && c.url.includes(path))

// wire answers the reads the plugin makes around a spend, in one place, so a
// check below only says what it is changing about the spend itself.
function wire({ cards = [card("c2", "2026-12-05T00:00:00Z"), card("c1", "2026-12-17T00:00:00Z")], spend, operation } = {}) {
  return stub((call, n) => {
    if (call.url.endsWith("/api/v1/workspaces/current")) return json(200, { activeWorkspaceId: "w1" })
    if (call.url.includes("/billing/preflight")) {
      return json(200, {
        balanceUsd: "0.96",
        codingPlan: { eligible: true, windows: [{ durationSeconds: 18000, usedCredits: 100, limitCredits: 50000, resetsAt: "2026-12-01T12:00:00Z" }] },
      })
    }
    if (call.url.endsWith("/api/v1/billing/summary")) {
      return json(200, { membershipTier: "go", balanceUsd: "0.96", subscriptionStatus: "active", subscriptionCurrentPeriodEnd: "2026-12-10T07:01:49Z" })
    }
    if (call.url.includes("/api/v1/reset-cards?") && call.method === "GET") {
      return json(200, { usage: { successfulUseCount: 0, successfulUseLimit: 6, remainingSuccessfulUses: 6 }, items: cards })
    }
    if (call.url.includes("/api/v1/reset-cards/") && call.url.endsWith("/use") && call.method === "POST") {
      return spend ? spend(call, n) : json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    }
    if (call.url.includes("/api/v1/reset-operations/")) {
      return operation ? operation(call, n) : json(404, { error: { message: "not found" } })
    }
    return json(404, { error: { message: `unexpected ${call.method} ${call.url}` } })
  })
}

const signedIn = async () => ({ type: "oauth", access: "sk-amr-x", control: "vela_ctrl_x", accountId: "a@b.c" })

// Every host gets a directory of its own: a click writes the record of a spend
// before it makes one, and a host that cannot write it refuses to spend at all.
// A test that wants two hosts to share a record passes the same directory.
let dirs = []
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), "od-reset-"))
  dirs.push(d)
  return d
}
const plugin = (magpie = { cardActions: true }, stateDirectory = newDir()) => OpenDesignAuthPlugin({ magpie, stateDirectory })

beforeEach(() => {
  realFetch = globalThis.fetch
  dirs = []
})
afterEach(() => {
  // a stub that outlives its check would answer the next one
  globalThis.fetch = realFetch
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

// ---- reading the cards -------------------------------------------------------

test("a card with no id, a spent card and an expired one are all left out", async () => {
  stub(() => json(200, {
    usage: { remainingSuccessfulUses: 6 },
    items: [
      card("live", "2099-01-01T00:00:00Z"),
      card("spent", "2099-01-01T00:00:00Z", "used"),
      card("gone", "2020-01-01T00:00:00Z"),
      { state: "available", expiresAt: "2099-01-01T00:00:00Z" },
    ],
  }))
  const cards = await cardsOf("vela_ctrl_x", "available")
  assert.deepEqual(cards.map((c) => c.id), ["live"])
})

test("a 200 in a shape this plugin does not know is a failed read, not an empty account", async () => {
  // `data` instead of `items`: saying "no cards" here would be indistinguishable
  // from an account that has none, for as long as the shape stays different
  stub(() => json(200, { data: [card("c1", "2099-01-01T00:00:00Z")] }))
  await assert.rejects(() => cardsOf("vela_ctrl_x", "available"), /shape this plugin does not know/)
})

test("a refused sign-in is the sign-in, wherever it is read", async () => {
  stub(() => json(401, { error: { message: "unauthorized" } }))
  await assert.rejects(() => cardsOf("vela_ctrl_x", "available"), (e) => e.signIn === "expired")
})

test("the card that runs out first is the one chosen, and an unreadable date goes last", () => {
  assert.equal(cardToSpend([card("late", "2026-12-17T00:00:00Z"), card("early", "2026-12-05T00:00:00Z")]).id, "early")
  assert.equal(cardToSpend([]), null)
  assert.equal(cardToSpend([{ id: "no-date" }, card("dated", "2030-01-01T00:00:00Z")]).id, "dated")
})

// ---- the spend ---------------------------------------------------------------

test("a spend asked again after a dropped answer keeps the one operation id", async () => {
  calls = []
  const seen = stub((call) => {
    if (seen.__n === undefined) seen.__n = 0
    return ++seen.__n < 3 ? json(502, { error: "bad gateway" }) : json(200, used(call.body.operationId, "c2", call.body.workspaceId))
  })
  const { r, tries } = await spendCard("k", { cardId: "c2", workspaceId: "w1", operationId: "op-1", nap })
  assert.equal(r.status, 200)
  assert.equal(tries, 3)
  assert.equal(spends().length, 3)
  assert.deepEqual([...new Set(spends().map((c) => c.body.operationId))], ["op-1"])
  assert.equal(spends()[0].url, "/api/v1/reset-cards/c2/use")
})

test("an answer the control plane gave is never asked again", async () => {
  stub(() => json(409, { error: { message: "reset card already used" } }))
  const { r, tries } = await spendCard("k", { cardId: "c2", workspaceId: "w1", operationId: "op-2", nap })
  assert.equal(r.status, 409)
  // a refusal to the first ask is the answer; only a re-ask's refusal is
  // ambiguous, and `tries` is what tells the two apart
  assert.equal(tries, 1)
  assert.equal(spends().length, 1)
})

test("a cancelled spend is unknown, not a failure to report as one", async () => {
  const gone = new AbortController()
  gone.abort()
  stub(() => { throw new Error("aborted") })
  const { r } = await spendCard("k", { cardId: "c2", workspaceId: "w1", operationId: "op-3", nap, signal: gone.signal })
  assert.equal(r, null, "a cancelled ask is no answer at all")
})

test("a 404 is the control plane having no record, the one reading that allows another ask", async () => {
  stub(() => json(404, { error: { message: "not found" } }))
  const op = { cardId: "c2", operationId: "op-1", workspaceId: "w1" }
  assert.equal((await readOperation("k", op)).kind, "no-record")
})

test("a record this plugin cannot read is unknown, never 'did not spend'", async () => {
  // the real endpoint's shape was never observed, so a body that does not name
  // this card, operation and workspace must not be taken as "the card is still
  // there" — that reading is what spends a second card
  const op = { cardId: "c2", operationId: "op-1", workspaceId: "w1" }
  stub(() => json(200, { operation: { ...used("op-1", "c2", "w1") } }))
  assert.equal((await readOperation("k", op)).kind, "unknown-operation")
  stub(() => json(200, used("op-1", "c2", "w1")))
  assert.equal((await readOperation("k", op)).kind, "landed")
  stub(() => json(200, { state: "processing", operationId: "op-1", cardId: "c2", workspaceId: "w1" }))
  assert.equal((await readOperation("k", op)).kind, "unknown-operation", "still settling is not a verdict")
  stub(() => json(200, { state: "failed", operationId: "op-1", cardId: "c2", workspaceId: "w1" }))
  assert.equal((await readOperation("k", op)).kind, "failed-operation")
  // a terminal failure naming another operation is not evidence about this one
  stub(() => json(200, { state: "failed", operationId: "op-OTHER" }))
  assert.equal((await readOperation("k", op)).kind, "unknown-operation")
  stub(() => json(401, { error: { message: "unauthorized" } }))
  const seen = await readOperation("k", op)
  assert.equal(seen.kind, "unknown-operation")
  assert.equal(seen.signIn, true, "a lapsed sign-in says nothing about the card")
})

test("only this card, this operation and this workspace is evidence of a spend", () => {
  const mine = { cardId: "c2", operationId: "op-1", workspaceId: "w1" }
  assert.equal(usedBy(used("op-1", "c2", "w1"), mine), true)
  assert.equal(usedBy(used("op-1", "c2", "w1"), { ...mine, cardId: "c9" }), false)
  assert.equal(usedBy(used("op-9", "c2", "w1"), mine), false)
  assert.equal(usedBy(used("op-1", "c2", "w9"), { ...mine, workspaceId: "w1" }), false, "another workspace is not this spend")
  assert.equal(usedBy({ ...used("op-1", "c2", "w1"), state: "pending" }, mine), false)
  assert.equal(usedBy(null, mine), false)
})

test("the windows named are the ones the answer names", () => {
  assert.equal(clearedMessage(used("op", "c2", "w1")), "Reset card used: 5 hours and 7 days cleared. · 重置卡已使用：5 小时、7 天 已清空。")
  assert.equal(clearedMessage({ state: "used" }), "Reset card used. · 重置卡已使用。")
})

// ---- what is never allowed out ----------------------------------------------


// ---- the card on the usage page ---------------------------------------------

test("the count is the cards the list holds, and the button names the first to run out", async () => {
  wire()
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.resets.count, 2)
  assert.equal(u.resets.until, "2026-12-05T00:00:00.000Z")
  assert.equal(u.actions.length, 2)
  assert.equal(u.actions[0].id, "use-reset")
  assert.equal(u.actions[1].id, "reset-cards-help")
  // magpie does not localize a label or a confirm, and hands a plugin no
  // locale, so both languages live in the one string and both must be there
  assert.ok(u.actions[0].label.length <= 40)
  assert.ok(u.actions[0].confirm.length <= 300)
  assert.match(u.actions[0].label, /Use a reset card/)
  assert.match(u.actions[0].label, /用一张重置卡/)
  assert.match(u.actions[0].confirm, /Spend 1 of the 2 reset cards/)
  assert.match(u.actions[0].confirm, /将用掉 2 张重置卡中的 1 张/)
  assert.match(u.actions[0].confirm, /2026-12-05/)
  assert.equal(u.windows.length, 1)
  assert.equal(u.signIn, "kept")
})

test("the confirm stays inside magpie's 300 characters however many cards there are", async () => {
  const many = Array.from({ length: 100 }, (_, i) => card(`c${i}`, `2027-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`))
  wire({ cards: many })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.actions[0].confirm.length <= 300, true, `confirm was ${u.actions[0].confirm.length}`)
})

test("an older magpie, and OpenCode, still get the count but no button", async () => {
  wire()
  const u = await (await OpenDesignAuthPlugin({})).auth.usage(signedIn)
  assert.equal(u.resets.count, 2)
  assert.equal(u.actions, undefined)
})

test("an account with no card is told so, and still gets the page that explains it", async () => {
  wire({ cards: [] })
  const u = await (await plugin()).auth.usage(signedIn)
  // magpie renders count 0 as "0 resets": an account with none is better told
  // that than shown nothing, which reads as "this plugin has no such feature"
  assert.equal(u.resets.count, 0)
  assert.deepEqual(u.actions.map((a) => a.id), ["reset-cards-help"])
})

test("a card read that failed reports no count at all, so it cannot look like none", async () => {
  stub((call) => {
    if (call.url.endsWith("/api/v1/workspaces/current")) return json(200, { activeWorkspaceId: "w1" })
    if (call.url.includes("/billing/preflight")) return json(200, { balanceUsd: "0.96", codingPlan: { eligible: true, windows: [] } })
    if (call.url.endsWith("/api/v1/billing/summary")) return json(200, { membershipTier: "go" })
    if (call.url.includes("/api/v1/reset-cards")) return json(500, { error: { message: "boom" } })
    return json(404, {})
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.resets, undefined)
  // the page button survives a failed read: it spends nothing, and a read that
  // failed is when a reader most wants to be told what a card is
  assert.deepEqual(u.actions.map((a) => a.id), ["reset-cards-help"])
  assert.equal(u.windows.length, 0)
  assert.equal(u.signIn, "kept")
})

test("the page button opens the page and spends nothing", async () => {
  const calls = wire({ cards: [] })
  const hooks = await plugin()
  const r = await hooks.auth.action(signedIn, {}, { id: "reset-cards-help" })
  assert.equal(r.url, "https://open-design.ai/cloud/reset")
  assert.equal(spends().length, 0)
  assert.equal(calls.length, 0, "no request was made to spend or read anything")
})

// ---- pressing the button ------------------------------------------------------

test("the button spends the soonest card, and says what was cleared", async () => {
  wire()
  const r = await (await plugin()).auth.action(signedIn, { id: "opendesign" }, { id: "use-reset" })
  assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
  assert.equal(spends().length, 1)
  assert.equal(spends()[0].url, "/api/v1/reset-cards/c2/use")
  assert.equal(spends()[0].body.workspaceId, "w1")
})

test("a double click spends one card, not two", async () => {
  let release
  const gate = new Promise((r) => { release = r })
  wire({
    spend: async (call) => {
      await gate
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
  })
  const hooks = await plugin()
  const first = hooks.auth.action(signedIn, {}, { id: "use-reset" })
  const second = hooks.auth.action(signedIn, {}, { id: "use-reset" })
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(spends().length, 1)
  assert.equal(a.message, b.message)
})

test("a lost answer keeps the operation, and the next click asks that same spend", async () => {
  let n = 0
  wire({
    spend: (call) => {
      // the first click's three attempts all lose their answer
      if (++n <= 3) throw new Error("socket closed")
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
    operation: () => json(404, { error: { message: "not found" } }),
  })
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
  const firstId = spends()[0].body.operationId

  const r = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
  // the second click asked the same operation, and so the same card
  // the second click is the FOURTH post: the first click used three tries. The
  // second one's post is the only one that can show it resumed rather than
  // spent again, and [1] would be the first click's own retry, which is always
  // the same id and asserts nothing.
  assert.equal(spends().length, 4)
  assert.equal(spends()[3].body.operationId, firstId)
  assert.equal(spends()[3].body.cardId, spends()[0].body.cardId)
  assert.equal(spends().length, 4) // three that lost their answer, then the one that landed
})

test("a spend that landed but whose answer was lost is found on the next click", async () => {
  let n = 0
  let reads = 0
  wire({
    spend: (call) => {
      if (++n <= 3) throw new Error("socket closed")
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
    // the first click cannot read the operation; the second one can, and it says
    // the spend landed — so no second spend is asked for
    operation: (call) => (++reads === 1
      ? json(404, { error: { message: "not found" } })
      : json(200, used(call.url.split("/").pop(), "c2", "w1"))),
  })
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
  const r = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
  assert.equal(spends().length, 3, "the second click asked no new spend")
})

test("a spend whose answer was lost is settled by the next click, never by a guess in this one", async () => {
  let n = 0
  wire({
    spend: (call) => {
      if (++n <= 3) throw new Error("socket closed")
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
    operation: (call) => json(200, used(call.url.split("/").pop(), "c2", "w1")),
  })
  const hooks = await plugin()
  // The click that lost every answer says so rather than act on a record it
  // went looking for after the fact. That is deliberate: the same "read the
  // operation and decide" move, made after a refusal, is what spends a second
  // card when the vendor's 409 means "this very operation already used it".
  // One rule for both cases is one rule to audit.
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
  const posted = spends().length
  const r = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
  assert.equal(spends().length, posted, "the second click settles the record; it does not spend again")
})

test("a re-ask refused while the operation reads 404 keeps the record", async () => {
  // One click, nothing pending. The first ask lands and its answer is lost; the
  // re-ask is refused because that very operation used the card; and the
  // operation read 404s — which is also what a wrong path, a gateway rule, or a
  // read that has not caught up answers. Believing that 404 is how one click
  // clears its own record, and the click after it spends a second card.
  const dir = newDir()
  let n = 0
  wire({
    spend: () => {
      if (++n === 1) throw new Error("socket closed")
      return json(409, { error: { message: "reset card is no longer available" } })
    },
    operation: () => json(404, { error: { message: "not found" } }),
  })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
  const kept = JSON.parse(readFileSync(join(dir, "opendesign-reset-pending.json"), "utf8"))
  assert.equal(kept.pending.length, 1, "a record that may have landed was cleared")
  assert.equal(kept.pending[0].cardId, "c2")
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
})
test("a refusal the control plane means is reported, and nothing is left pending", async () => {
  wire({ spend: () => json(409, { error: { message: "reset card is no longer available" } }) })
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /reset card is no longer available/)
  // a later click picks a card again rather than resuming a refused operation
  wire()
  const r = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
})

test("an answer that names another card is not success", async () => {
  wire({ spend: (call) => json(200, used(call.body.operationId, "some-other-card", call.body.workspaceId)) })
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
})

test("an unconfirmed spend is kept on disk, so the next host resumes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "od-reset-"))
  try {
    let n = 0
    wire({
      spend: () => {
        if (++n <= 3) throw new Error("socket closed")
        return json(200, {})
      },
      operation: () => json(404, { error: { message: "not found" } }),
    })
    const first = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
    const refused = await first.auth.action(signedIn, {}, { id: "use-reset" }).catch((e) => e)
    assert.match(refused.message, /may already be spent/)
    // magpie cuts a message at 300 characters, and the path comes last: a
    // longer one loses the part that says where the record is
    assert.ok(refused.message.length <= 300, `message was ${refused.message.length}`)
    const kept = JSON.parse(readFileSync(join(dir, "opendesign-reset-pending.json"), "utf8"))
    const firstId = spends()[0].body.operationId
    assert.equal(kept.pending.length, 1)
    assert.equal(kept.pending[0].operationId, firstId)
    assert.equal(kept.pending[0].cardId, "c2")

    // the next `magpie quota action` is its own host: it starts from that file,
    // not from nothing, and so asks the same spend rather than a new one
    wire({
      spend: (call) => json(200, used(call.body.operationId, "c2", call.body.workspaceId)),
      operation: () => json(404, { error: { message: "not found" } }),
    })
    const second = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
    const r = await second.auth.action(signedIn, {}, { id: "use-reset" })
    assert.match(r.message, /^Reset card used: 5 hours and 7 days cleared\. · 重置卡已使用：/)
    assert.equal(spends()[0].body.operationId, firstId)
    // and what it settled is no longer waiting
    const after = JSON.parse(readFileSync(join(dir, "opendesign-reset-pending.json"), "utf8"))
    assert.deepEqual(after.pending, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- the lock as a referee --------------------------------------------------

test("a second host's click while the first is still spending is refused, not queued", async () => {
  // The README says a second click is told another reset is running. Queuing it
  // until the first finishes and then letting it spend is the same as two cards
  // for one intent: by then the record is settled and empty, and the queued
  // click reads that emptiness as "nothing pending".
  const dir = newDir()
  let entered
  const inside = new Promise((r) => { entered = r })
  let release
  wire({
    spend: async (call) => {
      entered()
      await new Promise((r) => { release = r })
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
  })
  const first = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const second = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const running = first.auth.action(signedIn, {}, { id: "use-reset" })
  await inside // the first click is inside its POST, holding the lock
  const waiting = second.auth.action(signedIn, {}, { id: "use-reset" })
  // the first finishes while the second is still inside its window: a queuing
  // implementation would now acquire the lock, read the record it has just
  // been settled empty, and spend a second card
  setTimeout(release, 300)
  await assert.rejects(() => waiting, /Another reset is running/)
  assert.match((await running).message, /^Reset card used/)
  assert.deepEqual(spends().map((c) => c.url), ["/api/v1/reset-cards/c2/use"], "the second host spent a card too")
})

test("a record missing its card is refused, not resumed onto another card", async () => {
  // The card whose fate is unknown is the one the record names. Filling a
  // missing id from the account current cards would ask a DIFFERENT card at the
  // old operation id, and spend that one instead.
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], operationId: "op-x", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire({ operation: () => json(404, { error: { message: "not found" } }) })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /cannot place/)
  assert.equal(spends().length, 0, "posted to a card it substituted for the one the record named")
})

test("a record missing its workspace is refused too", async () => {
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "op-x", at: Date.now() }] }, null, 1))
  wire({ operation: () => json(404, { error: { message: "not found" } }) })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /cannot place/)
  assert.equal(spends().length, 0)
})

test("a resume keeps every name the record already had", async () => {
  // Dropping an alias makes the record an orphan after the next sign-in change,
  // and an orphan is a second card: the new sign-in cannot find it and picks
  // one of its own.
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  const keyOnly = async () => ({ type: "api", control: "vela_ctrl_x" })
  wire({
    spend: () => { throw new Error("socket closed") },
    operation: () => json(404, { error: { message: "not found" } }),
  })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  // the window signs in with an account, so the record carries its name and the
  // hash of the key
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /may already be spent/)
  const before = JSON.parse(readFileSync(file, "utf8")).pending[0]
  assert.ok(before.ids.includes("a@b.c"))
  // the same account, signed in by the bare key, resumes that record
  await assert.rejects(() => hooks.auth.action(keyOnly, {}, { id: "use-reset" }), /may already be spent/)
  const after = JSON.parse(readFileSync(file, "utf8")).pending[0]
  assert.ok(after.ids.includes("a@b.c"), "the window name was dropped from the record")
  assert.equal(after.cardId, before.cardId)
})

test("a control key is never accepted where an account name belongs", async () => {
  // an earlier build fell back to writing the key itself here. A credential is
  // not a name: it is dropped, and when nothing else is left the record stops
  // the click rather than spend against an identity this plugin invented
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["vela_ctrl_SECRET"], cardId: "c2", operationId: "op-x", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /cannot place/)
  assert.equal(spends().length, 0)
  const body = readFileSync(file, "utf8")
  assert.ok(body.includes("vela_ctrl_SECRET"), "the file was rewritten while it still held a credential")
})
// ---- a record that cannot be used ------------------------------------------

test("an entry the plugin cannot place stops the click, and is not dropped", async () => {
  // a reader who edits the file by hand leaves half an entry behind, and that
  // entry may be the only record of a spend that already landed
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  const stray = { cardId: "c2", operationId: "op-x", workspaceId: "w1", at: Date.now() }
  writeFileSync(file, JSON.stringify({ pending: [stray] }, null, 1))
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /cannot place/)
  assert.equal(spends().length, 0, "posted while a record it could not place was waiting")
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).pending, [stray], "the entry was dropped from the file")
})

test("a record path that is not a file stops the click before it starts", async () => {
  const dir = newDir()
  mkdirSync(join(dir, "opendesign-reset-pending.json"))
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /could not be read/)
  assert.equal(spends().length, 0)
})

test("a landed spend whose record cannot be rewritten still reports success", async () => {
  // the settle is best effort: the card is already gone, so failing to write
  // the news must not tell the reader that nothing was spent
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  wire({
    spend: (call) => {
      rmSync(file, { force: true })
      mkdirSync(file)
      return json(200, used(call.body.operationId, "c2", call.body.workspaceId))
    },
  })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const r = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(r.message, /^Reset card used/)
  assert.equal(spends().length, 1)
})
test("a record that cannot be read stops the spend before it starts", async () => {
  const dir = newDir()
  writeFileSync(join(dir, "opendesign-reset-pending.json"), '{"pending":[{"ids":["a@b.c"],"cardId":"c2",')
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /damaged/)
  assert.equal(spends().length, 0, "posted while a record it could not read was waiting")
})

test("a record that cannot be written stops the spend before the POST", async () => {
  const dir = newDir()
  const notADir = join(dir, "file")
  writeFileSync(notADir, "x")
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: notADir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }))
  assert.equal(spends().length, 0, "posted with no record on disk to resume from")
})

test("the account's key never reaches the record file", async () => {
  // a sign-in with no id, no email and no uid is named by a hash; the key itself
  // is the credential the control plane takes, and it is never written
  const dir = newDir()
  const keyOnly = async () => ({ type: "api", control: "vela_ctrl_SECRETSECRET" })
  wire({
    spend: () => { throw new Error("socket closed") },
    operation: () => json(503, { error: { message: "down" } }),
  })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(keyOnly, {}, { id: "use-reset" }), /may already be spent/)
  const body = readFileSync(join(dir, "opendesign-reset-pending.json"), "utf8")
  assert.ok(!body.includes("vela_ctrl_SECRET"), body)
})
test("an action id this plugin does not offer sends nothing", async () => {
  wire()
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "top-up" }), /no card action called top-up/)
  assert.equal(calls.length, 0)
})

test("a magpie that never shows card actions cannot have one run anyway", async () => {
  wire()
  const hooks = await OpenDesignAuthPlugin({})
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /does not run card actions/)
  assert.equal(calls.length, 0)
})

test("an API-key sign-in has no plan to reset", async () => {
  wire()
  const hooks = await plugin()
  await assert.rejects(
    () => hooks.auth.action(async () => ({ type: "api", key: "sk-amr-x" }), {}, { id: "use-reset" }),
    /needs the account sign-in/,
  )
})

test("the workspace a spend targets is read fresh, not taken from the usage cache", async () => {
  wire()
  const hooks = await plugin()
  await hooks.auth.usage(signedIn) // fills the cache with w1
  wire({ cards: [card("c2", "2026-12-05T00:00:00Z")] })
  let current = "w1"
  const inner = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/api/v1/workspaces/current")) {
      current = "w2"
      return json(200, { activeWorkspaceId: "w2" })
    }
    return inner(url, init)
  }
  await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.equal(spends().at(-1).body.workspaceId, "w2")
})

test("a record waiting with no cards left still offers the action, to settle it", async () => {
  wire({ cards: [] })
  const dir = newDir()
  writeFileSync(join(dir, "opendesign-reset-pending.json"), JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  const u = await (await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })).auth.usage(signedIn)
  // the card that record names is already spent, so the vendor lists nothing;
  // offering the button from the count alone would leave settling it reachable
  // only by editing the file by hand
  assert.equal(u.resets.count, 0)
  assert.deepEqual(u.actions.map((a) => a.id), ["use-reset", "reset-cards-help"])
  assert.match(u.actions[0].confirm, /Settle/)
  assert.match(u.actions[0].confirm, /结算/)
  // and it must not read as a promise to spend another card
  assert.doesNotMatch(u.actions[0].confirm, /Spend 1/)
  assert.ok(u.actions[0].confirm.length <= 300)
})

test("a reading that fails outright still offers the page", async () => {
  stub((call) => {
    if (call.url.endsWith("/api/v1/workspaces/current")) return json(200, { activeWorkspaceId: "w1" })
    if (call.url.includes("/billing/preflight")) return json(502, { error: { message: "boom" } })
    return json(404, {})
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.windows.length, 0)
  assert.match(u.error, /boom/)
  // the button lives outside the reading's try, or one failed call would hide
  // the feature itself
  assert.deepEqual(u.actions.map((a) => a.id), ["reset-cards-help"])
})
test("a record that cannot be read is reported on the card, not hidden", async () => {
  wire({ cards: [] })
  const dir = newDir()
  writeFileSync(join(dir, "opendesign-reset-pending.json"), "{ not json", "utf8")
  const u = await (await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })).auth.usage(signedIn)
  // a click refuses on this record before any POST, so the reading says so too
  // rather than showing an empty card that looks settled
  assert.match(u.error, /damaged/)
  assert.deepEqual(u.actions.map((a) => a.id), ["reset-cards-help"])
})