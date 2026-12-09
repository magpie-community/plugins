import { expect, test } from "bun:test"

import { decisions, groups, inEffect, orders, page, routed, sessions, stats, words } from "./lib/decisions.mjs"

const ROUTING = "latency-aware/pace"

function traceOf(routes) {
  return { object: "trace", routes }
}

function route(id, { routing = ROUTING, ref = "auto/deepseek-v4.1-flash", name = "DeepSeek V4.1 Flash", subs, order = [], time } = {}) {
  return {
    id,
    time: time || "2026-12-09T22:00:00+08:00",
    group: { id: ref.replace(/^auto\//, ""), ref, name, routing, ...(subs ? { subs } : {}) },
    order: order.map((seat) => ({ id: seat })),
  }
}

function row(t, { req = "auto/deepseek-v4.1-flash", provider = "workbuddy", session = "s1", agent = "claude", status = 200, ttft = 2000, ms = 5000, route = 0 } = {}) {
  return { t, req, provider, session, agent, status, ttft_ms: ttft, ms, route_id: route }
}

test("a group routes with the plugin by its own routing or an inner group's", () => {
  const trace = traceOf([
    route(1),
    route(2, { routing: "weight", subs: [{ id: "inner", routing: ROUTING }] }),
    route(3, { routing: "pace" }),
  ])
  expect(groups(trace)).toEqual([{ ref: "auto/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }])
})

test("the orders are kept by request id, for the routing's own routes only", () => {
  const trace = traceOf([
    route(11, { order: ["workbuddy", "trae-cn"] }),
    route(12, { routing: "pace", order: ["x"] }),
  ])
  const by = orders(trace)
  expect(by.get("11")).toEqual(["workbuddy", "trae-cn"])
  expect(by.has("12")).toBe(false)
})

test("the ledger is kept to the requests the routing's groups were asked for", () => {
  const rows = [row("2026-12-09T22:00:00+08:00"), row("2026-12-09T22:01:00+08:00", { req: "auto/glm-5.3-flash" })]
  expect(routed(rows, ["auto/deepseek-v4.1-flash"])).toHaveLength(1)
})

test("a session counts its calls and each change of seat", () => {
  const rows = [
    row("2026-12-09T22:00:00+08:00", { provider: "a" }),
    row("2026-12-09T22:01:00+08:00", { provider: "a" }),
    row("2026-12-09T22:02:00+08:00", { provider: "b" }),
    row("2026-12-09T22:03:00+08:00", { provider: "a" }),
    row("2026-12-09T22:00:30+08:00", { provider: "a", session: "s2" }),
  ]
  const [first, second] = sessions(rows)
  expect(first).toMatchObject({ session: "s1", calls: 4, switches: 2 })
  expect(first.seats).toEqual([{ id: "a", calls: 3 }, { id: "b", calls: 1 }])
  expect(second).toMatchObject({ session: "s2", calls: 1, switches: 0 })
})

test("sessions are ordered by what a routing change cost them", () => {
  const rows = [
    row("2026-12-09T22:00:00+08:00", { provider: "a", session: "many" }),
    row("2026-12-09T22:01:00+08:00", { provider: "b", session: "many" }),
    row("2026-12-09T22:02:00+08:00", { provider: "a", session: "many" }),
    row("2026-12-09T22:03:00+08:00", { provider: "a", session: "one" }),
  ]
  expect(sessions(rows).map((s) => s.session)).toEqual(["many", "one"])
})

test("the decisions are the newest requests, with the order when the trace still holds it", () => {
  const rows = [row("2026-12-09T22:00:00+08:00", { route: 1 }), row("2026-12-09T22:05:00+08:00", { route: 2 })]
  const by = new Map([["2", ["trae-cn", "workbuddy"]]])
  const [newest, older] = decisions(rows, by, 5)
  expect(newest.at).toBe("2026-12-09T22:05:00+08:00")
  expect(newest.order).toEqual(["trae-cn", "workbuddy"])
  expect(older.order).toEqual([])
})

test("the day adds up to calls, sessions, switches and each seat's share", () => {
  const rows = [
    row("2026-12-09T22:00:00+08:00", { provider: "a", session: "s1" }),
    row("2026-12-09T22:01:00+08:00", { provider: "a", session: "s1" }),
    row("2026-12-09T22:02:00+08:00", { provider: "b", session: "s1" }),
    row("2026-12-09T22:03:00+08:00", { provider: "a", session: "s1" }),
    row("2026-12-09T22:00:30+08:00", { provider: "b", session: "s2" }),
  ]
  expect(stats(rows)).toEqual({
    calls: 5,
    sessions: 2,
    switches: 2,
    seats: [{ id: "a", calls: 3 }, { id: "b", calls: 2 }],
  })
})

test("the speed choice is read from the saved options", () => {
  expect(inEffect({})).toEqual({ speed: true, factor: 2, slow: 15 })
  expect(inEffect({ factor: 3, slowMs: 8000 })).toEqual({ speed: true, factor: 3, slow: 8 })
  expect(inEffect({ prefer: "pace", factor: 3 })).toEqual({ speed: false })
})

test("the page names the groups it serves, its sessions, and each decision", () => {
  const html = page({
    options: {},
    groups: [{ ref: "auto/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }],
    sessions: [{ session: "604f79b5-e3e5", agent: "claude", calls: 4, switches: 2, seats: [{ id: "a", calls: 3 }, { id: "b", calls: 1 }] }],
    decisions: [{ at: "2026-12-09T22:05:00+08:00", agent: "claude", session: "604f79b5-e3e5", group: "auto/deepseek-v4.1-flash", provider: "b", status: 200, ttft: 2500, ms: 8000, order: ["a", "b"] }],
    stats: { calls: 4, sessions: 1, switches: 2, seats: [{ id: "a", calls: 3 }, { id: "b", calls: 1 }] },
    read: 4,
  }, "en")
  expect(html).toContain("DeepSeek V4.1 Flash")
  expect(html).toContain("604f79b5")
  expect(html).toContain("2 switches")
  expect(html).toContain("4 calls · 1 session · 2 switches")
  expect(html).toContain("The routing put a first; b answered.")
  expect(html).toContain("Order · a › b")
  expect(html).toContain('content="30"')
})

test("a failed read, and an empty day, each say so", () => {
  const failed = page({ options: {}, error: "trace: HTTP 502" }, "en")
  expect(failed).toContain("The gateway didn't answer: trace: HTTP 502")
  const empty = page({ options: {}, groups: [], sessions: [], decisions: [], stats: null, read: 0 }, "en")
  expect(empty).toContain("No request for those groups today.")
})

test("the page escapes what a session, a seat or a group may hold", () => {
  const html = page({
    options: {},
    groups: [{ ref: "auto/x", name: "<b>evil</b>" }],
    sessions: [{ session: "<script>", agent: "a\"b", calls: 1, switches: 0, seats: [{ id: "<i>", calls: 1 }] }],
    decisions: [{ at: "", agent: "x", session: "", group: "g", provider: "<img>", status: 200, ttft: 1, ms: 2, order: ["<a>"] }],
    stats: { calls: 1, sessions: 1, switches: 0, seats: [{ id: "<i>", calls: 1 }] },
    read: 1,
  }, "en")
  expect(html).not.toContain("<b>evil</b>")
  expect(html).not.toContain("<script>")
  expect(html).not.toContain("<img>")
  expect(html).toContain("&lt;b&gt;evil&lt;/b&gt;")
})

test("the page speaks both languages, and the same sentences", () => {
  const en = words("en")
  const zh = words("zh")
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  expect(en.speedOn(2, 15)).toContain("2×")
  expect(zh.switches(0)).toBe("没有切换")
})
