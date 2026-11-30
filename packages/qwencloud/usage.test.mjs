import { test, expect } from "bun:test"
import { fetchUsage, refreshSecToken, usageWindows } from "./src/usage.mjs"

const MONTH = { code: "200", data: { success: true, DataV2: { data: { data: {
  per1MonthPercentage: 0.9400232827574645, per1MonthResetTime: 1797523200000 } } } } }
const WEEK = { code: "200", data: { success: true, DataV2: { data: { data: {
  per1WeekPercentage: 0.5, per1WeekResetTime: 1797523200000 } } } } }
const NOT_LOGINED = { code: "200", data: { success: false, errorCode: "BailianGateway.Login.NotLogined", errorMsg: "BailianGateway.Login.NotLogined" } }
const EMPTY = { code: "200", data: { success: true, DataV2: { data: { data: {} } } } }

const reply = (body) => async () => ({ ok: true, status: 200, json: async () => body })
const cred = { cookie: "c=1", secToken: "tok", region: "ap-southeast-1", account: "acct" }

test("fetchUsage reads the month fraction and reset time", async () => {
  const u = await fetchUsage(cred, reply(MONTH))
  expect(u).toEqual({ period: "month", usedFraction: 0.9400232827574645, resetTime: 1797523200000 })
})

test("fetchUsage sends the gateway form body with sec_token, region and params", async () => {
  let seen
  const f = async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200, json: async () => MONTH } }
  await fetchUsage(cred, f)
  expect(seen.opts.method).toBe("POST")
  expect(seen.url).toContain("ap-southeast-1-cs-data.qwencloud.com/data/api.json")
  expect(seen.opts.headers.Cookie).toBe("c=1")
  expect(seen.opts.body).toContain("sec_token=tok")
  expect(seen.opts.body).toContain("region=ap-southeast-1")
  expect(seen.opts.body).toContain("zeldaHttp.apikeyMgr.")
})

test("fetchUsage reads a weekly plan", async () => {
  const u = await fetchUsage(cred, reply(WEEK))
  expect(u.period).toBe("week")
  expect(u.usedFraction).toBe(0.5)
})

test("fetchUsage marks a lapsed cookie as gone", async () => {
  await expect(fetchUsage(cred, reply(NOT_LOGINED))).rejects.toMatchObject({ gone: true })
})

test("fetchUsage rejects a reply with no percentage (not NaN)", async () => {
  await expect(fetchUsage(cred, reply(EMPTY))).rejects.toThrow()
})

test("refreshSecToken reads data.secToken", async () => {
  const t = await refreshSecToken("c=1", reply({ data: { secToken: "fresh" } }))
  expect(t).toBe("fresh")
})

test("usageWindows maps the month to a used-percent window", async () => {
  const w = await usageWindows(cred, reply(MONTH))
  expect(w.signIn).toBe("renewed")
  expect(w.user).toBe("acct")
  expect(w.windows).toEqual([{ name: "Month", used: 94.00232827574645, resetsAt: new Date(1797523200000).toISOString() }])
})

test("usageWindows marks a lapsed cookie expired", async () => {
  const w = await usageWindows(cred, reply(NOT_LOGINED))
  expect(w.signIn).toBe("expired")
})

test("usageWindows without a cookie keeps the sign-in", async () => {
  const w = await usageWindows({}, reply(MONTH))
  expect(w.signIn).toBe("kept")
  expect(w.error).toBeTruthy()
})

test("usageWindows refreshes sec_token and retries on a non-gone failure", async () => {
  let calls = 0
  const f = async (url) => {
    if (String(url).includes("info.json")) return { ok: true, status: 200, json: async () => ({ data: { secToken: "fresh" } }) }
    calls++
    if (calls === 1) return { ok: true, status: 200, json: async () => ({ code: "200", data: { success: false, errorCode: "CsrfTokenInvalid" } }) }
    return { ok: true, status: 200, json: async () => MONTH }
  }
  const w = await usageWindows(cred, f)
  expect(w.signIn).toBe("renewed")
  expect(w.windows[0].used).toBe(94.00232827574645)
  expect(calls).toBe(2)
})