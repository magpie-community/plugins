// A region that refuses an Identity Center account's sign-in. An
// organization that changed its Kiro subscription at the month's start took
// us-east-1 away from an account whose profile there stayed saved: every
// chat, model list and provider test went to us-east-1 and was answered 403
// "The bearer token included in the request is invalid." however often the
// token was renewed, while eu-central-1 read the same token's credits, until
// the account was signed in again. A region that turns down a renewed token
// is now passed over, its profile asked for again, and dropped only when its
// own listing answers and names no profile there: a listing that failed keeps
// the user's saved sign-in as it was.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let plugin
beforeAll(async () => {
  // run as HOME=$(mktemp -d) bun test, so no real sign-in is ever read
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ KiroAuthPlugin: plugin } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const US = "arn:aws:codewhisperer:us-east-1:333333333333:profile/US"
const EU = "arn:aws:codewhisperer:eu-central-1:333333333333:profile/EU"
const RESET = 1796083200
const later = () => Date.now() + 60 * 60_000
let n = 0
// each test its own account (its own client), as regions are kept by account
const account = () => {
  const id = "c" + ++n
  return () => ({ type: "oauth", access: "t", refresh: "r", expires: later(), method: "idc", loginProvider: "Enterprise", region: "us-east-1",
    profileArn: US, profiles: { "us-east-1": US, "eu-central-1": EU }, clientId: id, clientSecret: "s",
    accountId: "dev@corp.example (IAM Identity Center)" })
}
const limits = () => ({ subscriptionInfo: { subscriptionTitle: "KIRO POWER" }, userInfo: { email: "dev@corp.example" }, nextDateReset: RESET,
  usageBreakdownList: [{ displayName: "Credit", displayNamePlural: "Credits", currentUsageWithPrecision: 100, usageLimitWithPrecision: 2000, nextDateReset: RESET }] })
const INVALID = { message: "The bearer token included in the request is invalid." }
const STOP = { message: "stop here" }
const MAX_ASKS = 8

// kiro is Kiro's API: refused are the regions that turn down every token,
// listed the regions whose listing still names the account's profile (the
// others answer with none), listFails a region's listing failing with a
// status (or "no list": a 200 naming no list), refusedOnce a region whose
// chat turns down only the first token it is sent, usageOnce one whose
// credits read does
function kiro({ refused = [], listed = ["eu-central-1"], listFails = {}, refusedOnce = "", usageOnce = "" } = {}) {
  const seen = { profiles: [], usage: [], models: [], chat: [], renewed: 0 }
  let once = !!refusedOnce
  let usageFirst = !!usageOnce
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const region = url.host.split(".")[1]
    if (url.host.startsWith("oidc.") && url.pathname === "/token") {
      seen.renewed++
      return Response.json({ accessToken: "t" + (seen.renewed + 1), refreshToken: "r", expiresIn: 3600 })
    }
    const no = refused.includes(region)
    if (url.pathname === "/List-Available-Profiles") {
      seen.profiles.push(region)
      if (listFails[region] === "no list") return Response.json({})
      if (listFails[region]) return Response.json({ message: "listing failed" }, { status: listFails[region] })
      return Response.json({ profiles: listed.includes(region) ? [{ arn: region === "us-east-1" ? US : EU }] : [] })
    }
    if (url.pathname === "/Get-Usage-Limits") {
      seen.usage.push(region)
      if (usageFirst && region === usageOnce) {
        usageFirst = false
        return Response.json(INVALID, { status: 403 })
      }
      return no ? Response.json(INVALID, { status: 403 }) : Response.json(limits())
    }
    if (url.pathname === "/List-Available-Models") {
      seen.models.push(region)
      return no ? Response.json(INVALID, { status: 403 }) : Response.json({ models: [{ modelId: "claude-sonnet-5.5", modelName: region }] })
    }
    if (url.pathname === "/generateAssistantResponse") {
      if (seen.chat.length >= MAX_ASKS) throw new Error(`Kiro asked more than ${MAX_ASKS} times for one request`)
      seen.chat.push([region, JSON.parse(init.body).profileArn])
      if (no || (once && region === refusedOnce)) {
        once = false
        return Response.json(INVALID, { status: 403 })
      }
      return Response.json(STOP, { status: 500 })
    }
    if (url.pathname === "/featureConfiguration") return Response.json({ configuration: {} })
    throw new Error("unexpected " + url)
  }
  return seen
}

const hooks = (saves = []) => plugin({ client: { auth: { set: async (r) => void saves.push(r.body) } } })
const ask = async (h, a) => {
  const l = await h.auth.loader(async () => a)
  const res = await l.fetch("https://kiro.invalid/v1/messages", { method: "POST",
    body: JSON.stringify({ model: "claude-sonnet-5.5", messages: [{ role: "user", content: "hi" }] }) })
  return { status: res.status, message: (await res.json())?.error?.message ?? "" }
}

