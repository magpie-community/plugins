// An agy before 1.5.0 has no `agy acp --login`: it takes "acp" for a prompt
// and exits. magpie's sign-in showed agy's complaint ("登录未完成 / the
// sign-in failed: agy exited before printing a sign-in link: Prompts are read
// only from …", wangmaoning on X, an Intel Mac). It says now which agy, what
// it needs and what to run, and magpie's sign-in brings such an agy up first.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { startLogin } from "./login.mjs"
import { freshenAgy, outdatedAgy, pickAgy } from "./install.mjs"
import { MIN_AGY_VERSION } from "./agy-version.mjs"

const unix = process.platform !== "win32"

// what agy 1.4.x says to `agy acp --login`, word for word
const OLD_AGY_SAYS = [
  'Error: unexpected argument "acp".',
  "Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.",
]

let root
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-old-"))
})

function agyScript(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

// oldAgy is agy at version: --version says it, acp is a stray argument
function oldAgy(file, version, extra = "") {
  return agyScript(file, `${extra}
if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi
${OLD_AGY_SAYS.map((line) => `echo '${line}' >&2`).join("\n")}
exit 2`)
}

test.if(unix)("an agy with no acp says what to run, not that it ignored an argument", async () => {
  const agy = oldAgy(path.join(root, "agy"), "1.4.3")
  const r = await startLogin(agy, { startMs: 10_000 })
  expect(r.url).toBeUndefined()
  expect(r.error).not.toContain("Prompts are read only from")
  expect(r.error).not.toContain("agy exited before printing a sign-in link")
  expect(r.error).toContain(`this agy (${agy})`)
  expect(r.error).toContain('"agy update"')
  expect(r.error).toContain(`agy ${MIN_AGY_VERSION} or newer`)
  expect(r.error).toContain("agy 1.5.0")
})

test.if(unix)("an agy too old for the plugin is outdated; one it runs, or one that can't be asked, isn't", async () => {
  expect(await outdatedAgy(oldAgy(path.join(root, "a", "agy"), "1.4.3"))).toEqual({ version: "1.4.3" })
  // an agy older than its own --version turns the flag down
  expect(await outdatedAgy(agyScript(path.join(root, "b", "agy"), `echo 'Error: unexpected argument "--version".' >&2; exit 2`))).toEqual({ version: "" })
  // one that says nothing, or fails some other way, isn't known to be old
  expect(await outdatedAgy(agyScript(path.join(root, "d", "agy"), "exit 0"))).toBeNull()
  expect(await outdatedAgy(agyScript(path.join(root, "e", "agy"), "echo 'Error: no space left on device' >&2; exit 1"))).toBeNull()
  expect(await outdatedAgy(oldAgy(path.join(root, "c", "agy"), MIN_AGY_VERSION))).toBeNull()
  expect(await outdatedAgy(path.join(root, "gone", "agy"))).toBeNull()
})

test.if(unix)("agy update brings an old agy up in place, with its updates on", async () => {
  const agy = path.join(root, "bin", "agy")
  const seen = path.join(root, "update-env")
  // `agy update` rewrites agy as the newer one, as agy's updater does
  oldAgy(agy, "1.4.3", `if [ "$1" = "update" ]; then
  echo "\${AGY_CLI_DISABLE_AUTO_UPDATE:-unset}" > '${seen}'
  printf '#!/bin/sh\\necho 1.5.22\\n' > "$0.new" && chmod 755 "$0.new" && mv "$0.new" "$0"
  exit 0
fi`)
  const own = path.join(root, "own", "agy")
  expect(await freshenAgy(agy, { own, env: {} })).toBe("updated")
  expect(fs.readFileSync(seen, "utf8").trim()).toBe("unset")
  expect(await outdatedAgy(agy)).toBeNull()
  expect(fs.existsSync(own)).toBe(false)
  expect(pickAgy(agy, own)).toBe(agy)
})

// a local manifest server, as install.test.mjs has
let server
let manifest = null
const files = new Map()
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.startsWith("/manifests/")) {
        return manifest ? Response.json({ ...manifest, url: `http://127.0.0.1:${server.port}${manifest.url}` }) : new Response("no", { status: 404 })
      }
      const body = files.get(url.pathname)
      return body ? new Response(body) : new Response("no", { status: 404 })
    },
  })
  process.env.AGY_BRIDGE_INSTALL_BASE = `http://127.0.0.1:${server.port}/manifests/`
})
afterAll(() => {
  server.stop(true)
  delete process.env.AGY_BRIDGE_INSTALL_BASE
})

