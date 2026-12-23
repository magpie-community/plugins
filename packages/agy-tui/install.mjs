// A copy of packages/agy-cli/install.mjs (each package is published alone,
// so a change to one goes to the other). Only childEnv differs: agy-tui's
// platform.mjs has none, so the one here keeps the host's MAGPIE_* settings
// from agy and leaves agy's own updates as the user set them.
//
// Installs agy where the machine has none, as Antigravity's own installer
// does (https://antigravity.google/cli/install.sh, install.ps1): the
// platform's manifest names the version, the download and its sha512; a
// Unix download is a tar.gz holding the binary as `antigravity`, a Windows
// one the exe itself. magpie's sign-in runs it (auth.cli) when agy isn't
// there, so a magpie in a container, which has no shell to run the
// installer in, gets agy too (niuniu_8964 and tmr11235 on X). It goes into the plugin's
// own folder (ownAgyPath), which only this file and agy-cli's copy write, and keepAgyCurrent
// keeps that copy at the manifest's version. Not done: `agy install`, which
// the official installer runs to put agy on the user's PATH; the plugin
// finds its copy itself.
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createGunzip } from "node:zlib"
import { agySpawnSpec, ownAgyPath } from "./platform.mjs"
import { agyTooOld, oldAgyError } from "./agy-version.mjs"

