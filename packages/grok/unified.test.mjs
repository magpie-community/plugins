// plugins#1771: Grok Build rolled itself out to its unified build
// (agent-host-2.0.5-<os>-<arch>), whose `grok models` exits 0 and never
// renews auth.json, so every renewal through ~/.grok/bin/grok renewed
// nothing and the failure said to open Grok Build or add the account
// again, neither of which helps. The sign-in is renewed, and made, with
// the native grok-1.x build the rollout left in ~/.grok/downloads; with
// none left, the failure says Grok Build updated itself and how to put the
// native build back and keep it.
//
// The builds are fakes. The native one is bun under the build's name (a
// symlink, a hard link on Windows): `grok-1.0.92-… models` is `bun models`,
// which runs the script below from the folder the plugin runs it in. The
// script logs the name it was run by, and as the unified build (any name
// on its way to bun starting agent-host) prints what grok 2.0.5 printed in
// #1771 and exits 0 leaving auth.json as it was; as any other it writes a
// new token, as grok 1.0.92 did. On Windows bin\grok.exe is a copy of the
// unified build, which the plugin never runs here. No real grok is found
// (noRealGrok) and nothing reaches the network.
import { noRealGrok } from "./nocli.mjs"
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokAuthPlugin, _internal } from "./index.mjs"

noRealGrok()

const real = globalThis.fetch
const env = { ...process.env }
const root = mkdtempSync(join(tmpdir(), "grok-unified-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const windows = process.platform === "win32"
const later = new Date(Date.now() + 24 * 3600_000).toISOString()

const MODELS = `const fs = require("fs"), path = require("path")
const names = []
let p = process.argv0
names.push(path.basename(p))
for (let i = 0; i < 40; i++) {
  let to
  try { to = fs.readlinkSync(p) } catch { break }
  p = path.resolve(path.dirname(p), to)
  names.push(path.basename(p))
}
const log = path.join(process.env.GROK_HOME, "ran")
fs.appendFileSync(log, path.basename(process.argv0) + "\\n")
if (names.some((n) => n.toLowerCase().startsWith("agent-host"))) {
  console.log("You are not authenticated.\\n\\nDefault model: default\\n\\nAvailable models:\\n  * default (default)")
} else {
  // a native build renews a token only within GROK_AUTH_EARLY_INVALIDATION_SECS
  // (300 unless set) of its end (plugins#1778); FAKE_REVOKED is xAI refusing
  // the refresh token, on which grok 1.0.92 writes {} to auth.json
  const file = path.join(process.env.GROK_HOME, "auth.json")
  let all = {}
  try { all = JSON.parse(fs.readFileSync(file, "utf8")) } catch {}
  const end = Date.parse(Object.values(all)[0]?.expires_at ?? "")
  const early = Number(process.env.GROK_AUTH_EARLY_INVALIDATION_SECS ?? 300)
  const due = !Number.isFinite(end) || end - Date.now() <= early * 1000
  const n = fs.readFileSync(log, "utf8").trim().split("\\n").length
  if (due && process.env.FAKE_REVOKED) fs.writeFileSync(file, "{}")
  else if (due) fs.writeFileSync(file, JSON.stringify({ a: { key: "tok-" + n, email: "g@x.ai", expires_at: ${JSON.stringify(later)} } }))
  console.log("You are logged in with grok.com.\\n\\nDefault model: grok-4.6\\n\\nAvailable models:\\n  * grok-4.6 (default)\\n  - grok-4.5")
}
`

// os and arch as Grok Build names its downloads here
const ARCH = { arm64: "aarch64", x64: "x86_64" }[process.arch] ?? process.arch
const osName = (p = process.platform) => (p === "darwin" ? "macos" : p === "win32" ? "windows" : p)

let user, grok, home
beforeEach(() => {
  user = mkdtempSync(join(root, "user-"))
  grok = join(user, ".grok")
  mkdirSync(join(grok, "bin"), { recursive: true })
  mkdirSync(join(grok, "downloads"))
  process.env.HOME = user
  process.env.USERPROFILE = user
  process.env.GROK_HOME = grok
  process.env.PATH = windows ? "" : "/usr/bin:/bin"
  delete process.env.GROK_BIN_DIR
  const homes = join(user, ".config", "opencode-grok-auth")
  home = join(homes, "acct")
  mkdirSync(home, { recursive: true })
  // `bun models` reads models from the folder above the account's home
  writeFileSync(join(homes, "models"), MODELS)
  writeFileSync(join(user, "models"), MODELS)
})
afterEach(() => {
  globalThis.fetch = real
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
})

// bunAt puts a native build at p: bun by another name
function bunAt(p) {
  if (!windows) return symlinkSync(process.execPath, p)
  try {
    linkSync(process.execPath, p)
  } catch {
    copyFileSync(process.execPath, p)
  }
}

// link points at at to (relative to at's folder unless absolute), as
// Grok Build's own symlinks are
function link(to, at) {
  symlinkSync(to, at)
}

// rolled lays out Grok Build after its rollout on macOS or Linux:
// bin/grok → agent-host → ../downloads/agent-host-2.0.5-<os>-<arch>, and
// the switch recorded. natives are the native builds left in downloads.
function rolled(natives = [], previous = "1.0.92", build = "2.0.5") {
  const os = osName()
  const ah = `agent-host-${build}-${os}-${ARCH}`
  bunAt(join(grok, "downloads", ah))
  link(`../downloads/${ah}`, join(grok, "bin", "agent-host"))
  link("agent-host", join(grok, "bin", "grok"))
  for (const v of natives) bunAt(join(grok, "downloads", `grok-${v}-${os}-${ARCH}`))
  writeFileSync(
    join(grok, "channel-switch.json"),
    JSON.stringify({ previous_target: `../downloads/grok-${previous}-${os}-${ARCH}`, binary: "agent-host", cause: "resolved", channel: "unified", rollout: true }),
  )
}

// signedIn writes the sign-in in h, its token ending at expires
function signedIn(key, expires, h = home) {
  writeFileSync(join(h, "auth.json"), JSON.stringify({ a: { key, email: "g@x.ai", expires_at: new Date(expires).toISOString() } }))
  return { type: "oauth", refresh: h, access: key, expires, accountId: "g@x.ai" }
}
const ran = (h = home) => {
  try {
    return readFileSync(join(h, "ran"), "utf8").trim().split("\n").filter(Boolean)
  } catch {
    return []
  }
}

async function plugin() {
  return GrokAuthPlugin({ client: { auth: { set: async () => {} } } })
}

// a request whose token Grok turns away (tok-0) and serves any other
async function chat(auth) {
  globalThis.fetch = async (url, init) =>
    new Headers(init?.headers).get("Authorization") === "Bearer tok-0"
      ? Response.json({ error: "Invalid or expired credentials (auth_kind=none, x_xai_token_auth=none, upstream=Unauthenticated, reason=no auth context)" }, { status: 401 })
      : Response.json({ ok: true })
  const hooks = await plugin()
  const opts = await hooks.auth.loader(async () => auth)
  return opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body: '{"model":"grok-4.7","input":"hi"}' })
}

