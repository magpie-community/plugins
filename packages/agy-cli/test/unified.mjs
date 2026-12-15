// plugins#2578 (yetone/magpie#10326): agy 1.5.30 and later sign in on a
// "unified" track. In the keyring that is "gemini"/"antigravity-unified",
// read while ~/.gemini/antigravity-unified-session is there; in a file,
// antigravity-oauth-token-unified beside the old file, read while
// antigravity-oauth-token-unified-session is there. No real keyring and no
// real ~/.gemini: every home is a temporary folder, every keyring a stand-in.
import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { hasTokenFile, readTokenText, tokenFile, unifiedFlagFile, unifiedTokenFile, writeTokenText } from "../account.mjs"
import { usageOnlyDir } from "../gateway-free.mjs"
import { fileSignIn } from "../index.mjs"
import { homeForOwn, keepOwn, keptFor, keyringUsers, parseStored, readStoredSignIn, storedEmail, whoOf } from "../signin.mjs"

// the reporter's gemini:antigravity-unified entry, as posted, redacted
const REPORTED = `{
  "auth_method": "consumer",
  "id_token_email": "<user@example.com>",
  "token": {
    "access_token": "<redacted>",
    "expiry": "<RFC3339>",
    "refresh_token": "<redacted>",
    "token_type": "Bearer"
  },
  "unified": true
}`
const unified = (email, refresh = "ru") => REPORTED
  .replace("<user@example.com>", email)
  .replace(`"access_token": "<redacted>"`, `"access_token": "au"`)
  .replace(`"refresh_token": "<redacted>"`, `"refresh_token": "${refresh}"`)
  .replace("<RFC3339>", "2026-11-12T00:00:00Z")
const legacy = (email, refresh = "rl") => JSON.stringify({ token: { access_token: "al", refresh_token: refresh, expiry: "2026-11-12T00:00:00Z" }, auth_method: "consumer", id_token_email: email })
const b64 = (s) => "go-keyring-base64:" + Buffer.from(s).toString("base64")
const NOW = Date.parse("2026-11-13T00:00:00Z")

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-unified-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, { mode: 0o600 })
}

test("the reporter's unified entry reads as a sign-in for its account", () => {
  const s = parseStored(unified("u@example.com"), NOW)
  assert.equal(s.state, "present")
  assert.equal(s.canRenew, true)
  assert.equal(s.who, whoOf("u@example.com"))
})

test("macOS: with the flag in the home, the unified entry is read first; the old one, gone, isn't missing", async (t) => {
  const home = tempHome(t)
  put(path.join(home, ".gemini", "antigravity-unified-session"), "")
  const calls = []
  const keychain = { antigravity: null, "antigravity-unified": unified("u@example.com") }
  const exec = async (file, args) => {
    calls.push(args[4])
    const v = keychain[args[4]]
    return v ? { code: 0, stdout: b64(v) + "\n" } : { code: 44, stdout: "" }
  }
  assert.equal(await storedEmail({ platform: "darwin", exec, env: { HOME: home } }), "u@example.com")
  assert.deepEqual(calls, ["antigravity-unified"])
  // no flag: the old entry first, then the unified one where it isn't there
  fs.rmSync(path.join(home, ".gemini", "antigravity-unified-session"))
  calls.length = 0
  assert.equal(await storedEmail({ platform: "darwin", exec, env: { HOME: home } }), "u@example.com")
  assert.deepEqual(calls, ["antigravity", "antigravity-unified"])
  keychain.antigravity = legacy("l@example.com")
  assert.equal(await storedEmail({ platform: "darwin", exec, env: { HOME: home } }), "l@example.com")
  // neither: missing
  keychain.antigravity = null
  keychain["antigravity-unified"] = null
  assert.equal((await readStoredSignIn({ platform: "darwin", exec, env: { HOME: home } })).state, "missing")
})

test("macOS: an entry that can't be read is unknown, not the other entry and not signed out", async (t) => {
  const home = tempHome(t)
  put(path.join(home, ".gemini", "antigravity-unified-session"), "")
  const calls = []
  const exec = async (file, args) => {
    calls.push(args[4])
    return args[4] === "antigravity-unified" ? { code: 51, stdout: "" } : { code: 0, stdout: b64(legacy("l@example.com")) }
  }
  assert.equal((await readStoredSignIn({ platform: "darwin", exec, env: { HOME: home } })).state, "unknown")
  assert.deepEqual(calls, ["antigravity-unified"])
})

test("a flag that can't be looked at says nothing of which entry agy reads", async (t) => {
  const home = tempHome(t)
  if (process.platform === "win32") return
  // .gemini is a file: the flag's stat fails with ENOTDIR
  put(path.join(home, ".gemini"), "")
  assert.equal(keyringUsers(home), null)
  const exec = async () => ({ code: 0, stdout: b64(legacy("l@example.com")) })
  assert.equal((await readStoredSignIn({ platform: "darwin", exec, env: { HOME: home } })).state, "unknown")
  assert.deepEqual(keyringUsers(""), ["antigravity", "antigravity-unified"])
})

