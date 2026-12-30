// agy-tui's sign-in brings agy itself where the machine has none (#2667):
// a magpie in a container has no agy and no shell to run Google's installer
// in, so the sign-in has to fetch one, the way agy-cli does (install.mjs,
// which magpie's sign-in runs through auth.cli). Checked here without the
// network: a local server stands in for Antigravity's manifests and
// downloads, and the agy it serves is a fake built for this machine (a shell
// script, or an exe Bun compiles). Each probe runs in a bun process of its
// own, with a HOME and a PATH that hold no agy — or, for the second test,
// one that holds only the fake.
import { afterAll, beforeAll, beforeEach, expect, test, setDefaultTimeout } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

const unix = process.platform !== "win32"
const VERSION = "1.5.30"

// the agy a release holds: says its version, refuses everything else
const SH = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "agy ${VERSION}"; exit 0; fi
echo "not in this test" >&2
exit 1
`
const JS = `if (process.argv[2] === "--version") { console.log("agy ${VERSION}"); process.exit(0) }
console.error("not in this test")
process.exit(1)
`
// the .cmd a Windows PATH holds (the shim an npm install leaves)
const CMD = `@echo off
if "%1"=="--version" (
  echo agy ${VERSION}
  exit /b 0
)
echo not in this test 1>&2
exit /b 1
`

// tar builds a ustar archive of [name, bytes] entries.
function tar(entries) {
  const blocks = []
  for (const [name, data] of entries) {
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write("0000755\0", 100)
    header.write("0000000\0", 108)
    header.write("0000000\0", 116)
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124)
    header.write("00000000000\0", 136)
    header.write("        ", 148)
    header.write("0", 156)
    header.write("ustar\0", 257)
    header.write("00", 263)
    let sum = 0
    for (const b of header) sum += b
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148)
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

// release is the agy the server serves: the binary itself on Windows, a
// tar.gz holding it as `antigravity` on Unix (what Antigravity's own
// installer downloads). Built in the test that needs it, so the compile it
// takes on Windows is under that test's own timeout.
async function fakeRelease() {
  if (unix) return { body: tar([["antigravity", Buffer.from(SH)]]), name: `${VERSION}.tar.gz` }
  // a Windows release is the exe itself; Bun compiles one that says its
  // version, so the install's own --version check can run it. The compiled
  // one is kept under its own hash: Windows scans every new executable it
  // sees, and a fresh one costs a run a minute.
  const dir = path.join(os.tmpdir(), "agy-tui-fake")
  const exe = path.join(dir, `agy-${createHash("sha256").update(JS).digest("hex").slice(0, 12)}.exe`)
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(dir, { recursive: true })
    const src = path.join(dir, "fake.js")
    fs.writeFileSync(src, JS)
    // out of the checkout: the compile writes its own folder where it runs
    const built = Bun.spawnSync({ cmd: [process.execPath, "build", "--compile", "--outfile", exe, src], cwd: dir })
    expect(built.exitCode).toBe(0)
  }
  return { body: fs.readFileSync(exe), name: `${VERSION}.exe` }
}

let server
let manifest = null
let body = null
// asked is every path the server was asked for: an install shows up here
const asked = []
let root

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      asked.push(url.pathname)
      if (url.pathname.startsWith("/manifests/")) {
        return manifest ? Response.json({ ...manifest, url: `http://127.0.0.1:${server.port}${manifest.url}` }) : new Response("down", { status: 503 })
      }
      if (manifest && url.pathname === manifest.url) return new Response(body)
      return new Response("no", { status: 404 })
    },
  })
})

afterAll(() => server.stop(true))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-signin-"))
  manifest = null
  body = null
  asked.length = 0
})

// OURS are the names a probe's own home and agy are found by. Windows keeps
// PATH and Path apart and the child takes the first spelling it finds, so
// every one of them goes before the probe's own is set.
const OURS = /^(path|home|userprofile|localappdata|xdg_data_home|xdg_state_home|agy_path|agy_bridge_install_base)$/i

// homeEnv is the environment a probe runs in: a home of its own, so the
// real one is never read, and a PATH with no agy in it.
function homeEnv(home) {
  const data = path.join(home, ".local", "share")
  const state = path.join(home, ".local", "state")
  if (unix) return { HOME: home, XDG_DATA_HOME: data, XDG_STATE_HOME: state, PATH: "/usr/bin:/bin" }
  const local = path.join(home, "AppData", "Local")
  return { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, XDG_DATA_HOME: data, XDG_STATE_HOME: state, PATH: `${local};${process.env.SystemRoot}\\System32` }
}

