import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { accountsDir, tokenFile } from "../account.mjs"
import { backgroundBlocked, cannotSignIn, emailOf, forgetStoredSignIn, heldByAnother, homeForOwn, isDead, keptOthers, keyringUsers, noteDead, ownerUnknown, parseStored, readStoredSignIn, signedInEmail, storedEmail, storedSignIn, storedSignInNow, storedToken, whoOf } from "../signin.mjs"

const NOW = Date.parse("2026-11-13T00:00:00Z")
const stored = (token, extra = {}) => JSON.stringify({ token, auth_method: "consumer", id_token_email: "someone@example.com", ...extra })
const b64 = (s) => "go-keyring-base64:" + Buffer.from(s).toString("base64")

test("reads what agy's keyring value says, on macOS (base64) and Windows (raw JSON)", () => {
  const renewable = stored({ access_token: "a", refresh_token: "r", expiry: "2026-11-12T13:00:00Z", token_type: "Bearer" })
  for (const raw of [b64(renewable), renewable]) {
    const s = parseStored(raw, NOW)
    assert.equal(s.state, "present")
    assert.equal(s.canRenew, true)
    assert.equal(s.expired, true)
    assert.match(s.fp, /^[0-9a-f]{32}$/)
    assert.doesNotMatch(JSON.stringify(s), /someone|"a"|"r"/)
    // an ended access token with a refresh token is how a working agy looks
    assert.equal(cannotSignIn(s), "")
  }
  assert.notEqual(parseStored(renewable, NOW).fp, parseStored(stored({ refresh_token: "r2" }), NOW).fp)
})

test("an account of agy's own is held by another only when both emails are known and differ", () => {
  const b = parseStored(b64(stored({ access_token: "a", refresh_token: "r" }, { id_token_email: "B@example.com" })), NOW)
  assert.doesNotMatch(JSON.stringify(b), /example/)
  assert.equal(heldByAnother(b, "a@example.com"), true)
  assert.equal(heldByAnother(b, " b@EXAMPLE.com "), false)
  assert.equal(heldByAnother(b, ""), false)
  assert.equal(heldByAnother(parseStored(b64(stored({ access_token: "a" }, { id_token_email: "" })), NOW), "a@example.com"), false)
  assert.equal(heldByAnother({ state: "unknown" }, "a@example.com"), false)
  assert.equal(heldByAnother({ state: "missing" }, "a@example.com"), false)
})

// #1599: agy 1.5.18 stores id_token_email only when Google's answer had an
// id token, so agy's sign-in may not say whose it is; that is unknown,
// never "the account's own"
test("agy's sign-in that names no account, or isn't read yet, has an unknown owner", () => {
  const value = (extra) => b64(stored({ access_token: "a", refresh_token: "r" }, extra))
  assert.equal(ownerUnknown(parseStored(value({ id_token_email: "" }), NOW)), true)
  assert.equal(ownerUnknown(parseStored(value({ id_token_email: undefined }), NOW)), true)
  assert.equal(ownerUnknown(parseStored(value({}), NOW)), false)
  assert.equal(ownerUnknown(null), true)
  assert.equal(ownerUnknown({ state: "unknown" }), true)
  assert.equal(ownerUnknown({ state: "missing" }), false)
  assert.equal(ownerUnknown({ state: "unreachable" }), false)
})

test("keptOthers finds a sign-in kept for another account, and only that", () => {
  const env = { XDG_STATE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "agy-kept-")) }
  try {
    const keep = (id, email) => {
      const file = tokenFile(path.join(accountsDir(env), id))
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, stored({ access_token: "a", refresh_token: "r" }, { id_token_email: email }))
    }
    assert.equal(keptOthers("a@example.com", env), false)
    keep("own" + whoOf("a@example.com").slice(0, 24), "a@example.com")
    // a home account's sign-in is not a kept one
    keep("915399657c1c4d17", "banned@example.com")
    assert.equal(keptOthers("A@example.com", env), false)
    keep("own" + whoOf("b@example.com").slice(0, 24), "b@example.com")
    assert.equal(keptOthers("a@example.com", env), true)
    assert.equal(keptOthers("", env), true)
  } finally {
    fs.rmSync(env.XDG_STATE_HOME, { recursive: true, force: true })
  }
})

