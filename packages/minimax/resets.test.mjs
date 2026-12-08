// An M Plan's reset cards (重置卡): the card counts them and says when each
// runs out, and its button uses the one that runs out first, as MiniMax's
// console and MiniMax Code list and use them (/backend/account/reset_card).
// The replies are shaped as MiniMax Code's own SDK and usage page read
// them; nothing here has been asked of a real account.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin, _internal } from "./index.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, accountId: "a@example.com", realUserID: "u-42" }
const day = 86400_000
const ok = { status_code: 0, status_msg: "" }

function account(f, { plan = true } = {}) {
  f.route("POST /matrix/api/v1/user/get_user_extra_info", () => json({ statusInfo: { code: 0 }, data: { workspaces: [
    { workspace_id: 7, workspace_type: 0, op_group_id: "grp-7", opcredit_balance: "50" },
  ] } }))
  f.route("POST /matrix/api/v1/commerce/get_membership_info", () => json({ statusInfo: { code: 0 }, data: plan
    ? { has_token_plan: true, token_plan_tier: "Plus", token_plan_expires_at: 1800000000000 }
    : { has_token_plan: false } }))
  f.route("GET /backend/account/token_plan/remains_percent", () => json({ model_remains: [
    { model_name: "general", current_interval_status: 2, current_interval_used_percent: "100%", current_interval_total_percent: "100%",
      current_weekly_status: 1, current_weekly_used_percent: "40%", current_weekly_total_percent: "100%" },
  ], base_resp: ok }))
  f.route("GET /v1/api/openplatform/charge/combo/cycle_audio_resource_package", () => json({ base_resp: { status_code: 1033 } }))
  f.route("GET /minimax-cloud/api/v1/credit/details", () => new Response("no", { status: 500 }))
}

const card = (id, ends, extra = {}) => ({ card_id: id, expire_time: ends, source_type: "campaign", out_biz_no: "biz-" + id, ...extra })

test("an M Plan's card counts its resets, the one that runs out first first, and offers to use one", async () => {
  f = fakeMiniMax()
  account(f)
  const now = Date.now()
  f.route("GET /backend/account/reset_card/list", () => json({
    cards: [card("c2", now + 9 * day), card("c1", now + 2 * day), card("gone", now - day)],
    total: 3, base_resp: ok,
  }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {}, magpie: { cardActions: true } })
  const u = await hooks.auth.usage(async () => auth)
  expect(u.resets).toEqual({
    count: 2,
    until: new Date(now + 2 * day).toISOString(),
    each: [{ until: new Date(now + 2 * day).toISOString() }, { until: new Date(now + 9 * day).toISOString() }],
  })
  expect(u.actions).toEqual([_internal.RESET_ACTION])
  expect(u.actions[0].labels.zh).toBe("用一张重置卡")
  // asked as remains_percent is, on the console's host, for the plan's group
  const asked = f.seen.find((r) => r.path === "/backend/account/reset_card/list")
  expect(asked.headers.get("authorization")).toBe("Bearer tok")
  expect(asked.headers.get("x-group-id")).toBe("grp-7")
  expect([asked.query.get("page"), asked.query.get("size")]).toEqual(["1", "20"])
  // reading the card uses nothing
  expect(f.seen.some((r) => r.path.endsWith("/use"))).toBe(false)
})

