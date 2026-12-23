// Installs OpenCode where the machine has none (tmr11235 on X: magpie in
// Docker said "opencode CLI not found" and left the user to install it in
// the container), the way OpenCode's own installer does
// (https://opencode.ai/install): the @opencode/cli-<target> package from
// the npm registry, whose tarball holds the binary at package/bin/opencode.
// The version is pinned here with npm's sha512 for every target, so a
// mirror (npm_config_registry) can serve it but can't change it. It goes
// into the plugin's own folder (ownOpencodePath), which only this file
// writes, never over an opencode the user installed; findOpencodeCli looks
// there last, so the user's own opencode wins. Not done: putting it on the
// user's PATH, which the official installer does.
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createGunzip } from "node:zlib"

// OpenCode 2.6.7 (MIT, github.com/anomalyco/opencode), as
// https://registry.npmjs.org/@opencode/cli/latest named it on 2026-12-22.
// Gemini Helium requires OpenCode 2.6.5 or newer (2.5+ for earlier models).
export const OPENCODE_VERSION = "2.6.7"
const INTEGRITY = {
  "darwin-arm64": "mgAUxpX7mVpQRyMUaEFw2/bZI6GiVSr56aCCEShJGHRB+AYIG9bZhj/+v4VCITClBbUVKxu8PV1Q6F2tWAYtHw==",
  "darwin-x64": "co0JHA+WZ+C+/0DY4kt15R5+IVCOPWLJZO/nlOef4NxoKC6w7q7Ljq9YykTpQfN2jcsNTLUaxjF1vs+i3+ZACg==",
  "darwin-x64-baseline": "OninPXgdL/9Dl5TYxPAC7LNoG4oyUUycE7+nJnsF3IvO9ahh8ZWfHxdOE8lRdI8X8Ylqmd7YzGg+PZgbXHSPZw==",
  "linux-arm64": "AorHS/AjYMOe28JI/EWBVpNLf7eQSMpU8sGf8rK8SENixtiKGtYxPRGdwPvNUVtyf+5tuVgiwmmOiZdiS4K1Ug==",
  "linux-arm64-musl": "aaxMWZWm2PZh0KUl6t7axEIiUkGIR/zWtsw/j/l/bxl7Ofp8Gdfrc0Xlt+wYF8LlDr9YS8TVGTGxQr/CK5QvAw==",
  "linux-x64": "4pfpm0qmYurFPWJe30ev/hw6BTub0mgdLkBgqukTsQxwOh/DIF0erJsB0mSbT6VSMJS8i/ZyHlMOQVAvSfbvRA==",
  "linux-x64-baseline": "Eyx9g0Exkm1EukCL8FWOSwBVfuNxOUHBJz/hsJjizjj+oBD86utXfJ8cs9ucGoJ+vippZe3UfqFSaQS6+39RmA==",
  "linux-x64-musl": "zRJIPBfLCuOsGX0NKk3A6miu+s/Q1zpFGKU0v5ZKQSj70pkV5Zo8OJVQMTfNhQj6z9RPQg7yQbTp7M3xbFwGBQ==",
  "linux-x64-baseline-musl": "+JXUrxyWnk0iGQNudRRuj9kxAtBEMGCJgJr3noN3nwjUh83zHaxrqWHgFME/wpSrQbkHpSth7Gnv5u2QwZvuUQ==",
  "windows-arm64": "gcRJzo5ijEy67uIDvg8/V1rLeZfE1vKJUQvmkmebjAZ+Exkk0qwYUv3MCRN+AWGZHLalP5plBfreH8TLF9CR1Q==",
  "windows-x64": "GcyU7j+4Q8SWX3unm+/15bhkp2e82zMCCzvdGmG5zKze8OoqFB4UDuElAtQDwLVEPezRTOd1kTsw5kGzkyQsFg==",
  "windows-x64-baseline": "wbskb9LVWtXWLuyiL3G3SFfGY+U5UNkJQUcnAKLUFTZlRD+5yGei1woTp52zquZ+f1OUZQbzhAEclFU71gx45A==",
}
const NPM = "https://registry.npmjs.org"

