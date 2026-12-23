// The plugin installs OpenCode where the machine has none (tmr11235 on X:
// magpie in Docker said "opencode CLI not found" and left the user to
// install it in the container). A local server stands in for the npm
// registry; nothing here reaches the network. The plugin-level checks run
// in a process of their own, with a HOME and PATH that hold no opencode.
import { after, before, beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { installOpencode, opencodeTarget, OPENCODE_VERSION, ownOpencodePath, registry } from "../lib/install.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const unix = process.platform !== "win32"

// tgz builds an npm-style tarball of [name, bytes] entries.
function tgz(entries) {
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

const fakeOpencode = (said = OPENCODE_VERSION) => Buffer.from(`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${said}"; exit 0; fi\necho "not in this test" >&2\nexit 1\n`)
const integrity = (b) => createHash("sha512").update(b).digest("base64")

let server
let base
const files = new Map()
const asked = []
let root

before(async () => {
  server = http.createServer((req, res) => {
    asked.push(req.url)
    const body = files.get(req.url)
    if (!body) {
      res.writeHead(404).end("no")
      return
    }
    res.writeHead(200, { "content-length": body.length }).end(body)
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => server.close())

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-install-"))
  files.clear()
  asked.length = 0
})

function publish(target, body) {
  const url = `/@opencode/cli-${target}/-/cli-${target}-${OPENCODE_VERSION}.tgz`
  files.set(url, body)
  return url
}

describe("lib/install.mjs", () => {
  it("names each machine as OpenCode's installer does", () => {
    assert.equal(opencodeTarget("linux", "x64", { musl: false, hasAvx2: true }), "linux-x64")
    assert.equal(opencodeTarget("linux", "x64", { musl: false, hasAvx2: false }), "linux-x64-baseline")
    assert.equal(opencodeTarget("linux", "x64", { musl: true, hasAvx2: false }), "linux-x64-baseline-musl")
    assert.equal(opencodeTarget("linux", "arm64", { musl: true }), "linux-arm64-musl")
    assert.equal(opencodeTarget("darwin", "arm64", { musl: false }), "darwin-arm64")
    assert.equal(opencodeTarget("win32", "x64", { musl: false, hasAvx2: null }), "windows-x64")
    assert.equal(opencodeTarget("win32", "arm64", { musl: false }), "windows-arm64")
    assert.equal(opencodeTarget("linux", "ia32", { musl: false }), null)
    assert.equal(opencodeTarget("freebsd", "x64", { musl: false }), null)
  })

  it("installs into a folder of its own, on magpie's Docker volume there", () => {
    assert.equal(ownOpencodePath({ XDG_DATA_HOME: "/config/data" }, "/config/home", "linux"), "/config/data/magpie-opencode/opencode")
    assert.equal(ownOpencodePath({}, "/home/u", "linux"), "/home/u/.local/share/magpie-opencode/opencode")
    assert.equal(ownOpencodePath({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "C:\\Users\\u", "win32"), "C:\\Users\\u\\AppData\\Local\\magpie-opencode\\opencode.exe")
  })

  it("reads the user's npm registry, but only an http(s) one", () => {
    assert.equal(registry({}), "https://registry.npmjs.org")
    assert.equal(registry({ npm_config_registry: "https://registry.npmmirror.com/" }), "https://registry.npmmirror.com")
    assert.equal(registry({ npm_config_registry: "file:///x" }), "https://registry.npmjs.org")
  })

  it("a download that isn't the pinned one is refused and nothing is installed", { skip: !unix }, async () => {
    publish("linux-x64", tgz([["package/bin/opencode", fakeOpencode()]]))
    const bin = path.join(root, "own", "opencode")
    await assert.rejects(installOpencode({ bin, target: "linux-x64", env: { OPENCODE_BRIDGE_INSTALL_BASE: base } }), /doesn't match the checksum npm gives for @opencode\/cli-linux-x64@/)
    assert.equal(fs.existsSync(bin), false)
    assert.deepEqual(fs.readdirSync(path.dirname(bin)), [])
  })

  it("installs the binary, says how far it is, and shares one install between callers", { skip: !unix }, async () => {
    const body = tgz([["package/package.json", Buffer.from("{}")], ["package/bin/opencode", fakeOpencode()]])
    publish("linux-x64", body)
    const env = { OPENCODE_BRIDGE_INSTALL_BASE: base, OPENCODE_BRIDGE_INSTALL_INTEGRITY: integrity(body) }
    const bin = path.join(root, "own", "opencode")
    const seen = []
    const [a, b] = await Promise.all([
      installOpencode({ bin, target: "linux-x64", env, progress: (done, total) => seen.push([done, total]) }),
      installOpencode({ bin, target: "linux-x64", env }),
    ])
    assert.equal(a, OPENCODE_VERSION)
    assert.equal(b, OPENCODE_VERSION)
    assert.equal(asked.length, 1)
    assert.deepEqual(seen[0], [0, body.length])
    assert.deepEqual(seen.at(-1), [body.length, body.length])
    assert.equal(fs.readFileSync(bin, "utf8"), fakeOpencode().toString())
    assert.equal(fs.readFileSync(bin + ".version", "utf8").trim(), OPENCODE_VERSION)
  })

  it("an x64 build that doesn't run here is followed by the baseline build", { skip: !unix }, async () => {
    const broken = tgz([["package/bin/opencode", Buffer.from("#!/bin/sh\necho 'Illegal instruction' >&2\nexit 132\n")]])
    const good = tgz([["package/bin/opencode", fakeOpencode()]])
    publish("linux-x64", broken)
    publish("linux-x64-baseline", good)
    // one integrity for both: the tests' server names one
    const bin = path.join(root, "own", "opencode")
    const env = { OPENCODE_BRIDGE_INSTALL_BASE: base, OPENCODE_BRIDGE_INSTALL_INTEGRITY: integrity(broken) }
    await assert.rejects(installOpencode({ bin, target: "linux-x64", env }), /doesn't match the checksum/)
    assert.ok(asked.some((u) => u.includes("cli-linux-x64-baseline")), "the baseline build was asked for")
    publish("linux-x64-baseline", broken)
    await assert.rejects(installOpencode({ bin, target: "linux-x64", env }), /doesn't run here \(Illegal instruction\)/)
    assert.equal(fs.existsSync(bin), false)
  })
})

// probe loads the plugin in a process whose HOME and PATH hold no opencode
// and runs body (the plugin's hooks are `plugin`), printing what it returns.
function probe(body, env = {}) {
  const home = path.join(root, "home")
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(root, "probe.mjs")
  fs.writeFileSync(file, `
const { OpencodeAcpBridgePlugin } = await import(${JSON.stringify(path.join(here, "..", "index.mjs"))})
const plugin = await OpencodeAcpBridgePlugin()
const out = await (async () => { ${body} })()
console.log(JSON.stringify(out))
process.exit(0)
`)
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, ".local", "share"), OPENCODE_ACP_STATE_DIR: path.join(home, "state"), PATH: "/usr/bin:/bin", OPENCODE_ACP_NO_SYSTEM_BIN: "1", OPENCODE_BRIDGE_INSTALL_BASE: base, ...env }
  delete childEnv.OPENCODE_ACP_BIN
  delete childEnv.OPENCODE_BIN
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { err += d })
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`probe exited ${code}: ${out}${err}`))
      resolve({ out: JSON.parse(out.trim().split("\n").pop()), own: path.join(home, ".local", "share", "magpie-opencode", "opencode") })
    })
  })
}

