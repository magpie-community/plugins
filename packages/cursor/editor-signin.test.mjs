// The Cursor app's sign-in: the token the desktop app keeps in its
// state.vscdb, read in place and read-only, never written, and renewed only
// by the app. Every database here is one the test builds the way Cursor
// 3.12.6 builds its own (WAL, ItemTable). Nothing reaches Cursor: the
// account's name comes from a fake fetch.
import "./nonet.mjs"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CursorAuthPlugin, _internal } from "./index.mjs"

const { editor, editorRead, editorStateFile, readEditorState, tokenOf, keychain, EDITOR_MARK } = _internal

const KEY = "cursorAuth/accessToken"
const jwt = (sub, exp) =>
  [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ sub, exp })).toString("base64url"),
    "sig",
  ].join(".")
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600
const anHourAgo = () => Math.floor(Date.now() / 1000) - 3600

const real = { fetch: globalThis.fetch, env: { ...process.env }, file: editor.file, now: editor.now, kc: keychain.read }
let dir
let db
let open = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cursor-editor-"))
  db = join(dir, "state.vscdb")
  editor.file = () => db
  // cursor-agent signed in nowhere: no keychain item, no auth.json
  process.env.HOME = join(dir, "home")
  process.env.XDG_CONFIG_HOME = join(dir, "home", ".config")
  process.env.APPDATA = join(dir, "home", "AppData")
  keychain.read = async () => ({ ok: false, out: "", code: 44 })
  Object.assign(keychain, { tok: "", at: 0, ask: 0, busy: null })
})

afterEach(() => {
  for (const c of open) {
    try {
      c.close()
    } catch {}
  }
  open = []
  Object.assign(editor, { file: real.file, now: real.now, at: 0, got: null, good: null, busy: null })
  keychain.read = real.kc
  Object.assign(keychain, { tok: "", at: 0, ask: 0, busy: null })
  globalThis.fetch = real.fetch
  process.env = { ...real.env }
  rmSync(dir, { recursive: true, force: true })
})