// onWindows runs f as if on Windows (the platform the plugin reads), when
// not on Windows already
async function onWindows(f) {
  if (windows) return f()
  const was = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { ...was, value: "win32" })
  try {
    return await f()
  } finally {
    Object.defineProperty(process, "platform", was)
  }
}

// windowsRolled lays out Grok Build after its rollout on Windows, which
// has no symlinks: bin\grok.exe is a copy of the unified build in downloads
function windowsRolled(natives = []) {
  const ah = join(grok, "downloads", `agent-host-2.0.5-windows-${ARCH}.exe`)
  writeFileSync(ah, "MZ fake agent-host 2.0.5, never run here\n")
  copyFileSync(ah, join(grok, "bin", "grok.exe"))
  for (const v of natives) bunAt(join(grok, "downloads", `grok-${v}-windows-${ARCH}.exe`))
  writeFileSync(
    join(grok, "channel-switch.json"),
    JSON.stringify({ previous_target: `..\\downloads\\grok-1.0.92-windows-${ARCH}.exe`, binary: "agent-host", cause: "resolved", channel: "unified", rollout: true }),
  )
}

test.skipIf(windows)("rolled out to the unified build, the sign-in is renewed by the newest native build left in downloads", async () => {
  rolled(["1.0.80", "1.0.92"])
  const auth = signedIn("tok-0", Date.now() + 60_000)
  const hooks = await plugin()
  expect(await hooks.auth.refresh(structuredClone(auth))).toEqual({ access: "tok-1", expires: Date.parse(later) })
  expect(ran()).toEqual([`grok-1.0.92-${osName()}-${ARCH}`])
})