describe("the plugin with no opencode on the machine", { skip: !unix }, () => {
  it("magpie's sign-in installs OpenCode first, and says how far it is", { timeout: 60_000 }, async () => {
    const target = opencodeTarget()
    if (!target) return
    const body = tgz([["package/bin/opencode", fakeOpencode()]])
    publish(target, body)
    const { out, own } = await probe(`
      const cli = plugin.auth.cli
      if (typeof cli?.install !== "function") return { hook: false }
      const seen = []
      const before = cli.installed()
      const install = await cli.install({ progress: (done, total) => seen.push([done, total]) }).then(() => "ok", (e) => e.message)
      return { hook: true, name: cli.name, manual: cli.manual, before, install, after: cli.installed(), last: seen.at(-1) }
    `, { OPENCODE_BRIDGE_INSTALL_INTEGRITY: integrity(body) })
    assert.equal(out.hook, true)
    assert.equal(out.name, "OpenCode")
    assert.match(out.manual, /opencode\.ai\/install/)
    assert.equal(out.before, false)
    assert.equal(out.install, "ok")
    assert.equal(out.after, true)
    assert.deepEqual(out.last, [body.length, body.length])
    assert.ok(fs.existsSync(own))
  })

  it("a sign-in that can't install it says why and what to run", { timeout: 60_000 }, async () => {
    const { out, own } = await probe(`
      const google = plugin.auth.methods[0]
      const r = await google.authorize({}, {})
      return { instructions: r.instructions, failed: await r.callback() }
    `)
    assert.match(out.instructions, /installing it failed/)
    assert.match(out.instructions, /404/)
    assert.match(out.instructions, /curl -fsSL https:\/\/opencode\.ai\/install \| bash/)
    assert.equal(out.failed.type, "failed")
    assert.equal(fs.existsSync(own), false)
  })
})