// childEnv is the environment agy runs with here: the host's MAGPIE_*
// settings stay with the host, and agy doesn't update itself unless the
// user said how (run's update brings it back for "agy update").
function childEnv(parent = process.env) {
  const env = Object.fromEntries(Object.entries(parent || {}).filter(([k, v]) => v !== undefined && !/^MAGPIE_/i.test(k)))
  if (!Object.keys(env).some((k) => k.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE")) env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  return env
}

const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/"
export const AGY_MANUAL = process.platform === "win32"
  ? "irm https://antigravity.google/cli/install.ps1 | iex"
  : "curl -fsSL https://antigravity.google/cli/install.sh | bash"
const KEEP_FIRST_MS = 60_000
const KEEP_EVERY_MS = 6 * 60 * 60 * 1000

// manifestBase is where the manifests are read; AGY_BRIDGE_INSTALL_BASE
// points it elsewhere (the tests' own server).
function manifestBase(env = process.env) {
  const base = (env.AGY_BRIDGE_INSTALL_BASE || "").trim()
  return base ? base.replace(/\/?$/, "/") : MANIFESTS
}

function muslLinux() {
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

// agyPlatform is the installer's name for this machine, null for one
// Antigravity builds nothing for here (Android's Termux needs its own
// installer).
export function agyPlatform(platform = process.platform, arch = process.arch, musl = platform === "linux" && muslLinux()) {
  const cpu = { x64: "amd64", arm64: "arm64" }[arch]
  if (!cpu) return null
  if (platform === "linux") return `linux_${cpu}${musl ? "_musl" : ""}`
  if (platform === "darwin") return `darwin_${cpu}`
  if (platform === "win32") return `windows_${cpu}`
  return null
}

function ownPath() {
  return ownAgyPath(process.env, os.homedir())
}

function versionFile(bin) {
  return bin + ".version"
}

export async function readManifest(platform = agyPlatform(), { signal } = {}) {
  if (!platform) throw new Error(`Antigravity CLI has no build for ${process.platform} ${process.arch}`)
  const url = manifestBase() + platform + ".json"
  let res
  try {
    res = await fetch(url, { signal })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`couldn't reach Antigravity's release server: ${error?.message || error}`)
  }
  if (!res.ok) throw new Error(`Antigravity's release server answered ${res.status} for ${platform}`)
  const m = await res.json().catch(() => null)
  if (!m || typeof m.url !== "string" || !/^https?:\/\//.test(m.url) || !/^[0-9a-f]{128}$/i.test(String(m.sha512 || ""))) {
    throw new Error("Antigravity's release manifest isn't one")
  }
  const version = String(m.version || "")
  checkReleaseVersion(version)
  return { version, url: m.url, sha512: String(m.sha512).toLowerCase(), platform }
}

function checkReleaseVersion(version) {
  const tooOld = agyTooOld(version)
  if (tooOld) throw new Error(tooOld)
}

// withOutput gives fill a write(chunk) for file that awaits the disk, and
// returns only once the handle has closed (a WriteStream's `finish` comes
// while the fd is still open for writing: ETXTBSY on Linux), failing if
// the write or the close does, after the partial file is closed.
async function withOutput(file, mode, fill) {
  const handle = await fs.promises.open(file, "w", mode)
  try {
    await fill((chunk) => handle.writeFile(chunk))
  } finally {
    await handle.close()
  }
}

// download writes url to file, hashing as it goes, and returns the sha512.
// progress(done, total) hears how far it is (total 0 when the server
// didn't say): magpie's sign-in shows it beside "Installing…".
async function download(url, file, signal, progress) {
  const res = await fetch(url, { signal })
  if (!res.ok || !res.body) throw new Error(`downloading agy failed: ${res.status}`)
  const hash = createHash("sha512")
  const total = Number(res.headers.get("content-length")) || 0
  let done = 0
  const tell = typeof progress === "function" ? progress : () => {}
  tell(0, total)
  await withOutput(file, 0o600, async (write) => {
    for await (const chunk of res.body) {
      hash.update(chunk)
      await write(chunk)
      done += chunk.length
      try { tell(done, total) } catch {}
    }
  })
  return hash.digest("hex")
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
  // pass hands the next n bytes to fn a chunk at a time
  const pass = async (n, fn) => {
    while (n > 0) {
      if (!buf.length) {
        const r = await it.next()
        if (r.done) throw new Error("the agy download is cut short")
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
      if (!Number.isFinite(size) || size < 0) throw new Error("the agy download isn't a tar archive")
      const pad = (512 - (size % 512)) % 512
      const type = field(156, 1) || "0"
      if (type === "L" || type === "x") {
        if (size > 1 << 20) throw new Error("the agy download isn't a tar archive")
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
        await withOutput(file, 0o755, (write) => pass(size, write))
        return true
      }
      await pass(size + pad, skip)
    }
  } finally {
    gz.destroy()
  }
}

// run runs agy and resolves with its exit code and output. update runs it
// as a person's own agy runs, with its updates on (asked only when the user
// didn't turn them off, updatesOff).
function run(file, args, { timeoutMs = 30_000, signal, update = false } = {}) {
  return new Promise((resolve) => {
    let output = ""
    let stdout = ""
    let child
    const env = childEnv(process.env)
    if (update) delete env.AGY_CLI_DISABLE_AUTO_UPDATE
    try {
      const spec = agySpawnSpec(file, args)
      child = spawn(spec.file, spec.args, { ...spec.options, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    } catch (error) {
      resolve({ code: -1, output: String(error?.message || error), stdout: "" })
      return
    }
    const stop = () => { try { child.kill() } catch {} }
    const timer = setTimeout(stop, timeoutMs)
    signal?.addEventListener?.("abort", stop, { once: true })
    const done = (value) => {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", stop)
      resolve(value)
    }
    child.stdout.on("data", (d) => { output += d; stdout += d })
    child.stderr.on("data", (d) => { output += d })
    child.on("error", (error) => done({ code: -1, output: String(error?.message || error), stdout }))
    child.on("close", (code) => done({ code, output, stdout }))
  })
}

function lastLine(text) {
  return String(text).trim().split(/\r?\n/).filter(Boolean).pop() || ""
}

const TRANSIENT_RENAME = new Set(["EBUSY", "EPERM", "EACCES"])

// renameWithRetry retries transient Windows file-lock errors (AV scan or
// exiting child handles right after `--version`) so replacing agy.exe
// doesn't fail on a brief lock.
async function renameWithRetry(from, to, { rename = fs.renameSync, retries = 8, delayMs = 150 } = {}) {
  for (let i = 0; ; i++) {
    try {
      rename(from, to)
      return
    } catch (error) {
      if (i >= retries || !TRANSIENT_RENAME.has(error?.code)) throw error
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs * (i + 1)))
    }
  }
}

// One download at a time into the plugin's folder. agy-cli and agy-tui
// share it, and each keeps the copy in it current, so both fetched the same
// ~300 MB release at the same second (Purfeather, #2912). The one
// installing holds LOCK and writes to it how far its download is, which
// keeps the lock alive: a lock nothing wrote to for LOCK_STALE_MS belongs
// to a process that ended, or to a download that hangs, and is taken over.
// It saves a download and nothing more: two installs at once still each put
// a whole binary there.
const LOCK = ".install.lock"
const LOCK_STALE_MS = 90_000
const LOCK_TELL_MS = 1000

function readLock(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {}
  } catch {
    return {}
  }
}

// heldLock says another install is at work under the lock at file.
function heldLock(file) {
  try {
    return Math.abs(Date.now() - fs.statSync(file).mtimeMs) < LOCK_STALE_MS
  } catch {
    return false
  }
}

// takeLock is dir's install lock, or null while another install holds it.
// A folder no lock can be written to gives one that does nothing: the
// install says what is wrong there itself.
function takeLock(dir) {
  const file = path.join(dir, LOCK)
  const id = randomBytes(6).toString("hex")
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify({ id }), { flag: "wx", mode: 0o600 })
      let told = 0
      const mine = () => readLock(file).id === id
      return {
        tell(done, total, now = false) {
          if (!now && Date.now() - told < LOCK_TELL_MS) return
          told = Date.now()
          try { if (mine()) fs.writeFileSync(file, JSON.stringify({ id, done, total })) } catch {}
        },
        release() {
          try { if (mine()) fs.rmSync(file, { force: true }) } catch {}
        },
      }
    } catch (error) {
      if (error?.code !== "EEXIST") break
      if (heldLock(file)) return null
      try { fs.rmSync(file, { force: true }) } catch {}
    }
  }
  return { tell() {}, release() {} }
}

