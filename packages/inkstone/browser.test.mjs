import "./nonet.mjs"
import { browserArgs, openBrowser } from "./browser-runtime.mjs"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, win32 } from "node:path"
import { expect, test } from "bun:test"
import { _internal as I } from "./index.mjs"
import {
  browserOptions,
  browserCandidates,
  installSessionProfile,
  jwtExp,
  oneOffProfileDir,
  openSession,
  profileDir,
  readUaaToken,
  requireBrowser,
  tokenFresh,
  waitForConsoleWindow,
  waitForToken,
} from "./lib/browser.mjs"

test("uaa-token is read out of document.cookie and URL-decoded", () => {
  expect(readUaaToken("a=b; uaa-token=abc.def.ghi; c=d")).toBe("abc.def.ghi")
  const encoded = encodeURIComponent("hello world")
  expect(readUaaToken(`uaa-token=${encoded}`)).toBe("hello world")
  expect(readUaaToken("")).toBe("")
  expect(readUaaToken("nothing=here")).toBe("")
})

test("a JWT's exp is read, an opaque token is left to the 401", () => {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const jwt = ["e30", Buffer.from(JSON.stringify({ exp })).toString("base64url"), "sig"].join(".")
  expect(jwtExp(jwt)).toBe(exp * 1000)
  expect(jwtExp("opaque-token")).toBe(0)
  expect(tokenFresh(jwt, 10 * 60_000)).toBe(true)
  const stale = ["e30", Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 1 })).toString("base64url"), "sig"].join(".")
  expect(tokenFresh(stale, 10 * 60_000)).toBe(false)
  expect(tokenFresh("opaque-token", 10 * 60_000)).toBe(true)
})

test("browser candidates reject a path that is not there", () => {
  expect(() => browserCandidates("C:\\definitely\\not\\here.exe")).toThrow()
  // an existing executable is taken as the explicit browser
  expect(browserCandidates(process.execPath)).toEqual([process.execPath])
})

test("requireBrowser gives the first browser, and with none says what to use instead (#825)", () => {
  expect(requireBrowser(undefined, { candidates: () => ["/a/chrome", "/b/edge"] })).toBe("/a/chrome")
  const none = { candidates: () => [] }
  for (const platform of ["darwin", "linux", "win32"]) {
    let msg = ""
    try {
      requireBrowser(undefined, { ...none, platform })
    } catch (e) {
      msg = e.message
    }
    expect(msg).toContain('"API key only"')
    expect(msg).toContain('"API key + console token"')
    expect(msg).toContain("MAGPIE_INKSTONE_BROWSER")
    // Safari is named on macOS only, where it is the browser the user has
    if (platform === "darwin") expect(msg).toContain("Safari can't be used")
    else expect(msg).not.toContain("Safari")
  }
  // a missing explicit path still says which path
  expect(() => requireBrowser("/definitely/not/here")).toThrow("/definitely/not/here")
})

test("waitForToken's single read has its own timeout, the account never waits 8 minutes", async () => {
  let calls = 0
  const session = {
    token: async () => {
      calls += 1
      return calls === 1 ? "" : "read-token"
    },
  }
  expect(await waitForToken(session, { timeoutMs: 5000, pollMs: 50 })).toBe("read-token")
  expect(calls).toBe(2)

  const gridlock = { token: async () => new Promise(() => {}) }
  const start = Date.now()
  await expect(waitForToken(gridlock, { timeoutMs: 50, pollMs: 25 })).rejects.toThrow(/登录超时/)
  expect(Date.now() - start).toBeLessThan(2000)
})