test("homeForOwn copies agy's sign-in into a home of its own, and only the account's", async () => {
  const env = { XDG_STATE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "agy-own-")) }
  const mac = (raw) => async (file, args) => {
    assert.equal(file, "/usr/bin/security")
    assert.equal(args[0], "find-generic-password", "agy's keyring is only read")
    return { code: 0, stdout: b64(raw) + "\n" }
  }
  try {
    const named = stored({ access_token: "a", refresh_token: "r" }, { id_token_email: "b@example.com" })
    const made = await homeForOwn("B@example.com", { platform: "darwin", exec: mac(named), env })
    assert.match(made.id, /^[0-9a-f]{16}$/)
    assert.equal(made.home, path.join(accountsDir(env), made.id))
    assert.deepEqual(JSON.parse(fs.readFileSync(tokenFile(made.home), "utf8")), JSON.parse(named))
    if (process.platform !== "win32") assert.equal(fs.statSync(tokenFile(made.home)).mode & 0o777, 0o600)
    // an unnamed sign-in is the one just signed in
    const unnamed = stored({ access_token: "a", refresh_token: "r" }, { id_token_email: "" })
    assert.ok(await homeForOwn("b@example.com", { platform: "win32", exec: async () => ({ code: 0, stdout: "OK " + Buffer.from(unnamed).toString("base64") }), env }))
    // another account's, one nothing renews, or none: no home
    const before = fs.readdirSync(accountsDir(env)).length
    assert.equal(await homeForOwn("a@example.com", { platform: "darwin", exec: mac(named), env }), null)
    assert.equal(await homeForOwn("b@example.com", { platform: "darwin", exec: mac(stored({ access_token: "a", expiry: "2026-11-12T00:00:00Z" }, { id_token_email: "b@example.com" })), env }), null)
    assert.equal(await homeForOwn("b@example.com", { platform: "darwin", exec: async () => ({ code: 44, stdout: "" }), env }), null)
    assert.equal(fs.readdirSync(accountsDir(env)).length, before)
  } finally {
    fs.rmSync(env.XDG_STATE_HOME, { recursive: true, force: true })
  }
})

