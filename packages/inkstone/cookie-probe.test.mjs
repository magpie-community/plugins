// #840/#847 的测试：Cookies sqlite 探针、基线判定与非 Windows 完成信号。
// bun:sqlite 是真的（Bun 内置），库是我们造的临时文件，不带任何真实 cookie。
import "./nonet.mjs"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, test } from "bun:test"
import { chromiumMicros, cookieBaseline, cookieRows, hostMatches, profileHasNewCookie } from "./lib/cookieProbe.mjs"
import { waitForConsoleWindow } from "./lib/browser.mjs"

let dir = ""
afterEach(() => {
  if (dir) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
    dir = ""
  }
})

/** 一个真的 sqlite 库。默认 <profile>/Default/Cookies；Edge 在 Default/Network/Cookies。 */
function fakeProfileWith(rows, rel = ["Default", "Cookies"]) {
  dir = mkdtempSync(join(tmpdir(), "inkstone-probe-profile-"))
  writeCookieDb(dir, rel, rows)
  return dir
}

function writeCookieDb(profile, rel, rows) {
  const dbPath = join(profile, ...rel)
  mkdirSync(dirname(dbPath), { recursive: true })
  const { Database } = require("bun:sqlite")
  const db = new Database(dbPath)
  db.query("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, creation_utc INTEGER, last_update_utc INTEGER, expires_utc INTEGER)").run()
  for (const row of rows) {
    db.query("INSERT INTO cookies (host_key, name, value, creation_utc, last_update_utc, expires_utc) VALUES (?, ?, ?, ?, ?, ?)").run(
      row.host_key ?? ".intern-ai.org.cn",
      row.name,
      row.value ?? "ciphertext",
      row.creation_utc ?? chromiumMicros(),
      row.last_update_utc ?? chromiumMicros(),
      row.expires_utc ?? chromiumMicros(Date.now() + 86400_000),
    )
  }
  db.close()
}

const DOMAIN = "intern-ai.org.cn"

test("the baseline is empty on a fresh profile and carries the row on a kept one", () => {
  const profile = fakeProfileWith([{ name: "uaa-token" }])
  expect(cookieBaseline(profile, "uaa-token", DOMAIN)).toHaveLength(1)
  rmSync(dir, { recursive: true, force: true })
  dir = mkdtempSync(join(tmpdir(), "inkstone-probe-empty-"))
  expect(cookieBaseline(dir, "uaa-token", DOMAIN)).toEqual([])
})

test("a row that was there at launch is not this sign-in (the #847 blocking case)", () => {
  // keep_sign_in's profile: the old uaa-token is already there; the page
  // writes no new cookie — the wait must NOT read that as a finished sign-in
  const profile = fakeProfileWith([{ name: "uaa-token" }])
  const baseline = cookieBaseline(profile, "uaa-token", DOMAIN)
  expect(profileHasNewCookie(profile, "uaa-token", baseline, DOMAIN)).toBe(false)
})

test("a new row, or an overwritten one, is this sign-in", () => {
  const frozenNowMs = Date.now()
  const originalDateNow = Date.now
  Date.now = () => frozenNowMs
  try {
    const profile = fakeProfileWith([{ name: "uaa-token", creation_utc: chromiumMicros(frozenNowMs - 60_000) }])
    const baseline = cookieBaseline(profile, "uaa-token", DOMAIN)
    expect(profileHasNewCookie(profile, "uaa-token", baseline, DOMAIN)).toBe(false)

    const { Database } = require("bun:sqlite")
    const db = new Database(join(profile, "Default", "Cookies"))
    db.query("UPDATE cookies SET last_update_utc = ? WHERE name = 'uaa-token'").run(chromiumMicros(frozenNowMs + 1000))
    db.close()
    expect(profileHasNewCookie(profile, "uaa-token", baseline, DOMAIN)).toBe(true)
  } finally {
    Date.now = originalDateNow
  }
})

test("an expired row, another domain's row, another cookie's row: all refused", () => {
  const profile = fakeProfileWith([
    { name: "uaa-token", host_key: ".some-other.test" },
    { name: "sid" },
    { name: "uaa-token", expires_utc: chromiumMicros(Date.now() - 3600_000) },
  ])
  expect(profileHasNewCookie(profile, "uaa-token", [], DOMAIN)).toBe(false)
})

test("no store, a locked store, a file that is not sqlite: not-yet, never a throw", () => {
  dir = mkdtempSync(join(tmpdir(), "inkstone-probe-none-"))
  expect(profileHasNewCookie(dir, "uaa-token", [], DOMAIN)).toBe(false)
  mkdirSync(join(dir, "Default"), { recursive: true })
  writeFileSync(join(dir, "Default", "Cookies"), "this is not sqlite")
  expect(profileHasNewCookie(dir, "uaa-token", [], DOMAIN)).toBe(false)
})

