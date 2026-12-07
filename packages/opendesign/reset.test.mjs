// The reset cards: reading them, choosing the one that runs out first, and
// spending one at an operation id that outlives the click that started it.
//
// Every answer here is canned. The shapes are the vendor's own, as its console
// reads them: a card list under `items`, and one answer to both a spend and an
// operation read — `state: "used"` with the card, the operation, the workspace
// and the windows it cleared.
import { afterEach, beforeEach, test } from "bun:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { OpenDesignAuthPlugin, _internal } from "./index.mjs"

const { cardsOf, cardToSpend, clearedMessage, eachOf, giveBack, lockIsLive, maskedLabel, readOperation, rewardsOf, said, scrub, spendCard, usedBy } = _internal

// chmod does not deny access on Windows, and root reads through it, so the one
// check that builds a permission failure is skipped there.
const posixOnly = process.platform !== "win32" && process.getuid?.() !== 0

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const card = (id, expiresAt, state = "issued") => ({ id, state, issuedAt: "2026-11-17T13:01:36.820Z", expiresAt, sourceLabel: "Invite reward" })
// cardsOf drops a card whose expiry has passed, by the real clock, so a card a
// check expects to be offered expires relative to now, never on a fixed date:
// "2026-12-05T00:00:00Z" did, and every check of the button went red that
// midnight UTC. SOON and LATER are days apart and days ahead, so neither a slow
// run nor any time zone brings either one to the edge.
const DAY = 86_400_000
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString()
const SOON = inDays(12)
const LATER = inDays(24)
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
      // the headers and the budget the request was made with: a read that
      // named the key and left no budget behind would be neither
      headers: { ...(init.headers ?? {}) },
      signal: init.signal,
    }
    calls.push(call)
    return router(call, calls.length)
  }
  return calls
}

const spends = () => calls.filter((c) => c.method === "POST")
const reads = (path) => calls.filter((c) => c.method === "GET" && c.url.includes(path))