// cursor is the app's own connection to its database, left open as the
// running app leaves it: WAL, its writes still in the -wal.
function cursor(tok, { wal = true } = {}) {
  const c = new Database(db)
  open.push(c)
  c.exec(wal ? "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;" : "PRAGMA journal_mode = DELETE;")
  c.exec("CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
  c.exec("CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
  c.query("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/cachedEmail", "a@b.c")
  if (tok !== undefined) {
    c.query("INSERT INTO ItemTable VALUES (?, ?)").run(KEY, tok)
    c.query("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/refreshToken", tok)
  }
  return c
}

// closed is the app quitting cleanly: the -wal folded into the file and
// removed with the -shm, as SQLite does on the last close.
function closed(c) {
  c.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  c.close()
  rmSync(db + "-wal", { force: true })
  rmSync(db + "-shm", { force: true })
}

const digest = (f) => (existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex") : "")
// The database and its -wal. The -shm is SQLite's shared lock and index
// memory, which every reader of a WAL database marks, Cursor's own included.
const digests = () => [db, db + "-wal"].map(digest)

function fakeCursor(email = "a@b.c") {
  const asked = []
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") })
    if (String(url).endsWith("DashboardService/GetMe")) return Response.json({ email })
    if (String(url).endsWith("DashboardService/GetPlanInfo")) return Response.json({ planInfo: { planName: "Pro" } })
    return new Response("{}", { status: 404 })
  }
  return asked
}

const account = (tok, email = "a@b.c") => ({ type: "oauth", access: tok, refresh: EDITOR_MARK, expires: 0, accountId: email })

async function signIn() {
  const hooks = await CursorAuthPlugin({})
  const m = hooks.auth.methods.find((m) => m.label === "Cursor desktop app's sign-in")
  expect(m?.type).toBe("oauth")
  const flow = await m.authorize()
  expect(flow.method).toBe("auto")
  return flow.callback()
}

test("the app's state.vscdb is where Cursor keeps its user data on each system", () => {
  expect(editorStateFile("darwin", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Cursor/User/globalStorage/state.vscdb")
  expect(editorStateFile("windows", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u")).toBe(
    "C:\\Users\\u\\AppData\\Roaming\\Cursor\\User\\globalStorage\\state.vscdb",
  )
  expect(editorStateFile("windows", {}, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Roaming\\Cursor\\User\\globalStorage\\state.vscdb")
  expect(editorStateFile("linux", {}, "/home/u")).toBe("/home/u/.config/Cursor/User/globalStorage/state.vscdb")
  expect(editorStateFile("linux", { XDG_CONFIG_HOME: "/x" }, "/home/u")).toBe("/x/Cursor/User/globalStorage/state.vscdb")
  // a relative XDG_CONFIG_HOME is not one
  expect(editorStateFile("linux", { XDG_CONFIG_HOME: "rel" }, "/home/u")).toBe("/home/u/.config/Cursor/User/globalStorage/state.vscdb")
  expect(editorStateFile("linux", {}, "")).toBe("")
})

test("a token still in the running app's -wal is read, and nothing of the app's is written", async () => {
  const tok = jwt("auth0|user_a", inAnHour())
  cursor(tok)
  expect(existsSync(db + "-wal")).toBe(true)
  const before = digests()
  expect(await readEditorState(db)).toEqual({ state: "ok", tok })
  expect(digests()).toEqual(before)
})

test("a database the app closed cleanly (no -wal, no -shm) is read without making either", async () => {
  const tok = jwt("auth0|user_a", inAnHour())
  closed(cursor(tok))
  expect(existsSync(db + "-wal") || existsSync(db + "-shm")).toBe(false)
  const before = digest(db)
  expect(await readEditorState(db)).toEqual({ state: "ok", tok })
  expect(existsSync(db + "-wal")).toBe(false)
  expect(existsSync(db + "-shm")).toBe(false)
  expect(digest(db)).toBe(before)
})

test("no app, no sign-in and a signed-out app each say there is none", async () => {
  expect((await readEditorState(db)).state).toBe("none")
  expect((await readEditorState("")).state).toBe("none")
  const c = cursor(undefined) // installed, never signed in
  expect(await readEditorState(db)).toEqual({ state: "none", reason: "the Cursor app isn't signed in" })
  c.query("INSERT INTO ItemTable VALUES (?, ?)").run(KEY, "")
  expect((await readEditorState(db)).state).toBe("none")
})

test("a locked, broken or half-made database is unknown, not signed out", async () => {
  // an older store in rollback mode, mid-write under an exclusive lock
  const c = cursor(jwt("auth0|user_a", inAnHour()), { wal: false })
  c.exec("BEGIN EXCLUSIVE; INSERT INTO ItemTable VALUES ('x', 'y');")
  const t = Date.now()
  expect((await readEditorState(db)).state).toBe("unknown")
  expect(Date.now() - t).toBeLessThan(5000)
  c.exec("ROLLBACK")
  // the lock alone, no journal written yet: still not read past
  c.exec("BEGIN EXCLUSIVE")
  expect(existsSync(db + "-journal")).toBe(false)
  expect((await readEditorState(db)).state).toBe("unknown")
  c.exec("ROLLBACK")
  c.close()
  // not a database at all
  writeFileSync(db, "SQLite format 3\0 cut off")
  expect((await readEditorState(db)).state).toBe("unknown")
  // a value that isn't a token
  rmSync(db)
  cursor("{half")
  expect((await readEditorState(db)).state).toBe("unknown")
  // a folder where the file should be
  rmSync(db, { force: true })
  rmSync(db + "-wal", { force: true })
  rmSync(db + "-shm", { force: true })
  mkdirSync(db)
  expect((await readEditorState(db)).state).toBe("unknown")
})

test("signing in takes the app's account, named by its email, with the app's token checked", async () => {
  const tok = jwt("auth0|user_a", inAnHour())
  cursor(tok)
  const asked = fakeCursor("a@b.c")
  expect(await signIn()).toEqual({ type: "success", access: tok, refresh: EDITOR_MARK, expires: 0, accountId: "a@b.c", plan: "Pro" })
  expect(asked.every((a) => a.auth === `Bearer ${tok}`)).toBe(true)
})

test("signing in says what to do when the app has no sign-in, an unreadable one or one run out", async () => {
  fakeCursor()
  let r = await signIn()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("open Cursor and sign in")
  const c = cursor(jwt("auth0|user_a", anHourAgo()))
  r = await signIn()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("open Cursor once so it renews it")
  c.close()
  rmSync(db + "-wal", { force: true })
  rmSync(db + "-shm", { force: true })
  writeFileSync(db, "not sqlite")
  r = await signIn()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("couldn't read the Cursor app's sign-in")
})

test("a token the app renewed is used at once after the read's 10 s", async () => {
  let clock = 1_000_000
  editor.now = () => clock
  const old = jwt("auth0|user_a", inAnHour())
  const c = cursor(old)
  expect(await tokenOf(account(old))).toBe(old)
  const renewed = jwt("auth0|user_a", inAnHour() + 60)
  c.query("INSERT INTO ItemTable VALUES (?, ?)").run(KEY, renewed)
  expect(await tokenOf(account(old))).toBe(old) // within the read's 10 s
  clock += 10_000
  expect(await tokenOf(account(old))).toBe(renewed)
})

test("an unreadable database keeps the last good token; with none, the one signed in with", async () => {
  let clock = 1_000_000
  editor.now = () => clock
  const signed = jwt("auth0|user_a", inAnHour())
  const renewed = jwt("auth0|user_a", inAnHour() + 60)
  const c = cursor(renewed, { wal: false })
  expect(await tokenOf(account(signed))).toBe(renewed)
  c.exec("BEGIN EXCLUSIVE; INSERT INTO ItemTable VALUES ('x', 'y');")
  clock += 10_000
  expect(await tokenOf(account(signed))).toBe(renewed)
  // a fresh start, nothing read well yet
  editor.good = null
  clock += 10_000
  expect(await tokenOf(account(signed))).toBe(signed)
  // and nothing good left: a passing fault, not a sign-out
  editor.good = null
  clock += 10_000
  const e = await tokenOf(account(jwt("auth0|user_a", anHourAgo()))).catch((e) => e)
  expect(e.status).toBe(503)
  expect(e.message).toContain("couldn't be read just now")
  c.exec("ROLLBACK")
})

test("a token the app let run out asks for Cursor to be opened", async () => {
  const gone = jwt("auth0|user_a", anHourAgo())
  cursor(gone)
  const e = await tokenOf(account(jwt("auth0|user_a", inAnHour()))).catch((e) => e)
  expect(e.status).toBe(401)
  expect(e.message).toContain("open Cursor on this machine once so it renews it")
})

test("an app signed in to another account, or signed out, doesn't serve this one", async () => {
  const c = cursor(jwt("auth0|user_b", inAnHour()))
  let e = await tokenOf(account(jwt("auth0|user_a", inAnHour()))).catch((e) => e)
  expect(e.status).toBe(401)
  expect(e.message).toContain("signed in to another account now")
  expect(e.message).toContain("a@b.c")
  c.exec(`DELETE FROM ItemTable WHERE key = '${KEY}'`)
  editor.got = null
  e = await tokenOf(account(jwt("auth0|user_a", inAnHour()))).catch((e) => e)
  expect(e.status).toBe(401)
  expect(e.message).toContain("isn't signed in")
})

// agentSignedIn is cursor-agent signed in with tok, where it keeps it on
// each system: the Mac's keychain, else its auth.json.
function agentSignedIn(tok) {
  keychain.read = async () => ({ ok: true, out: tok + "\n", code: 0 })
  Object.assign(keychain, { tok: "", at: 0, ask: 0, busy: null })
  for (const f of [join(process.env.XDG_CONFIG_HOME, "cursor", "auth.json"), join(process.env.APPDATA, "Cursor", "auth.json")]) {
    mkdirSync(join(f, ".."), { recursive: true })
    writeFileSync(f, JSON.stringify({ accessToken: tok }))
  }
}

test("the same account signed in through cursor-agent serves when the app's token ran out", async () => {
  const agents = jwt("auth0|user_a", inAnHour())
  agentSignedIn(agents)
  cursor(jwt("auth0|user_a", anHourAgo()))
  expect(await tokenOf(account(jwt("auth0|user_a", inAnHour())))).toBe(agents)
  // another account's cursor-agent sign-in is never borrowed
  agentSignedIn(jwt("auth0|user_b", inAnHour()))
  const e = await tokenOf(account(jwt("auth0|user_a", inAnHour()))).catch((e) => e)
  expect(e.status).toBe(401)
})

test("one email signed in through the app and through cursor-agent is one account", async () => {
  // magpie (and OpenCode) keep one sign-in per account id, so the second
  // replaces the first instead of showing the account twice, and removing
  // it removes magpie's record only: neither the app's database nor
  // cursor-agent's sign-in is touched.
  const tok = jwt("auth0|user_a", inAnHour())
  cursor(tok)
  agentSignedIn(tok)
  fakeCursor("a@b.c")
  const hooks = await CursorAuthPlugin({})
  const byLabel = (l) => hooks.auth.methods.find((m) => m.label === l)
  const before = digests()
  const app = await (await byLabel("Cursor desktop app's sign-in").authorize()).callback()
  const agent = await (await byLabel("cursor-agent's sign-in").authorize()).callback()
  expect(app.accountId).toBe("a@b.c")
  expect(agent.accountId).toBe(app.accountId)
  expect(digests()).toEqual(before)
})

test("the app's sign-in is offered as its own choice", async () => {
  const hooks = await CursorAuthPlugin({})
  expect(hooks.auth.methods.map((m) => m.label)).toEqual([
    "Cursor (browser)",
    "Cursor desktop app's sign-in",
    "cursor-agent's sign-in",
    "Cursor API key (cursor.com/dashboard → Integrations)",
  ])
})

test("reads go one at a time and share the 10 s", async () => {
  cursor(jwt("auth0|user_a", inAnHour()))
  const got = await Promise.all([editorRead(), editorRead(), editorRead()])
  expect(new Set(got).size).toBe(1)
})
