// tests/web-cookie.test.mjs —— 本机浏览器 Cookie 找回的语义锁
//
// 重点锁三件事：Cookie 头只收 meoo.com、必须含登录态的两个 Cookie、
// 候选会话必须严格属于当前 uid（多账号下错配是最危险的错误）。

import test from "node:test"
import assert from "node:assert/strict"
import { createCipheriv, pbkdf2Sync } from "node:crypto"

import {
  REQUIRED_WEB_COOKIES,
  cookieUidOf,
  decryptChromiumValue,
  discoverWebCookie,
  formatMeooCookieHeader,
  hasRequiredWebCookies,
  parseCookiePairs,
} from "../src/web-cookie.mjs"

const row = (name, value, domain = "meoo.com", expires = 0) => ({ name, value, domain, expires_utc: expires })

const fullJar = [
  row("oneday_sid", "sid-value"),
  row("login_oneday_ticket", "ticket-value"),
  row("lang", "zh-CN"),
  row("_other", "x", "other.com"),
]

test("parseCookiePairs 只按首个 '=' 切分", () => {
  const pairs = parseCookiePairs("a=1; b=x=y; c")
  assert.equal(pairs.get("a"), "1")
  assert.equal(pairs.get("b"), "x=y")
  assert.equal(pairs.has("c"), false)
})

test("formatMeooCookieHeader 只收 meoo.com 及其子域，必需 Cookie 优先", () => {
  const header = formatMeooCookieHeader([...fullJar, row("sub", "s", "api.meoo.com")])
  assert.equal(header.startsWith("oneday_sid=sid-value"), true)
  assert.equal(header.includes("login_oneday_ticket=ticket-value"), true)
  assert.equal(header.includes("_other"), false)
  assert.equal(header.includes("sub=s"), true)
})

test("缺必需 Cookie 时返回空串", () => {
  assert.equal(formatMeooCookieHeader([row("lang", "zh-CN")]), "")
  assert.equal(hasRequiredWebCookies("oneday_sid=a; login_oneday_ticket=b"), true)
  assert.equal(hasRequiredWebCookies("oneday_sid=a"), false)
  assert.deepEqual(REQUIRED_WEB_COOKIES, ["oneday_sid", "login_oneday_ticket"])
})

test("过期的 Cookie 不参与拼装", () => {
  const past = Date.now() - 60_000
  const chromeMicros = (past / 1000 + 11_644_473_600) * 1e6
  const header = formatMeooCookieHeader([
    row("oneday_sid", "old", "meoo.com", chromeMicros),
    row("login_oneday_ticket", "t"),
  ])
  assert.equal(header, "")
})

test("会话 Cookie（expires_utc=0）保留", () => {
  assert.notEqual(formatMeooCookieHeader(fullJar), "")
})

test("Chromium v10 解密可逆，v20 明确放弃", () => {
  const key = pbkdf2Sync("test-password", "saltysalt", 1003, 16, "sha1")
  const iv = Buffer.alloc(16, 0x20)
  const cipher = createCipheriv("aes-128-cbc", key, iv)
  const raw = Buffer.concat([Buffer.from("v10", "latin1"), cipher.update("plain-value", "utf8"), cipher.final()])

  assert.equal(decryptChromiumValue(key, raw, "", "darwin"), "plain-value")
  assert.equal(decryptChromiumValue(key, Buffer.from("v20abc", "latin1"), "", "darwin"), "")
  assert.equal(decryptChromiumValue(key, null, "plain-column", "darwin"), "plain-column")
})

test("cookieUidOf 未登录（data:null）返回空串", async () => {
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({ data: null, redirectUrl: "https://meoo.com/login" }),
  })
  assert.equal(await cookieUidOf("a=1", { fetchImpl: fakeFetch }), "")
})

test("discoverWebCookie 严格按 uid 匹配，不把别的账号会话交出去", async () => {
  const jars = [
    { header: "oneday_sid=a; login_oneday_ticket=a", source: "Chrome/Default" },
    { header: "oneday_sid=b; login_oneday_ticket=b", source: "Edge/Profile 1" },
  ]
  let seen = 0
  const fakeFetch = async () => {
    seen++
    return { ok: true, json: async () => ({ data: { userId: seen === 1 ? "other-user" : "wanted-user" } }) }
  }
  const jarB = ["oneday_sid=b", "login_oneday_ticket=b"].join("; ")
  const got = await discoverWebCookie({ uid: "wanted-user", jars, fetchImpl: fakeFetch })
  assert.deepEqual(got, { cookie: jarB, source: "Edge/Profile 1" })

  const none = await discoverWebCookie({ uid: "nobody", jars, fetchImpl: fakeFetch })
  assert.equal(none, null)
})

test("缺必需 Cookie 的候选根本不发验证请求", async () => {
  let calls = 0
  const fakeFetch = async () => {
    calls++
    return { ok: true, json: async () => ({ data: { userId: "u" } }) }
  }
  const got = await discoverWebCookie({ uid: "u", jars: [{ header: "lang=zh", source: "x" }], fetchImpl: fakeFetch })
  assert.equal(got, null)
  assert.equal(calls, 0)
})