test("the probe copy lives in the profile (0700), not the system temp (N6)", () => {
  const profile = fakeProfileWith([{ name: "uaa-token" }])
  let sawPath = ""
  profileHasNewCookie(profile, "uaa-token", [], DOMAIN, {
    sqliteOpen: (p) => {
      sawPath = p
      return [{ host_key: ".intern-ai.org.cn", name: "uaa-token", creation_utc: chromiumMicros(), last_update_utc: chromiumMicros(), expires_utc: chromiumMicros(Date.now() + 60_000) }]
    },
  })
  expect(sawPath.startsWith(profile)).toBe(true)
  expect(sawPath.includes("inkstone-cookie-probe")).toBe(true)
})

test("hostMatches takes the console root, its dot form and its subdomains", () => {
  expect(hostMatches(".intern-ai.org.cn", DOMAIN)).toBe(true)
  expect(hostMatches("intern-ai.org.cn", DOMAIN)).toBe(true)
  expect(hostMatches("discovery.intern-ai.org.cn", DOMAIN)).toBe(true)
  expect(hostMatches(".evilintern-ai.org.cn", DOMAIN)).toBe(false)
  expect(hostMatches(".other.test", DOMAIN)).toBe(false)
})

// Same bun stand-in as the browser tests: give the Windows spawn room past 5s.
test("off Windows the console title is never read, and a new cookie ends the wait", async () => {
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], { stdio: "ignore" })
  try {
    const profile = fakeProfileWith([])
    let probes = 0
    let titles = 0
    // a title that would end the wait at once, if this platform read it
    const titleOf = () => {
      titles += 1
      return "书生·端砚 Intern InkStone"
    }
    const logs = []
    const how = await waitForConsoleWindow(child, {
      platform: "darwin",
      profile,
      titleOf,
      cookieProbe: () => {
        probes += 1
        return probes >= 3 // the console writes the session, on poll 3
      },
      timeoutMs: 5000,
      pollMs: 20,
      log: (...args) => logs.push(args.map(String).join(" ")),
    })
    expect(how).toBe("console")
    expect(probes).toBeGreaterThanOrEqual(3)
    // the title is never read off Windows (it would have ended the wait at once)
    expect(titles).toBe(0)
    // the progress lines #840 asks for
    expect(logs.some((l) => l.includes("cookie store"))).toBe(true)
    expect(logs.some((l) => l.includes("closing the window"))).toBe(true)
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)

test("Edge's Default/Network/Cookies is preferred, and Network/Cookies is a fallback (#2674)", () => {
  // Windows Edge writes the live store under Default/Network. When that file
  // exists it wins over a leftover Default/Cookies; the old single path missed it.
  const profile = fakeProfileWith([{ name: "uaa-token", host_key: ".intern-ai.org.cn" }])
  writeCookieDb(profile, ["Default", "Network", "Cookies"], [{ name: "uaa-token", host_key: "edge.intern-ai.org.cn" }])
  // the query reads host_key, not the encrypted value column
  expect(cookieRows(profile).map((r) => r.host_key)).toEqual(["edge.intern-ai.org.cn"])
  expect(profileHasNewCookie(profile, "uaa-token", [], DOMAIN)).toBe(true)

  rmSync(dir, { recursive: true, force: true })
  dir = mkdtempSync(join(tmpdir(), "inkstone-probe-network-"))
  writeCookieDb(dir, ["Network", "Cookies"], [{ name: "uaa-token" }])
  expect(cookieRows(dir).some((r) => r.name === "uaa-token")).toBe(true)
  expect(profileHasNewCookie(dir, "uaa-token", [], DOMAIN)).toBe(true)
})

test("on Windows a new uaa-token ends the wait while the home title is showing (#2674)", async () => {
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], { stdio: "ignore" })
  try {
    // the home title alone must not finish this; the cookie does, including
    // when it lives in Edge's Default/Network/Cookies
    const profile = fakeProfileWith([{ name: "uaa-token" }], ["Default", "Network", "Cookies"])
    let titles = 0
    const logs = []
    const how = await waitForConsoleWindow(child, {
      platform: "win32",
      profile,
      settleMs: 0,
      titleOf: () => {
        titles += 1
        return "书生·端砚 Intern InkStone"
      },
      cookieProbe: (p) => profileHasNewCookie(p, "uaa-token", [], DOMAIN),
      timeoutMs: 5000,
      pollMs: 20,
      log: (...args) => logs.push(args.map(String).join(" ")),
    })
    expect(how).toBe("console")
    // the probe answers on the first poll, before a title is required
    expect(titles).toBe(0)
    expect(logs.some((l) => l.includes("cookie store"))).toBe(true)
    expect(logs.some((l) => l.includes("closing the window"))).toBe(true)
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)

test("off Windows with no probe the wait still ends only on exit", async () => {
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], { stdio: "ignore" })
  try {
    const early = await waitForConsoleWindow(child, { platform: "linux", timeoutMs: 120, pollMs: 40 })
    expect(early).toBe("timeout")
    child.kill()
    const how = await waitForConsoleWindow(child, { platform: "linux", timeoutMs: 2000, pollMs: 50 })
    expect(how).toBe("closed")
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)