test("Windows: Credential Manager is asked for the unified credential first while the flag is there", async (t) => {
  const home = tempHome(t)
  put(path.join(home, ".gemini", "antigravity-unified-session"), "")
  let script = ""
  const exec = async (file, args) => { script = args.at(-1); return { code: 0, stdout: "OK " + Buffer.from(unified("u@example.com")).toString("base64") + "\r\n" } }
  assert.equal(await storedEmail({ platform: "win32", exec, env: { USERPROFILE: home } }), "u@example.com")
  assert.match(script, /foreach \(\$t in @\('gemini:antigravity-unified', 'gemini:antigravity'\)\)/)
  assert.match(script, /\$e -ne 1168/)
  fs.rmSync(path.join(home, ".gemini", "antigravity-unified-session"))
  await storedEmail({ platform: "win32", exec, env: { USERPROFILE: home } })
  assert.match(script, /@\('gemini:antigravity', 'gemini:antigravity-unified'\)/)
})

test("Linux and an account's home: the unified file is read while its flag is there, and is a sign-in", async (t) => {
  const home = tempHome(t)
  put(unifiedTokenFile(home), unified("u@example.com"))
  put(unifiedFlagFile(home), "")
  assert.equal(hasTokenFile(home), true)
  assert.equal(fileSignIn(home), true)
  const exec = async () => { throw new Error("no keyring tool is run on Linux") }
  assert.equal(await storedEmail({ platform: "linux", exec, env: { HOME: home } }), "u@example.com")
  // a stale old file beside it isn't what agy reads
  put(tokenFile(home), legacy("l@example.com"))
  assert.equal(await storedEmail({ platform: "linux", exec, env: { HOME: home } }), "u@example.com")
  fs.rmSync(unifiedFlagFile(home))
  assert.equal(await storedEmail({ platform: "linux", exec, env: { HOME: home } }), "l@example.com")
  fs.rmSync(tokenFile(home))
  assert.equal(readTokenText(home), unified("u@example.com"))
})

test("a sign-in copied into a home goes where agy reads it, on its own track", (t) => {
  const home = tempHome(t)
  writeTokenText(home, unified("u@example.com"))
  assert.equal(fs.readFileSync(unifiedTokenFile(home), "utf8"), unified("u@example.com"))
  assert.equal(fs.existsSync(unifiedFlagFile(home)), true)
  assert.equal(fs.existsSync(tokenFile(home)), false)
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(unifiedTokenFile(home)).mode & 0o777, 0o600)
    assert.equal(fs.statSync(unifiedFlagFile(home)).mode & 0o777, 0o600)
  }
  writeTokenText(home, legacy("l@example.com"))
  assert.equal(fs.readFileSync(tokenFile(home), "utf8"), legacy("l@example.com"))
  assert.equal(fs.existsSync(unifiedFlagFile(home)), false)
  // the other track's file is left as it is
  assert.equal(fs.readFileSync(unifiedTokenFile(home), "utf8"), unified("u@example.com"))
  assert.equal(readTokenText(home), legacy("l@example.com"))
})

test("agy's own unified sign-in, kept and copied to a home of its own, is read back there", async (t) => {
  const state = tempHome(t)
  const userHome = tempHome(t)
  put(path.join(userHome, ".gemini", "antigravity-unified-session"), "")
  const env = { XDG_STATE_HOME: state, HOME: userHome }
  const value = unified("u@example.com")
  const exec = async (file, args) => args[4] === "antigravity-unified" ? { code: 0, stdout: b64(value) } : { code: 44, stdout: "" }
  const opts = { platform: "darwin", exec, env }
  const stored = await readStoredSignIn(opts)
  assert.equal(stored.state, "present")
  assert.equal(await keepOwn("u@example.com", stored, opts), true)
  const kept = keptFor("u@example.com", env)
  assert.ok(kept)
  assert.deepEqual(JSON.parse(fs.readFileSync(unifiedTokenFile(kept), "utf8")), JSON.parse(value))
  assert.equal(fs.existsSync(unifiedFlagFile(kept)), true)
  const made = await homeForOwn("u@example.com", opts)
  assert.ok(made)
  assert.deepEqual(JSON.parse(readTokenText(made.home)), JSON.parse(value))
  assert.equal(fs.existsSync(unifiedFlagFile(made.home)), true)
})

test("usage's folder links the unified sign-in and its flag, never a copy of the token", (t) => {
  if (process.platform === "win32") return
  const state = tempHome(t)
  const source = path.join(tempHome(t), ".gemini")
  put(path.join(source, "antigravity-cli", "antigravity-oauth-token-unified"), unified("u@example.com"))
  put(path.join(source, "antigravity-cli", "antigravity-oauth-token-unified-session"), "")
  const dir = usageOnlyDir(source, { XDG_STATE_HOME: state })
  assert.ok(dir)
  for (const name of ["antigravity-oauth-token-unified", "antigravity-oauth-token-unified-session"]) {
    assert.equal(fs.realpathSync(path.join(dir, "antigravity-cli", name)), fs.realpathSync(path.join(source, "antigravity-cli", name)), name)
  }
})
