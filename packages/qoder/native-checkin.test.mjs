// Native auth.checkin: the campaigns answer in magpie's outcome words, not
// Qoder's raw page.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import * as childProcess from "node:child_process"
import * as fsPromises from "node:fs/promises"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { QoderAuthPlugin, QoderCNAuthPlugin } from "./index.mjs"

const real = globalThis.fetch
const originalRuntime = process.env.QODER_RUNTIME_INFO
const originalCNRuntime = process.env.QODERCN_RUNTIME_INFO
const MACHINE_TYPE = "cfe111111111111111"
let sandbox, native, reads, nativeError, nativeOutput
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "qoder-native-checkin-"))
  process.env.QODER_RUNTIME_INFO = join(sandbox, process.platform === "win32" ? "runtime-info.exe" : "runtime-info")
  writeFileSync(process.env.QODER_RUNTIME_INFO, "fixture")
  process.env.QODERCN_RUNTIME_INFO = process.env.QODER_RUNTIME_INFO
  reads = []
  nativeError = null
  nativeOutput = (uid) => JSON.stringify({ machineToken: "sdk-token-" + uid, machineType: MACHINE_TYPE })
  native = spyOn(childProcess, "execFile").mockImplementation((file, args, options, done) => ({
    stdin: {
      on() {},
      end(text) {
        const input = text ? JSON.parse(text) : {}
        reads.push({ args, input })
        queueMicrotask(() => done(nativeError, nativeOutput(input.account ?? "u1")))
      },
    },
  }))
})
afterEach(() => {
  globalThis.fetch = real
  native.mockRestore()
  if (originalRuntime === undefined) delete process.env.QODER_RUNTIME_INFO
  else process.env.QODER_RUNTIME_INFO = originalRuntime
  if (originalCNRuntime === undefined) delete process.env.QODERCN_RUNTIME_INFO
  else process.env.QODERCN_RUNTIME_INFO = originalCNRuntime
  const target = realpathSync(sandbox)
  if (!target.startsWith(realpathSync(tmpdir()) + sep)) throw new Error("test directory escaped temp root")
  rmSync(target, { recursive: true, force: true })
})

const account = () => ({
  type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000,
  accountId: "one@x", uid: "u1", deviceToken: "dt", deviceRefresh: "drt",
})
const json = (v, status = 200) => new Response(JSON.stringify(v), { status })
const LIST = { campaigns: [{ campaignId: "c1", actionType: "CLAIM_BENEFIT", claimStatus: "CLAIMABLE", benefit: { amount: 100 } }] }

async function checkin(make, serve, origin = "https://openapi.qoder.sh") {
  let auth = account()
  const seen = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    seen.push({ path: u.pathname, method: init.method ?? "GET", auth: init.headers.Authorization, body: init.body })
    return serve(u, init)
  }
  const hooks = await make({ client: { auth: { set: async ({ body }) => (auth = body) } } })
  return { out: await hooks.auth.checkin(async () => auth), seen, auth: () => auth }
}

test("a claimable campaign is claimed with the native identity", async () => {
  const p = await checkin(QoderAuthPlugin, (u, init) => {
    const identified = init.headers["Cosy-MachineToken"] === "sdk-token-u1" && init.headers["Cosy-MachineType"] === MACHINE_TYPE
    if (u.pathname.endsWith("/claim")) return json(identified ? { status: "CLAIMED" } : { status: "INELIGIBLE" })
    return json(identified ? LIST : { campaigns: [] })
  })
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
  expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns", "/sash/api/v1/me/campaigns/c1/claim"])
  expect(reads).toHaveLength(1)
})

test("an already-claimed campaign is done without another claim", async () => {
  const p = await checkin(QoderAuthPlugin, () => json({ campaigns: [{ campaignId: "c1", actionType: "CLAIM_BENEFIT", claimStatus: "CLAIMED", benefit: { amount: 100 } }] }))
  expect(p.out).toEqual({ outcome: "done", credit: 100 })
  expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns"])
})

// plugins#304 (ReneXiong): the identity was read and sent, and the list
// still had no CLAIM_BENEFIT. Qoder decides that per device, so the answer
// says it was this device's identity that was offered nothing, and that
// Qoder desktop can still claim it, instead of a bare "inactive".
test("no benefit campaign is inactive, saying this device's identity was offered none", async () => {
  const p = await checkin(QoderAuthPlugin, () => json({ campaigns: [{ campaignId: "x", actionType: "VIEW_DETAILS", claimStatus: "CLAIMABLE" }] }))
  expect(p.out.outcome).toBe("inactive")
  expect(p.out.message).toContain("Qoder offered this device's identity")
  expect(p.out.message).toContain("no daily credits campaign")
  expect(p.out.message).toContain("claim them there")
  expect(p.out.message).toContain("Qoder desktop")
  expect(reads).toHaveLength(1)
})

