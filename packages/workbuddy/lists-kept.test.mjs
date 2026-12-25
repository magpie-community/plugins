// A usage read magpie makes by itself ({ timed: true }) asks WorkBuddy for
// the account's summary alone while the lists behind the card (the paid and
// free packages, /v3/config's models) are under 30 minutes old, and for all
// of them as soon as something says they changed (LISTS_KEPT).
import { test, expect, afterAll, afterEach, beforeAll, beforeEach } from "bun:test"
import { realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"

let WorkBuddyAuthPlugin, _internal
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ WorkBuddyAuthPlugin, _internal } = await import("./index.mjs"))
})

const realFetch = globalThis.fetch, realNow = Date.now
const MIN = 60_000
// 12:00 in WorkBuddy's time (UTC+8)
const NOON = Date.parse("2026-12-24T12:00:00+08:00")
const PAID = "/billing/meter/get-user-resource-paid-packages", FREE = "/billing/meter/get-user-resource-free-packages"
const SUMMARY = "/billing/meter/get-user-resource-summary", CONFIG = "/v3/config"
const ALL = [SUMMARY, PAID, FREE, CONFIG]
const PRO = "TCACA_code_002_AkiJS3ZHF5", PACK = "TCACA_code_009_0XmEQc2xOf", GIFT = "TCACA_code_007_nzdH5h4Nl0"

let clock, calls, server, uids = 0
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "ok", data }))
const at = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ")
beforeEach(() => {
  clock = NOON
  Date.now = () => clock
  calls = []
  const credits = (code, total, used) => ({ PackageCode: code, CycleTotalCapacity: String(total), CycleUsedCapacity: String(used), CycleRemainCapacity: String(total - used) })
  server = {
    credits,
    sum: { IsPaidUser: true, SubscriptionPackageCode: PRO, Packages: [credits(PRO, 2000, 100), credits(PACK, 1000, 0)] },
    paid: [
      { PackageCode: PRO, CycleCapacityRemainPrecise: "1900", CycleStartTime: at(NOON - 86400_000), CycleEndTime: at(NOON + 20 * 86400_000), DeductionEndTime: NOON + 20 * 86400_000 },
      { PackageCode: PACK, CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "1000", DeductionEndTime: NOON + 5 * 86400_000 },
    ],
    free: [],
    config: { agents: [{ name: "cli", models: ["glm", "lite"] }], models: [{ id: "glm", name: "GLM", credits: "x1.00" }, { id: "lite", name: "Lite", credits: "x0.00" }] },
    checkin: { active: true, todayCheckedIn: false },
    chat: () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }),
    down: new Set(),
  }
  globalThis.fetch = async (url, init) => {
    const u = new URL(url instanceof Request ? url.url : String(url))
    calls.push(u.pathname)
    if (server.down.has(u.pathname)) return new Response("", { status: 503 })
    switch (u.pathname) {
      case SUMMARY: return ok(server.sum)
      case PAID: return ok({ Accounts: server.paid, TotalCount: server.paid.length })
      case FREE: return ok({ Accounts: server.free, TotalCount: server.free.length })
      case CONFIG: return ok(server.config)
      case "/v2/billing/meter/checkin-activity-status": return ok(server.checkin)
      case "/v2/billing/meter/daily-checkin": return ok({ credit: 50 })
      case "/v2/chat/completions": return server.chat()
    }
    return new Response("", { status: 404 })
  }
})
afterEach(() => { globalThis.fetch = realFetch; Date.now = realNow })
afterAll(() => { globalThis.fetch = realFetch; Date.now = realNow })

// signedIn is an account just read whole, two minutes ago
async function signedIn(more = {}) {
  const auth = { type: "oauth", access: "a1", refresh: "r1", expires: NOON + 30 * 86400_000, uid: `kept-${++uids}`, domain: "", ...more }
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const x = {
    auth, hooks,
    // read is what one usage read asked WorkBuddy, and its card
    read: async (options) => {
      calls = []
      x.card = await hooks.auth.usage(async () => x.auth, {}, options)
      return calls
    },
    timed: () => x.read({ timed: true }),
    window: (name) => x.card.windows.find((w) => w.name === name),
  }
  expect((await x.timed()).sort()).toEqual([...ALL].sort()) // the first read has nothing kept
  clock += 2 * MIN
  return x
}