function tar(name, data) {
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
  return gzipSync(Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512), Buffer.alloc(1024)]))
}

function release(version) {
  const body = tar("antigravity", Buffer.from(`#!/bin/sh\necho "agy ${version}"\n`))
  files.set(`/r/${version}.tar.gz`, body)
  manifest = { version, url: `/r/${version}.tar.gz`, sha512: createHash("sha512").update(body).digest("hex") }
}

test.if(unix)("an old agy that won't update is run from the plugin's own copy instead", async () => {
  release("1.5.22")
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.4.3", `if [ "$1" = "update" ]; then echo "Error: failed to check for updates: no network" >&2; exit 1; fi`)
  const own = path.join(root, "own", "agy")
  expect(await freshenAgy(agy, { own, env: {} })).toBe("installed")
  expect(await outdatedAgy(own)).toBeNull()
  expect(pickAgy(agy, own)).toBe(own)
  // the user's agy stays as it is
  expect(await outdatedAgy(agy)).toEqual({ version: "1.4.3" })
})

test.if(unix)("with agy's updates turned off, the old agy isn't updated; the plugin's own copy is installed", async () => {
  release("1.5.22")
  const touched = path.join(root, "updated")
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.4.3", `if [ "$1" = "update" ]; then touch '${touched}'; exit 0; fi`)
  const own = path.join(root, "own", "agy")
  expect(await freshenAgy(agy, { own, env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } })).toBe("installed")
  expect(fs.existsSync(touched)).toBe(false)
  expect(pickAgy(agy, own)).toBe(own)
})

test.if(unix)("when neither works it says which agy, what it needs and what to run", async () => {
  manifest = null
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.4.3", `if [ "$1" = "update" ]; then echo "Error: failed to check for updates: no network" >&2; exit 1; fi`)
  const own = path.join(root, "own", "agy")
  const error = await freshenAgy(agy, { own, env: {} }).catch((e) => e)
  expect(error).toBeInstanceOf(Error)
  expect(error.message).toContain(`agy 1.4.3 (${agy})`)
  expect(error.message).toContain(`agy ${MIN_AGY_VERSION} or newer`)
  expect(error.message).toContain("failed to check for updates: no network")
  expect(error.message).toContain('Run "agy update" in a terminal')
  expect(pickAgy(agy, own)).toBe(agy)
})

test.if(unix)("an agy the plugin runs is left alone", async () => {
  const touched = path.join(root, "updated")
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.5.22", `if [ "$1" = "update" ]; then touch '${touched}'; exit 0; fi`)
  expect(await freshenAgy(agy, { own: path.join(root, "own", "agy"), env: {} })).toBe("current")
  expect(fs.existsSync(touched)).toBe(false)
})

// magpie asks auth.cli before a sign-in, and installs when it says no: an
// old agy is not installed as far as the sign-in goes, the install brings it
// up, and a sign-in that still meets one says what to run. In a bun process
// of its own: the plugin keeps the agy it found for the process.
async function signInProbe(env) {
  const probe = path.join(root, "probe.mjs")
  fs.writeFileSync(probe, `
const { default: plugin } = await import(${JSON.stringify(path.join(import.meta.dir, "index.mjs"))})
const { auth } = await plugin.server({ client: null, directory: ${JSON.stringify(root)} }, {})
const google = auth.methods.find((m) => m.label === "Sign in with Google")
const out = { before: await auth.cli.installed(), refused: await google.authorize() }
out.install = await auth.cli.install({}).then(() => "ok", (e) => e.message)
out.after = await auth.cli.installed()
console.log(JSON.stringify(out))
process.exit(0)
`)
  const childEnv = { ...process.env, ...env, AGY_BRIDGE_STORED_SIGNIN: "skip" }
  if (!env.AGY_PATH) delete childEnv.AGY_PATH
  // not spawnSync: the manifest server answers from this process
  const child = Bun.spawn({
    cmd: [process.execPath, probe],
    env: childEnv,
    stdout: "pipe", stderr: "pipe", timeout: 60_000,
  })
  const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) console.error(text + err)
  expect(code).toBe(0)
  return JSON.parse(text.trim().split("\n").pop())
}

