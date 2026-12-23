// The version a request asks as is WorkBuddy's client's: the app installed
// on this Mac where one is, WORKBUDDY_APP_VERSION / WORKBUDDY_CLI_VERSION
// (or the AI build's pair) when one names it, else the version this plugin
// knows (5.13.2 / CLI 2.185.0, its update feed's on 2026-12-20). A
// test run reads no installed app, so these are the defaults wherever the
// tests run.
import { test, expect } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal } from "./index.mjs"

const { installedClient, clientVersionOf, SITES, appOf, cliOf, buildOf, checkinAgent } = _internal

// appAt writes a WorkBuddy.app's Info.plist and its bundled CLI's
// package.json under a temporary root.
function appAt({ app, cli, name = "@genie/agent-cli", plist = true, cliFile = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "workbuddy-app-"))
  if (plist) {
    mkdirSync(join(root, "Contents"), { recursive: true })
    writeFileSync(
      join(root, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleShortVersionString</key>
<string>${app}</string>
</dict></plist>`,
    )
  }
  if (cliFile) {
    const dir = join(root, "Contents", "Resources", "app.asar.unpacked", "cli")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: cli }))
  }
  return root
}

test("the defaults are the current WorkBuddy and WorkBuddy AI clients", () => {
  expect(SITES.workbuddy.app).toBe("5.13.2")
  expect(SITES.workbuddy.cli).toBe("2.185.0")
  expect(SITES["workbuddy-ai"].app).toBe("5.12.5")
  expect(SITES["workbuddy-ai"].cli).toBe("2.181.0")
  // a test run reads no app: the defaults are what it asks as
  expect(appOf(SITES.workbuddy)).toBe("5.13.2")
  expect(cliOf(SITES.workbuddy)).toBe("2.185.0")
  expect(appOf(SITES["workbuddy-ai"])).toBe("5.12.5")
})

test("an installed app's version and its bundled CLI's are read from the bundle", () => {
  const root = appAt({ app: "6.0.1", cli: "3.1.4" })
  try {
    expect(installedClient(root, "darwin")).toEqual({ app: "6.0.1", cli: "3.1.4" })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  // a plist but no CLI, or a CLI but no plist, gives what it has
  const appOnly = appAt({ app: "6.0.2", cli: "3.1.5", cliFile: false })
  const cliOnly = appAt({ app: "6.0.3", cli: "3.1.6", plist: false })
  try {
    expect(installedClient(appOnly, "darwin")).toEqual({ app: "6.0.2" })
    expect(installedClient(cliOnly, "darwin")).toEqual({ cli: "3.1.6" })
  } finally {
    rmSync(appOnly, { recursive: true, force: true })
    rmSync(cliOnly, { recursive: true, force: true })
  }
})

test("no app, another platform, or text that isn't a version falls back silently", () => {
  expect(installedClient(join(tmpdir(), "no-workbuddy-here"), "darwin")).toEqual({})
  const root = appAt({ app: "6.0.1", cli: "3.1.4" })
  try {
    expect(installedClient(root, "linux")).toEqual({})
    expect(installedClient(root, "win32")).toEqual({})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const broken = appAt({ app: "latest", cli: "not-a-version" })
  try {
    expect(installedClient(broken, "darwin")).toEqual({})
  } finally {
    rmSync(broken, { recursive: true, force: true })
  }
  const renamed = appAt({ app: "6.0.1", cli: "3.1.4", name: "another-cli" })
  try {
    expect(installedClient(renamed, "darwin")).toEqual({ app: "6.0.1" })
  } finally {
    rmSync(renamed, { recursive: true, force: true })
  }
})

test("an explicit version wins over the installed app, which wins over the default", () => {
  const site = SITES.workbuddy
  // default
  expect(clientVersionOf(site, {}, {})).toEqual({ app: "5.13.2", cli: "2.185.0" })
  // installed
  expect(clientVersionOf(site, {}, { app: "6.0.1", cli: "3.1.4" })).toEqual({ app: "6.0.1", cli: "3.1.4" })
  // explicit
  expect(clientVersionOf(site, { WORKBUDDY_APP_VERSION: "7.2.3", WORKBUDDY_CLI_VERSION: "4.5.6" }, { app: "6.0.1", cli: "3.1.4" })).toEqual({
    app: "7.2.3",
    cli: "4.5.6",
  })
  // a value that isn't a version is ignored, the installed one stands
  expect(clientVersionOf(site, { WORKBUDDY_APP_VERSION: "latest", WORKBUDDY_CLI_VERSION: "  " }, { app: "6.0.1" })).toEqual({
    app: "6.0.1",
    cli: "2.185.0",
  })
})

test("an installed older app or CLI never lowers the version asked as", () => {
  const site = SITES.workbuddy
  expect(clientVersionOf(site, {}, { app: "5.6.0", cli: "2.150.0" })).toEqual({ app: "5.13.2", cli: "2.185.0" })
  // numeric comparison: 5.9.0 is older than 5.13.2, though "5.9" sorts after "5.1"
  expect(clientVersionOf(site, {}, { app: "5.9.0", cli: "2.99.0" })).toEqual({ app: "5.13.2", cli: "2.185.0" })
  expect(clientVersionOf(site, {}, { app: "5.13.1", cli: "2.184.9" })).toEqual({ app: "5.13.2", cli: "2.185.0" })
})

test("an installed newer app or CLI is taken, and an explicit version can force any version", () => {
  const site = SITES.workbuddy
  expect(clientVersionOf(site, {}, { app: "5.14.0", cli: "2.190.0" })).toEqual({ app: "5.14.0", cli: "2.190.0" })
  expect(clientVersionOf(site, { WORKBUDDY_APP_VERSION: "5.6.0", WORKBUDDY_CLI_VERSION: "2.150.0" }, { app: "5.14.0", cli: "2.190.0" })).toEqual({
    app: "5.6.0",
    cli: "2.150.0",
  })
  expect(clientVersionOf(SITES["workbuddy-ai"], { WORKBUDDY_AI_APP_VERSION: "5.6.0", WORKBUDDY_AI_CLI_VERSION: "2.150.0" }, {})).toEqual({
    app: "5.6.0",
    cli: "2.150.0",
  })
})

test("WorkBuddy AI follows its own installed app, never the China build's", () => {
  const ai = SITES["workbuddy-ai"]
  // plugins#2776: the AI build installed here, when newer, is what it asks as
  expect(clientVersionOf(ai, {}, { app: "6.0.1", cli: "3.1.4" })).toEqual({ app: "6.0.1", cli: "3.1.4" })
  // an older one, or none, keeps the version this plugin knows
  expect(clientVersionOf(ai, {}, { app: "5.6.2", cli: "0.0.0" })).toEqual({ app: "5.12.5", cli: "2.181.0" })
  expect(clientVersionOf(ai, {}, {})).toEqual({ app: "5.12.5", cli: "2.181.0" })
  expect(clientVersionOf(ai, { WORKBUDDY_AI_APP_VERSION: "6.1.0", WORKBUDDY_AI_CLI_VERSION: "3.2.0" }, { app: "6.0.1", cli: "3.1.4" })).toEqual({
    app: "6.1.0",
    cli: "3.2.0",
  })
  // the China build's names leave the AI build alone
  expect(clientVersionOf(ai, { WORKBUDDY_APP_VERSION: "7.2.3", WORKBUDDY_CLI_VERSION: "4.5.6" }, {})).toEqual({ app: "5.12.5", cli: "2.181.0" })
  // each build reads its own bundle
  expect(_internal.APP_BUNDLE).toBe("/Applications/WorkBuddy.app")
  expect(_internal.APP_BUNDLE_AI).toBe("/Applications/WorkBuddy AI.app")
  const src = require("node:fs").readFileSync(join(import.meta.dir, "index.mjs"), "utf8")
  expect(src).toMatch(/"workbuddy-ai": clientVersionOf\(SITES\["workbuddy-ai"\], process\.env, LOCAL_CLIENT_AI\)/)
  expect(src).toMatch(/LOCAL_CLIENT_AI = [^\n]*installedClient\(APP_BUNDLE_AI\)/)
})

test("WorkBuddy AI 5.12.5's build, by each installer's product.json", () => {
  // plugins#2732: cli/product.json in the darwin-arm64, darwin-x64 and
  // win32-x64-user installers of 5.12.5.46571376, each the feed's sha256
  const ai = SITES["workbuddy-ai"]
  expect(buildOf(ai, "darwin", "arm64")).toEqual({ commit: "fa32a818e8923b79bf4e17240ef9391f9ed128cb", releaseDate: Date.parse("2026-12-14T16:38:33.020Z") })
  expect(buildOf(ai, "darwin", "x64").releaseDate).toBe(1797266337550)
  expect(buildOf(ai, "win32", "x64").releaseDate).toBe(1797266420316)
  // no Linux build: it asks as the Windows one
  expect(buildOf(ai, "linux", "x64").releaseDate).toBe(1797266420316)
  // the China build's 5.13.2 (plugins#2735): its own commit and dates
  const cn = SITES.workbuddy
  expect(buildOf(cn, "darwin", "arm64")).toEqual({ commit: "396a5079cb16c7d9d49ab5d5883f41eebff8c92c", releaseDate: 1797425937652 })
  expect(buildOf(cn, "darwin", "x64").releaseDate).toBe(1797425931010)
  expect(buildOf(cn, "win32", "x64").releaseDate).toBe(1797426483995)
  expect(buildOf(cn, "linux", "x64").releaseDate).toBe(1797426483995)
  // an app asked as another version has no known build
  expect(buildOf({ ...ai, build: { ...ai.build, app: "5.12.4" } }, "darwin", "arm64")).toEqual({ commit: "", releaseDate: 0 })
})

test("WorkBuddy AI's check-in user agent is its Electron app's", () => {
  const ai = SITES["workbuddy-ai"]
  expect(checkinAgent(ai, "darwin")).toBe(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddyAI/5.12.5 workbuddy-ai/5.12.5 Chrome/138.0.7204.251 Electron/37.10.3 Safari/537.36",
  )
  expect(checkinAgent(ai, "win32")).toBe(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddyAI/5.12.5 workbuddy-ai/5.12.5 Chrome/138.0.7204.251 Electron/37.10.3 Safari/537.36",
  )
  // an app before 5.12.0 sends its meter user agent on the check-in too
  expect(checkinAgent({ ...ai, id: "older", app: "5.11.9" }, "darwin")).toBe("")
  // the China build's Electron name is its applicationName, WorkBuddy, so
  // ensureApplicationUserAgentToken leaves the one token (plugins#2735)
  expect(checkinAgent(SITES.workbuddy, "darwin")).toBe(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddy/5.13.2 Chrome/138.0.7204.251 Electron/37.10.3 Safari/537.36",
  )
  expect(checkinAgent(SITES.workbuddy, "win32")).toBe(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddy/5.13.2 Chrome/138.0.7204.251 Electron/37.10.3 Safari/537.36",
  )
  // matched without case, as the desktop's regex is
  expect(checkinAgent({ ...SITES.workbuddy, appName: "workbuddy" }, "darwin")).toMatch(/\) WorkBuddy\/5\.13\.2 Chrome/)
})