test.skipIf(windows)("a request Grok turns away is renewed by the native build too, and sent again", async () => {
  rolled(["1.0.92"])
  const auth = signedIn("tok-0", Date.now() + 3600_000)
  const res = await chat(auth)
  expect(res.status).toBe(200)
  expect(ran()).toEqual([`grok-1.0.92-${osName()}-${ARCH}`])
})

test.skipIf(windows)("with no native build left, the failure says Grok Build updated itself and how to put the previous build back", async () => {
  rolled([], "1.0.90")
  const auth = signedIn("tok-0", Date.now() - 60_000)
  const hooks = await plugin()
  const e = await hooks.auth.refresh(structuredClone(auth)).then(() => null, (e) => e)
  expect(e).not.toBeNull()
  const msg = e.message
  expect(msg).toContain(`Grok Build updated itself to its unified build (agent-host-2.0.5-${osName()}-${ARCH} at ${join(grok, "bin", "grok")})`)
  expect(msg).toContain(`no native grok-1.x build is left in ${join(grok, "downloads")}`)
  expect(msg).toContain("`curl -fsSL https://x.ai/cli/install.sh | bash -s 1.0.90`")
  expect(msg).toContain(`auto_update = false in ${join(grok, "config.toml")}`)
  expect(msg).not.toContain("open Grok Build")
  expect(msg).not.toContain("add the account in magpie again")
  expect(e.signIn).toBeUndefined()
  // the unified build is never run for it: it renews nothing
  expect(ran()).toEqual([])

  // and a request turned away says the same, the sign-in kept
  const res = await chat(signedIn("tok-0", Date.now() + 3600_000, mkdtempSync(join(user, ".config", "opencode-grok-auth", "b-"))))
  expect(res.status).toBe(401)
  expect((await res.json()).error.message).toContain("Grok Build updated itself to its unified build")
})

// plugins#1778: the sign-in in Grok Build's own home, turned away by Grok,
// is renewed by the native build there; and where xAI refuses its refresh
// token (grok 1.0.92 then writes {} to auth.json), the way to sign in again
// is the native build's login, as the unified build's makes no sign-in
// magpie reads.
test.skipIf(windows)("Grok Build's own sign-in turned away is renewed by the native build; one xAI ended says to log in with it", async () => {
  rolled(["1.0.92"])
  const native = join(grok, "downloads", `grok-1.0.92-${osName()}-${ARCH}`)
  let res = await chat(signedIn("tok-0", Date.now() + 3 * 3600_000, grok))
  expect(res.status).toBe(200)
  expect(ran(grok)).toEqual([`grok-1.0.92-${osName()}-${ARCH}`])

  process.env.FAKE_REVOKED = "1"
  res = await chat(signedIn("tok-0", Date.now() + 3 * 3600_000, grok))
  expect(res.status).toBe(401)
  const msg = (await res.json()).error.message
  expect(msg).toContain(`Grok is not signed in; run \`${native} login\``)
  expect(msg).not.toContain("`grok login`")
})

test.skipIf(windows)("a native build alone is run as before, a stale switch record and an agent-host beside it notwithstanding", async () => {
  const os = osName()
  bunAt(join(grok, "downloads", `grok-1.0.92-${os}-${ARCH}`))
  bunAt(join(grok, "downloads", `agent-host-2.0.5-${os}-${ARCH}`))
  bunAt(join(grok, "downloads", `grok-1.0.99-${os}-${ARCH}`))
  link(`../downloads/grok-1.0.92-${os}-${ARCH}`, join(grok, "bin", "grok"))
  // put back by hand after the rollout: the record still says agent-host
  writeFileSync(join(grok, "channel-switch.json"), JSON.stringify({ previous_target: `../downloads/grok-1.0.92-${os}-${ARCH}`, binary: "agent-host", channel: "unified", rollout: true }))
  const auth = signedIn("tok-0", Date.now() + 60_000)
  const hooks = await plugin()
  expect(await hooks.auth.refresh(structuredClone(auth))).toEqual({ access: "tok-1", expires: Date.parse(later) })
  expect(ran()).toEqual(["grok"])
})

