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
  assert.equal(formatted.plan, "会员 · 席位 25,000 分/月 · 下期 01-01 补满")
  assert.equal(formatted.balance, "24200.00 积分")
  assert.equal(formatted.windows.length, 2)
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