// wire answers the reads the plugin makes around a spend, in one place, so a
// check below only says what it is changing about the spend itself. `rewards` is
// the invite ledger: by default an account that has invited nobody, which is a
// reading and not a failure.
function wire({ cards = [card("c2", SOON), card("c1", LATER)], spend, operation, rewards } = {}) {
  return stub((call, n) => {
    if (call.url.endsWith("/api/v1/workspaces/current")) return json(200, { activeWorkspaceId: "w1" })
    if (call.url.includes("/api/v1/referrals/me/records")) {
      return rewards ? rewards(call, n) : json(200, { items: [], myInviteeReward: null })
    }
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

test("a card the vendor lists as issued is offered, as its console shows it", async () => {
  // measured on the account: the console's "available" tab shows a card whose
  // state is `issued`, so requiring `available` here hid every granted card
  stub(() => json(200, { usage: { remainingSuccessfulUses: 6 }, items: [card("c1", "2099-01-01T00:00:00Z", "issued")] }))
  const cards = await cardsOf("vela_ctrl_x", "available")
  assert.deepEqual(cards.map((c) => c.id), ["c1"])
})

test("a state this build has never seen is offered, not hidden", async () => {
  // the tab is the vendor's answer to "may this be spent": a state added after
  // this build must not make a card the console offers vanish from magpie
  stub(() => json(200, { usage: { remainingSuccessfulUses: 6 }, items: [card("c1", "2099-01-01T00:00:00Z", "reviewing")] }))
  const cards = await cardsOf("vela_ctrl_x", "available")
  assert.deepEqual(cards.map((c) => c.id), ["c1"])
})

test("only a state that says the card is over is dropped", async () => {
  const over = ["used", "expired", "revoked", "canceled", "cancelled", "rejected", "failed"]
  stub(() => json(200, {
    usage: { remainingSuccessfulUses: 6 },
    items: [...over.map((state, i) => card(`over-${i}`, "2099-01-01T00:00:00Z", state)), card("live", "2099-01-01T00:00:00Z", "issued")],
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
  assert.equal(usedBy({ ...used("op-1", "c2", "w1"), windows: [] }, mine), true, "a used card is spent even when the answer lists no windows")
  assert.equal(usedBy(null, mine), false)
})

test("a business code is said as a sentence, not left as a code", () => {
  assert.match(said({ error: "reset_busy" }, "fallback"), /another reset is already running/)
  assert.match(said({ error: "reset_busy" }, "fallback"), /另一笔重置正在进行/)
  assert.match(said({ error: "reset_card_use_limit_reached" }, "fallback"), /use limit/)
  assert.match(said({ error: "subscription_inactive" }, "fallback"), /subscription is inactive/)
  assert.equal(said({ error: "unauthorized" }, "fallback"), "unauthorized")
  assert.equal(said({ error: "constructor" }, "fallback"), "constructor")
  assert.equal(said({ error: "<html>" }, "fallback"), "fallback")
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
  assert.equal(u.resets.until, SOON)
  assert.equal(u.actions.length, 2)
  assert.match(u.actions[0].id, /^use-reset-[0-9a-f]{12}$/)
  assert.equal(u.actions[1].id, "reset-cards-help")
  // magpie does not localize a label or a confirm, and hands a plugin no
  // locale, so both languages live in the one string and both must be there
  assert.ok(u.actions[0].label.length <= 40)
  assert.ok(u.actions[0].confirm.length <= 300)
  assert.match(u.actions[0].label, /Use a reset card/)
  assert.match(u.actions[0].label, /用一张重置卡/)
  assert.match(u.actions[0].confirm, /Spend 1 of the 2 reset cards/)
  assert.match(u.actions[0].confirm, /将用掉 2 张重置卡中的 1 张/)
  assert.ok(u.actions[0].confirm.includes(SOON.slice(0, 10)), u.actions[0].confirm)
  assert.equal(u.windows.length, 1)
  assert.equal(u.signIn, "kept")
})

test("the confirm stays inside magpie's 300 characters however many cards there are", async () => {
  const many = Array.from({ length: 100 }, (_, i) => card(`c${i}`, inDays((i % 28) + 1)))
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

test("a card read refused as a sign-in marks the sign-in, not silence", async () => {
  stub((call) => {
    if (call.url.endsWith("/api/v1/workspaces/current")) return json(200, { activeWorkspaceId: "w1" })
    if (call.url.includes("/billing/preflight")) return json(200, { balanceUsd: "0.96", codingPlan: { eligible: true, windows: [] } })
    if (call.url.endsWith("/api/v1/billing/summary")) return json(200, { membershipTier: "go" })
    if (call.url.includes("/api/v1/reset-cards")) return json(401, { error: { message: "unauthorized" } })
    return json(404, {})
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.signIn, "expired")
  assert.match(u.error, /sign-in/)
  assert.equal(u.resets, undefined)
})

test("the page button opens the page and spends nothing", async () => {
  const calls = wire({ cards: [] })
  const hooks = await plugin()
  const r = await hooks.auth.action(signedIn, {}, { id: "reset-cards-help" })
  assert.equal(r.url, "https://open-design.ai/cloud/reset")
  assert.equal(spends().length, 0)
  assert.equal(calls.length, 0, "no request was made to spend or read anything")
})

// ---- the invite campaign -----------------------------------------------------

test("a pending invite is on the card with its due date, and the count stays the spendable cards", async () => {
  wire({
    rewards: () => json(200, {
      items: [{ id: "r1", status: "pending", rewardState: "pending", dueAt: "2026-12-08T10:44:44Z", inviteeLabel: "qian_jia", reasonCode: "invite_subscribed" }],
      myInviteeReward: null,
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  // a reward is not a card yet: counting it would offer a card that is not issued
  assert.equal(u.resets.count, 2)
  assert.deepEqual(u.resets.rewards, [{ status: "pending", dueAt: "2026-12-08T10:44:44.000Z", label: "q***a" }])
})

test("a reward under review is shown as review, from either field the ledger keeps it in", async () => {
  wire({
    rewards: () => json(200, {
      items: [
        { id: "r1", status: "review", inviteeLabel: "aaa" },
        { id: "r2", rewardState: "review", inviterLabel: "bob" },
        { id: "r3", status: "issued", rewardState: "pending", inviteeLabel: "carl" },
        { id: "r4", status: "issued", rewardState: "issued", inviteeLabel: "dan" },
      ],
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  // an issued reward is a card in the tab above, so it is not repeated here
  assert.deepEqual(u.resets.rewards.map((r) => r.status), ["review", "review", "pending"])
  assert.deepEqual(u.resets.rewards.map((r) => r.label), ["a**", "b**", "c***l"])
})

test("status wins when both state fields are open", () => {
  const rewards = rewardsOf({ items: [
    { id: "r1", status: "review", rewardState: "pending" },
    { id: "r2", status: "pending", rewardState: "review" },
  ] })
  assert.deepEqual(rewards.map((r) => r.status), ["review", "pending"])
})

test("the reward owed as somebody's invitee is shown, and one record seen from both sides counts once", async () => {
  // measured 2026-12-07: the invitee's own myInviteeReward was the inviter's
  // item, so the two lists are one ledger seen from each side
  const record = { id: "r1", status: "pending", rewardState: "pending", dueAt: "2026-12-08T10:44:44Z" }
  wire({
    rewards: () => json(200, {
      items: [{ ...record, inviteeLabel: "qian_jia" }],
      myInviteeReward: { ...record, inviterLabel: "1933286507" },
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.deepEqual(u.resets.rewards, [{ status: "pending", dueAt: "2026-12-08T10:44:44.000Z", label: "q***a" }])
})

test("one record with no id on either side is still counted once", async () => {
  // the shape this was written from gave no id, so identity falls back to the
  // state and the instant the two sides share
  wire({
    rewards: () => json(200, {
      items: [{ status: "pending", dueAt: "2026-12-08T10:44:44Z", inviteeLabel: "qian_jia" }],
      myInviteeReward: { status: "pending", dueAt: "2026-12-08T10:44:44Z", inviterLabel: "1933286507" },
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.resets.rewards.length, 1)
})

test("the soonest due reward comes first, and one with no due date last", async () => {
  wire({
    rewards: () => json(200, {
      items: [
        { id: "later", status: "pending", dueAt: "2026-12-10T00:00:00Z", inviteeLabel: "a1234" },
        { id: "undated", status: "review", inviteeLabel: "b1234" },
        { id: "soon", status: "pending", dueAt: "2026-12-08T00:00:00Z", inviteeLabel: "c1234" },
      ],
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.deepEqual(u.resets.rewards.map((r) => r.dueAt), ["2026-12-08T00:00:00.000Z", "2026-12-10T00:00:00.000Z", undefined])
  assert.deepEqual(u.resets.rewards.map((r) => r.status), ["pending", "pending", "review"])
})

test("a referral read that hangs does not hold the card behind it", async () => {
  wire({
    rewards: (call) => new Promise((_, reject) => {
      call.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
    }),
  })
  const started = Date.now()
  const u = await (await plugin()).auth.usage(signedIn)
  const ms = Date.now() - started
  assert.equal(u.resets.count, 2, "the cards are read without the ledger")
  assert.ok(ms < 3000, `usage waited ${ms}ms for the ledger`)
})

test("a referral read that failed says nothing about rewards, and the cards still report", async () => {
  // every way the read can miss: a refusal, a server error, a body in another
  // shape, and a connection that dropped. None of them is an empty ledger, and
  // none of them is an error about the plan.
  const answers = [
    () => json(500, { error: { message: "boom" } }),
    () => json(401, { error: { message: "unauthorized" } }),
    () => json(200, { data: [] }),
    () => json(200, { items: "nope" }),
    () => { throw new Error("socket closed") },
  ]
  for (const answer of answers) {
    wire({ rewards: answer })
    const u = await (await plugin()).auth.usage(signedIn)
    assert.equal(u.resets.count, 2, "the card line went with the ledger")
    assert.equal(u.resets.rewards, undefined, "a failed read was shown as an empty ledger")
    assert.equal(u.error, undefined, "the referral read put an error on the plan")
  }
})

test("a ledger with nothing open is a reading, so it says no rewards rather than nothing", async () => {
  wire({ rewards: () => json(200, { items: [{ id: "r0", status: "issued", dueAt: "2026-12-01T00:00:00Z" }], myInviteeReward: null }) })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.deepEqual(u.resets.rewards, [])
})

test("the ledger is read with the control key and a budget of its own, and neither a key nor a name reaches the card", async () => {
  const seen = wire({
    rewards: () => json(200, {
      items: [{ id: "r1", status: "pending", dueAt: "2026-12-08T10:44:44Z", inviteeLabel: "qian_jia", inviterLabel: "a@b.c" }],
    }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  const asked = seen.find((c) => c.url.startsWith("/api/v1/referrals/me/records"))
  assert.ok(asked, "the invite ledger was not read")
  assert.equal(asked.url, "/api/v1/referrals/me/records?limit=20")
  assert.equal(asked.headers.authorization, "Bearer vela_ctrl_x")
  assert.ok(asked.signal instanceof AbortSignal, "the read was given no budget")
  const out = JSON.stringify(u)
  assert.ok(!out.includes("vela_ctrl_x"), "the key reached the card")
  assert.ok(!out.includes("qian_jia"), "the friend's name reached the card uncut")
})

test("the card list names every spendable card, soonest first, and no reward", async () => {
  wire({
    cards: [card("late", LATER), card("soon", SOON), { id: "undated", state: "issued", sourceLabel: "Grant" }],
    rewards: () => json(200, { items: [{ id: "r1", status: "pending", dueAt: "2026-12-09T00:00:00Z", inviteeLabel: "qian_jia" }] }),
  })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.deepEqual(u.resets.each.map((c) => c.id), ["soon", "late", "undated"])
  assert.equal(u.resets.count, 3, "an undated card is still a card")
  assert.equal(u.resets.until, SOON)
  // the first entry is the card a click would spend, and `until` is its expiry
  assert.deepEqual(u.resets.each[0], { id: "soon", until: SOON, label: "Invite reward" })
  assert.deepEqual(u.resets.each[2], { id: "undated", label: "Grant" })
  assert.equal(u.resets.rewards.length, 1, "the list carried the reward as a card")
})

test("the card list is built from the cards alone", () => {
  // cardsOf's shape: id, expiresAt, and the label it read from sourceLabel
  assert.deepEqual(
    eachOf([
      { id: "b", expiresAt: LATER, label: "Invite reward" },
      { id: "a", expiresAt: SOON, label: "Invite reward" },
      { id: "undated" },
    ]),
    [
      { id: "a", until: SOON, label: "Invite reward" },
      { id: "b", until: LATER, label: "Invite reward" },
      { id: "undated" },
    ],
  )
  assert.deepEqual(eachOf([]), [])
  assert.deepEqual(eachOf(null), [])
})

test("a name on the ledger is shown cut down, and one the vendor already cut stays as it is", () => {
  assert.equal(maskedLabel("qian_jia"), "q***a")
  assert.equal(maskedLabel("q***a"), "q***a")
  assert.equal(maskedLabel("a"), "*")
  assert.equal(maskedLabel("ab"), "**")
  assert.equal(maskedLabel("abc"), "a**")
  assert.equal(maskedLabel(" qian_jia "), "q***a")
  assert.equal(maskedLabel(""), "")
  assert.equal(maskedLabel(undefined), "")
})

test("a state is read case-insensitively, and a reward that is not open is left out", () => {
  assert.deepEqual(
    rewardsOf({ items: [{ id: "r1", status: "Pending", dueAt: "2026-12-08T10:44:44Z", inviteeLabel: "qian_jia" }] }),
    [{ status: "pending", dueAt: "2026-12-08T10:44:44.000Z", label: "q***a" }],
  )
  assert.deepEqual(rewardsOf({ items: [{ id: "r1", status: "issued" }], myInviteeReward: { id: "r2", rewardState: "completed" } }), [])
  assert.deepEqual(rewardsOf({}), [])
})

test("the spend action says it is a reset, and the page action says nothing", async () => {
  wire()
  const u = await (await plugin()).auth.usage(signedIn)
  assert.equal(u.actions[0].kind, "reset")
  assert.equal(u.actions[1].kind, undefined)
})

test("the settle action says it is a settle, so no front end offers it as a spend", async () => {
  const dir = newDir()
  writeFileSync(join(dir, "opendesign-reset-pending.json"), JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire({ cards: [] })
  const u = await (await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })).auth.usage(signedIn)
  assert.match(u.actions[0].id, /^settle-reset-/)
  assert.equal(u.actions[0].kind, "settle")
  assert.equal(u.actions[1].kind, undefined)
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
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire({ operation: () => json(404, { error: { message: "not found" } }) })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /cannot place/)
  assert.equal(spends().length, 0, "posted to a card it substituted for the one the record named")
})

test("a record missing its workspace is refused too", async () => {
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", at: Date.now() }] }, null, 1))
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
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["vela_ctrl_SECRET"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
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
  const stray = { cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }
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
  wire({ cards: [card("c2", SOON)] })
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

test("the workspace a spend targets is the one the console selected, not its open tab", async () => {
  wire()
  const hooks = await plugin()
  const inner = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/api/v1/workspaces/current")) {
      return json(200, { workspaceId: "w2", activeWorkspaceId: "w1" })
    }
    return inner(url, init)
  }
  await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.equal(spends().at(-1).body.workspaceId, "w2")
})

test("usage bills the active workspace but binds the action to the selected one", async () => {
  wire()
  const inner = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/api/v1/workspaces/current")) {
      return json(200, { workspaceId: "w2", activeWorkspaceId: "w1" })
    }
    return inner(url, init)
  }
  const hooks = await plugin()
  const u = await hooks.auth.usage(signedIn)
  assert.match(calls.find((c) => c.url.includes("/billing/preflight")).url, /\/workspaces\/w1\/billing\/preflight/)
  await hooks.auth.action(signedIn, {}, { id: u.actions[0].id })
  assert.equal(spends().at(-1).body.workspaceId, "w2")
})

test("a workspace change is refused once, then the re-read targets the new one", async () => {
  wire()
  let current = { activeWorkspaceId: "w1" }
  const inner = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/api/v1/workspaces/current")) return json(200, current)
    return inner(url, init)
  }
  const hooks = await plugin()
  const first = await hooks.auth.usage(signedIn)
  const bound = first.actions[0].id
  current = { activeWorkspaceId: "w2", workspaceId: "w2" }
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: bound }), /card or workspace/)
  assert.equal(spends().length, 0)
  const second = await hooks.auth.usage(signedIn)
  assert.notEqual(second.actions[0].id, bound)
  await hooks.auth.action(signedIn, {}, { id: second.actions[0].id })
  assert.equal(spends().at(-1).body.workspaceId, "w2")
})

test("a bound use clicked while a reset is waiting spends nothing", async () => {
  const dir = newDir()
  wire()
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const u = await hooks.auth.usage(signedIn)
  const bound = u.actions[0].id
  writeFileSync(join(dir, "opendesign-reset-pending.json"), JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: bound }), /earlier reset is waiting/)
  assert.equal(spends().length, 0)
})

test("a bound settle naming a different waiting record is refused", async () => {
  const dir = newDir()
  const file = join(dir, "opendesign-reset-pending.json")
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire({ cards: [] })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const u = await hooks.auth.usage(signedIn)
  const bound = u.actions[0].id
  writeFileSync(file, JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c3", operationId: "0f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: bound }), /not the one waiting/)
  assert.equal(spends().length, 0)
})

test("a bound use that no longer names the card that would be spent is refused", async () => {
  wire({ cards: [card("c2", SOON), card("c1", LATER)] })
  const hooks = await plugin()
  const u = await hooks.auth.usage(signedIn)
  const bound = u.actions[0].id
  assert.match(bound, /^use-reset-[0-9a-f]{12}$/)
  // between the reading and the click the soonest card goes away; the same
  // click must not slide onto the card that is left
  wire({ cards: [card("c1", LATER)] })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: bound }), /not the one that would be spent now/)
  assert.equal(spends().length, 0)
})

test("a bound settle that names a record no longer waiting is refused", async () => {
  const dir = newDir()
  const record = join(dir, "opendesign-reset-pending.json")
  writeFileSync(record, JSON.stringify({ pending: [{ ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at: Date.now() }] }, null, 1))
  wire({ cards: [] })
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const u = await hooks.auth.usage(signedIn)
  const bound = u.actions[0].id
  assert.match(bound, /^settle-reset-[0-9a-f]{12}$/)
  // another host settles it first; this click must not fall through to a new card
  unlinkSync(record)
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: bound }), /No reset is waiting/)
  assert.equal(spends().length, 0)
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
  assert.match(u.actions[0].id, /^settle-reset-[0-9a-f]{12}$/)
  assert.equal(u.actions[1].id, "reset-cards-help")
  assert.match(u.actions[0].label, /Settle/)
  assert.match(u.actions[0].confirm, /Settle/)
  assert.match(u.actions[0].confirm, /结算/)
  // and it must not read as a promise to spend another card
  assert.doesNotMatch(u.actions[0].confirm, /Spend 1/)
  assert.ok(u.actions[0].confirm.length <= 300)
})

test("settle with nothing waiting spends nothing and says so", async () => {
  wire()
  const hooks = await plugin()
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "settle-reset" }), /No reset is waiting/)
  assert.equal(spends().length, 0, "a settle must never fall through to a new card")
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

// ---- the guards #1840 found unpinned ----------------------------------------
// Each of these goes red when the one line it names is removed. The mutation
// table in the pull request records that, one line at a time.

test("a key cut off by an unusual character is cut whole", () => {
  // the first version stopped at the dot, so `vela_ctrl_ab.cdSECRET` came out
  // as `vela_ctrl_….cdSECRET`: half a key, still in the message
  assert.equal(scrub("vela_ctrl_ab.cdSECRET"), "vela_ctrl_…")
  assert.equal(scrub("use sk-amr-abc.def now"), "use sk-amr-… now")
  // a dot is not the only character outside the old set. Anything up to the
  // next whitespace has to go, or tightening the set again leaves the tail:
  // these are the characters a base64 or query-style key can carry.
  assert.equal(scrub("vela_ctrl_a+b/c=d"), "vela_ctrl_…")
  assert.equal(scrub("sk-amr-x~y+z"), "sk-amr-…")
  assert.equal(scrub("key=vela_ctrl_ab%cd"), "key=vela_ctrl_…")
  assert.equal(scrub("vela_ctrl_ab:cd@ef"), "vela_ctrl_…")
})

test("reading the cards leaves no record directory behind", async () => {
  // `usage` reads the record on every poll; a read that made the directory
  // would leave one on a machine that never spent a card
  const dir = join(newDir(), "never")
  wire({})
  const u = await (await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })).auth.usage(signedIn)
  assert.equal(u.resets.count, 2)
  assert.equal(existsSync(dir), false, "the read made a directory")
})

test("two records for one account stop the click instead of picking one", async () => {
  // picking either one could leave the other's card unaccounted for, and a card
  // no record names is one the next click spends again
  const dir = newDir()
  const at = Date.now()
  writeFileSync(join(dir, "opendesign-reset-pending.json"), JSON.stringify({ pending: [
    { ids: ["a@b.c"], cardId: "c2", operationId: "9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b", workspaceId: "w1", at },
    { ids: ["a@b.c"], cardId: "c1", operationId: "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d", workspaceId: "w1", at },
  ] }, null, 1))
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /two entries/)
  assert.equal(spends().length, 0)
})

test("a refusal is cut to what a card can show", async () => {
  // the vendor's words are allowed 300 characters, and the refusal puts its own
  // sentence in front of them; the card shows 300 in total
  wire({ spend: () => json(409, { error: { message: "x".repeat(400) } }) })
  const hooks = await plugin()
  const e = await hooks.auth.action(signedIn, {}, { id: "use-reset" }).then(() => null, (err) => err)
  assert.ok(e, "the refusal was not reported")
  assert.equal(e.message.split("重置卡被拒绝：")[1].length, 160)
  assert.equal(spends().length, 1, "a refusal to the first ask was asked again")
})

test("a directory that cannot be made stops the click", async () => {
  const blocker = join(newDir(), "blocker")
  writeFileSync(blocker, "not a directory", "utf8")
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: join(blocker, "records") })
  await assert.rejects(() => hooks.auth.action(signedIn, {}, { id: "use-reset" }), /could not be made/)
  assert.equal(spends().length, 0)
})

test("the reason a record could not be read is scrubbed", async () => {
  // the message carries the path, so a directory named like a key would put the
  // key on the card
  const dir = join(newDir(), "vela_ctrl_ab.cdSECRET")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "opendesign-reset-pending.json"), "{ not json", "utf8")
  wire({})
  const u = await (await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })).auth.usage(signedIn)
  assert.match(u.error, /damaged/)
  assert.ok(!u.error.includes("cdSECRET"), "the key in the path reached the card")
  assert.match(u.error, /vela_ctrl_…/)
})

test("the reason a click could not read its record is scrubbed too", async () => {
  // the click path throws the same "could not be read" line, and it names the
  // file; a click is what shows a card action's error, so the same cut applies
  const dir = join(newDir(), "vela_ctrl_ab.cdSECRET")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "opendesign-reset-pending.json"), "{ not json", "utf8")
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const e = await hooks.auth.action(signedIn, {}, { id: "use-reset" }).then(() => null, (err) => err)
  assert.ok(e, "the damaged record was not reported")
  assert.ok(!e.message.includes("cdSECRET"), "the key in the path reached the card")
  assert.match(e.message, /vela_ctrl_…/)
  assert.equal(spends().length, 0)
})

test("a spend makes the directory it records in", async () => {
  const dir = join(newDir(), "made", "opendesign")
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const out = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(out.message, /^Reset card used/)
  assert.ok(existsSync(join(dir, "opendesign-reset-pending.json")), "the record was not written")
})

test.skipIf(!posixOnly)("an unsearchable record directory stops the click", async () => {
  // the record and the lock both live under this directory, and with no search
  // permission neither one can be opened; the click stops before any spend.
  // This does not reach lockIsLive()'s stat-error branch -- the lock create
  // fails first -- which is why that branch is checked directly by the two
  // tests below.
  const dir = newDir()
  writeFileSync(join(dir, "opendesign-reset-pending.lock"), "", "utf8")
  chmodSync(dir, 0o000)
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const e = await hooks.auth.action(signedIn, {}, { id: "use-reset" }).then(() => null, (err) => err)
  chmodSync(dir, 0o700)
  assert.ok(e, "the click went ahead without being able to read the lock")
  assert.ok(!/Another reset is running/.test(e.message), "a create that failed was retried until the deadline")
  assert.equal(spends().length, 0)
})

// `reclaimStale` judges the lock twice: stale now, and then -- after the
// rename -- whether what it moved is still fresh. The second judgement cannot
// be reached by a click: lock() refuses a live lock before reclaimStale() runs,
// and reclaimStale()'s own first stat returns early, so the branch needs a host
// to take the lock between that stat and the rename. That is why the give-back
// is a function of its own: these two checks drive both of its answers.
test("a lock moved aside while still live is put back", () => {
  // the host that took the lock between the two stats was moved aside with it;
  // its lock is the real one, so dropping the copy would leave that host
  // holding nothing while it spends
  const dir = newDir()
  const lockFile = join(dir, "opendesign-reset-pending.lock")
  const aside = `${lockFile}.1.2`
  writeFileSync(aside, "1234 9f1c2b3a", "utf8")
  giveBack(lockFile, aside)
  assert.equal(readFileSync(lockFile, "utf8"), "1234 9f1c2b3a", "the live lock did not go back")
  assert.equal(existsSync(aside), false, "the copy was left behind")
})

test("a stale lock moved aside is deleted, not put back", () => {
  // the lock this host judged stale is the dead one the reclaim was for; it
  // must not be written back into the slot it was taken from
  const dir = newDir()
  const lockFile = join(dir, "opendesign-reset-pending.lock")
  const aside = `${lockFile}.1.2`
  writeFileSync(aside, "1234 9f1c2b3a", "utf8")
  const old = new Date(Date.now() - 86_400_000)
  utimesSync(aside, old, old)
  giveBack(lockFile, aside)
  assert.equal(existsSync(lockFile), false, "a stale lock was put back")
  assert.equal(existsSync(aside), false, "the stale copy was left behind")
})

test("a live lock moved aside is kept when its slot was taken", () => {
  // the write back uses `wx`: a host that took the slot between the rename and
  // the write wins, and the copy is left alone rather than deleted. Deleting it
  // would destroy the only record of which host held that lock.
  const dir = newDir()
  const lockFile = join(dir, "opendesign-reset-pending.lock")
  const aside = `${lockFile}.1.2`
  writeFileSync(aside, "1234 mine", "utf8")
  writeFileSync(lockFile, "5678 other", "utf8")
  giveBack(lockFile, aside)
  assert.equal(readFileSync(lockFile, "utf8"), "5678 other", "the lock already in place was overwritten")
  assert.equal(readFileSync(aside, "utf8"), "1234 mine", "the copy was deleted instead of kept")
})

test("a stale lock is reclaimed without leaving its aside copy behind", async () => {
  // the reclaim moves the dead lock aside, and giveBack() deletes it once it is
  // known to be dead. A reclaim that stopped after the rename would leave an
  // opendesign-reset-pending.lock.<pid>.<uuid> in the directory for ever.
  const dir = newDir()
  const lockFile = join(dir, "opendesign-reset-pending.lock")
  writeFileSync(lockFile, "1234 dead host", "utf8")
  const old = new Date(Date.now() - 86_400_000)
  utimesSync(lockFile, old, old)
  wire({})
  const hooks = await OpenDesignAuthPlugin({ magpie: { cardActions: true }, stateDirectory: dir })
  const out = await hooks.auth.action(signedIn, {}, { id: "use-reset" })
  assert.match(out.message, /^Reset card used/)
  const left = readdirSync(dir).filter((name) => name.startsWith("opendesign-reset-pending.lock"))
  assert.deepEqual(left, [], "the reclaim left a copy of the lock behind")
})

// A stat that fails for any reason other than "no lock here" is not a free
// lock: reading it as one would let this host reclaim a lock that is in use.
// Both answers are driven directly because a click cannot reliably produce
// either -- lock() refuses a live lock, and a create on an unsearchable
// directory fails before its stat does (see the chmod check above).
test("a lock that is not there is not live", () => {
  const lockFile = join(newDir(), "opendesign-reset-pending.lock")
  assert.equal(lockIsLive(lockFile), false)
})

test("a lock that cannot be examined is an error, not a free lock", () => {
  // a NUL byte fails the stat on every platform (bun: ERR_INVALID_ARG_VALUE),
  // so the branch can be driven without a chmod or a symlink
  let e = null
  try { lockIsLive("x\u0000y") } catch (err) { e = err }
  assert.ok(e, "a stat that failed was read as a free lock")
  assert.notEqual(e?.code, "ENOENT")
})

test("a failure while reading is scrubbed before it is shown", async () => {
  // the fallback carries whatever the failing call said, and a call that names
  // the key it was made with would put the key on the card
  stub(() => { throw new Error("socket closed for vela_ctrl_x") })
  const u = await (await plugin()).auth.usage(signedIn)
  assert.ok(u.error, "the failure was not reported")
  assert.ok(!u.error.includes("vela_ctrl_x"), "the key reached the card")
  assert.match(u.error, /vela_ctrl_…/)
})