test("an ended sign-in with nothing to renew it, or no token at all, can't sign agy in", () => {
  const ended = parseStored(b64(stored({ access_token: "a", expiry: "2026-11-12T00:00:00Z" })), NOW)
  assert.equal(ended.state, "present")
  assert.match(cannotSignIn(ended), /expired/)
  const live = parseStored(stored({ access_token: "a", expiry: "2026-11-14T00:00:00Z" }), NOW)
  assert.equal(cannotSignIn(live), "")
  // Go's zero time: doesn't end
  const zero = parseStored(stored({ access_token: "a", expiry: "0001-01-01T00:00:00Z" }), NOW)
  assert.equal(zero.expired, false)
  assert.equal(cannotSignIn(zero), "")
  assert.equal(parseStored(stored({ access_token: "", refresh_token: "" }), NOW).state, "missing")
  assert.match(cannotSignIn({ state: "missing" }), /isn't signed in/)
})

test("a value of another shape, or an API key, concludes nothing", () => {
  for (const raw of ["", "garbage", b64("not json"), JSON.stringify({ hello: 1 }), stored(undefined, { api_key: "k" }), stored({}, { api_key: "k" })]) {
    const s = parseStored(raw, NOW)
    assert.equal(s.state, "unknown", raw)
    assert.equal(cannotSignIn(s), "")
  }
})

test("macOS: a login keychain this process doesn't search (a LaunchDaemon) is out of reach, not a missing sign-in", async () => {
  const fs = await import("node:fs")
  const os = await import("node:os")
  const path = await import("node:path")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-kc-"))
  try {
    const dir = path.join(home, "Library", "Keychains")
    const env = { HOME: home }
    const mac = (find, list, listCode = 0) => async (_file, args) => args[0] === "list-keychains" ? { code: listCode, stdout: list } : { code: find, stdout: "" }
    const system = '    "/Library/Keychains/System.keychain"\n'
    const login = `    "${dir}/login.keychain-db"\n` + system
    // no login keychain at all: nothing is out of reach
    assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(44, system), env })).state, "missing")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "login.keychain-db"), "")
    assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(44, login), env })).state, "missing")
    for (const code of [44, 36]) {
      const s = await readStoredSignIn({ platform: "darwin", exec: mac(code, system), env })
      assert.equal(s.state, "unreachable", String(code))
      assert.match(cannotSignIn(s), /LaunchDaemon[\s\S]*magpie daemon install[\s\S]*Add another Google account/)
    }
    // a search list it can't read concludes nothing new
    assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(44, "", 1), env })).state, "missing")
    assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(51, ""), env })).state, "unknown")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("readStoredSignIn asks each system's keyring the way go-keyring stores it", async () => {
  const value = stored({ access_token: "a", refresh_token: "r", expiry: "2026-11-12T00:00:00Z" })
  const calls = []
  const mac = (code, stdout = "") => async (file, args) => { calls.push([file, ...args]); return { code, stdout } }
  assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(44), env: {} })).state, "missing")
  assert.deepEqual(calls[0], ["/usr/bin/security", "find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"])
  assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(51), env: {} })).state, "unknown")
  assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(0, b64(value) + "\n"), now: NOW, env: {} })).state, "present")
  const win = (stdout, code = 0) => async (file, args) => { calls.push([file, ...args]); return { code, stdout } }
  assert.equal((await readStoredSignIn({ platform: "win32", exec: win("MISSING\r\n"), env: {} })).state, "missing")
  assert.match(calls.at(-1).at(-1), /CredReadW[\s\S]*'gemini:antigravity'/)
  assert.equal((await readStoredSignIn({ platform: "win32", exec: win("WARNING: something\r\nMISSING\r\n"), env: {} })).state, "missing")
  assert.equal((await readStoredSignIn({ platform: "win32", exec: win("ERROR 5\r\n"), env: {} })).state, "unknown")
  assert.equal((await readStoredSignIn({ platform: "win32", exec: win("", 1), env: {} })).state, "unknown")
  const w = await readStoredSignIn({ platform: "win32", exec: win("OK " + Buffer.from(value).toString("base64") + "\r\n"), now: NOW, env: {} })
  assert.equal(w.state, "present")
  assert.equal(w.canRenew, true)
  assert.equal((await readStoredSignIn({ platform: "linux", exec: mac(0), env: {} })).state, "unknown")
  const before = calls.length
  for (const env of [{ AGY_BRIDGE_STORED_SIGNIN: "skip" }, { GEMINI_API_KEY: "k" }, { AGY_ADC_AUTH: "1" }]) {
    assert.equal((await readStoredSignIn({ platform: "darwin", exec: mac(44), env })).state, "unknown")
  }
  assert.equal(calls.length, before)
})