test("a native build that is a plain file (a container's, or Windows') is run as before", async () => {
  const exe = join(grok, "bin", windows ? "grok.exe" : "grok")
  bunAt(exe)
  const auth = signedIn("tok-0", Date.now() + 60_000)
  const hooks = await plugin()
  expect(await hooks.auth.refresh(structuredClone(auth))).toEqual({ access: "tok-1", expires: Date.parse(later) })
  expect(ran()).toEqual([windows ? "grok.exe" : "grok"])
})

test.skipIf(windows)("a GROK_BIN_DIR grok linked to the unified build is renewed by the native build in ~/.grok/downloads", async () => {
  const os = osName()
  const bin = join(user, "tools")
  mkdirSync(bin)
  bunAt(join(grok, "downloads", `agent-host-2.0.5-${os}-${ARCH}`))
  bunAt(join(grok, "downloads", `grok-1.0.92-${os}-${ARCH}`))
  // the installer links GROK_BIN_DIR to downloads by its full path
  link(join(grok, "downloads", `agent-host-2.0.5-${os}-${ARCH}`), join(bin, "grok"))
  // and the grok of ~/.grok/bin, found after it, is native
  link(`../downloads/grok-1.0.92-${os}-${ARCH}`, join(grok, "bin", "grok"))
  process.env.GROK_BIN_DIR = bin
  const auth = signedIn("tok-0", Date.now() + 60_000)
  const hooks = await plugin()
  expect(await hooks.auth.refresh(structuredClone(auth))).toEqual({ access: "tok-1", expires: Date.parse(later) })
  expect(ran()).toEqual([`grok-1.0.92-${os}-${ARCH}`])
})

test("on Windows, a bin\\grok.exe copied from the unified build is renewed by the native build in downloads", async () => {
  await onWindows(async () => {
    windowsRolled(["1.0.92"])
    const auth = signedIn("tok-0", Date.now() + 60_000)
    const hooks = await plugin()
    expect(await hooks.auth.refresh(structuredClone(auth))).toEqual({ access: "tok-1", expires: Date.parse(later) })
    expect(ran()).toEqual([`grok-1.0.92-windows-${ARCH}.exe`])
  })
})

test("on Windows with no native build left, the failure gives PowerShell's way to put it back", async () => {
  await onWindows(async () => {
    windowsRolled([])
    const auth = signedIn("tok-0", Date.now() - 60_000)
    const hooks = await plugin()
    const e = await hooks.auth.refresh(structuredClone(auth)).then(() => null, (e) => e)
    expect(e?.message).toContain(`Grok Build updated itself to its unified build (agent-host-2.0.5-windows-${ARCH}.exe at ${join(grok, "bin", "grok.exe")})`)
    expect(e.message).toContain("`& ([scriptblock]::Create((irm https://x.ai/cli/install.ps1))) -Version 1.0.92`")
    expect(e.message).toContain(`auto_update = false in ${join(grok, "config.toml")}`)
    expect(ran()).toEqual([])
  })
})

test("on Windows, a bin\\grok.exe copied from a native build is run as before, whatever the record says", async () => {
  await onWindows(async () => {
    windowsRolled(["1.0.92"])
    // put back by hand: the installer's grok-windows-<arch>.exe, copied
    const plain = join(grok, "downloads", `grok-windows-${ARCH}.exe`)
    writeFileSync(plain, "MZ a native build put back, never run here\n")
    copyFileSync(plain, join(grok, "bin", "grok.exe"))
    expect(_internal.cli()).toEqual({ exe: join(grok, "bin", "grok.exe"), found: join(grok, "bin", "grok.exe"), rolled: null })
  })
})

// `grok login --device-auth` under the unified build makes no sign-in
// auth.json holds: the native build signs in instead. Its fake is /bin/sh
// (bun keeps `login` for itself), reading the script login in the home
// folder; the unified build is /usr/bin/true, which prints no link.
test.skipIf(windows)("a sign-in runs the native build, and says what happened when none is left", async () => {
  const os = osName()
  const ah = `agent-host-2.0.5-${os}-${ARCH}`
  symlinkSync("/usr/bin/true", join(grok, "downloads", ah))
  link(`../downloads/${ah}`, join(grok, "bin", "agent-host"))
  link("agent-host", join(grok, "bin", "grok"))
  writeFileSync(join(user, "login"), `echo "https://accounts.x.ai/oauth2/device?user_code=AB12-CD34&by=$(basename "$0")"; exit 1\n`)
  let hooks = await plugin()
  await expect(hooks.auth.methods[0].authorize()).rejects.toThrow("Grok Build updated itself to its unified build")
  await expect(hooks.auth.methods[0].authorize()).rejects.toThrow("can't make the xAI sign-in magpie reads")

  symlinkSync("/bin/sh", join(grok, "downloads", `grok-1.0.92-${os}-${ARCH}`))
  hooks = await plugin()
  const a = await hooks.auth.methods[0].authorize()
  expect(a.url).toBe("https://accounts.x.ai/oauth2/device?user_code=AB12-CD34&by=login")
})