const failingUpdate = `if [ "$1" = "update" ]; then echo "Error: failed to check for updates: no network" >&2; exit 1; fi`

test.if(unix)("magpie's sign-in brings an old agy up first, and refuses one it couldn't", async () => {
  release("1.5.22")
  const home = path.join(root, "home")
  fs.mkdirSync(home)
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.4.3", failingUpdate)
  const out = await signInProbe({ HOME: home, XDG_DATA_HOME: path.join(home, ".local", "share"), PATH: `${path.dirname(agy)}:/usr/bin:/bin` })
  expect(out.before).toBe(false)
  expect(out.refused.type).toBe("failed")
  expect(out.refused.error).toContain(`agy 1.4.3 (${agy})`)
  expect(out.refused.error).toContain('Run "agy update"')
  expect(out.install).toBe("ok")
  expect(out.after).toBe(true)
  expect(fs.existsSync(path.join(home, ".local", "share", "magpie-agy-cli", "agy"))).toBe(true)
}, 70_000)

test.if(unix)("the agy the user named in AGY_PATH is never swapped for the plugin's copy", async () => {
  release("1.5.22")
  const home = path.join(root, "home")
  fs.mkdirSync(home)
  const agy = oldAgy(path.join(root, "bin", "agy"), "1.4.3", failingUpdate)
  const out = await signInProbe({ HOME: home, XDG_DATA_HOME: path.join(home, ".local", "share"), AGY_PATH: agy })
  expect(out.before).toBe(false)
  expect(out.install).toContain(`agy 1.4.3 (${agy})`)
  expect(out.install).toContain("failed to check for updates: no network")
  expect(out.after).toBe(false)
  expect(fs.existsSync(path.join(home, ".local", "share", "magpie-agy-cli", "agy"))).toBe(false)
}, 70_000)

// An agy the user installs while magpie runs, where the search finds one
// first (agy's installer makes ~/.local/bin), is the one run from then on,
// not the older one found before it (AnderLu29 on X: agy updated, magpie
// still ran and reported the old one until it was restarted). In a bun
// process of its own, as magpie's plugin host runs it.
test.if(unix)("a newer agy installed ahead of the one found is used without a restart", async () => {
  const home = path.join(root, "home")
  fs.mkdirSync(home)
  oldAgy(path.join(home, ".gemini", "bin", "agy"), "1.4.3")
  const fresh = path.join(home, ".local", "bin", "agy")
  const probe = path.join(root, "found.mjs")
  fs.writeFileSync(probe, `
import fs from "node:fs"
const { default: plugin } = await import(${JSON.stringify(path.join(import.meta.dir, "index.mjs"))})
const { auth } = await plugin.server({ client: null, directory: ${JSON.stringify(root)} }, {})
const out = { before: await auth.cli.installed() }
fs.mkdirSync(${JSON.stringify(path.dirname(fresh))}, { recursive: true })
fs.writeFileSync(${JSON.stringify(fresh)}, "#!/bin/sh\\nif [ \\"$1\\" = \\"--version\\" ]; then echo ${MIN_AGY_VERSION}; exit 0; fi\\nexit 2\\n", { mode: 0o755 })
out.after = await auth.cli.installed()
console.log(JSON.stringify(out))
process.exit(0)
`)
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, ".local", "share"), PATH: "/usr/bin:/bin", AGY_BRIDGE_STORED_SIGNIN: "skip" }
  delete env.AGY_PATH
  const child = Bun.spawn({ cmd: [process.execPath, probe], env, stdout: "pipe", stderr: "pipe", timeout: 60_000 })
  const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) console.error(text + err)
  expect(code).toBe(0)
  expect(JSON.parse(text.trim().split("\n").pop())).toEqual({ before: false, after: true })
}, 70_000)