test("a region that turns down a renewed token is passed over, and dropped once its listing names no profile there", async () => {
  const auth = account()
  const seen = kiro({ refused: ["us-east-1"] })
  const saves = []
  const h = await hooks(saves)
  const r = await ask(h, auth())
  // us-east-1, renewed, us-east-1 again, then eu-central-1's own answer
  expect(seen.chat).toEqual([["us-east-1", US], ["us-east-1", US], ["eu-central-1", EU]])
  expect(seen.renewed).toBe(1)
  expect(r.status).toBe(500)
  expect(seen.profiles.length).toBeGreaterThan(0)
  expect(saves.at(-1)).toMatchObject({ profileArn: EU, profiles: { "eu-central-1": EU } })
  expect(saves.at(-1).profiles["us-east-1"]).toBeUndefined()
  // the next request goes to eu-central-1 alone, with no renewal
  seen.chat.length = 0
  await ask(h, auth())
  expect(seen.chat).toEqual([["eu-central-1", EU]])
  expect(seen.renewed).toBe(1)
})

test("a region still listed but refusing is kept with the account and passed over", async () => {
  const auth = account()
  const seen = kiro({ refused: ["us-east-1"], listed: ["us-east-1", "eu-central-1"] })
  const saves = []
  const h = await hooks(saves)
  await ask(h, auth())
  expect(seen.chat).toEqual([["us-east-1", US], ["us-east-1", US], ["eu-central-1", EU]])
  expect(saves.at(-1).profiles).toEqual({ "us-east-1": US, "eu-central-1": EU })
  seen.chat.length = 0
  await ask(h, auth())
  expect(seen.chat).toEqual([["eu-central-1", EU]])
})

// yetone's review of 54c90db7: a listing that failed was taken for one that
// named no profile, and the region was deleted from the saved sign-in
test("a region whose listing fails (a 5xx, a 403 on the listing alone, a reply with no list) stays in the saved sign-in", async () => {
  for (const status of [503, 403, "no list"]) {
    const auth = account()
    const seen = kiro({ refused: ["us-east-1"], listFails: { "us-east-1": status } })
    const saves = []
    const h = await hooks(saves)
    await ask(h, auth())
    expect(seen.chat).toEqual([["us-east-1", US], ["us-east-1", US], ["eu-central-1", EU]])
    expect(seen.profiles).toContain("us-east-1")
    expect(saves.at(-1)).toMatchObject({ profileArn: US, profiles: { "us-east-1": US, "eu-central-1": EU } })
    // passed over while refused, all the same
    seen.chat.length = 0
    await ask(h, auth())
    expect(seen.chat).toEqual([["eu-central-1", EU]])
  }
})

test("a 403 a renewal clears refuses nothing: the region is used again", async () => {
  const auth = account()
  const seen = kiro({ refusedOnce: "us-east-1" })
  const h = await hooks()
  await ask(h, auth())
  expect(seen.chat).toEqual([["us-east-1", US], ["us-east-1", US]])
  seen.chat.length = 0
  await ask(h, auth())
  expect(seen.chat).toEqual([["us-east-1", US]])
})

test("every region turning the token down is the 403, and no region is shut out for it", async () => {
  const auth = account()
  const seen = kiro({ refused: ["us-east-1", "eu-central-1"], listed: [] })
  const h = await hooks()
  const r = await ask(h, auth())
  expect(r.status).toBe(403)
  expect(r.message).toContain("The bearer token included in the request is invalid.")
  expect(seen.chat.length).toBeLessThanOrEqual(3)
  // the next request is still sent
  seen.chat.length = 0
  const again = await ask(h, auth())
  expect(again.status).toBe(403)
  expect(seen.chat.length).toBeGreaterThan(0)
})

test("a usage read turned down in one region, and again with the token renewed, marks that region", async () => {
  const auth = account()
  const seen = kiro({ refused: ["us-east-1"] })
  const h = await hooks()
  const u = await h.auth.usage(async () => auth())
  expect(u.error).toBeUndefined()
  expect(u.windows.some((w) => w.name === "Credits (us-east-1)" && w.display === "couldn't be read")).toBe(true)
  expect(seen.usage.filter((r) => r === "us-east-1")).toHaveLength(2)
  expect(seen.renewed).toBe(1)
  // the next request goes to eu-central-1 alone, its profiles asked for again
  seen.profiles.length = 0
  await ask(h, auth())
  expect(seen.chat).toEqual([["eu-central-1", EU]])
  expect(seen.profiles.length).toBeGreaterThan(0)
  // a region already refused isn't renewed for on the next read
  await h.auth.usage(async () => auth())
  expect(seen.renewed).toBe(1)
})

test("one usage 403 a renewal clears refuses nothing: the region is read and used", async () => {
  const auth = account()
  const seen = kiro({ usageOnce: "us-east-1" })
  const saves = []
  const h = await hooks(saves)
  const u = await h.auth.usage(async () => auth())
  expect(u.windows.some((w) => w.name === "Credits (us-east-1)" && w.display !== "couldn't be read")).toBe(true)
  seen.profiles.length = 0
  await ask(h, auth())
  expect(seen.chat).toEqual([["us-east-1", US]])
  expect(seen.profiles).toEqual([])
  expect(saves.every((s) => s.profiles?.["us-east-1"] === US)).toBe(true)
})

test("the model list is read in the region that takes the token", async () => {
  const auth = account()
  const seen = kiro({ refused: ["us-east-1"] })
  const h = await hooks()
  const list = await h.provider.models({ models: { auto: {} } }, { auth: auth() })
  expect(Object.keys(list)).toEqual(["claude-sonnet-5.5"])
  expect(list["claude-sonnet-5.5"].name).toBe("eu-central-1")
  expect(seen.models).toEqual(["us-east-1", "us-east-1", "eu-central-1"])
})