test("a read magpie makes by itself asks for the summary alone for half an hour", async () => {
  const x = await signedIn()
  const whole = x.card
  expect(await x.timed()).toEqual([SUMMARY])
  expect(x.card).toEqual(whole)
  expect(x.window("Total credits")).toMatchObject({ runsOutAt: new Date(NOON + 5 * 86400_000).toISOString(), runsOut: 1000, notModels: ["lite"] })
  clock = NOON + 30 * MIN - 1
  expect(await x.timed()).toEqual([SUMMARY])
  clock = NOON + 30 * MIN
  expect(await x.timed()).toEqual(ALL)
  clock += 29 * MIN
  expect(await x.timed()).toEqual([SUMMARY])
})

test("a read the user asked for, or a magpie that doesn't say, asks for everything", async () => {
  const x = await signedIn()
  for (const options of [undefined, {}, { asked: true }, { signal: AbortSignal.timeout(5000) }, { timed: false }]) {
    expect(await x.read(options)).toEqual(ALL)
    clock += 2 * MIN
  }
  // and what it read is what the next one of magpie's own goes by
  clock = NOON + 38 * MIN
  expect(await x.timed()).toEqual([SUMMARY])
})

test("a list read within the minute is read again too when something happened", async () => {
  const x = await signedIn()
  await x.read()
  clock += 10_000
  x.auth = { ...x.auth, access: "a2" }
  expect(await x.timed()).toEqual(ALL)
})

