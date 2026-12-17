// How a vibe-acp is started on Windows: a VIBE_ACP_PATH that names a .cmd
// or a .bat goes through cmd.exe, because Node and Bun refuse to spawn one
// directly (spawn EINVAL, since the CVE-2024-27980 fix), and a spawn that
// fails at once is answered with a message the user can act on instead of
// a raw error escaping the spawn (#2603).
//
// Nothing here reaches the network or a real Vibe.
import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as acp from "./acp.mjs"
import * as platform from "./platform.mjs"

const COMSPEC = { ComSpec: "C:\\Windows\\System32\\cmd.exe" }

test("a .cmd or a .bat on Windows is started through cmd.exe, with the path and the args quoted", () => {
  for (const extension of ["cmd", "bat"]) {
    const spec = platform.vibeSpawnSpec(`C:\\Program Files\\vibe-acp.${extension}`, ["--version", "C:\\a & b\\x"], "win32", COMSPEC)
    expect(spec.file).toBe("C:\\Windows\\System32\\cmd.exe")
    expect(spec.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"])
    expect(spec.options.windowsVerbatimArguments).toBe(true)
    expect(spec.options.windowsHide).toBe(true)
    const command = spec.args.at(-1)
    expect(command).toContain("Program^ Files")
    expect(command).toContain('^"--version^"')
    expect(command).toContain("^&")
  }
})

test("an .exe, and anything off Windows, is started as it is", () => {
  expect(platform.vibeSpawnSpec("C:\\vibe-acp.exe", [], "win32", COMSPEC)).toEqual({ file: "C:\\vibe-acp.exe", args: [], options: {} })
  expect(platform.vibeSpawnSpec("/opt/vibe-acp", [], "linux", {})).toEqual({ file: "/opt/vibe-acp", args: [], options: {} })
  expect(platform.vibeSpawnSpec("C:\\vibe-acp.cmd", [], "linux", {})).toEqual({ file: "C:\\vibe-acp.cmd", args: [], options: {} })
})

test("a Windows command path with a line break or NUL is refused", () => {
  expect(() => platform.vibeSpawnSpec("bad\npath.cmd", [], "win32", COMSPEC)).toThrow(/line break or NUL/)
  expect(() => platform.vibeSpawnSpec("bad\0path.cmd", [], "win32", COMSPEC)).toThrow(/line break or NUL/)
})

test("a spawn that throws EINVAL is answered with a message, not the raw error (#2603)", () => {
  const einval = Object.assign(new Error("spawn C:\\vibe-acp.cmd EINVAL"), { code: "EINVAL" })
  let caught = null
  try {
    acp.spawnAcp("C:\\vibe-acp.cmd", [], { spawn: () => { throw einval } })
  } catch (error) {
    caught = error
  }
  expect(caught).not.toBeNull()
  expect(caught).not.toBe(einval)
  expect(caught.message).toContain("vibe-acp.cmd")
  expect(caught.message).toContain("EINVAL")
  expect(caught.message).toContain("uv tool install mistral-vibe")
  expect(caught.message).toContain("VIBE_ACP_PATH")
  expect(caught.status).toBe(503)
})

test("a .cmd really starts on Windows", async () => {
  if (process.platform !== "win32") return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-cmd-"))
  try {
    const file = path.join(dir, "vibe-acp.cmd")
    fs.writeFileSync(file, "@echo off\r\necho vibe-acp 3.2.0\r\n")
    const child = acp.spawnAcp(file, [])
    let out = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => { out += chunk })
    const code = await new Promise((resolve) => child.on("exit", resolve))
    expect(code).toBe(0)
    expect(out).toContain("vibe-acp 3.2.0")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
