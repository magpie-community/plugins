import "./nonet.mjs"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { platform, tmpdir } from "node:os"
import { join } from "node:path"
import { _internal } from "./index.mjs"

// cursor-agent's session in the OS secret store (#2598): auth.json says
// {"storedIn":"os-secret-store"}, and on Windows the session is sealed
// with DPAPI in the sibling auth.dpapi.

const { run, cmdLine, cliStored, cliToken, cliTokenNow, secretStore, linuxSecret } = _internal
const WIN = platform() === "win32"
const SESSION = JSON.stringify({ accessToken: "fake.jwt", refreshToken: "x" })
const BLOB = Buffer.from("sealed-" + SESSION).toString("base64")

let root, saved
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cursor-secret-"))
  saved = { ...secretStore }
  secretStore.reads.clear()
})
afterEach(() => {
  Object.assign(secretStore, saved)
  secretStore.reads.clear()
  rmSync(root, { recursive: true, force: true })
})

function cursorDir(files) {
  const dir = join(root, "AppData", "Roaming", "Cursor")
  mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body))
  return join(dir, "auth.json")
}

function fakeUnprotect(value = SESSION) {
  const calls = []
  secretStore.unprotect = async (blob) => {
    calls.push(blob)
    return { ok: true, value }
  }
  return calls
}

test("Windows: a session in auth.dpapi is unsealed and its access token used (#2598)", async () => {
  const file = cursorDir({ "auth.json": { storedIn: "os-secret-store" }, "auth.dpapi": { version: 1, dpapi: BLOB } })
  const calls = fakeUnprotect()
  expect(await cliStored(false, { os: "windows", file, env: {} })).toEqual({ tok: "fake.jwt", reason: "" })
  // the same blob is unsealed once, however often it is read
  expect(await cliStored(true, { os: "windows", file, env: {} })).toEqual({ tok: "fake.jwt", reason: "" })
  expect(calls).toEqual([BLOB])
  // cursor-agent renewing it writes a new blob, which is unsealed afresh
  const next = Buffer.from("sealed-2").toString("base64")
  writeFileSync(join(root, "AppData", "Roaming", "Cursor", "auth.dpapi"), JSON.stringify({ version: 1, dpapi: next }))
  await cliStored(false, { os: "windows", file, env: {} })
  expect(calls).toEqual([BLOB, next])
})

test("Windows: auth.json missing, or holding no credentials, still finds auth.dpapi", async () => {
  const file = cursorDir({ "auth.dpapi": { version: 1, dpapi: BLOB } })
  fakeUnprotect()
  expect((await cliStored(false, { os: "windows", file, env: {} })).tok).toBe("fake.jwt")
})

test("auth.json's own token wins, and nothing is unsealed", async () => {
  const file = cursorDir({ "auth.json": { accessToken: "file.jwt" }, "auth.dpapi": { version: 1, dpapi: BLOB } })
  const calls = fakeUnprotect()
  expect((await cliStored(false, { os: "windows", file, env: {} })).tok).toBe("file.jwt")
  expect(calls).toEqual([])
})

test("signed out, or no auth.dpapi at all, is no token and no fault", async () => {
  const calls = fakeUnprotect()
  let file = cursorDir({ "auth.json": { signedOut: true }, "auth.dpapi": { version: 1, dpapi: BLOB } })
  expect(await cliStored(false, { os: "windows", file, env: {} })).toEqual({ tok: "", reason: "" })
  rmSync(join(root, "AppData"), { recursive: true })
  file = cursorDir({ "auth.json": { storedIn: "os-secret-store" } })
  expect(await cliStored(false, { os: "windows", file, env: {} })).toEqual({ tok: "", reason: "" })
  expect(calls).toEqual([])
})

test("a blob DPAPI won't unseal is a fault that names no secret, asked again after a minute", async () => {
  const file = cursorDir({ "auth.json": { storedIn: "os-secret-store" }, "auth.dpapi": { version: 1, dpapi: BLOB } })
  let now = 1_000_000
  secretStore.now = () => now
  let calls = 0
  secretStore.unprotect = async () => (calls++, { ok: false, reason: "cursor-agent's auth.dpapi couldn't be read: Windows refused to unseal it" })
  const r = await cliStored(false, { os: "windows", file, env: {} })
  expect(r.tok).toBe("")
  expect(r.reason).toContain("auth.dpapi")
  expect(r.reason).not.toContain(BLOB)
  await cliStored(false, { os: "windows", file, env: {} })
  expect(calls).toBe(1)
  now += 61_000
  await cliStored(false, { os: "windows", file, env: {} })
  expect(calls).toBe(2)
})