export const OPENCODE_MANUAL = process.platform === "win32"
  ? "npm install -g @opencode/cli"
  : "curl -fsSL https://opencode.ai/install | bash"

// registry is where the package is read from: OPENCODE_BRIDGE_INSTALL_BASE
// (the tests' own server), else the npm registry the user set, as
// OpenCode's installer reads it, else npm's own. The pinned sha512 is
// checked either way.
export function registry(env = process.env) {
  for (const value of [env.OPENCODE_BRIDGE_INSTALL_BASE, env.NPM_CONFIG_REGISTRY, env.npm_config_registry]) {
    const v = String(value || "").trim().replace(/\/+$/, "")
    if (/^https?:\/\//i.test(v)) return v
  }
  return NPM
}

// integrityOf is the sha512 target's package must have. The tests' own
// server (OPENCODE_BRIDGE_INSTALL_BASE) may name its own with
// OPENCODE_BRIDGE_INSTALL_INTEGRITY; a registry never can.
function integrityOf(target, env = process.env) {
  if (env.OPENCODE_BRIDGE_INSTALL_BASE && env.OPENCODE_BRIDGE_INSTALL_INTEGRITY) return env.OPENCODE_BRIDGE_INSTALL_INTEGRITY
  return INTEGRITY[target]
}

function muslLinux() {
  if (fs.existsSync("/etc/alpine-release")) return true
  for (const lib of ["/lib/libc.musl-x86_64.so.1", "/lib/libc.musl-aarch64.so.1"]) {
    if (fs.existsSync(lib)) return true
  }
  try {
    // Bun and Node say which glibc they run on; a musl build says none
    const header = process.report?.getReport?.()?.header
    if (header && !header.glibcVersionRuntime) return true
  } catch {}
  return false
}

// avx2 says whether this x64 CPU has AVX2, which OpenCode's default x64
// build needs (its "baseline" build doesn't); null when unknown.
function avx2(platform = process.platform) {
  try {
    if (platform === "linux") return /\bavx2\b/i.test(fs.readFileSync("/proc/cpuinfo", "utf8"))
    if (platform === "darwin") return execFileSync("sysctl", ["-n", "hw.optional.avx2_0"], { encoding: "utf8", timeout: 3000 }).trim() === "1"
  } catch {}
  return null
}

// opencodeTarget is OpenCode's name for this machine's build, as its
// installer picks it, null where OpenCode builds none. On Windows, where
// AVX2 can't be asked cheaply, the default build is tried first and the
// baseline one when it doesn't run (installOpencode).
export function opencodeTarget(platform = process.platform, arch = process.arch, { musl = platform === "linux" && muslLinux(), hasAvx2 = arch === "x64" ? avx2(platform) : null } = {}) {
  const os_ = { darwin: "darwin", linux: "linux", win32: "windows" }[platform]
  if (!os_ || (arch !== "x64" && arch !== "arm64")) return null
  let target = `${os_}-${arch}`
  if (arch === "x64" && hasAvx2 === false) target += "-baseline"
  if (os_ === "linux" && musl) target += "-musl"
  return INTEGRITY[target] ? target : null
}

// ownOpencodePath is where the plugin installs OpenCode: a folder of its
// own under the user's data folder. In magpie's Docker image XDG_DATA_HOME
// is /config/data, on the volume, so it outlives the container.
export function ownOpencodePath(env = process.env, home = os.homedir(), platform = process.platform) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local")
    return path.win32.join(local, "magpie-opencode", "opencode.exe")
  }
  const data = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.posix.join(home, ".local", "share")
  return path.posix.join(data, "magpie-opencode", "opencode")
}

function versionFile(bin) {
  return bin + ".version"
}

// installedVersion is the version of the plugin's copy at bin, "" when
// unknown.
export function installedVersion(bin = ownOpencodePath()) {
  try {
    return fs.readFileSync(versionFile(bin), "utf8").trim()
  } catch {
    return ""
  }
}