test("CN offered nothing with Qoder CN's own identity is inactive, naming Qoder CN", async () => {
  const p = await checkin(QoderCNAuthPlugin, () => json({ campaigns: [] }), "https://openapi.qoder.com.cn")
  expect(p.out.outcome).toBe("inactive")
  expect(p.out.message).toContain("Qoder CN offered this device's identity")
  expect(p.out.message).toContain("Qoder CN desktop")
  expect(reads).toHaveLength(1)
})

test("a claim answer with nested data is read", async () => {
  const p = await checkin(QoderAuthPlugin, (u) => u.pathname.endsWith("/claim") ? json({ data: { status: "CLAIMED", benefit: { amount: 100 } } }) : json(LIST))
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
})

// Qoder CN on no device: no runtime anywhere, as on a machine that never had
// Qoder CN desktop or its CLI.
async function noRuntime(run) {
  const kept = [process.env.QODER_RUNTIME_INFO, process.env.QODERCN_RUNTIME_INFO]
  delete process.env.QODER_RUNTIME_INFO
  delete process.env.QODERCN_RUNTIME_INFO
  const nowhere = spyOn(fsPromises, "stat").mockImplementation(() => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" })))
  try {
    return await run()
  } finally {
    nowhere.mockRestore()
    ;[process.env.QODER_RUNTIME_INFO, process.env.QODERCN_RUNTIME_INFO] = kept
  }
}

test("CN claims without the native runtime", async () => {
  const p = await noRuntime(() => checkin(QoderCNAuthPlugin, (u, init) => {
    expect(init.headers["Cosy-MachineToken"]).toBeUndefined()
    return u.pathname.endsWith("/claim") ? json({ status: "CLAIMED" }) : json(LIST)
  }, "https://openapi.qoder.com.cn"))
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
  expect(reads).toHaveLength(0)
})

// #2911, plugins#304 (10-22): Qoder CN desktop 0.4.9 and its CLI ask
// Qoder CN's runtime-info for environment 0 and send what it says on every
// campaigns request; the plugin sent nothing for CN. With Qoder CN
// installed, the check-in carries the same identity.
test("CN claims with Qoder CN's own device identity, environment 0", async () => {
  const p = await checkin(QoderCNAuthPlugin, (u, init) => {
    const identified = init.headers["Cosy-MachineToken"] === "sdk-token-u1" && init.headers["Cosy-MachineType"] === MACHINE_TYPE
    if (u.pathname.endsWith("/claim")) return json(identified ? { status: "CLAIMED" } : { status: "INELIGIBLE" })
    return json(identified ? LIST : { campaigns: [] })
  }, "https://openapi.qoder.com.cn")
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
  expect(reads).toHaveLength(1)
  expect(reads[0].args).toEqual(process.platform === "linux" ? ["0"] : ["0", "--account-stdin"])
  if (process.platform !== "linux") expect(reads[0].input).toEqual({ account: "u1" })
})

// Offered nothing without the identity, the CN check-in says why and what to
// install, as the international one does, instead of "inactive".
test("CN offered nothing with no Qoder CN on this machine is ineligible, naming Qoder CN", async () => {
  const p = await noRuntime(() => checkin(QoderCNAuthPlugin, () => json({ campaigns: [] }), "https://openapi.qoder.com.cn"))
  expect(p.out.outcome).toBe("ineligible")
  expect(p.out.message).toContain("Install Qoder CN desktop")
  expect(p.out.message).toContain("QODERCN_RUNTIME_INFO")
  expect(reads).toHaveLength(0)
})

// The helper is there but didn't answer: ask again later, not for the day.
test("CN offered nothing when Qoder CN's helper failed is a failure to retry", async () => {
  nativeError = new Error("fixture helper unavailable")
  const p = await checkin(QoderCNAuthPlugin, () => json({ campaigns: [] }), "https://openapi.qoder.com.cn")
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("Qoder CN check-in: could not read device identity")
})

// The helper failing never stops a check-in the server still serves.
test("CN still claims when Qoder CN's helper fails", async () => {
  nativeError = new Error("fixture helper unavailable")
  const p = await checkin(QoderCNAuthPlugin, (u) => (u.pathname.endsWith("/claim") ? json({ status: "CLAIMED" }) : json(LIST)), "https://openapi.qoder.com.cn")
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
})

// plugins#304: on a machine that never had Qoder there is no helper to read
// the identity from, and without it Qoder hides the daily credits. That is
// an answer for the day with what to do once, not "tries again later".
test("no Qoder on this machine is ineligible, saying how to get its identity, and asks nothing", async () => {
  delete process.env.QODER_RUNTIME_INFO
  const nowhere = spyOn(fsPromises, "stat").mockImplementation(() => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" })))
  try {
    const p = await checkin(QoderAuthPlugin, () => json(LIST))
    expect(p.out.outcome).toBe("ineligible")
    expect(p.out.message).toContain("Install Qoder desktop")
    expect(p.out.message).toContain("QODER_RUNTIME_INFO")
    // no campaigns page is asked; the plan is, then the usage when the plan
    // reply names no plan (plugins#1926)
    expect(p.seen.map((x) => x.path)).toEqual(["/api/v2/user/plan", "/sash/api/v2/me/usage"])
    expect(reads).toHaveLength(0)
  } finally {
    nowhere.mockRestore()
  }
})

test("a helper that is there but can't be read is failed, to be asked again", async () => {
  nativeError = new Error("fixture helper unavailable")
  const p = await checkin(QoderAuthPlugin, () => json(LIST))
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("could not read device identity")
  expect(p.seen).toHaveLength(0)
})

test("an unreadable list reply is failed", async () => {
  const p = await checkin(QoderAuthPlugin, () => new Response("<html>"))
  expect(p.out).toMatchObject({ outcome: "failed" })
  expect(p.out.message).toContain("unreadable")
})

test("yesterday's claimed entry does not hide today's claimable campaign", async () => {
  const list = { campaigns: [
    { campaignId: "old", actionType: "CLAIM_BENEFIT", claimStatus: "CLAIMED", startAt: Math.floor(Date.now()/1000)-86400, endAt: Math.floor(Date.now()/1000)+86400, benefit: { amount: 50 } },
    { campaignId: "new", actionType: "CLAIM_BENEFIT", claimStatus: "CLAIMABLE", startAt: Math.floor(Date.now()/1000)-100, endAt: Math.floor(Date.now()/1000)+86000, benefit: { amount: 100 } },
  ] }
  const p = await checkin(QoderAuthPlugin, (u) => u.pathname.endsWith("/claim") ? json({ status: "CLAIMED", benefit: { amount: 125 } }) : json(list))
  expect(p.out).toMatchObject({ outcome: "claimed", credit: 125 })
})

test("an active claimed campaign is done, and an unavailable one retries", async () => {
  const active = { campaignId: "c", actionType: "CLAIM_BENEFIT", claimStatus: "CLAIMED", startAt: Math.floor(Date.now()/1000)-100, endAt: Math.floor(Date.now()/1000)+1000, benefit: { amount: 100 } }
  let p = await checkin(QoderAuthPlugin, () => json({ campaigns: [active] }))
  expect(p.out).toMatchObject({ outcome: "done", credit: 100 })
  p = await checkin(QoderAuthPlugin, () => json({ campaigns: [{ ...active, claimStatus: "DISABLED" }] }))
  expect(p.out).toMatchObject({ outcome: "failed", message: "campaigns: today's credits aren't offered yet" })
})

test("a refused device token is rotated and the claim asked again", async () => {
  const p = await checkin(QoderAuthPlugin, (u, init) => {
    if (u.pathname === "/api/v1/deviceToken/refresh") return json({ device_token: "dt-new", refresh_token: "drt-new" })
    const authed = init.headers.Authorization === "Bearer dt-new" && init.headers["Cosy-MachineToken"] === "sdk-token-u1"
    return authed ? (u.pathname.endsWith("/claim") ? json({ status: "CLAIMED" }) : json(LIST)) : new Response("", { status: 401 })
  })
  expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
  expect(p.auth().deviceToken).toBe("dt-new")
})

test("a PAT account's daily check-in claims on its job token, with no device token to rotate", async () => {
  for (const [make, origin] of [[QoderAuthPlugin, "https://openapi.qoder.sh"], [QoderCNAuthPlugin, "https://openapi.qoder.com.cn"]]) {
    let auth = { ...account(), patAuth: true, pat: "pt-x", deviceToken: "", deviceRefresh: "" }
    const seen = []
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url))
      seen.push({ origin: u.origin, path: u.pathname, auth: init.headers.Authorization })
      if (init.headers.Authorization !== "Bearer jt") return new Response("", { status: 401 })
      return u.pathname.endsWith("/claim") ? json({ status: "CLAIMED" }) : json(LIST)
    }
    const hooks = await make({ client: { auth: { set: async ({ body }) => (auth = body) } } })
    const out = await hooks.auth.checkin(async () => auth)
    expect(out).toEqual({ outcome: "claimed", credit: 100 })
    expect(seen.map((s) => s.origin + s.path)).toEqual([origin + "/sash/api/v1/me/campaigns", origin + "/sash/api/v1/me/campaigns/c1/claim"])
    expect(auth.deviceToken).toBe("")
  }
})

