// What an answer and a usage reading say of the account (#3127): a token
// whose own time is over says expired, so magpie's Providers row says the
// account is signed out; a request Cursor served or a clean reading says
// renewed, which takes the mark off; anything else says kept. Every sign-in
// here is made up, and no request leaves this machine.
import "./nonet.mjs"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { CursorAuthPlugin, _internal } from "./index.mjs"

const { editor, keychain, EDITOR_MARK, CLI_MARK, cliTokenNow, errorResponse, kept } = _internal

let n = 0
const jwt = (exp, sub = "signed-out-" + ++n + "-" + Math.random()) =>
  ["e30", Buffer.from(JSON.stringify({ sub, exp })).toString("base64url"), "sig"].join(".")
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600
const anHourAgo = () => Math.floor(Date.now() / 1000) - 3600

const real = { fetch: globalThis.fetch, env: { ...process.env }, file: editor.file, kc: keychain.read }
let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cursor-out-"))
  editor.file = () => join(dir, "state.vscdb")
  // no cursor-agent to run and no sign-in of its own
  process.env.HOME = join(dir, "home")
  process.env.XDG_CONFIG_HOME = join(dir, "home", ".config")
  process.env.APPDATA = join(dir, "home", "AppData")
  process.env.LOCALAPPDATA = join(dir, "home", "Local")
  process.env.PATH = join(dir, "bin")
  keychain.read = async () => ({ ok: false, out: "", code: 44 })
  Object.assign(keychain, { tok: "", at: 0, ask: 0, busy: null })
})
afterEach(() => {
  Object.assign(editor, { file: real.file, at: 0, got: null, good: null, busy: null })
  keychain.read = real.kc
  Object.assign(keychain, { tok: "", at: 0, ask: 0, busy: null })
  globalThis.fetch = real.fetch
  process.env = { ...real.env }
  rmSync(dir, { recursive: true, force: true })
})

const said = (res) => res.headers.get("X-Magpie-Sign-In")
async function both(auth) {
  const hooks = await CursorAuthPlugin({})
  const l = await hooks.auth.loader(async () => auth)
  const res = await l.fetch("https://cursor.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] }),
  })
  return { res, u: await hooks.auth.usage(async () => auth, { models: {} }) }
}
const usageOf = async (auth) => (await CursorAuthPlugin({})).auth.usage(async () => auth, { models: {} })
const refuse = (status) => async () => new Response("{}", { status })
const period = async (url) =>
  String(url).endsWith("GetCurrentPeriodUsage")
    ? Response.json({ billingCycleEnd: "1792833042000", planUsage: { totalPercentUsed: 20 } })
    : Response.json({})

test("a browser sign-in whose token has run out says expired, in an answer and a usage reading", async () => {
  globalThis.fetch = refuse(500)
  const { res, u } = await both({ type: "oauth", access: jwt(anHourAgo()), refresh: "", expires: 0, accountId: "a@b.c" })
  expect(res.status).toBe(401)
  expect(said(res)).toBe("expired")
  expect(u.signIn).toBe("expired")
  expect(u.error).toContain("has run out")
})

test("cursor-agent's token that has run out, with nothing to renew it, says expired", async () => {
  const old = jwt(anHourAgo())
  keychain.read = async () => ({ ok: true, out: old, code: 0 })
  const dirs = join(dir, "home", ".config", "cursor")
  await Bun.write(join(dirs, "auth.json"), JSON.stringify({ accessToken: old }))
  await Bun.write(join(dir, "home", ".cursor", "auth.json"), JSON.stringify({ accessToken: old }))
  await Bun.write(join(dir, "home", "AppData", "Cursor", "auth.json"), JSON.stringify({ accessToken: old }))
  await expect(cliTokenNow()).rejects.toMatchObject({ ranOut: true, status: 401 })
  expect((await usageOf({ type: "oauth", access: "", refresh: CLI_MARK, expires: 0, accountId: "a@b.c" })).signIn).toBe("expired")
})

test("the Cursor app's token that has run out says expired, and renewed once the app has a new one", async () => {
  const sub = "auth0|user_signed_out"
  const db = new Database(join(dir, "state.vscdb"))
  db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
  const put = (tok) => db.query("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/accessToken", tok)
  const old = jwt(anHourAgo(), sub)
  put(old)
  globalThis.fetch = period
  const auth = { type: "oauth", access: old, refresh: EDITOR_MARK, expires: 0, accountId: "a@b.c" }
  const out = await usageOf(auth)
  expect(out.signIn).toBe("expired")
  expect(out.error).toContain("open Cursor on this machine once")
  put(jwt(inAnHour(), sub))
  Object.assign(editor, { at: 0, got: null })
  const back = await usageOf(auth)
  db.close()
  expect(back.error).toBeUndefined()
  expect(back.signIn).toBe("renewed")
})

test("no refusal of Cursor's marks an account whose token is still good", async () => {
  for (const status of [401, 403, 429, 502]) expect(said(errorResponse({ status, message: "expired" }))).toBe("kept")
  for (const status of [401, 403, 500]) {
    globalThis.fetch = refuse(status)
    const u = await usageOf({ type: "oauth", access: jwt(inAnHour()), refresh: "", expires: 0, accountId: "a@b.c" })
    expect(u.error).toBeTruthy()
    expect(u.signIn).toBe("kept")
  }
})

test("an account that isn't signed in at all is left as it is", async () => {
  const { res, u } = await both({ type: "oauth", access: "", refresh: "", expires: 0, accountId: "a@b.c" })
  expect(res.status).toBe(401)
  expect(said(res)).toBe("kept")
  expect(u.signIn).toBe("kept")
})

test("a clean usage reading and a request Cursor served say renewed", async () => {
  globalThis.fetch = period
  const u = await usageOf({ type: "oauth", access: jwt(inAnHour()), refresh: "", expires: 0, accountId: "a@b.c" })
  expect(u.error).toBeUndefined()
  expect(u.signIn).toBe("renewed")
  expect(said(kept(new Response("data: [DONE]\n\n")))).toBe("renewed")
  expect(said(kept(new Response("{}", { status: 500 })))).toBe("kept")
})