// download writes url to file, hashing as it goes, and returns the sha512
// in base64 (npm's integrity). progress(done, total) hears how far it is
// (total 0 when the server didn't say).
async function download(url, file, signal, progress) {
  let res
  try {
    res = await fetch(url, { signal })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`couldn't reach ${new URL(url).host}: ${error?.message || error}`)
  }
  if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status} for OpenCode ${OPENCODE_VERSION}`)
  const hash = createHash("sha512")
  const total = Number(res.headers.get("content-length")) || 0
  const tell = typeof progress === "function" ? progress : () => {}
  let done = 0
  tell(0, total)
  const handle = await fs.promises.open(file, "w", 0o600)
  try {
    for await (const chunk of res.body) {
      hash.update(chunk)
      await handle.writeFile(chunk)
      done += chunk.length
      try { tell(done, total) } catch {}
    }
  } finally {
    await handle.close()
  }
  return hash.digest("base64")
}

// untarMember copies the regular file named name out of a .tar.gz into
// file (mode 755), and says whether it was there. A tar entry is a
// 512-byte header and its data padded to 512; a GNU long name ("L") or a
// pax header ("x") names the entry after it.
export async function untarMember(archive, name, file) {
  const gz = fs.createReadStream(archive).pipe(createGunzip())
  const it = gz[Symbol.asyncIterator]()
  let buf = Buffer.alloc(0)
  const fill = async (n) => {
    while (buf.length < n) {
      const r = await it.next()
      if (r.done) return false
      buf = buf.length ? Buffer.concat([buf, r.value]) : r.value
    }
    return true
  }
  const pass = async (n, fn) => {
    while (n > 0) {
      if (!buf.length) {
        const r = await it.next()
        if (r.done) throw new Error("the OpenCode download is cut short")
        buf = r.value
      }
      const k = Math.min(n, buf.length)
      await fn(buf.subarray(0, k))
      buf = buf.subarray(k)
      n -= k
    }
  }
  const skip = () => {}
  let longName = null
  try {
    for (;;) {
      if (!(await fill(512))) return false
      const header = buf.subarray(0, 512)
      buf = buf.subarray(512)
      if (header.every((b) => b === 0)) continue
      const field = (at, len) => header.subarray(at, at + len).toString("utf8").replace(/\0.*$/s, "")
      const size = parseInt(field(124, 12).trim() || "0", 8)
      if (!Number.isFinite(size) || size < 0) throw new Error("the OpenCode download isn't a tar archive")
      const pad = (512 - (size % 512)) % 512
      const type = field(156, 1) || "0"
      if (type === "L" || type === "x") {
        if (size > 1 << 20) throw new Error("the OpenCode download isn't a tar archive")
        const parts = []
        await pass(size, (c) => { parts.push(Buffer.from(c)) })
        await pass(pad, skip)
        const text = Buffer.concat(parts).toString("utf8")
        if (type === "L") longName = text.replace(/\0.*$/s, "")
        else {
          const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text)
          if (m) longName = m[1]
        }
        continue
      }
      const prefix = field(345, 155)
      const entry = (longName ?? (prefix ? prefix + "/" + field(0, 100) : field(0, 100))).replace(/^\.\//, "")
      longName = null
      if ((type === "0" || type === "7") && entry === name) {
        const handle = await fs.promises.open(file, "w", 0o755)
        try {
          await pass(size, (c) => handle.writeFile(c))
        } finally {
          await handle.close()
        }
        return true
      }
      await pass(size + pad, skip)
    }
  } finally {
    gz.destroy()
  }
}

// version runs bin --version and resolves with what it said, or throws
// with why it didn't run.
function version(bin, signal) {
  return new Promise((resolve, reject) => {
    let out = ""
    let child
    try {
      child = spawn(bin, ["--version"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: "1" } })
    } catch (error) {
      reject(error)
      return
    }
    const stop = () => { try { child.kill() } catch {} }
    const timer = setTimeout(stop, 60_000)
    signal?.addEventListener?.("abort", stop, { once: true })
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { out += d })
    child.on("error", (error) => { clearTimeout(timer); reject(error) })
    child.on("close", (code, sig) => {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", stop)
      const last = String(out).trim().split(/\r?\n/).filter(Boolean).pop() || ""
      if (code === 0) resolve(last)
      else reject(new Error(last || (sig ? `killed by ${sig}` : `exit ${code}`)))
    })
  })
}

async function renameWithRetry(from, to, retries = 8) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      if (i >= retries || !["EBUSY", "EPERM", "EACCES"].includes(error?.code)) throw error
      await new Promise((r) => setTimeout(r, 150 * (i + 1)))
    }
  }
}

// installTarget downloads target's package, checks it against the pinned
// sha512, takes the binary out, and runs it once with --version, leaving
// it at staged. It throws with why when any step fails.
async function installTarget(target, staged, dir, { signal, progress, env }) {
  const windows = target.startsWith("windows-")
  const pkg = `@opencode/cli-${target}`
  const url = `${registry(env)}/${pkg}/-/cli-${target}-${OPENCODE_VERSION}.tgz`
  const payload = path.join(dir, `.download-${randomBytes(6).toString("hex")}`)
  try {
    const sum = await download(url, payload, signal, progress)
    if (sum !== integrityOf(target, env)) throw new Error(`the OpenCode download doesn't match the checksum npm gives for ${pkg}@${OPENCODE_VERSION}; nothing was installed`)
    if (!(await untarMember(payload, `package/bin/opencode${windows ? ".exe" : ""}`, staged))) throw new Error("the OpenCode download has no opencode in it")
  } finally {
    try { fs.rmSync(payload, { force: true }) } catch {}
  }
  if (!windows) fs.chmodSync(staged, 0o755)
  if (signal?.aborted) throw new DOMException("the install was cancelled", "AbortError")
  const said = await version(staged, signal).catch((error) => { throw new Error(`the downloaded opencode doesn't run here (${error?.message || error})`) })
  if (!said.includes(OPENCODE_VERSION)) throw new Error(`the downloaded opencode says "${said}", not ${OPENCODE_VERSION}`)
}