test("a PAT account's refused check-in is failed, not rotated", async () => {
  let auth = { ...account(), patAuth: true, pat: "pt-x", deviceToken: "", deviceRefresh: "" }
  const seen = []
  globalThis.fetch = async (url) => (seen.push(new URL(String(url)).pathname), json({}, 403))
  const hooks = await QoderCNAuthPlugin({ client: { auth: { set: async ({ body }) => (auth = body) } } })
  const out = await hooks.auth.checkin(async () => auth)
  expect(out).toEqual({ outcome: "failed", message: "campaigns: HTTP 403" })
  expect(seen).toEqual(["/sash/api/v1/me/campaigns"])
})

// plugins#1926 (ReneXiong): from 2026-11-19 10:00 Qoder and Qoder CN give a
// free (体验版, userType personal_standard) account no daily credits on any
// device. Finding none, the check-in said to install Qoder or that Qoder
// decides per device, so a free user installed it for nothing. The plan is
// read from the account's plan endpoint (as Qoder desktop's
// account.getUserPlan reads it) once nothing was claimable; a plan that
// isn't free, or a plan that can't be read, keeps the device's reason.
const PLAN = "/api/v2/user/plan"
const USAGE = "/sash/api/v2/me/usage"
const planReply = (userType) => json({ user_type: userType, is_personal_version: true })
const usage = (userType) => json({ displayMode: "qoder", qoderUsage: { userType, userQuota: { total: 0, used: 0, remaining: 0, unit: "credits" } } })
const withPlan = (plan, list) => (u) => (u.pathname === PLAN ? (typeof plan === "string" ? planReply(plan) : plan()) : list(u))
const nothing = () => json({ campaigns: [] })

