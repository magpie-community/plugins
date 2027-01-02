import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildCookieHeader,
  createDeviceLogin,
  missingCookies,
  parseCookieString,
  readLocalComateLicense,
  verifyAndBuildLicenseAuth,
} from "../src/comate-auth.mjs"
import { createUsageReader, formatUsageData } from "../src/comate-usage.mjs"

test("createDeviceLogin polls token and exchanges Comate license", async () => {
  let polls = 0
  const fakeFetch = async (url, init) => {
    const u = new URL(url)
    if (u.pathname === "/api/client/generate/token") {
      polls++
      if (polls < 2) {
        return new Response(JSON.stringify({ status: "PENDING" }), { status: 200 })
      }
      return new Response(JSON.stringify({ status: "OK", data: "tok-one-time" }), { status: 200 })
    }
    if (u.pathname === "/api/client/key") {
      assert.equal(init.headers.token, "tok-one-time")
      return new Response(
        JSON.stringify({ status: "OK", data: { key: "lic-uuid-9999", displayName: "tester" } }),
        { status: 200 },
      )
    }
    throw new Error(`Unexpected url: ${url}`)
  }

  const flow = createDeviceLogin({
    fetchImpl: fakeFetch,
    sleep: async () => {},
    pollMs: 1,
    timeoutMs: 5000,
    platform: "darwin",
  })
  assert.equal(flow.method, "auto")
  assert.match(flow.url, /comate\.baidu\.com\/zh\/login\?track=COMATE_CLI/)
  assert.match(flow.url, /device=Magpie\+Comate\+%28macOS%29/)

  const result = await flow.callback()
  assert.equal(result.type, "success")
  assert.equal(result.license, "lic-uuid-9999")
  assert.equal(result.access, "lic-uuid-9999")
  assert.equal(result.accountId, "tester")
  assert.equal(result.source, "device")
  assert.equal(polls, 2)
})

test("parseCookieString and missingCookies validate BDUSS", () => {
  const cookies = parseCookieString('BDUSS=abc123; STOKEN="xyz789"; BAIDUID=foo')
  assert.equal(cookies.length, 3)
  assert.deepEqual(missingCookies(cookies), [])
  assert.equal(buildCookieHeader(cookies), "BDUSS=abc123; STOKEN=xyz789; BAIDUID=foo")

  const bad = parseCookieString("BAIDUID=only")
  assert.deepEqual(missingCookies(bad), ["BDUSS"])
})

test("verifyAndBuildLicenseAuth redacts secret on error", async () => {
  const secret = "secret-license-abcdef"
  const fakeFetch = async () =>
    new Response(`invalid key ${secret}`, { status: 500 })
  const res = await verifyAndBuildLicenseAuth(secret, { fetchImpl: fakeFetch })
  assert.equal(res.type, "failed")
  assert.equal(res.error.includes(secret), false)
  assert.match(res.error, /\*\*\*/)
})

