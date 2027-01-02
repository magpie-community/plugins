// agy-tui installs agy where the machine has none (tmr11235 on X: magpie in
// Docker said "agy CLI not found" and left the user to install it in the
// container): magpie's sign-in through auth.cli, and any hook that needs
// agy and finds none. A local server stands in for Antigravity's manifests
// and downloads; nothing here reaches the network. Each probe runs in a bun
// process of its own, with a HOME and PATH that hold no agy.
import { afterAll, beforeAll, beforeEach, expect, test, setDefaultTimeout } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { installAgy } from "./install.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

const unix = process.platform !== "win32"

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

// the agy a release holds: says its version, refuses everything else
const script = (version) => Buffer.from(`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "agy ${version}"; exit 0; fi\necho "not in this test" >&2\nexit 1\n`)

let server
let manifest = null
const files = new Map()
let root

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.startsWith("/manifests/")) {
        return manifest ? Response.json({ ...manifest, url: `http://127.0.0.1:${server.port}${manifest.url}` }) : new Response("down", { status: 503 })
      }
      const body = files.get(url.pathname)
      return body ? new Response(body) : new Response("no", { status: 404 })
    },
  })
})

afterAll(() => server.stop(true))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-install-"))
  manifest = null
  files.clear()
})

function release(version) {
  const body = tar([["antigravity", script(version)]])
  files.set(`/r/${version}.tar.gz`, body)
  manifest = { version, url: `/r/${version}.tar.gz`, sha512: createHash("sha512").update(body).digest("hex") }
}

test.if(unix)("installAgy says how far the download is", async () => {
  release("1.5.30")
  process.env.AGY_BRIDGE_INSTALL_BASE = `http://127.0.0.1:${server.port}/manifests/`
  try {
    const seen = []
    const bin = path.join(root, "own", "agy")
    expect(await installAgy({ bin, platform: "linux_amd64", progress: (done, total) => seen.push([done, total]) })).toBe("1.5.30")
    const size = files.get("/r/1.5.30.tar.gz").length
    expect(seen[0]).toEqual([0, size])
    expect(seen.at(-1)).toEqual([size, size])
    expect(fs.existsSync(bin)).toBe(true)
  } finally {
    delete process.env.AGY_BRIDGE_INSTALL_BASE
  }
})

// probe loads the plugin in a process whose HOME and PATH hold no agy and
// runs body (the hooks are `auth`), printing what it returns.
async function probe(body) {
  const home = path.join(root, "home")
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(root, "probe.mjs")
  fs.writeFileSync(file, `
const { default: plugin } = await import(${JSON.stringify(path.join(import.meta.dir, "index.mjs"))})
const { auth } = await plugin.server({ client: null, directory: ${JSON.stringify(root)} })
const out = await (async () => { ${body} })()
console.log(JSON.stringify(out))
process.exit(0)
`)
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, ".local", "share"), XDG_STATE_HOME: path.join(home, ".local", "state"), PATH: "/usr/bin:/bin", AGY_BRIDGE_INSTALL_BASE: `http://127.0.0.1:${server.port}/manifests/` }
  delete env.AGY_PATH
  // not spawnSync: the manifest server answers from this process
  const child = Bun.spawn({ cmd: [process.execPath, file], env, stdout: "pipe", stderr: "pipe", timeout: 60_000 })
  const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) console.error(text + err)
  expect(code).toBe(0)
  return { out: JSON.parse(text.trim().split("\n").pop()), own: path.join(home, ".local", "share", "magpie-agy-cli", "agy") }
}

test.if(unix)("magpie's sign-in installs agy first where the machine has none, and says how far it is", async () => {
  release("1.5.30")
  const { out, own } = await probe(`
    if (!auth.cli || typeof auth.cli.install !== "function") return { hook: false }
    const seen = []
    const before = await auth.cli.installed()
    const install = await auth.cli.install({ progress: (done, total) => seen.push([done, total]) }).then(() => "ok", (e) => e.message)
    return { hook: true, name: auth.cli.name, manual: auth.cli.manual, before, install, after: await auth.cli.installed(), last: seen.at(-1) }
  `)
  expect(out.hook).toBe(true)
  expect(out.name).toBe("Antigravity CLI")
  expect(out.manual).toContain("https://antigravity.google/cli/install.sh")
  expect(out.before).toBe(false)
  expect(out.install).toBe("ok")
  expect(out.after).toBe(true)
  const size = files.get("/r/1.5.30.tar.gz").length
  expect(out.last).toEqual([size, size])
  expect(fs.existsSync(own)).toBe(true)
}, 70_000)

test.if(unix)("a sign-in that meets no agy installs it on the spot (OpenCode, an older magpie)", async () => {
  release("1.5.30")
  const { out, own } = await probe(`
    const google = auth.methods.find((m) => m.label === "Sign in with Google")
    const r = await google.authorize()
    return { type: r.type, error: r.error || "" }
  `)
  // the installed agy ran: its sign-in is what failed, not finding agy
  expect(fs.existsSync(own)).toBe(true)
  expect(out.error).not.toContain("agy CLI not found")
}, 70_000)

test.if(unix)("when the install fails, the sign-in says why and what to run", async () => {
  manifest = null
  const { out, own } = await probe(`
    const google = auth.methods.find((m) => m.label === "Sign in with Google")
    return await google.authorize()
  `)
  expect(out.type).toBe("failed")
  expect(out.error).toContain("installing it failed")
  expect(out.error).toContain("503")
  expect(out.error).toContain("curl -fsSL https://antigravity.google/cli/install.sh | bash")
  expect(fs.existsSync(own)).toBe(false)
}, 70_000)