test("a free account offered nothing is ineligible for the day, saying free accounts get no daily credits", async () => {
  for (const [make, origin, page] of [
    [QoderAuthPlugin, "https://openapi.qoder.sh", "https://docs.qoder.com/events/100credits"],
    [QoderCNAuthPlugin, "https://openapi.qoder.com.cn", "https://docs.qoder.cn/events/100credits"],
  ]) {
    const p = await checkin(make, withPlan("personal_standard", nothing), origin)
    expect(p.out.outcome).toBe("ineligible")
    expect(p.out.message).toContain("free plan")
    expect(p.out.message).toContain("since 2026-11-19")
    expect(p.out.message).toContain(page)
    expect(p.out.message).not.toContain("decides per device")
    expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns", PLAN])
  }
})

test("a free account with no Qoder on this machine is told it's the plan, not the install", async () => {
  for (const [make, origin, name] of [[QoderAuthPlugin, "https://openapi.qoder.sh", "Qoder"], [QoderCNAuthPlugin, "https://openapi.qoder.com.cn", "Qoder CN"]]) {
    const p = await noRuntime(() => checkin(make, withPlan("personal_standard", nothing), origin))
    expect(p.out.outcome).toBe("ineligible")
    expect(p.out.message).toContain(`${name}'s free plan`)
    expect(p.out.message).not.toContain(`Install ${name} desktop`)
    expect(reads).toHaveLength(0)
  }
})

test("a plan that isn't free, or can't be read, keeps the device's reason", async () => {
  for (const plan of ["personal_professional", "personal_professional_trial", "teams", () => new Response("", { status: 500 }), () => json({ displayMode: "qoder", qoderUsage: {} })]) {
    let p = await checkin(QoderAuthPlugin, withPlan(plan, nothing))
    expect(p.out.outcome).toBe("inactive")
    expect(p.out.message).toContain("Qoder decides per device")
    p = await noRuntime(() => checkin(QoderAuthPlugin, withPlan(plan, nothing)))
    expect(p.out.outcome).toBe("ineligible")
    expect(p.out.message).toContain("Install Qoder desktop")
    p = await noRuntime(() => checkin(QoderCNAuthPlugin, withPlan(plan, nothing), "https://openapi.qoder.com.cn"))
    expect(p.out.outcome).toBe("ineligible")
    expect(p.out.message).toContain("Install Qoder CN desktop")
  }
})

