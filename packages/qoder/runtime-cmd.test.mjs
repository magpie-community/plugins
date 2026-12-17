// #2606: a QODER(CN)_RUNTIME_INFO override naming a .cmd or .bat can't
// be spawned directly on Windows (Node and Bun answer EINVAL at once), so
// the check-in runs it through cmd.exe, its path and args quoted for it.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import * as childProcess from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal } from "./index.mjs"

const { campaignMachine, runtimeSpawnSpec, RUNTIMES } = _internal
const WIN = process.platform === "win32"
const CN = RUNTIMES["qoder-cn"]
const IDENTITY = { machineToken: "sdk-token-u1", machineType: "cfe111111111111111" }

let sandbox
const saved = {}
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "qoder-runtime-"))
  for (const key of ["QODER_RUNTIME_INFO", "QODERCN_RUNTIME_INFO"]) saved[key] = process.env[key]
})
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]
  else process.env[key] = value
  rmSync(sandbox, { recursive: true, force: true })
})

// The helper a .cmd override names is run the way the platform runs one:
// through cmd.exe, which is what Windows has for a command file.
test("a .cmd runtime-info override runs through cmd.exe on Windows", async () => {
  const file = join(sandbox, "runtime-info.cmd")
  writeFileSync(file, "fixture")
  process.env.QODER_RUNTIME_INFO = file
  const calls = []
  const native = spyOn(childProcess, "execFile").mockImplementation((file, args, options, done) => {
    calls.push({ file, args, options })
    queueMicrotask(() => done(null, JSON.stringify(IDENTITY)))
    return { stdin: { on() {}, end() {} } }
  })
  try {
    const headers = await campaignMachine("u1", RUNTIMES.qoder, "win32")
    expect(headers["Cosy-MachineToken"]).toBe(IDENTITY.machineToken)
    expect(calls).toHaveLength(1)
    expect(calls[0].file.toLowerCase()).toContain("cmd.exe")
    expect(calls[0].args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"])
    expect(calls[0].args[4]).toContain("runtime-info.cmd")
    expect(calls[0].options.windowsVerbatimArguments).toBe(true)
  } finally {
    native.mockRestore()
  }
})

// Qoder CN's own override names Qoder CN's helper, and runs the same way.
test("Qoder CN's .cmd runtime-info override runs through cmd.exe too", async () => {
  const file = join(sandbox, "runtime-info.cmd")
  writeFileSync(file, "fixture")
  process.env.QODERCN_RUNTIME_INFO = file
  const calls = []
  const native = spyOn(childProcess, "execFile").mockImplementation((file, args, options, done) => {
    calls.push({ file, args, options })
    queueMicrotask(() => done(null, JSON.stringify(IDENTITY)))
    return { stdin: { on() {}, end() {} } }
  })
  try {
    const headers = await campaignMachine("u1", CN, "win32")
    expect(headers["Cosy-MachineToken"]).toBe(IDENTITY.machineToken)
    expect(calls).toHaveLength(1)
    expect(calls[0].file.toLowerCase()).toContain("cmd.exe")
    expect(calls[0].args[4]).toContain("runtime-info.cmd")
  } finally {
    native.mockRestore()
  }
})

// The helper as it is installed is run as it is: only a command file on
// Windows goes through cmd.exe.
test("the installed helper is run as it is, everywhere", () => {
  expect(runtimeSpawnSpec("C:\\Qoder\\runtime-info.exe", ["3"], "win32")).toEqual({ file: "C:\\Qoder\\runtime-info.exe", args: ["3"], options: {} })
  expect(runtimeSpawnSpec("/opt/Qoder/runtime-info", ["3"], "linux")).toEqual({ file: "/opt/Qoder/runtime-info", args: ["3"], options: {} })
  expect(runtimeSpawnSpec("/opt/Qoder/runtime-info.cmd", ["3"], "linux")).toEqual({ file: "/opt/Qoder/runtime-info.cmd", args: ["3"], options: {} })
})

// cmd.exe's own rules for a command line: its metacharacters escaped with
// ^, and the whole line in one pair of quotes.
test("cmd.exe gets the helper's path and args quoted", () => {
  const spec = runtimeSpawnSpec("C:\\Program Files\\Qoder\\runtime-info.cmd", ["3", "--account-stdin"], "win32")
  expect(spec.file.toLowerCase()).toContain("cmd.exe")
  expect(spec.args[4]).toBe('"C:\\Program^ Files\\Qoder\\runtime-info.cmd ^"3^" ^"--account-stdin^""')
})

// For real, on Windows: a .cmd helper in a folder with a space and an
// ampersand in its name runs through cmd.exe and gives its identity.
test.skipIf(!WIN)("Windows: a .cmd helper in a folder with a space runs through cmd.exe", async () => {
  const dir = join(sandbox, "Qoder runtime & co")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "runtime-info.cmd")
  writeFileSync(file, '@echo off\r\necho {"machineToken":"sdk-token-u1","machineType":"cfe111111111111111"}\r\n')
  process.env.QODER_RUNTIME_INFO = file
  const headers = await campaignMachine("u1", RUNTIMES.qoder)
  expect(headers["Cosy-MachineToken"]).toBe(IDENTITY.machineToken)
  expect(headers["Cosy-MachineType"]).toBe(IDENTITY.machineType)
})