const events = {
  "it was signed in again": (x) => { x.auth = { ...x.auth, access: "a2", refresh: "r2" } },
  "its credits went up": () => { server.sum.Packages.push(server.credits(GIFT, 50, 0)) },
  "a prepaid balance went up": () => { server.sum.Packages.push({ PackageCode: "x", CycleRemainCapacity: "30" }) },
  "its credits used went down": () => { server.sum.Packages[0] = server.credits(PRO, 2000, 0) },
  "a check-in was claimed": async (x) => expect((await x.hooks.auth.checkin(async () => x.auth)).outcome).toBe("claimed"),
  "the day's check-in was found done": async (x) => {
    server.checkin = { active: true, todayCheckedIn: true }
    expect((await x.hooks.auth.checkin(async () => x.auth)).outcome).toBe("done")
  },
  "a chat was refused": async (x) => {
    server.chat = () => new Response(JSON.stringify({ error: { code: 14018, message: "Credits exhausted" } }), { status: 429 })
    const { fetch } = await x.hooks.auth.loader(async () => x.auth)
    expect((await fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm", messages: [{ role: "user", content: "x" }] }) })).status).toBe(429)
  },
  "its last usage read failed": async (x) => {
    server.down.add(SUMMARY)
    await x.timed()
    expect(x.card.error).toBeTruthy()
    server.down.clear()
  },
}
for (const [name, happens] of Object.entries(events)) test(`everything is read when ${name}`, async () => {
  const x = await signedIn(), other = await signedIn()
  const sum = structuredClone(server.sum)
  await happens(x)
  clock += 2 * MIN
  // package lists that can't be read are asked for again at the next read
  server.down.add(PAID)
  expect(await x.timed()).toEqual(expect.arrayContaining([PAID, CONFIG]))
  server.down.clear()
  clock += 2 * MIN
  expect(await x.timed()).toEqual(expect.arrayContaining([PAID, FREE]))
  clock += 2 * MIN
  expect(await x.timed()).toEqual([SUMMARY])
  server.sum = sum
  expect(await other.timed()).toEqual([SUMMARY]) // another account's lists stand
})

test("a package that ends, renews or begins has the lists read at that moment", async () => {
  for (const change of [{ DeductionEndTime: NOON + 10 * MIN }, { ExpiredTime: at(NOON + 10 * MIN) }, { CycleEndTime: at(NOON + 10 * MIN) }, { CycleStartTime: at(NOON + 10 * MIN) }]) {
    clock = NOON
    server.paid[1] = { PackageCode: PACK, CycleCapacitySizePrecise: "1000", CycleCapacityRemainPrecise: "1000", DeductionEndTime: NOON + 5 * 86400_000, ...change }
    if (!change.DeductionEndTime) delete server.paid[1].DeductionEndTime
    const x = await signedIn()
    clock = NOON + 10 * MIN - 1000
    expect(await x.timed()).toEqual([SUMMARY])
    clock = NOON + 10 * MIN
    expect(await x.timed()).toEqual([SUMMARY, PAID, FREE])
  }
})

test("WorkBuddy's midnight has the packages read: the day's slice is another", async () => {
  clock = Date.parse("2026-12-24T23:50:00+08:00")
  const x = await signedIn()
  clock = Date.parse("2026-12-24T23:59:59+08:00")
  expect(await x.timed()).toEqual([SUMMARY])
  clock = Date.parse("2026-12-25T00:00:00+08:00")
  expect(await x.timed()).toEqual([SUMMARY, PAID, FREE])
})

const promotion = (from, until) => ({ kind: "discount", modelIds: ["glm"], schedule: { validFrom: new Date(from).toISOString(), validUntil: new Date(until).toISOString() }, discount: { discountedCredits: "0.00x" } })

test("a model's free time that ends or begins has the model list read at that moment", async () => {
  server.config.modelPromotions = [promotion(NOON - MIN, NOON + 10 * MIN)]
  let x = await signedIn()
  clock = NOON + 10 * MIN - 1000
  expect(await x.timed()).toEqual([SUMMARY])
  expect(x.window("Total credits").notModels).toEqual(["glm", "lite"])
  await x.read() // seconds before it ends, still free
  clock = NOON + 10 * MIN
  expect(await x.timed()).toEqual([SUMMARY, CONFIG])
  expect(x.window("Total credits").notModels).toEqual(["lite"])

  clock = NOON
  server.config.modelPromotions = [promotion(NOON + 10 * MIN, NOON + 86400_000)]
  x = await signedIn()
  expect(await x.timed()).toEqual([SUMMARY])
  expect(x.window("Total credits").notModels).toEqual(["lite"])
  clock = NOON + 10 * MIN
  expect(await x.timed()).toEqual([SUMMARY, CONFIG])
  expect(x.window("Total credits").notModels).toEqual(["glm", "lite"])
})

test("a model list that can't be read past a free time's end doesn't leave the model free", async () => {
  server.config.modelPromotions = [promotion(NOON - MIN, NOON + 10 * MIN)]
  const x = await signedIn()
  server.down.add(CONFIG)
  clock = NOON + 10 * MIN
  expect(await x.timed()).toEqual([SUMMARY, CONFIG])
  expect(x.window("Total credits").notModels).toEqual(["lite"])
})

test("package lists that can't be read leave the day's last ones, asked for again at the next read", async () => {
  const x = await signedIn()
  const whole = x.card
  server.down.add(FREE)
  clock = NOON + 31 * MIN
  expect(await x.timed()).toEqual([SUMMARY, PAID, FREE, CONFIG])
  expect(x.card).toEqual(whole)
  clock += 2 * MIN
  expect(await x.timed()).toEqual([SUMMARY, PAID, FREE])
  expect(x.card).toEqual(whole)
  // a package that ended meanwhile isn't told
  server.sum.Packages = [server.sum.Packages[0], server.credits(PACK, 1000, 0)]
  clock = NOON + 5 * 86400_000
  await x.timed()
  expect(x.window("Total credits").runsOutAt).toBeUndefined() // nor yesterday's lists
})

test("credits spent since the lists were read are never told as still to lose", async () => {
  const x = await signedIn()
  server.sum.Packages[1] = server.credits(PACK, 1000, 960)
  expect(await x.timed()).toEqual([SUMMARY])
  expect(x.window("Extra credits")).toMatchObject({ amount: 960, runsOut: 40 })
  expect(x.window("Total credits")).toMatchObject({ runsOut: 40 })
  server.sum.Packages[1] = server.credits(PACK, 1000, 1000)
  await x.timed()
  expect(x.window("Extra credits").runsOutAt).toBeUndefined()
  expect(x.window("Total credits")).toMatchObject({ runsOutAt: new Date(NOON + 20 * 86400_000).toISOString(), runsOut: 1900 })
})

test("extra credits only the lists hold are read again while chats spend them", async () => {
  server.sum.Packages = [server.credits(PRO, 2000, 2000)]
  const x = await signedIn()
  expect(await x.timed()).toEqual([SUMMARY])
  expect(x.window("Extra credits")).toMatchObject({ amount: 0, limit: 1000 })
  const { fetch } = await x.hooks.auth.loader(async () => x.auth)
  await (await fetch("https://copilot.tencent.com/v2/chat/completions", { method: "POST", body: JSON.stringify({ model: "glm", messages: [{ role: "user", content: "x" }] }) })).text()
  const chatted = clock
  server.paid[1].CycleCapacityRemainPrecise = "990"
  clock += 2 * MIN
  expect(await x.timed()).toEqual(expect.arrayContaining([PAID, FREE]))
  expect(x.window("Extra credits")).toMatchObject({ amount: 10, limit: 1000 })
  // a chat may go on for a while: once more after ten minutes, then not
  clock = chatted + 10 * MIN
  expect(await x.timed()).toContain(PAID)
  clock += 2 * MIN
  expect(await x.timed()).toEqual([SUMMARY])
})

test("an account with no uid has everything read: nothing tells it from another", async () => {
  const x = await signedIn({ uid: undefined })
  expect(await x.timed()).toEqual(ALL)
})
