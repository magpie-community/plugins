import { test, expect, afterEach } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal as I } from "./index.mjs"
import { pageState, nextAttempt, retryAt } from "./credits.mjs"

const dirs = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "gemini-credits-"))
  dirs.push(d)
  return d
}

const auth = (extra = {}) => ({
  access: JSON.stringify({ cookies: { __Secure_1PSID: "x" } }),
  refresh: "/profiles/a",
  accountId: "a@example.com",
  ...extra,
})

test("Google's sign-in page is a sign-in failure, not a claim state", () => {
  const s = pageState({
    host: "accounts.google.com",
    text: "Sign in Use your Google Account Email or phone Forgot email? Next Create account",
    labels: [],
  })
  expect(s.state).toBe("signin")
})

test("a claim control on the billing page means credits are waiting", () => {
  expect(pageState({ host: "aistudio.google.com", text: "Billing", labels: ["Redeem"] })).toEqual({ state: "waiting", label: "Redeem" })
  expect(pageState({ host: "aistudio.google.com", text: "", labels: ["Claim monthly credits"] }).state).toBe("waiting")
})

test("the documented billing and prepay wording means the holder must set it up", () => {
  const s = pageState({
    host: "aistudio.google.com",
    text: "Set up billing. Prepay billing accounts require a paid balance greater than $0 before promotional Google Cloud credits can apply.",
    labels: [],
  })
  expect(s.state).toBe("setup")
})

test("the documented balance wording with no claim control means nothing is waiting", () => {
  const s = pageState({ host: "aistudio.google.com", text: "Credit balance: $40. Remaining promotional credits expire on 2026-12-31.", labels: [] })
  expect(s.state).toBe("none")
})

test("a page the classifier does not know is unknown, never claimed or empty", () => {
  expect(pageState({ host: "aistudio.google.com", text: "Future credits are applied automatically to this billing account.", labels: [] }).state).toBe("unknown")
  expect(pageState({ host: "aistudio.google.com", text: "Your credits will appear here once your plan is linked.", labels: [] }).state).toBe("unknown")
  expect(pageState({ host: "aistudio.google.com", text: "", labels: [] }).state).toBe("unknown")
})

test("a waiting claim is reported with its link, and the next look waits", async () => {
  const dir = scratch()
  let clock = 1_790_000_000_000
  const calls = []
  const p = I.createPlugin({
    client: {},
    credits: {
      lookImpl: async () => (calls.push(1), { outcome: "inactive", message: "AI Studio 有待领取的抵扣金。" }),
      path: join(dir, "credits.json"),
      now: () => clock,
      random: () => 0.5,
    },
  })
  const first = await p.auth.checkin(async () => auth())
  expect(first.outcome).toBe("inactive")
  expect(first.message).toContain("待领取")
  expect(calls.length).toBe(1)

  clock += 60 * 60 * 1000
  const second = await p.auth.checkin(async () => auth())
  expect(second.message).toContain("下次检查")
  expect(calls.length).toBe(1)
})

test("a failed look waits hours before starting another browser", async () => {
  const dir = scratch()
  let clock = 1_790_000_000_000
  let calls = 0
  const p = I.createPlugin({
    client: {},
    credits: {
      lookImpl: async () => (calls++, { outcome: "failed", message: "无法识别 AI Studio 页面。" }),
      path: join(dir, "credits.json"),
      now: () => clock,
      random: () => 0.5,
    },
  })
  const first = await p.auth.checkin(async () => auth())
  expect(first.outcome).toBe("failed")
  expect(first.message).toContain("下次重试")
  expect(calls).toBe(1)

  clock += 60 * 60 * 1000
  expect((await p.auth.checkin(async () => auth())).outcome).toBe("inactive")
  expect(calls).toBe(1)

  clock += 8 * 60 * 60 * 1000
  await p.auth.checkin(async () => auth())
  expect(calls).toBe(2)
})

test("the look opens the browser the sign-in used, not the first one installed", async () => {
  const dir = scratch()
  let seen
  const p = I.createPlugin({
    client: {},
    credits: {
      lookImpl: async (_profile, opts) => (seen = opts, { outcome: "inactive", message: "没有待领取的抵扣金。" }),
      path: join(dir, "credits.json"),
      now: () => 1_790_000_000_000,
      random: () => 0,
    },
  })
  await p.auth.checkin(async () => auth({ metadata: { browser: "/usr/bin/microsoft-edge" } }))
  expect(seen.browser).toBe("/usr/bin/microsoft-edge")
})

test("a ledger that can't be parsed is reported and left as it was", async () => {
  const dir = scratch()
  const path = join(dir, "credits.json")
  writeFileSync(path, "{")
  let called = false
  const p = I.createPlugin({
    client: {},
    credits: { lookImpl: async () => (called = true, { outcome: "inactive", message: "" }), path, now: () => 1, random: () => 0 },
  })
  const r = await p.auth.checkin(async () => auth())
  expect(r.outcome).toBe("failed")
  expect(r.message).toContain("无法解析")
  expect(called).toBe(false)
  expect(readFileSync(path, "utf8")).toBe("{")
})

test("a live lock keeps a second check from opening the same profile", async () => {
  const dir = scratch()
  const path = join(dir, "credits.json")
  writeFileSync(`${path}.lock`, `${process.pid} ${new Date().toISOString()}`)
  let called = false
  const p = I.createPlugin({
    client: {},
    credits: { lookImpl: async () => (called = true, { outcome: "inactive", message: "" }), path, now: () => 1, random: () => 0 },
  })
  const r = await p.auth.checkin(async () => auth())
  expect(r.outcome).toBe("inactive")
  expect(r.message).toContain("另一个")
  expect(called).toBe(false)
})

test("a visitor has no subscription credits to check", async () => {
  const p = I.createPlugin({ client: {} })
  const r = await p.auth.checkin(async () => ({ access: "anonymous", refresh: "" }))
  expect(r.outcome).toBe("inactive")
  expect(r.message).toContain("Google 账号")
})

test("the random spread is hours, not days", () => {
  const now = 1_790_000_000_000
  expect(nextAttempt(now, () => 0)).toBe(now + 24 * 60 * 60 * 1000)
  const top = nextAttempt(now, () => 0.999999)
  expect(top - now).toBeGreaterThan(29 * 60 * 60 * 1000)
  expect(top - now).toBeLessThan(30 * 60 * 60 * 1000)
  expect(retryAt(now, () => 0)).toBe(now + 6 * 60 * 60 * 1000)
})