test("headless renewal gets its own argv and the profile is per platform", () => {
  const options = { browser: "chrome", profile: "C:\\profile", url: "https://discovery.intern-ai.org.cn/token-plan/home" }
  const headless = browserArgs(browserOptions({ ...options, login: false }))
  expect(headless).toContain("--headless=new")
  expect(headless).toContain("--user-data-dir=C:\\profile")
  expect(headless).toContain("--remote-debugging-port=0")
  // the visible login window carries no debugging port: the console's
  // CAPTCHA must see an ordinary browser, not an automation session
  const visible = browserArgs(browserOptions({ ...options, login: true }))
  expect(visible.some((a) => a.startsWith("--remote-debugging-"))).toBe(false)
  expect(visible).toContain("--window-size=1100,800")
  // join() on the expected side too: the separator is the test host's, not win32's
  expect(profileDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32")).toBe(
    join("C:\\Users\\u\\AppData\\Local", "magpie", "inkstone-browser"),
  )
  expect(profileDir({ HOME: "/home/u" }, "linux").endsWith(join("magpie", "inkstone-browser"))).toBe(true)
})

// The stand-in is another bun process. On Windows that spawn can take longer
// than the runner's 5s default, which kills the child mid-wait and looks like
// a wrong result. The wait itself is a few hundred milliseconds.
test('off Windows the login wait ends on process exit, never on a title', async () => {
  const { spawn } = await import('node:child_process')
  // a child that stays alive in a non-Windows run must never be treated as
  // 'console': only its exit ends the wait
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' })
  try {
    const early = await waitForConsoleWindow(child, { platform: 'linux', timeoutMs: 120, pollMs: 40 })
    expect(early).toBe('timeout')
    child.kill()
    const how = await waitForConsoleWindow(child, { platform: 'linux', timeoutMs: 2000, pollMs: 50 })
    expect(how).toBe('closed')
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)

test('the window title is read on Windows only, and the home title alone is not a finished login (#824, #2674)', async () => {
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' })
  try {
    // the login URL's document title is already the console name. Reading
    // that used to return 'console' on the second hit and close the window.
    let reads = 0
    const titleOf = () => {
      reads += 1
      return '书生·端砚 Intern InkStone'
    }
    for (const platform of ['darwin', 'linux']) {
      reads = 0
      expect(await waitForConsoleWindow(child, { platform, titleOf, settleMs: 0, timeoutMs: 200, pollMs: 20 })).toBe('timeout')
      expect(reads).toBe(0)
    }
    reads = 0
    expect(await waitForConsoleWindow(child, { platform: 'win32', titleOf, settleMs: 0, timeoutMs: 200, pollMs: 20 })).toBe('timeout')
    expect(reads).toBeGreaterThan(0)
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)

test('on Windows the console title finishes the wait only after a login title (#2674)', async () => {
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' })
  try {
    // two home titles first: the old rule returned 'console' on that second
    // hit and never waited for 登录. Then the auth title, then the console
    // title twice. One console read after login is not enough (a flicker).
    const script = [
      '书生·端砚 Intern InkStone',
      '书生·端砚 Intern InkStone',
      '上海人工智能实验室-用户认证体系',
      '书生·端砚 Intern InkStone',
      '书生·端砚 Intern InkStone',
    ]
    let reads = 0
    const titleOf = () => {
      const title = script[Math.min(reads, script.length - 1)]
      reads += 1
      return title
    }
    expect(await waitForConsoleWindow(child, { platform: 'win32', titleOf, settleMs: 0, timeoutMs: 2000, pollMs: 20 })).toBe('console')
    expect(reads).toBe(5)
  } finally {
    try { child.kill() } catch {}
  }
}, 20_000)


test("the one-off profile sits beside the renewal profile, and neither is created by merely asking for a one-off", () => {
  // EXDEV: the fresh profile is renamed onto the renewal profile after the
  // sign-in, so both live in the same parent folder (a /tmp one-off once
  // broke this on tmpfs). Asking for a one-off must not create the renewal
  // profile itself — an empty one would turn renewSession's "no profile"
  // into "gone" and hold pasted accounts that never had a session.
  const base = mkdtempSync(join(tmpdir(), "inkstone-oneside-"))
  try {
    const env = { MAGPIE_INKSTONE_PROFILE: join(base, "cfg", "magpie", "inkstone-browser") }
    const oneOff = oneOffProfileDir(env)
    expect(dirname(oneOff)).toBe(dirname(profileDir(env)))
    expect(existsSync(profileDir(env))).toBe(false)
    // a second one-off is a sibling with the same parent too
    const again = oneOffProfileDir(env)
    expect(dirname(again)).toBe(dirname(oneOff))
    expect(again).not.toBe(oneOff)
    rmSync(oneOff, { recursive: true, force: true })
    rmSync(again, { recursive: true, force: true })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test("a failed move-in restores the previous renewal profile in place", async () => {
  // the swap is move-old-aside → move-fresh-in → delete-old. If the
  // move-fresh-in step fails (EXDEV on a volume the same-parent rule can't
  // foresee, a scanner holding the folder), the old profile must come back
  // and no -old- sibling may be left behind.
  const base = mkdtempSync(join(tmpdir(), "inkstone-restore-"))
  // installSessionProfile reads the renewal spot from MAGPIE_INKSTONE_PROFILE;
  // without this it would touch the real ~/.config/magpie profile
  const env = { MAGPIE_INKSTONE_PROFILE: join(base, "magpie", "inkstone-browser") }
  try {
    const keep = join(base, "magpie", "inkstone-browser")
    const fresh = `${keep}-login-abc123`
    mkdirSync(join(keep, "Default"), { recursive: true, mode: 0o700 })
    writeFileSync(join(keep, "Default", "Preferences"), JSON.stringify({ account: "previous" }))
    mkdirSync(join(fresh, "Default"), { recursive: true, mode: 0o700 })
    writeFileSync(join(fresh, "Default", "Preferences"), JSON.stringify({ account: "fresh" }))
    // rename that throws EXDEV exactly for the fresh→keep move (the injected
    // failure the real thing hits on a second volume); the old-aside and the
    // restore moves go through
    const realRename = (await import("node:fs")).renameSync
    const rename = (from, to) => {
      if (from === fresh && to === keep) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" })
      realRename(from, to)
    }
    const logs = []
    await installSessionProfile({ dir: fresh, env, log: (m) => logs.push(String(m)), rename })
    // the previous profile is back at the renewal spot, byte for byte
    expect(existsSync(keep)).toBe(true)
    expect(JSON.parse(readFileSync(join(keep, "Default", "Preferences"), "utf8")).account).toBe("previous")
    // the fresh one-off is still there (its owner deletes it in the finally)
    expect(existsSync(fresh)).toBe(true)
    // no -old- sibling parked next to it
    const siblings = readdirSync(dirname(keep)).filter((n) => n.includes("-old-"))
    expect(siblings).toEqual([])
    // and the log says what happened
    expect(logs.some((l) => l.includes("moving the fresh profile into place failed"))).toBe(true)
    expect(logs.some((l) => l.includes("restored in place"))).toBe(true)
    rmSync(fresh, { recursive: true, force: true })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test("browserName recognises the four Chromium browsers on every platform's path", () => {
  const sep = win32.sep
  const win = (...parts) => parts.join(sep)
  const names = {
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome": "Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge": "Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium": "Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser": "Brave",
    [win("C:", "Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe")]: "Edge",
    [win("C:", "Program Files", "Google", "Chrome", "Application", "chrome.exe")]: "Chrome",
    [win("C:", "Program Files", "BraveSoftware", "Brave-Browser", "Application", "brave.exe")]: "Brave",
    "/usr/bin/google-chrome": "Chrome",
    "/usr/bin/microsoft-edge": "Edge",
    "/usr/bin/chromium": "Chromium",
    "/usr/bin/brave-browser": "Brave",
  }
  for (const [p, name] of Object.entries(names)) expect(I.browserName(p)).toBe(name)
  expect(I.browserName("/usr/bin/vivaldi-stable")).toBe("vivaldi-stable")
  expect(I.browserName("/opt/knowledge/bin/knowledge")).toBe("knowledge")
})

test("Brave is discovered at all three Windows install scopes", () => {
  const env = {
    ProgramFiles: "C:" + win32.sep + "Program Files",
    "ProgramFiles(x86)": "C:" + win32.sep + "Program Files (x86)",
    LOCALAPPDATA: ["C:", "Users", "Ada", "AppData", "Local"].join(win32.sep),
  }
  const brave = [
    win32.join(env["ProgramFiles(x86)"], "BraveSoftware/Brave-Browser/Application/brave.exe"),
    win32.join(env.ProgramFiles, "BraveSoftware/Brave-Browser/Application/brave.exe"),
    win32.join(env.LOCALAPPDATA, "BraveSoftware/Brave-Browser/Application/brave.exe"),
  ]
  const existsIn = (paths) => (p) => paths.includes(p)
  expect(browserCandidates(undefined, { platform: "win32", env, exists: existsIn(brave) })).toEqual(brave)
  expect(browserCandidates(undefined, { platform: "win32", env, exists: existsIn([brave[1]]) })).toEqual([brave[1]])
  expect(browserCandidates(undefined, { platform: "win32", env: {}, exists: () => true })).toEqual([])
})

test("macOS discovery covers the system and user Brave installs beside Chrome, Edge and Chromium", () => {
  const env = { HOME: "/Users/ada" }
  const app = (name) => `/Applications/${name}.app/Contents/MacOS/${name}`
  const all = [
    app("Microsoft Edge"),
    app("Google Chrome"),
    app("Chromium"),
    "/Users/ada/Applications/Chromium.app/Contents/MacOS/Chromium",
    app("Brave Browser"),
    "/Users/ada/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ]
  const existsIn = (paths) => (p) => paths.includes(p)
  expect(browserCandidates(undefined, { platform: "darwin", env, exists: existsIn(all) })).toEqual(all)
  const userBrave = "/Users/ada/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
  expect(browserCandidates(undefined, { platform: "darwin", env, exists: existsIn([userBrave]) })).toEqual([userBrave])
})

test("Linux discovery covers Brave's three packaged locations and nothing that is not installed", () => {
  const existsIn = (paths) => (p) => paths.includes(p)
  const brave = ["/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave"]
  expect(browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn(brave) })).toEqual(brave)
  expect(browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn([]) })).toEqual([])
  expect(browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn(["/usr/bin/firefox"]) })).toEqual([])
})

const chromium = process.env.BROWSER_TEST
test.skipIf(!chromium)("InkStone reads the console's HTTP-only cookie after reopening a profile in Chromium", async () => {
  const browser = ["1", "true"].includes(chromium) ? requireBrowser() : chromium
  const profile = mkdtempSync(join(tmpdir(), "inkstone-cookie-"))
  const { promise: loaded, resolve } = Promise.withResolvers()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { resolve(); return new Response("ok") } })
  try {
    const seed = await openBrowser({ browser, profile, headless: true })
    try {
      const cookie = { name: "uaa-token", path: "/", httpOnly: true, secure: true, expires: Date.now() / 1000 + 300 }
      await seed.send("Storage.setCookies", { cookies: [
        { ...cookie, domain: "otherintern-ai.org.cn", value: "wrong-domain" },
        { ...cookie, domain: ".intern-ai.org.cn", value: "session%2Btest" },
      ] })
    } finally {
      await seed.close()
    }
    const session = await openSession({ browserPath: `"${browser}"`, profile, url: server.url.href })
    try {
      await loaded
      expect(await session.token()).toBe("session+test")
    } finally {
      await session.close()
    }
  } finally {
    server.stop(true)
    rmSync(profile, { recursive: true, force: true })
  }
}, 30_000)