test("readLocalComateLicense parses JSONC settings file", () => {
  const dir = mkdtempSync(join(tmpdir(), "comate-test-"))
  try {
    const file = join(dir, "settings.json")
    writeFileSync(
      file,
      `{\n  // user comate license\n  "Comate.license": "local-lic-777",\n}`,
      "utf8",
    )
    const found = readLocalComateLicense({ env: { COMATE_SETTINGS_PATH: file }, home: dir })
    assert.equal(found?.license, "local-lic-777")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("formatUsageData and createUsageReader cache and degrade gracefully", async () => {
  const formatted = formatUsageData(
    {
      seatPoints: { used: 1200, total: 25000, available: 23800 },
      giftPoints: { used: 100, total: 500, available: 400 },
      seatPointsNextUpdate: "2027-01-01 00:00:00",
    },
    "binbin",
  )
  assert.equal(formatted.plan, "会员 · 席位 25,000 分 · 下期 2027-01-01 补满")
  assert.equal(formatted.balance, "24200.00 积分")
  assert.equal(formatted.windows.length, 3)
  assert.equal(formatted.user, "binbin")

  let calls = 0
  let nowVal = 1_000_000
  const fakeFetch = async () => {
    calls++
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          data: {
            seatPoints: { used: 500, total: 25000, available: 24500 },
            seatPointsNextUpdate: "2027-01-01 00:00:00",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    return new Response("rate limited", { status: 429 })
  }

  const reader = createUsageReader({ fetchImpl: fakeFetch, now: () => nowVal })
  const getAuth = async () => ({
    type: "oauth",
    name: "binbin",
    cookies: [{ name: "BDUSS", value: "tok12345" }],
  })

  const first = await reader(getAuth)
  assert.equal(first.balance, "24500.00 积分")
  assert.equal(calls, 1)

  // Within TTL: served from cache
  const second = await reader(getAuth)
  assert.equal(second.balance, "24500.00 积分")
  assert.equal(calls, 1)

  // Past TTL and rate-limited: returns cached balance with error note
  nowVal += 120_000
  const third = await reader(getAuth)
  assert.equal(third.balance, "24500.00 积分")
  assert.ok(third.error)
  assert.equal(calls, 2)
})

test("readLocalComateLicense supports baidu.comate.license from Comate.app", () => {
  const dir = mkdtempSync(join(tmpdir(), "comate-app-test-"))
  const cfgPath = join(dir, "settings.json")
  writeFileSync(cfgPath, JSON.stringify({ "baidu.comate.license": "11111111-2222-3333-4444-555555555555" }), "utf8")
  const found = readLocalComateLicense({ env: { COMATE_SETTINGS_PATH: cfgPath }, home: dir })
  assert.equal(found?.license, "11111111-2222-3333-4444-555555555555")
  assert.equal(found?.source, cfgPath)
  rmSync(dir, { recursive: true, force: true })
})

test("readLocalComateLicense ignores unrelated top-level key/license in VS Code settings and ignores plugin-auth.json", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "comate-isolation-test-"))
  try {
    // Fake Magpie plugin-auth.json (must never be read)
    const magpieDir = join(fakeHome, ".local", "share", "magpie")
    mkdirSync(magpieDir, { recursive: true })
    writeFileSync(
      join(magpieDir, "plugin-auth.json"),
      JSON.stringify({
        comate: { cookies: [{ name: "BDUSS", value: "secret-other-plugin" }], license: "other-plugin-lic" },
        dumate: { cookies: [{ name: "BDUSS", value: "secret-dumate" }] },
      }),
      "utf8",
    )

    // Fake VS Code settings.json with unrelated top-level `key` and `license` (must never be read)
    for (const vscodeDir of [
      join(fakeHome, "Library", "Application Support", "Code", "User"),
      join(fakeHome, ".config", "Code", "User"),
    ]) {
      mkdirSync(vscodeDir, { recursive: true })
      writeFileSync(
        join(vscodeDir, "settings.json"),
        JSON.stringify({ key: "unrelated-vscode-key", license: "unrelated-vscode-license" }),
        "utf8",
      )
    }

    assert.equal(readLocalComateLicense({ platform: "darwin", env: {}, home: fakeHome }), null)
    assert.equal(readLocalComateLicense({ platform: "linux", env: {}, home: fakeHome }), null)
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test("createUsageReader isolates cached balances across two accounts", async () => {
  const fakeFetch = async (_url, init) => {
    const cookie = init?.headers?.Cookie || ""
    const avail = cookie.includes("acctA") ? 24500 : 1200
    const total = cookie.includes("acctA") ? 25000 : 5000
    return new Response(
      JSON.stringify({
        data: {
          seatPoints: { used: total - avail, total, available: avail },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }

  let nowVal = 2_000_000
  const reader = createUsageReader({ fetchImpl: fakeFetch, now: () => nowVal })

  const usageA = await reader(async () => ({
    type: "oauth",
    name: "AccountA",
    cookies: [{ name: "BDUSS", value: "acctA" }],
  }))
  const usageB = await reader(async () => ({
    type: "oauth",
    name: "AccountB",
    cookies: [{ name: "BDUSS", value: "acctB" }],
  }))

  assert.equal(usageA.balance, "24500.00 积分")
  assert.equal(usageA.user, "AccountA")
  assert.equal(usageB.balance, "1200.00 积分")
  assert.equal(usageB.user, "AccountB")
})

test("formatUsageData routes on the combined points and keeps the pools aside", () => {
  const formatted = formatUsageData(
    {
      seatPoints: { used: 1200, total: 25000, available: 23800 },
      giftPoints: { used: 500, total: 500, available: 0 },
      seatPointsNextUpdate: "2027-01-01 00:00:00",
    },
    "binbin",
  )
  // The gift pool is spent, but 23,800 seat points are left: only the
  // combined window may route, and it must not read as exhausted.
  const routed = formatted.windows.filter((w) => !w.aside)
  assert.equal(routed.length, 1)
  assert.deepEqual(routed[0], {
    name: "总积分",
    balance: 23800,
    balanceText: "23800.00 积分可用",
    unit: "points",
    display: "23800.00 积分可用",
  })
  assert.equal(routed[0].used, undefined)
  assert.equal(formatted.balance, "23800.00 积分")

  const gift = formatted.windows.find((w) => w.name === "赠送积分")
  assert.equal(gift.used, 100)
  assert.equal(gift.amount, 500)
  assert.equal(gift.limit, 500)
  assert.equal(gift.aside, true)
  assert.equal(gift.display, "500.00 / 500.00 · 每日发放 500，30 天有效，可累积")
  assert.equal(gift.resetsAt, undefined)
  const seat = formatted.windows.find((w) => w.name === "席位积分")
  assert.equal(seat.used, 4.8)
  assert.equal(seat.aside, true)
  // 席位是唯一按订阅周期刷新的桶：下期刷新时间来自 seatPointsNextUpdate。
  assert.equal(seat.resetsAt, "2026-12-31T16:00:00.000Z")
  assert.equal(seat.display, "1200.00 / 25000.00 · 下期 2027-01-01 刷新（订阅周期）")
})

test("formatUsageData keeps a single pool's overspend and adds up every spent pool", () => {
  // The shape the local account returns: one gift pool already past its total.
  const single = formatUsageData(
    { giftPoints: { used: 5003.51, total: 5000, available: 0 } },
    "binbin",
  )
  const routed = single.windows.filter((w) => !w.aside)
  assert.equal(routed.length, 1)
  assert.equal(routed[0].name, "总积分")
  assert.equal(routed[0].balance, 0)
  assert.equal(routed[0].used, undefined)
  assert.equal(routed[0].display, "0.00 积分可用")
  assert.equal(single.balance, "0.00 积分")
  assert.equal(single.windows.length, 2)
  const gift = single.windows[1]
  assert.equal(gift.aside, true)
  // 展示口径按 total - available 重算，不再出现 usedPoints 的 >100% 假条。
  assert.equal(gift.used, 100)
  assert.equal(gift.amount, 5000)
  assert.equal(gift.limit, 5000)
  assert.equal(gift.display, "5000.00 / 5000.00 · 每日发放 500，30 天有效，可累积")

  // Every pool is spent: the combined window reaches 100% and routes the
  // account away while each pool stays an aside row.
  const all = formatUsageData(
    {
      seatPoints: { used: 100, total: 100, available: 0 },
      addonPoints: { used: 50, total: 50, available: 0 },
      giftPoints: { used: 20, total: 20, available: 0 },
      standalonePackPoints: { used: 10, total: 10, available: 0 },
    },
    "binbin",
  )
  const allRouted = all.windows.filter((w) => !w.aside)
  assert.equal(allRouted.length, 1)
  assert.equal(allRouted[0].balance, 0)
  assert.equal(allRouted[0].used, undefined)
  assert.equal(allRouted[0].display, "0.00 积分可用")
  assert.equal(all.windows.length, 5)
  assert.ok(all.windows.slice(1).every((w) => w.aside === true))
  assert.equal(all.balance, "0.00 积分")
})

test("formatUsageData: real account shape with usedPoints > total but available > 0 must not route as exhausted", () => {
  const bal = { giftPoints: { totalPoints: 8000, usedPoints: 8721.28, availablePoints: 1000 } }
  const giftDetail = [
    { type: "免费发放", occurTime: "2026-12-26 02:36:23", expireTime: "2027-01-02 02:36:23", points: 5000 },
    { type: "免费发放", occurTime: "2026-12-27 05:18:00", expireTime: "2027-01-26 23:59:59", points: 500 },
    { type: "免费发放", occurTime: "2026-12-28 00:02:01", expireTime: "2027-01-27 23:59:59", points: 500 },
    { type: "免费发放", occurTime: "2026-12-29 00:01:11", expireTime: "2027-01-28 23:59:59", points: 500 },
    { type: "免费发放", occurTime: "2026-12-30 00:01:33", expireTime: "2027-01-29 23:59:59", points: 500 },
    { type: "免费发放", occurTime: "2026-12-31 00:04:00", expireTime: "2027-01-30 23:59:59", points: 500 },
    { type: "免费发放", occurTime: "2027-01-01 00:02:02", expireTime: "2027-01-31 23:59:59", points: 500 },
  ]
  const formatted = formatUsageData(bal, "binbin", { gift: giftDetail })

  const routed = formatted.windows.filter((w) => !w.aside)
  assert.equal(routed.length, 1)
  assert.equal(routed[0].name, "总积分")
  assert.equal(routed[0].balance, 1000)
  assert.equal(routed[0].used, undefined)
  assert.equal(routed[0].display, "1000.00 积分可用")
  // 最早仍有余额的批次：12-31 发放、01-30 23:59:59（北京时间）到期，余 500。
  assert.equal(routed[0].runsOutAt, "2027-01-30T15:59:59.000Z")
  assert.equal(routed[0].runsOut, 500)

  const gift = formatted.windows.find((w) => w.name === "赠送积分")
  assert.equal(gift.aside, true)
  assert.equal(gift.used, 87.5)
  assert.equal(gift.amount, 7000)
  assert.equal(gift.limit, 8000)
  assert.equal(gift.runsOutAt, "2027-01-30T15:59:59.000Z")
  assert.equal(gift.runsOut, 500)
  assert.equal(gift.resetsAt, undefined)
  assert.equal(gift.display, "7000.00 / 8000.00 · 每日发放 500，30 天有效，可累积 · 最早 2027-01-30 到期")
  assert.equal(formatted.balance, "1000.00 积分")
})

test("createUsageReader attaches gift detail expiries and survives a failing detail call", async () => {
  const balance = {
    giftPoints: { totalPoints: 8000, usedPoints: 8721.28, availablePoints: 1000 },
    addonPoints: { totalPoints: 0, usedPoints: 0, availablePoints: 0 },
  }
  const detail = [
    { expireTime: "2027-01-02 02:36:23", points: 5000 },
    { expireTime: "2027-01-30 23:59:59", points: 500 },
    { expireTime: "2027-01-31 23:59:59", points: 500 },
  ]
  let nowVal = 5_000_000
  let failDetail = false
  const fakeFetch = async (url) => {
    const u = new URL(url)
    if (u.pathname === "/api/user/agent/balance") {
      return new Response(JSON.stringify({ data: balance }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (u.pathname === "/api/user/agent/gift/detail") {
      if (failDetail) return new Response("boom", { status: 500 })
      return new Response(JSON.stringify({ data: detail }), { status: 200, headers: { "content-type": "application/json" } })
    }
    throw new Error(`unexpected ${u.pathname}`)
  }
  const reader = createUsageReader({ fetchImpl: fakeFetch, now: () => nowVal })
  const getAuth = async () => ({ type: "oauth", name: "binbin", cookies: [{ name: "BDUSS", value: "acct" }] })

  const withDetail = await reader(getAuth)
  const gift = withDetail.windows.find((w) => w.name === "赠送积分")
  assert.equal(withDetail.windows.find((w) => !w.aside).balance, 1000)
  assert.equal(gift.runsOutAt, "2027-01-30T15:59:59.000Z")
  assert.equal(gift.runsOut, 500)

  nowVal += 120_000
  failDetail = true
  const withoutDetail = await reader(getAuth)
  assert.equal(withoutDetail.error, undefined)
  const gift2 = withoutDetail.windows.find((w) => w.name === "赠送积分")
  // 详情失败只丢掉到期推断，不影响路由余额与展示百分比。
  assert.equal(gift2.runsOutAt, undefined)
  assert.equal(withoutDetail.windows.find((w) => !w.aside).balance, 1000)
})

test("formatUsageData reports no windows when every pool has no total", () => {
  const empty = formatUsageData({}, "binbin")
  assert.deepEqual(empty.windows, [])
  assert.equal(empty.balance, "0.00 积分")
})