// waitLock takes dir's lock once the install holding it is through or has
// stopped, telling progress how far that one's download is meanwhile.
async function waitLock(dir, { signal, progress, pollMs = 500 } = {}) {
  let waited = false
  for (;;) {
    if (signal?.aborted) throw new DOMException("the install was cancelled", "AbortError")
    const lock = takeLock(dir)
    if (lock) return { lock, waited }
    waited = true
    const { done, total } = readLock(path.join(dir, LOCK))
    if (typeof progress === "function" && Number.isFinite(done)) {
      try { progress(done, Number(total) || 0) } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

// installAgy puts the manifest's agy at bin (the plugin's own copy unless
// a test says otherwise) and returns the version installed. Where another
// install is at it already (the other plugin's update, say), it waits for
// that one and downloads only if that one didn't bring the release.
export async function installAgy({ signal, bin = ownPath(), platform = agyPlatform(), manifest, progress, ...opts } = {}) {
  const m = manifest || (await readManifest(platform, { signal }))
  if (manifest) checkReleaseVersion(m.version)
  const dir = path.dirname(bin)
  fs.mkdirSync(dir, { recursive: true })
  const was = binaryKey(bin)
  const { lock, waited } = await waitLock(dir, { signal, progress })
  try {
    const now = binaryKey(bin)
    if (waited && now && now !== was && installedVersion(bin) === m.version) return m.version
    return await placeAgy({ ...opts, signal, bin, platform, m, progress, lock })
  } finally {
    lock.release()
  }
}

// placeAgy downloads release m, checks it against the manifest's sha512,
// takes it out of its archive, runs it once with --version, then renames it
// over the old copy, so a running agy and a second install racing this one
// each see a whole binary. lock is the folder's, held by the caller.
async function placeAgy({ signal, bin, platform, m, rename = fs.renameSync, renameRetries = 8, renameDelayMs = 150, progress, lock }) {
  const windows = (platform || "").startsWith("windows_")
  const dir = path.dirname(bin)
  const tag = randomBytes(6).toString("hex")
  const payload = path.join(dir, `.download-${tag}`)
  const staged = path.join(dir, `.agy-${tag}${windows ? ".exe" : ""}`)
  const renameOpts = { rename, retries: renameRetries, delayMs: renameDelayMs }
  let backup = null
  let installed = false
  try {
    let size = [0, 0]
    const sum = await download(m.url, payload, signal, (done, total) => {
      size = [done, total]
      lock.tell(done, total)
      if (typeof progress === "function") progress(done, total)
    })
    lock.tell(...size, true)
    if (sum !== m.sha512) throw new Error("the agy download doesn't match the checksum Antigravity's manifest gives; nothing was installed")
    if (/\.tar\.gz(?:$|\?)/.test(m.url)) {
      if (!(await untarMember(payload, "antigravity", staged))) throw new Error("the agy download has no agy in it")
    } else {
      fs.renameSync(payload, staged)
    }
    if (!windows) fs.chmodSync(staged, 0o755)
    if (signal?.aborted) throw new DOMException("the install was cancelled", "AbortError")
    lock.tell(...size, true)
    const check = await run(staged, ["--version"])
    if (check.code !== 0) throw new Error(`the downloaded agy doesn't run here (${lastLine(check.output) || `exit ${check.code}`})`)
    checkReleaseVersion(lastLine(check.output).replace(/^agy\s+/i, ""))
    if (windows && fs.existsSync(bin)) {
      // a running exe can't be replaced on Windows, but it can be moved;
      // keep track of the backup so a failed staged→bin rename rolls back
      // instead of leaving bin missing (BobBob on Discord)
      const old = path.join(dir, `.old-${tag}.exe`)
      await renameWithRetry(bin, old, renameOpts)
      backup = old
    }
    try {
      await renameWithRetry(staged, bin, renameOpts)
      installed = true
    } catch (error) {
      if (backup && !fs.existsSync(bin)) {
        try {
          await renameWithRetry(backup, bin, renameOpts)
          backup = null
        } catch {}
      }
      throw error
    }
    try { fs.writeFileSync(versionFile(bin), m.version + "\n") } catch {}
    return m.version
  } finally {
    for (const f of installed ? [payload] : [payload, staged]) {
      try { fs.rmSync(f, { force: true }) } catch {}
    }
    sweepLeft(dir, !installed && backup ? path.basename(backup) : null)
  }
}

// A download or an unpacked agy this long unwritten is one whose install
// ended without its cleanup: magpie quit, or the plugin was loaded again,
// half way through it, or Windows held the exe when it was to be removed. A
// download still going writes its file all the while.
const LEFT_MS = 60 * 60 * 1000

// sweepLeft removes the Windows copies an update moved aside, once nothing
// runs them, and what installs that never finished left behind. keep names
// a backup whose rollback failed while bin is absent.
function sweepLeft(dir, keep = null) {
  let names = []
  try { names = fs.readdirSync(dir) } catch {}
  for (const name of names) {
    if (name === keep) continue
    const file = path.join(dir, name)
    try {
      if (/^\.(?:download-[0-9a-f]+|agy-[0-9a-f]+(?:\.exe)?)$/.test(name)) {
        if (Math.abs(Date.now() - fs.statSync(file).mtimeMs) < LEFT_MS) continue
      } else if (!/^\.old-[0-9a-f]+\.exe$/.test(name)) continue
      fs.rmSync(file, { force: true })
    } catch {}
  }
}

// installedVersion is the version the plugin's copy at bin is, "" when
// unknown.
export function installedVersion(bin = ownPath()) {
  try {
    return fs.readFileSync(versionFile(bin), "utf8").trim()
  } catch {
    return ""
  }
}

// canStandIn says the plugin's copy is one pickAgy would fall back to
// where the agy it found is too old: pickAgy's own test before it takes
// the copy's version as the newer one.
function canStandIn(bin) {
  return !isOutdated(installedVersion(bin))
}

// updateOwnAgy brings the plugin's copy to the manifest's version. It
// leaves alone an agy the plugin didn't install (the user's own updates
// itself), a user who turned agy's updates off
// (AGY_CLI_DISABLE_AUTO_UPDATE), and the copy on a machine whose agy it
// doesn't run, as long as that copy can stand in for one too old for this
// plugin. A copy that can't stand in is one pickAgy won't take either, so
// "not the one in use" isn't a reason to leave it old. Were it left old, a
// machine whose own agy never updates itself (a shadowing `agy` on PATH,
// or one only an installer wrote) would keep an agy this plugin turns
// down, and nothing would say why.
//
// "busy" is another install at it now: this one leaves it to that and
// looks again at its next turn. What older installs left behind goes first,
// so it doesn't wait for a new release.
export async function updateOwnAgy({ signal, bin = ownPath(), used, platform = agyPlatform(), env = process.env } = {}) {
  const dir = path.dirname(bin)
  const sweeping = fs.existsSync(bin) && takeLock(dir)
  if (sweeping) {
    sweepLeft(dir)
    sweeping.release()
  }
  if (updatesOff(env)) return "off"
  if (!fs.existsSync(bin)) return "none"
  if (used && path.resolve(used) !== path.resolve(bin) && canStandIn(bin)) return "not used"
  const m = await readManifest(platform, { signal })
  if (m.version && m.version === installedVersion(bin)) return "current"
  checkReleaseVersion(m.version)
  const lock = takeLock(dir)
  if (!lock) return "busy"
  try {
    // the other plugin's update may have come through since that look
    if (m.version === installedVersion(bin)) return "current"
    await placeAgy({ signal, bin, platform, m, lock })
    return "updated"
  } finally {
    lock.release()
  }
}

let keeping = false
// keepAgyCurrent checks for a newer agy a minute after the plugin starts
// and every six hours after, as magpie keeps its own Claude Code current.
export function keepAgyCurrent(findAgy) {
  if (keeping) return
  keeping = true
  const tick = async () => {
    try {
      const was = await updateOwnAgy({ used: findAgy() })
      if (was === "updated") console.error(`agy-tui: updated its agy to ${installedVersion()}`)
    } catch (error) {
      console.error(`agy-tui: couldn't update its agy: ${error?.message || error}`)
    }
    setTimeout(tick, KEEP_EVERY_MS).unref?.()
  }
  setTimeout(tick, KEEP_FIRST_MS).unref?.()
}

// updatesOff says the user turned agy's updates off.
function updatesOff(env = process.env) {
  return Object.keys(env).some((k) => k.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE")
}

// ---- an agy too old for this plugin ----------------------------------------
//
// agy updates itself when a person runs it, so an agy only magpie runs can
// stay at the version it came at. One before 1.5.0 has no `agy acp --login`
// and took "acp" for a prompt, so magpie's sign-in failed with "Prompts are
// read only from -p/--print, …" (wangmaoning on X, an Intel Mac). magpie's
// sign-in brings it up first: auth.cli's installed() is false for it, and
// install() runs freshenAgy.

// A first start after an update can take a while to say its version
// (plugins#1544).
const VERSION_TIMEOUT_MS = 30_000
const UPDATE_TIMEOUT_MS = 5 * 60 * 1000
// path, size and mtime → the read of `agy --version` (a promise), and what
// it said once it has
const versionReads = new Map()
const versionsSaid = new Map()

function binaryKey(file) {
  try {
    const st = fs.statSync(file)
    return `${file}\0${st.size}\0${st.mtimeMs}`
  } catch {
    return null
  }
}

// agyVersionOf is what `agy --version` says, read once for each binary (an
// agy updated in place is read again): "" when agy turned the flag down as
// an argument it doesn't know (one older than its --version), null when it
// couldn't be run or didn't say (asked again next time).
export function agyVersionOf(file) {
  const key = binaryKey(file)
  if (!key) return Promise.resolve(null)
  let read = versionReads.get(key)
  if (!read) {
    read = run(file, ["--version"], { timeoutMs: VERSION_TIMEOUT_MS }).then((r) => {
      const said = /\b\d+\.\d+\.\d+\b/.exec(r.stdout)?.[0]
      const version = r.code === 0 && said ? said : r.code > 0 && NO_VERSION_FLAG.test(r.output) ? "" : null
      if (version === null) versionReads.delete(key)
      else versionsSaid.set(key, version)
      return version
    })
    versionReads.set(key, read)
  }
  return read
}

// an agy with no --version takes it for an argument it doesn't know
const NO_VERSION_FLAG = /unexpected argument|unknown flag|flag provided but not defined|Prompts are read only from/

function isOutdated(version) {
  return version === "" || Boolean(agyTooOld(version))
}

// outdatedAgy is { version } when this plugin can't run file: older than
// MIN_AGY_VERSION, or naming no version at all (an agy older than its
// --version). null when it can, or when it couldn't be asked.
export async function outdatedAgy(file) {
  const version = await agyVersionOf(file)
  return version !== null && isOutdated(version) ? { version } : null
}

// pickAgy is found (the agy the search found first), or the plugin's own
// copy in its place when found is too old and the copy isn't: freshenAgy
// installs one where found couldn't be updated. It never waits: found's
// version is what it said already (asked now when it hasn't been), and the
// copy's is the one installAgy wrote beside it.
export function pickAgy(found, own = ownPath()) {
  if (!found || path.resolve(found) === path.resolve(own)) return found
  try {
    fs.accessSync(own, fs.constants.X_OK)
  } catch {
    return found
  }
  const ownVersion = installedVersion(own)
  if (!ownVersion || isOutdated(ownVersion)) return found
  const key = binaryKey(found)
  if (key && versionsSaid.has(key)) return isOutdated(versionsSaid.get(key)) ? own : found
  agyVersionOf(found).catch(() => {})
  return found
}

// freshenAgy brings found, an agy too old for this plugin, up: with agy's
// own updater (`agy update`, which agy runs itself when a person uses it),
// unless the user turned agy's updates off; where that leaves it old, with
// a copy of the plugin's own (installAgy), which pickAgy uses in its place
// (not copy: the agy the user named in AGY_PATH is never swapped). It says
// which agy, what it needs and what to run when neither worked.
export async function freshenAgy(found, { signal, own = ownPath(), platform = agyPlatform(), env = process.env, updateMs = UPDATE_TIMEOUT_MS, copy = true, progress } = {}) {
  const old = await outdatedAgy(found)
  if (!old) return "current"
  const tried = []
  if (path.resolve(found) !== path.resolve(own) && !updatesOff(env)) {
    const r = await run(found, ["update"], { timeoutMs: updateMs, signal, update: true })
    if (signal?.aborted) throw new DOMException("the install was cancelled", "AbortError")
    const still = await outdatedAgy(found)
    if (!still) return "updated"
    tried.push(r.code === 0 ? `"agy update" left it at ${still.version || "the same version"}`
      : `"agy update" failed (${lastLine(r.output) || `exit ${r.code}`})`)
  }
  if (!copy) throw new Error(oldAgyError(old.version, found, tried.join("; ")))
  try {
    await installAgy({ signal, bin: own, platform, progress })
    if (fs.existsSync(own) && !(await outdatedAgy(own))) return "installed"
  } catch (error) {
    if (signal?.aborted) throw error
    tried.push(`installing a copy for magpie failed (${error?.message || error})`)
  }
  throw new Error(oldAgyError(old.version, found, tried.join("; ")))
}