// 2027-01-02, qoder.com: a paid personal_lite account's usage envelope read
// personal_standard (the desktop's own read of it "invalid"), so a check-in
// that found nothing to claim said the account was on the free plan and that
// installing Qoder wouldn't change that. The plan endpoint said
// personal_lite (Qoder desktop's account.getUserPlan), and it is the plan
// the check-in reads now.
test("a paid plan at the plan endpoint is not free though the usage says personal_standard", async () => {
  const serve = (u) => {
    if (u.pathname === PLAN) return json({ user_type: "personal_lite", is_personal_version: true })
    if (u.pathname === USAGE) return usage("personal_standard")
    return nothing()
  }
  let p = await checkin(QoderAuthPlugin, serve)
  expect(p.out.outcome).toBe("inactive")
  expect(p.out.message).toContain("Qoder decides per device")
  expect(p.out.message).not.toContain("free plan")
  expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns", PLAN])
  p = await noRuntime(() => checkin(QoderAuthPlugin, serve))
  expect(p.out.outcome).toBe("ineligible")
  expect(p.out.message).toContain("Install Qoder desktop")
  expect(p.out.message).not.toContain("free plan")
})

test("a plan endpoint that can't be read falls back to the usage's userType", async () => {
  const serve = (u) => {
    if (u.pathname === PLAN) return new Response("", { status: 404 })
    if (u.pathname === USAGE) return usage("personal_standard")
    return nothing()
  }
  const p = await checkin(QoderAuthPlugin, serve)
  expect(p.out.outcome).toBe("ineligible")
  expect(p.out.message).toContain("free plan")
  expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns", PLAN, USAGE])
})

// A Qoder CN membership card (会员卡) still gets the credits, and its plan
// may read as the free one: what the server offers is claimed, whatever the
// plan, and the plan isn't even asked.
test("a free account offered the credits still claims them", async () => {
  for (const [make, origin] of [[QoderAuthPlugin, "https://openapi.qoder.sh"], [QoderCNAuthPlugin, "https://openapi.qoder.com.cn"]]) {
    const p = await checkin(make, withPlan("personal_standard", (u) => (u.pathname.endsWith("/claim") ? json({ status: "CLAIMED" }) : json(LIST))), origin)
    expect(p.out).toEqual({ outcome: "claimed", credit: 100 })
    expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns", "/sash/api/v1/me/campaigns/c1/claim"])
  }
})

// plugins#1926 (onezion12344, 12-04): a Free card on qoder.com read "Check-in
// failed; magpie tries again later · campaigns: today's credits aren't
// offered yet" all day. The list named the daily campaign, already open,
// without offering it, and only an empty list asked the plan. A free
// account is ineligible there too; a paid one still waits for tomorrow's.
const openNotOffered = (claimStatus) => {
  const s = Math.floor(Date.now() / 1000)
  return { campaigns: [{ campaignId: "c1", actionType: "CLAIM_BENEFIT", claimStatus, startAt: s - 3600, endAt: s + 3600, benefit: { amount: 100 } }] }
}

test("a free account listed today's campaign without it offered is ineligible, not tried again all day", async () => {
  for (const [make, origin, page] of [
    [QoderAuthPlugin, "https://openapi.qoder.sh", "https://docs.qoder.com/events/100credits"],
    [QoderCNAuthPlugin, "https://openapi.qoder.com.cn", "https://docs.qoder.cn/events/100credits"],
  ]) {
    for (const status of ["DISABLED", "INELIGIBLE", undefined]) {
      const p = await checkin(make, withPlan("personal_standard", () => json(openNotOffered(status))), origin)
      expect(p.out.outcome).toBe("ineligible")
      expect(p.out.message).toContain("free plan")
      expect(p.out.message).toContain(page)
      expect(p.out.message).not.toContain("aren't offered yet")
      expect(p.out.until).toBeUndefined()
    }
  }
})