// ownPath is where the plugin keeps the agy it installed: its own folder
// under the data folder, on the volume in magpie's container.
function ownPath(home) {
  if (unix) return path.join(home, ".local", "share", "magpie-agy-cli", "agy")
  return path.join(home, "AppData", "Local", "magpie-agy-cli", "agy.exe")
}

// probe loads the plugin in a process whose HOME and PATH hold no agy and
// runs body (the hooks are `auth`), printing what it returns and the agy
// that process would have found.
async function probe(body, { search = null } = {}) {
  const home = path.join(root, "home")
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(root, "probe.mjs")
  fs.writeFileSync(file, `
const mod = await import(${JSON.stringify(path.join(import.meta.dir, "index.mjs"))})
const { default: plugin } = mod
const { auth } = await plugin.server({ client: null, directory: ${JSON.stringify(root)} })
const had = mod.findAgy()
const out = await (async () => { ${body} })()
console.log(JSON.stringify({ had, ...out }))
process.exit(0)
`)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (OURS.test(key)) delete env[key]
  Object.assign(env, homeEnv(home), { AGY_BRIDGE_INSTALL_BASE: `http://127.0.0.1:${server.port}/manifests/` })
  if (search) env.PATH = search
  // not spawnSync: the manifest server answers from this process
  const child = Bun.spawn({ cmd: [process.execPath, file], env, stdout: "pipe", stderr: "pipe", timeout: 180_000 })
  const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) console.error(text + err)
  expect(code).toBe(0)
  return { out: JSON.parse(text.trim().split("\n").pop()), home }
}

// signIn is the sign-in the magpie UI shows: "Sign in with Google".
const signIn = `
  const google = auth.methods.find((m) => m.label === "Sign in with Google")
  const r = await google.authorize()
  return { type: r.type, error: r.error || "" }
`

test("a machine with no agy: the sign-in installs one, the way agy-cli does", async () => {
  const release = await fakeRelease()
  body = release.body
  manifest = { version: VERSION, url: `/r/${release.name}`, sha512: createHash("sha512").update(release.body).digest("hex") }
  const { out, home } = await probe(signIn)
  // the machine has no agy: that is what the sign-in has to answer
  expect(out.had).toBeNull()
  // the manifest was asked for: the install ran
  expect(asked.some((p) => /^\/manifests\/(?:linux|darwin|windows)_/.test(p))).toBe(true)
  // the agy it installed is the plugin's own copy, in the data folder
  expect(fs.existsSync(ownPath(home))).toBe(true)
  // the sign-in went on to that agy, and failed on its own sign-in, not on
  // finding agy
  expect(out.error).not.toContain("agy CLI not found")
  expect(out.error).toContain("not in this test")
}, 180_000)

test("a machine with an agy: the sign-in does not install one", async () => {
  // the agy the machine has, on its PATH
  const bin = path.join(root, "bin")
  fs.mkdirSync(bin, { recursive: true })
  if (unix) fs.writeFileSync(path.join(bin, "agy"), SH, { mode: 0o755 })
  else fs.writeFileSync(path.join(bin, "agy.cmd"), CMD)
  const search = unix ? bin : `${bin};${process.env.SystemRoot}\\System32`
  const { out } = await probe(signIn, { search })
  // the agy the machine has is the one that runs
  expect(out.had).toBe(path.join(bin, unix ? "agy" : "agy.cmd"))
  // nothing was downloaded: the agy the machine has is the one that runs
  expect(asked).toEqual([])
  expect(out.error).not.toContain("installing it failed")
  expect(out.error).toContain("not in this test")
}, 180_000)

// the first step says the plugin installs agy where the machine has none:
// the step a new Docker user could not get past before (#2667)
const STEP = {
  "README.en.md": "signing in installs one for you",
  "README.md": "登录时会替你装一份",
}

test("the README says the sign-in installs agy where the machine has none (#2667)", () => {
  for (const [name, says] of Object.entries(STEP)) {
    const readme = fs.readFileSync(path.join(import.meta.dir, name), "utf8")
    const step = readme.split("\n").find((line) => line.startsWith("1. "))
    expect(step).toBeDefined()
    expect(step).toContain(says)
    // and where the plugin keeps the agy it installs, and which version it
    // needs
    expect(step).toContain("magpie-agy-cli")
    expect(step).toContain("1.5.19")
  }
})