test("an auth.dpapi of another kind is a fault", async () => {
  const calls = fakeUnprotect()
  for (const body of ["{", { version: 2, dpapi: BLOB }, { version: 1, dpapi: "not base64!" }]) {
    rmSync(join(root, "AppData"), { recursive: true, force: true })
    const file = cursorDir({ "auth.json": { storedIn: "os-secret-store" }, "auth.dpapi": body })
    const r = await cliStored(false, { os: "windows", file, env: {} })
    expect(r.tok).toBe("")
    expect(r.reason).toContain("auth.dpapi")
  }
  expect(calls).toEqual([])
})

test("Windows: CURSOR_CLI_WINDOWS_CREDENTIAL_MANAGER=1 reads the Credential Manager instead", async () => {
  const file = cursorDir({ "auth.json": { storedIn: "os-secret-store" } })
  const calls = fakeUnprotect()
  secretStore.vault = async () => ({ ok: true, value: SESSION })
  expect((await cliStored(false, { os: "windows", file, env: { CURSOR_CLI_WINDOWS_CREDENTIAL_MANAGER: "1" } })).tok).toBe("fake.jwt")
  expect(calls).toEqual([])
})

test("Linux: the keyring is read only when auth.json says the session is there", async () => {
  let calls = 0
  secretStore.secretTool = async () => (calls++, { ok: true, value: SESSION })
  let file = cursorDir({ "auth.json": { storedIn: "os-secret-store" } })
  expect((await cliStored(false, { os: "linux", file, env: {} })).tok).toBe("fake.jwt")
  expect((await cliStored(false, { os: "linux", file, env: {} })).tok).toBe("fake.jwt")
  expect(calls).toBe(1) // kept for 10 s
  await cliStored(true, { os: "linux", file, env: {} })
  expect(calls).toBe(2) // fresh asks again
  rmSync(join(root, "AppData"), { recursive: true })
  file = cursorDir({})
  expect(await cliStored(true, { os: "linux", file, env: {} })).toEqual({ tok: "", reason: "" })
  expect(calls).toBe(2)
})

test("Linux: secret-tool search's secret is read, and a locked keyring is never asked to unlock", async () => {
  const seen = []
  const answer = { ok: true, out: "", err: "", code: 0 }
  secretStore.exec = async (file, args, opts) => (seen.push({ file, args, env: opts.env }), answer)
  const env = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", HOME: "/home/u", SECRET_OF_OTHERS: "no" }

  answer.out = `[/org/freedesktop/secrets/collection/login/7]\nlabel = Cursor CLI credentials (cursor)\nsecret = ${SESSION}\ncreated = 2026-12-15 10:00:00\n`
  expect(await linuxSecret(env)).toEqual({ ok: true, value: SESSION })
  expect(seen[0].args).toEqual(["search", "service", "cursor-credentials", "account", "cursor-user"])
  expect(seen[0].env.SECRET_OF_OTHERS).toBeUndefined()
  expect(seen[0].env.LC_ALL).toBe("C")

  Object.assign(answer, { out: "[/org/freedesktop/secrets/collection/login/7]\nlabel = x\n", err: "secret-tool: Cannot get secret of a locked object\n", ok: false, code: 1 })
  const locked = await linuxSecret(env)
  expect(locked.ok).toBe(false)
  expect(locked.reason).toContain("locked")

  Object.assign(answer, { out: "", err: "", ok: false, code: 1 })
  expect(await linuxSecret(env)).toEqual({ ok: true, value: "" })

  expect((await linuxSecret({})).reason).toContain("D-Bus")
})

test("the DPAPI blob goes to PowerShell on stdin, never in its arguments", async () => {
  const seen = []
  secretStore.exec = async (file, args, opts) => {
    seen.push({ file, args, input: opts.input })
    return { ok: true, out: "F" + Buffer.from(SESSION).toString("base64"), err: "", code: 0 }
  }
  expect(await saved.unprotect(BLOB, { SystemRoot: "C:\\Windows" })).toEqual({ ok: true, value: SESSION })
  expect(seen[0].file).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
  expect(seen[0].args.join(" ")).not.toContain(BLOB)
  expect(JSON.parse(seen[0].input)).toEqual({ op: "unprotect", data: BLOB })

  // a refusal says the exception's type, never what PowerShell printed
  secretStore.exec = async () => ({ ok: false, out: "F" + BLOB, err: "System.Security.Cryptography.CryptographicException", code: 3 })
  const r = await saved.unprotect(BLOB, {})
  expect(r.ok).toBe(false)
  expect(r.reason).toContain("CryptographicException")
  expect(r.reason).not.toContain(BLOB)
})