test("a campaign listed without it offered keeps 'not offered yet' on a plan that isn't free, or can't be read", async () => {
  for (const plan of ["personal_professional", "personal_professional_trial", () => new Response("", { status: 500 }), () => json({ displayMode: "qoder", qoderUsage: {} })]) {
    const p = await checkin(QoderAuthPlugin, withPlan(plan, () => json(openNotOffered("DISABLED"))))
    expect(p.out).toMatchObject({ outcome: "failed", message: "campaigns: today's credits aren't offered yet" })
    expect(p.out.until).toBeDefined()
  }
})

// Before 10:00 (Beijing) today's campaign is listed still to start: that is
// waited for, on a free plan too (a Qoder CN membership card may read as
// free), and the plan isn't asked.
test("a campaign still to start is waited for whatever the plan", async () => {
  const s = Math.floor(Date.now() / 1000)
  const soon = { campaigns: [{ campaignId: "c2", actionType: "CLAIM_BENEFIT", claimStatus: "DISABLED", startAt: s + 1800, endAt: s + 1800 + 86400, benefit: { amount: 100 } }] }
  const p = await checkin(QoderCNAuthPlugin, withPlan("personal_standard", () => json(soon)), "https://openapi.qoder.com.cn")
  expect(p.out).toMatchObject({ outcome: "failed", message: "campaigns: today's credits aren't offered yet" })
  expect(Date.parse(p.out.until)).toBe((s + 1800) * 1000 + 60_000)
  expect(p.seen.map((x) => x.path)).toEqual(["/sash/api/v1/me/campaigns"])
})

// The helper there but unreadable, and nothing offered: no identity would
// bring a free account the credits, so it is the plan's answer for the day.
test("a free account whose helper can't be read and is offered nothing is ineligible", async () => {
  nativeError = new Error("fixture helper unavailable")
  const p = await checkin(QoderCNAuthPlugin, withPlan("personal_standard", nothing), "https://openapi.qoder.com.cn")
  expect(p.out.outcome).toBe("ineligible")
  expect(p.out.message).toContain("Qoder CN's free plan")
  nativeError = new Error("fixture helper unavailable")
  const q = await checkin(QoderCNAuthPlugin, withPlan("personal_professional", nothing), "https://openapi.qoder.com.cn")
  expect(q.out.outcome).toBe("failed")
  expect(q.out.message).toContain("could not read device identity")
})

test("a helper failure preserves the original error detail in the message", async () => {
  nativeError = Object.assign(new Error("spawn /fake/runtime-info.exe ENOENT"), { code: "ENOENT" })
  const p = await checkin(QoderAuthPlugin, () => json(LIST))
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("could not read device identity")
  expect(p.out.message).toContain("spawn /fake/runtime-info.exe ENOENT")
})

test("an async execFile timeout says so instead of a generic message", async () => {
  nativeError = Object.assign(new Error("Command failed: /fake/runtime-info.exe"), { code: null, killed: true, signal: "SIGTERM" })
  const p = await checkin(QoderAuthPlugin, () => json(LIST))
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("could not read device identity")
  expect(p.out.message).toContain("timed out after 20s")
})

test("an ETIMEDOUT error is reported as a timeout", async () => {
  nativeError = Object.assign(new Error("etimedout"), { code: "ETIMEDOUT" })
  const p = await checkin(QoderAuthPlugin, () => json(LIST))
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("timed out after 20s")
})

test("a helper that exits names its exit code and stderr on one short line, not the command (#2636)", async () => {
  nativeError = Object.assign(new Error('Command failed: C:\\Windows\\cmd.exe /d /v:off /s /c "\\"C:\\Users\\a\\runtime-info.cmd\\" 3 --account-stdin"\nThe code execution cannot proceed because\r\nVCRUNTIME140.dll was not found.' + " x".repeat(400)), {
    code: 3221225781,
    stderr: "The code execution cannot proceed because\r\nVCRUNTIME140.dll was not found." + " x".repeat(400),
  })
  const p = await checkin(QoderAuthPlugin, () => json(LIST))
  expect(p.out.outcome).toBe("failed")
  expect(p.out.message).toContain("(exit 3221225781: The code execution cannot proceed because VCRUNTIME140.dll was not found.")
  expect(p.out.message).not.toContain("Command failed")
  expect(p.out.message).not.toMatch(/[\r\n]/)
  const detail = p.out.message.match(/device identity \((.*)\); restart/)[1]
  expect(detail.length).toBeLessThanOrEqual(241)
  expect(detail.endsWith("…")).toBe(true)
})