test("OpenCode, which has no card buttons, gets the count alone", async () => {
  f = fakeMiniMax()
  account(f)
  f.route("GET /backend/account/reset_card/list", () => json({ cards: [card("c1", Date.now() + day)], total: 1, base_resp: ok }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const u = await hooks.auth.usage(async () => auth)
  expect(u.resets.count).toBe(1)
  expect(u.actions).toBeUndefined()
})

test("no resets, none read, or no plan: no count and no button, and the card goes on", async () => {
  f = fakeMiniMax()
  account(f)
  // stamped before the request: the plugin reads its clock before it asks
  const gone = Date.now() - day
  const hooks = await MiniMaxCodeAuthPlugin({ client: {}, magpie: { cardActions: true } })
  for (const reply of [
    () => json({ cards: [], total: 0, base_resp: ok }),
    () => json({ cards: null, total: 0, base_resp: ok }),
    () => json({ cards: [card("old", gone)], total: 1, base_resp: ok }),
    () => json({ base_resp: { status_code: 1004, status_msg: "unauthorized" } }),
    () => new Response("no", { status: 500 }),
    () => new Promise(() => {}),
  ]) {
    f.route("GET /backend/account/reset_card/list", reply)
    const u = await hooks.auth.usage(async () => auth)
    expect(u.resets).toBeUndefined()
    expect(u.actions).toBeUndefined()
    expect(u.error).toBeUndefined()
    expect(u.windows.length).toBeGreaterThan(0)
  }
  // a free account isn't asked
  f.close()
  f = fakeMiniMax()
  account(f, { plan: false })
  const free = await hooks.auth.usage(async () => auth)
  expect(free.resets).toBeUndefined()
  expect(f.seen.some((r) => r.path.includes("reset_card"))).toBe(false)
}, 20000)

test("every page is read up to the total", async () => {
  f = fakeMiniMax()
  account(f)
  const now = Date.now()
  const all = Array.from({ length: 23 }, (_, i) => card("c" + i, now + (i + 1) * day))
  f.route("GET /backend/account/reset_card/list", (r) => {
    const page = Number(r.query.get("page")), size = Number(r.query.get("size"))
    return json({ cards: all.slice((page - 1) * size, page * size), total: all.length, base_resp: ok })
  })
  const cards = await _internal.resetCards(_internal.SITES["minimax-code"], "tok", "grp-7")
  expect(cards.length).toBe(23)
  expect(f.seen.filter((r) => r.path === "/backend/account/reset_card/list").map((r) => r.query.get("page"))).toEqual(["1", "2"])
})

test("the button uses the reset that runs out first, as the console sends it", async () => {
  f = fakeMiniMax()
  account(f)
  const now = Date.now()
  f.route("GET /backend/account/reset_card/list", () => json({
    cards: [card("later", now + 9 * day), card("soon", now + day, { source_type: 3, out_biz_no: "ob-1" })], total: 2, base_resp: ok,
  }))
  f.route("POST /backend/account/reset_card/use", () => json({ outcome: "SUCCESS", card_id: "soon", base_resp: ok }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {}, magpie: { cardActions: true } })
  const out = await hooks.auth.action(async () => auth, {}, { id: "reset" })
  expect(out.message).toBe("The plan's limits are reset")
  expect(out.messages.zh).toBe("额度已重置")
  const used = f.seen.filter((r) => r.path === "/backend/account/reset_card/use")
  expect(used.length).toBe(1)
  // the card's own values, as they came: nothing else in the body
  expect(used[0].json).toEqual({ source_type: 3, out_biz_no: "ob-1" })
  expect(used[0].headers.get("authorization")).toBe("Bearer tok")
  expect(used[0].headers.get("x-group-id")).toBe("grp-7")
  expect(used[0].headers.get("content-type")).toBe("application/json")
})

test("each outcome MiniMax names is said, and only SUCCESS and REPLAYED pass", async () => {
  f = fakeMiniMax()
  account(f)
  f.route("GET /backend/account/reset_card/list", () => json({ cards: [card("c1", Date.now() + day)], total: 1, base_resp: ok }))
  const hooks = await MiniMaxCodeGlobalAuthPlugin({ client: {}, magpie: { cardActions: true } })
  const run = () => hooks.auth.action(async () => auth, {}, { id: "reset" })
  let outcome
  f.route("POST /backend/account/reset_card/use", () => json({ outcome, base_resp: ok }))
  outcome = "REPLAYED"
  expect((await run()).messages.zh).toBe("该次重置已使用，本次未再次重置")
  for (const [o, said] of [
    ["EXPIRED", "has run out or is gone"],
    ["NOT_FOUND", "has run out or is gone"],
    ["LOCK_BUSY", "Another reset is running"],
    ["RETRYABLE_FAIL", "try again"],
    ["SOMETHING_NEW", "doesn't say whether the reset was used"],
    [undefined, "doesn't say whether the reset was used"],
  ]) {
    outcome = o
    await expect(run()).rejects.toThrow(said)
  }
  f.route("POST /backend/account/reset_card/use", () => json({ base_resp: { status_code: 2029, status_msg: "permission denied" } }))
  await expect(run()).rejects.toThrow("reset: permission denied")
  f.route("POST /backend/account/reset_card/use", () => new Response("no", { status: 502 }))
  await expect(run()).rejects.toThrow("reset: HTTP 502")
})

test("an unknown card status leaves the count out and is not used", async () => {
  f = fakeMiniMax()
  account(f)
  const later = Date.now() + 10 * day
  f.route("GET /backend/account/reset_card/list", () => json({
    cards: [card("a", later, { status: 1 }), card("b", later, { status: 2 })],
    total: 2, base_resp: ok,
  }))
  f.route("POST /backend/account/reset_card/use", () => json({ outcome: "SUCCESS", base_resp: ok }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {}, magpie: { cardActions: true } })
  const u = await hooks.auth.usage(async () => auth)
  expect(u.resets).toBeUndefined()
  expect(u.actions).toBeUndefined()
  expect(u.plan).toBe("Token Plan Plus")
  expect(u.error).toBeUndefined()
  expect(u.windows.length).toBeGreaterThan(0)
  await expect(_internal.resetCards(_internal.SITES["minimax-code"], "tok", "grp-7"))
    .rejects.toThrow(/status this plugin does not know/)
  await expect(hooks.auth.action(async () => auth, {}, { id: "reset" }))
    .rejects.toThrow(/status this plugin does not know/)
  expect(f.seen.some((r) => r.path.endsWith("/use"))).toBe(false)
  // a spent word is skipped; mixed none + unknown still fails the whole list
  f.route("GET /backend/account/reset_card/list", () => json({
    cards: [card("ok", later), card("unk", later, { status: "available" })],
    total: 2, base_resp: ok,
  }))
  expect((await hooks.auth.usage(async () => auth)).resets).toBeUndefined()
  f.route("GET /backend/account/reset_card/list", () => json({
    cards: [card("used", later, { status: "used" }), card("ok", later)],
    total: 2, base_resp: ok,
  }))
  expect((await hooks.auth.usage(async () => auth)).resets).toEqual({
    count: 1,
    until: new Date(later).toISOString(),
    each: [{ until: new Date(later).toISOString() }],
  })
})

test("with no reset left, no plan or another id, nothing is used", async () => {
  f = fakeMiniMax()
  account(f)
  // stamped before the request: the plugin reads its clock before it asks
  const gone = Date.now() - day
  f.route("GET /backend/account/reset_card/list", () => json({ cards: [card("old", gone)], total: 1, base_resp: ok }))
  f.route("POST /backend/account/reset_card/use", () => json({ outcome: "SUCCESS", base_resp: ok }))
  const hooks = await MiniMaxCodeAuthPlugin({ client: {}, magpie: { cardActions: true } })
  await expect(hooks.auth.action(async () => auth, {}, { id: "reset" })).rejects.toThrow("No reset is left")
  await expect(hooks.auth.action(async () => auth, {}, { id: "topup" })).rejects.toThrow("no action")
  await expect(hooks.auth.action(async () => undefined, {}, { id: "reset" })).rejects.toThrow("not signed in")
  f.close()
  f = fakeMiniMax()
  account(f, { plan: false })
  f.route("POST /backend/account/reset_card/use", () => json({ outcome: "SUCCESS", base_resp: ok }))
  await expect(hooks.auth.action(async () => auth, {}, { id: "reset" })).rejects.toThrow("needs an M Plan")
  expect(f.seen.some((r) => r.path.includes("reset_card"))).toBe(false)
})