test("one read serves a burst; a dead sign-in blocks background runs until another is stored", async () => {
  forgetStoredSignIn({ dead: true })
  let reads = 0
  let value = { state: "present", fp: "one", canRenew: true, expiresAt: 0, expired: false }
  const read = async () => { reads++; return value }
  await Promise.all([storedSignIn({ read }), storedSignIn({ read }), storedSignIn({ read })])
  assert.equal(reads, 1)
  assert.equal(await backgroundBlocked({ read }), "")
  noteDead(value)
  assert.ok(isDead(value))
  assert.match(await backgroundBlocked({ read }), /no longer works/)
  value = { ...value, fp: "two" }
  assert.equal(await backgroundBlocked({ read, fresh: true }), "")
  value = { state: "missing" }
  assert.match(await backgroundBlocked({ read, fresh: true }), /isn't signed in/)
  forgetStoredSignIn({ dead: true })
  assert.equal(isDead({ state: "present", fp: "one" }), false)
})

test("a local storedSignInNow does not start a cold keyring read", async () => {
  forgetStoredSignIn({ dead: true })
  let reads = 0
  const read = async () => { reads++; return { state: "missing" } }
  assert.equal(storedSignInNow({ read, local: true }), null)
  await new Promise(r => setTimeout(r, 0))
  assert.equal(reads, 0)
  forgetStoredSignIn({ dead: true })
})

test("storedSignInNow answers from the last read without waiting, and reads again when it is old", async () => {
  forgetStoredSignIn({ dead: true })
  let reads = 0
  let release
  const read = () => { reads++; return new Promise((r) => { release = r }) }
  assert.equal(storedSignInNow({ read }), null)
  assert.equal(storedSignInNow({ read }), null)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(reads, 1)
  release({ state: "missing" })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(storedSignInNow({ read }), { state: "missing" })
  assert.equal(reads, 1)
  forgetStoredSignIn({ dead: true })
})

// Archivemylife on X: the account showed as "API key", and signing in to
// another Google account looked like nothing happened. A sign-in names the
// account by the email agy stored; the cached read still doesn't carry it.
// tmr11235 on X (v0.1.4520): agy's own sign-in, taken again after the
// account was removed, was listed as "API key". A stored sign-in that
// doesn't name its account is named by who Google says its token is for.
test("signedInEmail asks Google who a sign-in is for when agy's doesn't say", async () => {
  const mac = (raw) => async () => ({ code: 0, stdout: b64(raw) })
  const asked = []
  const google = (reply, status = 200) => async (url, init) => {
    asked.push([url, init.headers.Authorization])
    return new Response(JSON.stringify(reply), { status })
  }
  const named = stored({ access_token: "a" })
  assert.equal(await signedInEmail({ platform: "darwin", exec: mac(named), env: {} }, { fetch: google({ email: "other@example.com" }) }), "someone@example.com")
  assert.equal(asked.length, 0, "a sign-in that names its account isn't asked about")
  const unnamed = stored({ access_token: "tok" }, { id_token_email: undefined })
  assert.equal(await signedInEmail({ platform: "darwin", exec: mac(unnamed), env: {} }, { fetch: google({ email: "who@example.com" }) }), "who@example.com")
  assert.deepEqual(asked, [["https://www.googleapis.com/oauth2/v2/userinfo", "Bearer tok"]])
  assert.equal(await signedInEmail({ platform: "darwin", exec: mac(unnamed), env: {} }, { fetch: google({ error: "x" }, 401) }), "")
  assert.equal(await signedInEmail({ platform: "darwin", exec: mac(unnamed), env: {} }, { fetch: async () => { throw new Error("offline") } }), "")
  assert.equal(await signedInEmail({ platform: "darwin", exec: async () => ({ code: 44, stdout: "" }), env: {} }, { fetch: google({ email: "who@example.com" }) }), "")
})

test("storedEmail is the Google account agy's keyring is signed in to, on macOS and Windows", async () => {
  const value = stored({ access_token: "a", refresh_token: "r", expiry: "2026-11-12T00:00:00Z" })
  assert.equal(emailOf(b64(value)), "someone@example.com")
  assert.equal(emailOf(value), "someone@example.com")
  assert.equal(emailOf(stored({ access_token: "a" }, { id_token_email: undefined })), "")
  assert.equal(emailOf("garbage"), "")
  const mac = (code, stdout = "") => async () => ({ code, stdout })
  assert.equal(await storedEmail({ platform: "darwin", exec: mac(0, b64(value) + "\n"), env: {} }), "someone@example.com")
  assert.equal(await storedEmail({ platform: "darwin", exec: mac(44), env: {} }), "")
  assert.equal(await storedEmail({ platform: "darwin", exec: async () => { throw new Error("no security") }, env: {} }), "")
  assert.equal(await storedEmail({ platform: "win32", exec: mac(0, "OK " + Buffer.from(value).toString("base64") + "\r\n"), env: {} }), "someone@example.com")
  assert.equal(await storedEmail({ platform: "darwin", exec: mac(0, b64(value)), env: { AGY_BRIDGE_STORED_SIGNIN: "skip" } }), "")
})

test("Linux: agy's own sign-in is read from its token file, and no file concludes nothing (#1502)", async () => {
  const fs = await import("node:fs")
  const os = await import("node:os")
  const path = await import("node:path")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-linux-"))
  try {
    const exec = async () => { throw new Error("no keyring tool is run on Linux") }
    assert.equal((await readStoredSignIn({ platform: "linux", exec, env: { HOME: home } })).state, "unknown")
    const value = stored({ access_token: "a", refresh_token: "r", expiry: "2026-11-12T00:00:00Z" })
    const file = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value)
    const s = await readStoredSignIn({ platform: "linux", exec, now: NOW, env: { HOME: home } })
    assert.equal(s.state, "present")
    assert.equal(s.canRenew, true)
    assert.equal((await storedToken({ platform: "linux", exec, env: { HOME: home } }))?.token?.refresh_token, "r")
    assert.equal(await storedEmail({ platform: "linux", exec, env: { HOME: home } }), "someone@example.com")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("Linux desktop: agy's keyring entry is read before the file it leaves behind (#3170)", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-desktop-"))
  const file = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
  const gone = path.join(home, ".gemini", "antigravity-cli", "cache", "antigravity-keyring-unavailable")
  const signIn = (email) => stored({ access_token: "a", refresh_token: "r-" + email, expiry: "2026-11-12T00:00:00Z" }, { id_token_email: email })
  const desktop = { HOME: home, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" }
  const found = (email) => ({ code: 0, stdout: `[/1]\nlabel = Password for 'x' on 'gemini'\nsecret = ${signIn(email)}\ncreated = 2026-11-01 00:00:00\n`, stderr: "attribute.service = gemini\n" })
  const none = { code: 0, stdout: "", stderr: "" }
  // tool answers each keyring user in turn, and keeps what it was asked
  const tool = (...answers) => {
    const exec = async (cmd, args) => {
      exec.asked.push([cmd, ...args])
      return answers[Math.min(exec.asked.length, answers.length) - 1]
    }
    exec.asked = []
    return exec
  }
  const email = (exec, env = desktop) => storedEmail({ platform: "linux", exec, now: NOW, env })
  const state = async (exec) => (await readStoredSignIn({ platform: "linux", exec, now: NOW, env: desktop })).state
  try {
    fs.mkdirSync(path.dirname(gone), { recursive: true })

    // no file at all: the keyring says who it is
    assert.equal(await email(tool(found("new@example.com"))), "new@example.com")
    // nothing in either, or a keyring that can't be asked: nothing is known
    assert.equal(await state(tool(none)), "unknown")
    assert.equal(await state(tool({ code: -1, stdout: "", stderr: "" })), "unknown")

    fs.writeFileSync(file, signIn("old@example.com"))
    const first = tool(found("new@example.com"))
    assert.equal(await email(first), "new@example.com")
    assert.equal((await storedToken({ platform: "linux", exec: tool(found("new@example.com")), now: NOW, env: desktop }))?.token?.refresh_token, "r-new@example.com")
    // `search` never asks the user to unlock a keyring; `lookup` does
    const users = keyringUsers(home)
    assert.deepEqual(first.asked, [["secret-tool", "search", "service", "gemini", "username", users[0]]])
    // the entry of the other name, when the first isn't there (exit 0 or 1)
    for (const empty of [none, { code: 1, stdout: "", stderr: "" }]) {
      const second = tool(empty, found("new@example.com"))
      assert.equal(await email(second), "new@example.com")
      assert.deepEqual(second.asked.map((a) => a.at(-1)), users)
    }

    // a locked keyring says nothing, and the file may be the account before
    assert.equal(await state(tool({ code: 0, stdout: "[/1]\nlabel = x\n", stderr: "" })), "unknown")
    assert.equal(await state(tool({ code: 1, stdout: "", stderr: "secret-tool: Cannot get secret of a locked object\n" })), "unknown")

    // no entry, no secret-tool, no Secret Service: the file, as before
    assert.equal(await email(tool(none)), "old@example.com")
    for (const answer of [{ code: -1, stdout: "", stderr: "" }, { code: 1, stdout: "", stderr: "secret-tool: The name org.freedesktop.secrets was not provided by any .service files\n" }]) {
      const broken = tool(answer)
      assert.equal(await email(broken), "old@example.com")
      assert.equal(broken.asked.length, 1)
    }

    // where agy itself goes by the file, the keyring isn't asked
    for (const env of [{ HOME: home }, { ...desktop, SSH_CONNECTION: "10.0.0.2 1 10.0.0.1 22" }, { ...desktop, WSL_DISTRO_NAME: "Ubuntu" }]) {
      const unasked = tool(found("new@example.com"))
      assert.equal(await email(unasked, env), "old@example.com")
      assert.equal(unasked.asked.length, 0)
    }
    // for an hour after the keyring didn't answer agy, and no longer
    fs.writeFileSync(gone, "")
    fs.utimesSync(gone, new Date(NOW - 59 * 60_000), new Date(NOW - 59 * 60_000))
    assert.equal(await email(tool(found("new@example.com"))), "old@example.com")
    fs.utimesSync(gone, new Date(NOW - 61 * 60_000), new Date(NOW - 61 * 60_000))
    assert.equal(await email(tool(found("new@example.com"))), "new@example.com")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