// installOpencode puts OpenCode OPENCODE_VERSION at bin (the plugin's own
// copy unless a test says otherwise): downloaded, checked, run once, then
// renamed over the old copy, so a running opencode and a second install
// each see a whole binary. On an x64 machine whose CPU it couldn't ask, a
// default build that doesn't run is followed by the baseline build.
// Concurrent calls for one bin share one install. It returns the version.
const inFlight = new Map()
export function installOpencode({ signal, progress, bin = ownOpencodePath(), target = opencodeTarget(), env = process.env } = {}) {
  const key = path.resolve(bin)
  let job = inFlight.get(key)
  if (!job) {
    job = doInstall({ signal, progress, bin, target, env }).finally(() => inFlight.delete(key))
    inFlight.set(key, job)
  }
  return job
}

async function doInstall({ signal, progress, bin, target, env }) {
  if (!target) throw new Error(`OpenCode has no build for ${process.platform} ${process.arch}`)
  const windows = target.startsWith("windows-")
  const dir = path.dirname(bin)
  fs.mkdirSync(dir, { recursive: true })
  const staged = path.join(dir, `.opencode-${randomBytes(6).toString("hex")}${windows ? ".exe" : ""}`)
  try {
    try {
      await installTarget(target, staged, dir, { signal, progress, env })
    } catch (error) {
      const baseline = `${target.replace(/-musl$/, "")}-baseline${target.endsWith("-musl") ? "-musl" : ""}`
      if (signal?.aborted || !/-x64(-musl)?$/.test(target) || !INTEGRITY[baseline] || !/doesn't run here/.test(error?.message || "")) throw error
      await installTarget(baseline, staged, dir, { signal, progress, env })
    }
    if (windows && fs.existsSync(bin)) {
      // a running exe can't be replaced on Windows, but it can be moved
      await renameWithRetry(bin, path.join(dir, `.old-${randomBytes(6).toString("hex")}.exe`))
    }
    await renameWithRetry(staged, bin)
    try { fs.writeFileSync(versionFile(bin), OPENCODE_VERSION + "\n") } catch {}
    return OPENCODE_VERSION
  } finally {
    try { fs.rmSync(staged, { force: true }) } catch {}
    try {
      for (const name of fs.readdirSync(dir)) {
        if (/^\.old-[0-9a-f]+\.exe$/.test(name)) try { fs.rmSync(path.join(dir, name), { force: true }) } catch {}
      }
    } catch {}
  }
}