test("run never throws: a spawn that fails at once comes back as a failed run (#2598)", async () => {
  const r = await run("no\0such", ["status"])
  expect(r.ok).toBe(false)
  expect(r.code).toBe(-1)
})

test("a .cmd's command line quotes its path and arguments for cmd.exe", () => {
  expect(cmdLine("C:\\Users\\a b\\cursor-agent.cmd", ["status"])).toBe('"C:\\Users\\a^ b\\cursor-agent.cmd ^"status^""')
  expect(cmdLine("C:\\x.cmd", ['a "b"', "c&d", "e\\"])).toBe('"C:\\x.cmd ^"a^ \\^"b\\^"^" ^"c^&d^" ^"e\\\\^""')
})

// ---- on Windows, for real ------------------------------------------------------

const ps = (script, input) =>
  run(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { input, timeout: 60_000 })

test.skipIf(!WIN)("Windows: a real DPAPI blob in a sandbox APPDATA is unsealed through cliToken, and no CLI is run", async () => {
  const sealed = await ps(
    "Add-Type -AssemblyName System.Security;$d=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd());[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($d,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))",
    SESSION,
  )
  expect(sealed.ok).toBe(true)
  const blob = sealed.out.trim()
  const file = cursorDir({ "auth.json": { storedIn: "os-secret-store" }, "auth.dpapi": { version: 1, dpapi: blob } })
  expect(await cliStored(false, { os: "windows", file, env: process.env })).toEqual({ tok: "fake.jwt", reason: "" })

  const appData = process.env.APPDATA
  const path = process.env.PATH
  const local = process.env.LOCALAPPDATA
  let spawned = 0
  const exec = secretStore.exec
  secretStore.exec = (...a) => (spawned++, exec(...a))
  try {
    process.env.APPDATA = join(root, "AppData", "Roaming")
    process.env.PATH = ""
    process.env.LOCALAPPDATA = join(root, "nowhere")
    secretStore.reads.clear()
    expect(await cliToken(true)).toBe("fake.jwt")
    // "fake.jwt" says no expiry, so it serves as it is: cursor-agent isn't run
    expect(await cliTokenNow()).toBe("fake.jwt")
    expect(spawned).toBe(1) // the one PowerShell that unsealed it
  } finally {
    process.env.APPDATA = appData
    process.env.PATH = path
    process.env.LOCALAPPDATA = local
  }

  // a blob sealed for someone else (here: garbage DPAPI can't open) is a fault, not "signed out"
  secretStore.reads.clear()
  writeFileSync(join(root, "AppData", "Roaming", "Cursor", "auth.dpapi"), JSON.stringify({ version: 1, dpapi: Buffer.from("not a dpapi blob").toString("base64") }))
  const bad = await cliStored(false, { os: "windows", file, env: process.env })
  expect(bad.tok).toBe("")
  expect(bad.reason).toContain("Windows refused to unseal it")
}, 120_000)

test.skipIf(!WIN)("Windows: a .cmd in a folder with a space runs through cmd.exe, its arguments intact", async () => {
  const dir = join(root, "cursor agent & co")
  mkdirSync(dir, { recursive: true })
  const cmd = join(dir, "cursor-agent.cmd")
  writeFileSync(cmd, '@echo off\r\necho [%1][%2][%3]\r\nexit /b 7\r\n')
  const r = await run(cmd, ["status", "a b", "c&d"], { timeout: 30_000 })
  expect(r.out.trim()).toBe(`["status"]["a b"]["c&d"]`)
  expect(r.ok).toBe(false)
  expect(r.code).toBe(7)

  writeFileSync(cmd, "@echo off\r\necho ok\r\n")
  const ok = await run(cmd, ["status"], { timeout: 30_000 })
  expect(ok).toMatchObject({ ok: true, out: expect.stringContaining("ok"), code: 0 })

  // what 0.2.87 did: the .cmd handed to execFile itself, which throws EINVAL at once
  const direct = await run(cmd, ["status"], { os: "linux" })
  expect(direct.ok).toBe(false)
  expect(direct.code).toBe(-1)
}, 60_000)
