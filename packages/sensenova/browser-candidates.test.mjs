// Browser discovery and the select prompt's labels: the platform path rules
// (with existence injected, so no browser has to be installed to test them)
// and the selection threshold over what they find (two or more browsers).
import "./nonet.mjs"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { expect, test } from "bun:test"
import { SenseNovaAuthPlugin, _internal as I } from "./index.mjs"
import { browserCandidates } from "./lib/browser.mjs"

const existsIn = (paths) => (p) => paths.includes(p)

const pluginWith = async (paths) =>
  SenseNovaAuthPlugin(
    { client: { auth: { set: async () => {} } } },
    { browserCandidates: () => browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn(paths) }) },
  )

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
  expect(browserCandidates(undefined, { platform: "win32", env, exists: existsIn(brave) })).toEqual(brave)
  expect(browserCandidates(undefined, { platform: "win32", env, exists: existsIn([brave[2]]) })).toEqual([brave[2]])
  expect(() => browserCandidates(undefined, { platform: "win32", env: {}, exists: () => true })).toThrow()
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
  expect(browserCandidates(undefined, { platform: "darwin", env, exists: existsIn(all) })).toEqual(all)
  const userBrave = "/Users/ada/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
  expect(browserCandidates(undefined, { platform: "darwin", env, exists: existsIn([userBrave]) })).toEqual([userBrave])
})

test("Linux discovery covers Brave's three packaged locations and nothing that is not installed", () => {
  const brave = ["/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave"]
  expect(browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn(brave) })).toEqual(brave)
  expect(() => browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn([]) })).toThrow()
  expect(() => browserCandidates(undefined, { platform: "linux", env: {}, exists: existsIn(["/usr/bin/firefox"]) })).toThrow()
})

test("the browser select asks only when the installed browsers are two or more, Brave included", async () => {
  const promptsFor = async (paths) => (await pluginWith(paths)).auth.methods[0].prompts ?? []
  expect(await promptsFor(["/usr/bin/brave-browser"])).toEqual([])
  expect(await promptsFor([])).toEqual([])
  const two = await promptsFor(["/usr/bin/brave-browser", "/usr/bin/google-chrome"])
  expect(two[0]).toMatchObject({ type: "select", key: "browser" })
  expect(two[0].options.map((o) => o.label)).toEqual(["Chrome", "Brave"])
  expect(two[0].options.map((o) => o.value)).toEqual(["/usr/bin/google-chrome", "/usr/bin/brave-browser"])
  const three = await promptsFor(["/usr/bin/brave-browser", "/usr/bin/microsoft-edge", "/usr/bin/google-chrome"])
  expect(three[0].options.map((o) => o.label)).toEqual(["Edge", "Chrome", "Brave"])
})

test("two symlinks to one Brave binary count as one browser, so no prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brave-"))
  try {
    const brave = join(dir, "brave")
    const link = join(dir, "brave-browser")
    writeFileSync(brave, "")
    symlinkSync(brave, link)
    const p = await SenseNovaAuthPlugin(
      { client: { auth: { set: async () => {} } } },
      { browserCandidates: () => [brave, link] },
    )
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test("Brave's wrapper and its own binary in one install directory count as one browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brave-install-"))
  try {
    const wrapper = join(dir, "brave-browser")
    const binary = join(dir, "brave")
    writeFileSync(wrapper, "")
    writeFileSync(binary, "")
    const p = await SenseNovaAuthPlugin(
      { client: { auth: { set: async () => {} } } },
      { browserCandidates: () => [wrapper, binary] },
    )
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SenseNova prefers its own configured browser over system browsers", () => {
  const env = { MAGPIE_SENSENOVA_BROWSER: process.execPath }
  const available = browserCandidates(undefined, { env })
  expect(available[0]).toBe(process.execPath)
})

test("插件构造不探查本机浏览器，读 prompts 时只探查一次并缓存", async () => {
  let calls = 0
  const p = await SenseNovaAuthPlugin(
    { client: { auth: { set: async () => {} } } },
    { browserCandidates: () => (calls++, ["/usr/bin/brave-browser"]) },
  )
  expect(calls).toBe(0)
  expect(p.auth.methods[0].prompts).toEqual([])
  expect(calls).toBe(1)
  expect(p.auth.methods[0].prompts).toEqual([])
  expect(calls).toBe(1)
})
