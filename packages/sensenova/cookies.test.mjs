// 属性测试：cookie 保存与恢复材料的选择/种植不变量。
// 对应修过的链路：本机浏览器登录要保存平台域名 cookie 供续期恢复；恢复时只能把它
// 种回原 host（host-only cookie 不能带 Domain，否则变宽 host-only/失效 __Host-）。
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"
import { seedCookies } from "./lib/browser.mjs"

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const deep = (x) => JSON.parse(JSON.stringify(x))

const hosts = Object.values(_internal.ENDPOINTS)
  .filter((u) => typeof u === "string")
  .map((u) => new URL(u).hostname)
const parent = (h) => "." + h.split(".").slice(-2).join(".")

test("platformSession：只留平台域 cookie，丢 partitionKey，不改入参且只输出约定字段", () => {
  const r = rng(0xc001c1e)
  const domains = [
    ...hosts,
    ...hosts.map((h) => "." + h),
    ...hosts.map(parent),
    "sensenova.cn",
    "evil.example",
    ".evil.example",
    "sensenova.cn.evil.example",
    ".sensenova.cn.evil.example",
  ]
  for (let i = 0; i < 250; i++) {
    const cookies = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, j) => {
      const c = {
        name: "c" + j,
        value: "v" + j,
        domain: pick(r, domains),
        path: pick(r, ["/", "/console"]),
        secure: r() < 0.5,
        httpOnly: r() < 0.5,
        sameSite: pick(r, ["Lax", "Strict", "None", undefined]),
        expires: pick(r, [-1, 0, undefined, 1_900_000_000 + j, 10]),
        extra: { secret: "drop" },
      }
      if (r() < 0.25) c.partitionKey = { topLevelSite: "https://example" }
      if (r() < 0.1) c.domain = ""
      return c
    })
    const before = deep(cookies)
    const out = _internal.platformSession(cookies)
    const expected = cookies
      .filter((c) => {
        if (!c?.domain || c.partitionKey) return false
        const host = c.domain.replace(/^\./, "")
        return hosts.some((h) => h === host || (c.domain.startsWith(".") && h.endsWith(c.domain)))
      })
      .map(({ name, value, domain, path, secure, httpOnly, sameSite, expires }) => ({
        name,
        value,
        domain,
        path,
        secure,
        httpOnly,
        sameSite,
        ...(expires > 0 ? { expires } : {}),
      }))
    expect(out, `case ${i}`).toEqual(expected)
    expect(cookies, `case ${i} input mutated`).toEqual(before)
    for (const c of out) {
      expect(Object.keys(c).sort()).toEqual(
        ["domain", "httpOnly", "name", "path", "sameSite", "secure", "value", ...(c.expires !== undefined ? ["expires"] : [])].sort(),
      )
      expect(JSON.stringify(c)).not.toContain("secret")
    }
  }
})

test("seedCookies：点号域保留 domain，host-only 改 url；缺 name/domain 丢弃；不改入参", () => {
  const r = rng(0x5eed)
  const domains = [".sensenova.cn", ".platform.sensenova.cn", "platform.sensenova.cn", "token.sensenova.cn", "example.com", ""]
  for (let i = 0; i < 200; i++) {
    const cookies = Array.from({ length: Math.floor(r() * 5) }, (_, j) => {
      const c = {
        name: r() < 0.85 ? "c" + j : "",
        value: "v" + j,
        domain: pick(r, domains),
        path: "/",
        secure: r() < 0.5,
        httpOnly: r() < 0.5,
        sameSite: "Lax",
      }
      if (r() < 0.1) delete c.domain
      return c
    })
    const before = deep(cookies)
    const seed = seedCookies(cookies)
    expect(cookies).toEqual(before)
    expect(seed).toHaveLength(cookies.filter((c) => c?.name && c?.domain).length)
    for (const c of seed) {
      expect(c.name).toBeTruthy()
      if (c.domain) {
        expect(c.domain.startsWith(".")).toBe(true)
        expect("url" in c).toBe(false)
      } else {
        expect(c.url).toMatch(/^https:\/\/[^/]+\/$/)
      }
      expect(c.value).toBeTruthy()
    }
  }
  expect(seedCookies(null)).toEqual([])
  expect(seedCookies(undefined)).toEqual([])
})

test("platformSession 输出一定能被 seedCookies 安全种回", () => {
  const r = rng(0x5eed2)
  for (let i = 0; i < 100; i++) {
    const raw = Array.from({ length: 5 }, (_, j) => ({
      name: "n" + j,
      value: "v" + j,
      domain: pick(r, [...hosts, ...hosts.map((h) => "." + h), ".evil.example"]),
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      expires: 1_900_000_000,
    }))
    const seed = seedCookies(_internal.platformSession(raw))
    expect(seed).toHaveLength(_internal.platformSession(raw).length)
    for (const c of seed) expect(c.name && (c.url || c.domain)).toBeTruthy()
  }
})
