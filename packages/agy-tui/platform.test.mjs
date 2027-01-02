import { describe, expect, test, setDefaultTimeout } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { agyCandidates, agySpawnSpec } from "./platform.mjs"
import { startLogin } from "./login.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

// Where an agy may be, and how it is run. An npm-installed agy on Windows
// is a .cmd (a shim in node_modules/.bin), which Node and Bun refuse to
// spawn directly (EINVAL), so it has to go through cmd.exe (#2602). Nothing
// here runs agy or reaches the network: the only agy run is a fake .cmd in a
// temp folder, on Windows only.

describe("where an agy may be", () => {
  test("Windows looks for agy.cmd and agy.bat beside agy.exe (#2602)", () => {
    const found = agyCandidates({ PATH: "C:\\npm\\node_modules\\.bin" }, "C:\\Users\\test", "win32")
    expect(found).toContain("C:\\npm\\node_modules\\.bin\\agy.exe")
    expect(found).toContain("C:\\npm\\node_modules\\.bin\\agy.cmd")
    expect(found).toContain("C:\\npm\\node_modules\\.bin\\agy.bat")
  })

  test("AGY_PATH is looked at first", () => {
    const found = agyCandidates({ PATH: "C:\\npm\\node_modules\\.bin", AGY_PATH: "C:\\tools\\agy.cmd" }, "C:\\Users\\test", "win32")
    expect(found[0]).toBe("C:\\tools\\agy.cmd")
  })

  test("the copy the plugin installed itself is last, so an agy the user installed wins", () => {
    const found = agyCandidates({ PATH: "C:\\npm\\node_modules\\.bin", LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" }, "C:\\Users\\test", "win32")
    expect(found.at(-1)).toBe("C:\\Users\\test\\AppData\\Local\\magpie-agy-cli\\agy.exe")
  })

  test("Linux looks for an agy with no extension", () => {
    const found = agyCandidates({ PATH: "/usr/local/bin" }, "/home/test", "linux")
    expect(found).toContain("/usr/local/bin/agy")
    expect(found.some((f) => f.endsWith(".cmd") || f.endsWith(".exe"))).toBe(false)
  })
})

describe("how an agy is run", () => {
  test("a .cmd on Windows goes through cmd.exe (#2602)", () => {
    const spec = agySpawnSpec("C:\\npm\\node_modules\\.bin\\agy.cmd", ["acp"], "win32", { ComSpec: "C:\\Windows\\System32\\cmd.exe" })
    expect(spec.file).toBe("C:\\Windows\\System32\\cmd.exe")
    expect(spec.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"])
    expect(spec.args[4]).toContain("C:\\npm\\node_modules\\.bin\\agy.cmd")
    expect(spec.options.windowsVerbatimArguments).toBe(true)
  })

  test("a .cmd's arguments are escaped once, an npm shim's twice, for the cmd pass it makes itself", () => {
    const plain = agySpawnSpec("C:\\tools\\agy.cmd", ["a b"], "win32", {})
    expect(plain.args[4]).toContain('^"a^ b^"')
    const shim = agySpawnSpec("C:\\npm\\node_modules\\.bin\\agy.cmd", ["a b"], "win32", {})
    expect(shim.args[4]).toContain('^^^"a^^^ b^^^"')
  })

  test("an .exe on Windows runs as itself", () => {
    const spec = agySpawnSpec("C:\\tools\\agy.exe", ["acp"], "win32", {})
    expect(spec.file).toBe("C:\\tools\\agy.exe")
    expect(spec.args).toEqual(["acp"])
    expect(spec.options).toEqual({})
  })

  test("a .cmd elsewhere runs as itself", () => {
    const spec = agySpawnSpec("/usr/local/bin/agy.cmd", ["acp"], "linux", {})
    expect(spec.file).toBe("/usr/local/bin/agy.cmd")
    expect(spec.args).toEqual(["acp"])
    expect(spec.options).toEqual({})
  })
})

// Windows only: the .cmd really runs, through cmd.exe, and what it says is
// read. On Linux this is skipped (there is no cmd.exe to run it with).
test.skipIf(process.platform !== "win32")("Windows: an agy.cmd is run through cmd.exe, its output read (#2602)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy tui cmd "))
  const cmd = path.join(dir, "agy.cmd")
  fs.writeFileSync(cmd, "@echo off\r\necho https://accounts.google.com/signin/test\r\n")
  const env = { PATH: process.env.PATH ?? "", PATHEXT: process.env.PATHEXT ?? "", SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec }
  const login = await startLogin(cmd, env, { startMs: 30_000 })
  expect(login.error).toBeUndefined()
  expect(login.url).toBe("https://accounts.google.com/signin/test")
}, 60_000)
