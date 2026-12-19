// Trae CN's 4008, the account out of credits (plugins#2765): once a
// reading of its packs the same Beijing day found none with credits left,
// the 4008 says resets_at, the next 00:00 Beijing time, and the usage
// window turns over then too. Otherwise a 4008 is passed on as before.
import "./nonet.mjs"
import { afterEach, expect, setSystemTime, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => {
  f?.close()
  setSystemTime()
})

const USAGE = "POST /trae/api/v2/pay/ide_user_ent_usage"
const CHAT = "POST /api/agent/v3/llm_utils_chat"
const sec = (iso) => Date.parse(iso) / 1000
const pack = (limit, used, end) => ({ entitlement_base_info: { quota: { credits_limit: limit }, end_time: sec(end) }, usage: { credits_amount: used } })
// 03:39:59 Beijing on 12-20, as #2765's account turned to 4008
const NOW = "2026-12-19T19:39:59Z"
const MIDNIGHT = "2026-12-20T16:00:00.000Z"

async function plugin(packs) {
  f = fakeTrae()
  let list = packs
  f.route(USAGE, () => json({ is_credits_billing: true, user_entitlement_pack_list: list }))
  f.route(CHAT, () => sse([["error", { code: 4008, message: "Your requests have exceeded the quota." }]]))
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const auth = signedIn()
  const opts = await hooks.auth.loader(async () => auth)
  return {
    read: () => hooks.auth.usage(async () => auth),
    ask: async () => {
      const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }) })
      return { status: res.status, error: (await res.json()).error }
    },
    set: (p) => (list = p),
  }
}

test("nextCheckIn is the next 00:00 Beijing time", () => {
  for (const [now, next] of [
    ["2026-12-19T19:39:59Z", MIDNIGHT],
    ["2026-12-19T15:59:59Z", "2026-12-19T16:00:00.000Z"],
    ["2026-12-19T16:00:00Z", MIDNIGHT],
    ["2026-12-20T15:59:59.999Z", MIDNIGHT],
  ]) expect(new Date(_internal.nextCheckIn(Date.parse(now))).toISOString()).toBe(next)
})

test("live is a pack with credits left that hasn't ended", () => {
  const now = Date.parse(NOW)
  const c = (packs) => _internal.credits({ user_entitlement_pack_list: packs }, now)
  expect(c([pack(50, 50, "2027-01-19T16:00:00Z")]).live).toBe(false)
  expect(c([pack(50, 10, "2026-12-01T16:00:00Z")]).live).toBe(false) // ended with credits left
  expect(c([pack(50, 50, "2027-01-19T16:00:00Z"), pack(150, 3, "2027-01-19T16:00:00Z")]).live).toBe(true)
  expect(c([{ entitlement_base_info: { quota: { credits_limit: 100 } }, usage: { credits_amount: 25 } }]).live).toBe(true) // no end named
  expect(c([pack(-1, 5, "2027-01-19T16:00:00Z")]).live).toBe(true)
})

test("no pack with credits left: the window turns over at the next check-in day", async () => {
  setSystemTime(new Date(NOW))
  const p = await plugin([pack(50, 50, "2027-01-19T16:00:00Z"), pack(50, 10, "2026-12-01T16:00:00Z")])
  const u = await p.read()
  expect(u.windows[0].resetsAt).toBe(MIDNIGHT)
  expect(u.windows[0].runsOutAt).toBeUndefined()
  // a pack with credits left: its end, as before
  p.set([pack(50, 50, "2027-01-19T16:00:00Z"), pack(150, 0, "2027-01-20T16:00:00Z")])
  expect((await p.read()).windows[0].resetsAt).toBe("2027-01-20T16:00:00.000Z")
})

test("a 4008 after today's reading found no credits says when they can come again", async () => {
  setSystemTime(new Date(NOW))
  const p = await plugin([pack(50, 50, "2027-01-19T16:00:00Z")])
  // nothing read yet: Trae's words, as before
  let r = await p.ask()
  expect(r.status).toBe(429)
  expect(r.error.message).toBe("Trae CN: Your requests have exceeded the quota.")
  expect(r.error.resets_at).toBeUndefined()
  await p.read()
  r = await p.ask()
  expect(r.status).toBe(429)
  expect(r.error.resets_at).toBe(Date.parse(MIDNIGHT) / 1000)
  expect(r.error.message).toContain("Your requests have exceeded the quota. (code 4008)")
  expect(r.error.message).toContain("00:00 Beijing time")
  // a check-in's pack read: the next 4008 is Trae's words again
  p.set([pack(50, 50, "2027-01-19T16:00:00Z"), pack(50, 0, "2027-01-20T16:00:00Z")])
  await p.read()
  r = await p.ask()
  expect(r.error.resets_at).toBeUndefined()
  expect(r.error.message).toBe("Trae CN: Your requests have exceeded the quota.")
})

test("a reading from the Beijing day before says nothing of today's 4008", async () => {
  setSystemTime(new Date("2026-12-19T15:59:00Z")) // 23:59 Beijing
  const p = await plugin([pack(50, 50, "2027-01-19T16:00:00Z")])
  await p.read()
  expect((await p.ask()).error.resets_at).toBe(Date.parse("2026-12-19T16:00:00Z") / 1000)
  setSystemTime(new Date("2026-12-19T16:01:00Z")) // 00:01 the next day
  expect((await p.ask()).error.resets_at).toBeUndefined()
})

test("a 4011 is not read as out of credits", async () => {
  setSystemTime(new Date(NOW))
  const p = await plugin([pack(50, 50, "2027-01-19T16:00:00Z")])
  f.route(CHAT, () => sse([["error", { code: 4011, message: "limited" }]]))
  await p.read()
  const r = await p.ask()
  expect(r.error.resets_at).toBeUndefined()
  expect(r.error.message).toBe("Trae CN: limited (code 4011)")
})