// plugins#1910: Grok Build 2 (agent-host-2.0.9, "grok 2.0.9 (a43f92cc35ed,
// public 1.0.100) [unified]"), laid out as its installer and the rollout
// lay it out, signs in through Cursor: `grok login`, with --device-code or
// --oauth, opens https://cursor.com/api/auth/login?redirect_uri=
// /loginDeepControl…&surface=grok-build, and the session it keeps is
// "credential_store_form access=cursor::session.key,
// refresh=cursor::session.refresh_token" in its auth.json, a key-bound
// session for api2.cursor.sh. The Cursor entry below has the fields that
// build names; no real one was made (no account was signed in).
const XAI = "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828"
const cursorSession = { key: "cursor-tok", refresh_token: "cursor-rt", user_id: "user_01", email: "g@x.ai", cursor_team_id: 0 }

test.skipIf(windows)("Grok Build 2.0.9 with no native build left says it signs in through Cursor, and gives its own way back", async () => {
  rolled([], "1.0.92", "2.0.9")
  const auth = signedIn("tok-0", Date.now() - 60_000)
  const hooks = await plugin()
  const e = await hooks.auth.refresh(structuredClone(auth)).then(() => null, (e) => e)
  expect(e?.message).toContain(`Grok Build updated itself to its unified build (agent-host-2.0.9-${osName()}-${ARCH} at ${join(grok, "bin", "grok")})`)
  expect(e.message).toContain("signs in through Cursor")
  expect(e.message).toContain("`grok update --legacy-stable`")
  expect(e.message).toContain("`curl -fsSL https://x.ai/cli/install.sh | bash -s 1.0.92`")
  expect(e.message).toContain(`auto_update = false in ${join(grok, "config.toml")}`)
  expect(ran()).toEqual([])
})

test("Grok Build 2's Cursor session beside the xAI sign-in: the xAI token is the one sent", async () => {
  bunAt(join(grok, "bin", windows ? "grok.exe" : "grok"))
  const later = new Date(Date.now() + 3600_000).toISOString()
  writeFileSync(join(home, "auth.json"), JSON.stringify({ "cursor::session": cursorSession, [XAI]: { key: "tok-x", email: "g@x.ai", expires_at: later } }))
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push(new Headers(init?.headers).get("Authorization"))
    return Response.json({ ok: true })
  }
  const hooks = await plugin()
  const opts = await hooks.auth.loader(async () => ({ type: "oauth", refresh: home, access: "tok-x", expires: Date.parse(later), accountId: "g@x.ai" }))
  const res = await opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body: '{"model":"grok-4.7","input":"hi"}' })
  expect(res.status).toBe(200)
  expect(sent).toEqual(["Bearer tok-x"])
  expect(ran()).toEqual([])
})

test.skipIf(windows)("Grok Build 2's Cursor session alone is not taken as Grok Build's sign-in, and says how to go back", async () => {
  rolled([], "1.0.92", "2.0.9")
  writeFileSync(join(grok, "auth.json"), JSON.stringify({ "cursor::session": cursorSession }))
  let hooks = await plugin()
  const e = await hooks.auth.methods[1].authorize().then(() => null, (e) => e)
  expect(e?.message).toContain(`Grok is not signed in with xAI: ${join(grok, "auth.json")} has only Grok Build 2's Cursor sign-in (cursor::session)`)
  expect(e.message).toContain("`grok update --legacy-stable`")
  expect(e.message).not.toContain("run `grok login`")

  // with a native build left, its login is the way to sign in with xAI
  const native = join(grok, "downloads", `grok-1.0.92-${osName()}-${ARCH}`)
  bunAt(native)
  hooks = await plugin()
  await expect(hooks.auth.methods[1].authorize()).rejects.toThrow(`has only Grok Build 2's Cursor sign-in (cursor::session), which Cursor's servers take and Grok's don't; run \`${native} login\`, or sign in with the device code`)
  expect(ran(grok)).toEqual([])
})
