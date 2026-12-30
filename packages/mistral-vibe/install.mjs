// Installs vibe-acp where the machine has none: Mistral's own release
// build of it (github.com/mistralai/mistral-vibe, the vibe-acp-<os>-<cpu>
// archives each release carries), at a pinned version and checked against
// its pinned SHA-256, unpacked into the plugin's own folder. magpie's
// sign-in runs it (auth.cli) when no vibe-acp is found, so a machine
// without uv gets one too. A user who has their own (uv tool install
// mistral-vibe) keeps it: findVibeAcp takes that first.
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { processExists } from "./proc.mjs"
import { command, dataDir, exeName, oldVibeError, ownVibeAcpPath, parseVersion, VIBE_VERSION, vibeAcpCandidates, vibeSpawnSpec, vibeTooOld } from "./platform.mjs"

export const VIBE_MANUAL = "uv tool install mistral-vibe"
const RELEASES = `https://github.com/mistralai/mistral-vibe/releases/download/v${VIBE_VERSION}/`

// The release's archives and their SHA-256, as GitHub lists them for
// v3.2.9 (checked against downloads of the darwin-aarch64 and linux-aarch64
// ones).
export const ASSETS = {
  "darwin-arm64": { name: `vibe-acp-darwin-aarch64-${VIBE_VERSION}.tar.gz`, sha256: "320c50fbe4125096c4ae93344ade941997eddc25444cc6e7ebacb407c2ce76cc" },
  "darwin-x64": { name: `vibe-acp-darwin-x86_64-${VIBE_VERSION}.tar.gz`, sha256: "36c3d4155ed339ab6ca89a9865e054cadbf563d172f2fa9720925610f314c96a" },
  "linux-arm64": { name: `vibe-acp-linux-aarch64-${VIBE_VERSION}.tar.gz`, sha256: "1456683bccaed40f3a235fdd20e7ac5dee691ee2bd723902077f57184afe102f" },
  "linux-x64": { name: `vibe-acp-linux-x86_64-${VIBE_VERSION}.tar.gz`, sha256: "4374be51610b91e7d28aeb38df788fee382f32d4081da32c50e0db4a8013fad2" },
  "win32-x64": { name: `vibe-acp-windows-x86_64-${VIBE_VERSION}.zip`, sha256: "8ff71c1d1ba7a7eb688c1af46d179a942d75c54c30400b2e55933de0f28058d3" },
}

export function assetFor(platform = process.platform, arch = process.arch) {
  return ASSETS[`${platform}-${arch}`] ?? null
}

// releaseBase is where the archives are fetched; VIBE_BRIDGE_INSTALL_BASE
// points it at a test's own server.
function releaseBase(env = process.env) {
  const base = (env.VIBE_BRIDGE_INSTALL_BASE || "").trim()
  return base ? base.replace(/\/?$/, "/") : RELEASES
}

function run(file, args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, signal })
    let err = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (c) => { err = (err + c).slice(-2000) })
    child.on("error", reject)
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} ${args[0]} failed (${code}): ${err.trim().split("\n").pop() || ""}`)))
  })
}

// readAll reads a download whole, telling progress(done, total) how far it
// is (total 0 when the server doesn't say), so magpie's sign-in can show it.
async function readAll(res, progress) {
  const tell = typeof progress === "function" ? progress : null
  if (!tell || !res.body) return Buffer.from(await res.arrayBuffer())
  const total = Number(res.headers.get("content-length")) || 0
  const parts = []
  let done = 0
  try { tell(0, total) } catch {}
  for await (const chunk of res.body) {
    parts.push(chunk)
    done += chunk.length
    try { tell(done, total) } catch {}
  }
  return Buffer.concat(parts)
}

// installVibeAcp downloads, checks and unpacks vibe-acp; the path of the
// one it installed. The archive is unpacked beside its final folder and
// renamed over it, so a half-unpacked copy is never run.
export async function installVibeAcp({ signal, env = process.env, home = os.homedir(), progress } = {}) {
  const asset = assetFor()
  if (!asset) throw new Error(`Mistral builds no vibe-acp for ${process.platform} ${process.arch}: run \`${VIBE_MANUAL}\` instead`)
  const url = releaseBase(env) + asset.name
  let res
  try {
    res = await fetch(url, { signal, redirect: "follow" })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`couldn't download vibe-acp: ${error?.message || error}`)
  }
  if (!res.ok) throw new Error(`downloading vibe-acp answered ${res.status}`)
  const bytes = await readAll(res, progress)
  const sum = createHash("sha256").update(bytes).digest("hex")
  if (sum !== asset.sha256) throw new Error("the vibe-acp download isn't the release Mistral published (its SHA-256 differs): nothing was installed")
  const root = dataDir(env, home)
  fs.mkdirSync(root, { recursive: true })
  dropLeftovers(env, home)
  const final = path.dirname(ownVibeAcpPath(env, home))
  const tag = `${process.pid}-${randomBytes(6).toString("hex")}`
  const archive = path.join(root, `.download-${tag}-${asset.name}`)
  const staging = path.join(root, `.unpack-${tag}`)
  try {
    fs.writeFileSync(archive, bytes)
    fs.mkdirSync(staging)
    // tar unpacks both: bsdtar, which Windows 10 and later ship, reads zip
    await run("tar", ["-xf", archive, "-C", staging], signal)
    const exe = path.join(staging, exeName())
    if (!fs.existsSync(exe)) throw new Error("the vibe-acp archive has no vibe-acp in it")
    if (process.platform !== "win32") fs.chmodSync(exe, 0o755)
    fs.rmSync(final, { recursive: true, force: true })
    fs.renameSync(staging, final)
  } finally {
    fs.rmSync(archive, { force: true })
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return ownVibeAcpPath(env, home)
}

// An install whose process was stopped part way (magpie quit, or a test
// command gave up waiting) never reaches its finally, so its archive and
// half-unpacked folder (about 150 MB and up to 450 MB) stayed in the plugin's
// folder for good. Each now carries the pid of the process installing it, and
// one whose process is gone is dropped when the plugin loads or installs.
// One named before 0.1.30, with no pid, goes once it is an hour old, as does
// any that old: no install runs that long.
const LEFTOVER = /^\.(?:download|unpack)-(?:(\d+)-)?[0-9a-f]{12}(?:-|$)/
const LEFTOVER_AGE_MS = 60 * 60_000

// A pid counts as gone only when the system says so (no such process, or a
// zombie); one it can't tell about is kept.
const running = (pid) => pid === process.pid || processExists(pid)

export function dropLeftovers(env = process.env, home = os.homedir(), { now = Date.now(), alive = running } = {}) {
  const root = dataDir(env, home)
  let names
  try {
    names = fs.readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    const m = LEFTOVER.exec(name)
    if (!m) continue
    const file = path.join(root, name)
    try {
      const old = now - fs.statSync(file).mtimeMs >= LEFTOVER_AGE_MS
      if (!old && (!m[1] || alive(Number(m[1])))) continue
      fs.rmSync(file, { recursive: true, force: true })
    } catch {}
  }
}

// olderOwnCopies lists the folders the plugin installed for an earlier
// VIBE_VERSION (vibe-<x.y.z> in its own folder), which nothing runs once this
// version's copy is in place.
export function olderOwnCopies(env = process.env, home = os.homedir()) {
  const root = dataDir(env, home)
  const now = parseVersion(VIBE_VERSION)
  let names
  try {
    names = fs.readdirSync(root)
  } catch {
    return []
  }
  const older = (v) => {
    for (let i = 0; i < 3; i++) if (v[i] !== now[i]) return v[i] < now[i]
    return false
  }
  return names
    .map((name) => ({ name, v: /^vibe-(\d+\.\d+\.\d+)$/.exec(name) ? parseVersion(name) : null }))
    .filter((e) => e.v && older(e.v))
    .map((e) => path.join(root, e.name))
}

// dropOlderOwnCopies removes them (each about 400 MB). One that can't go, a
// copy still running on Windows, stays for the next install to try again.
export function dropOlderOwnCopies(env = process.env, home = os.homedir()) {
  for (const dir of olderOwnCopies(env, home)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

// ---- checking a machine's vibe-acp version ---------------------------------
//
// An older vibe-acp on PATH (e.g. <= 3.1.2 from an earlier `uv tool install
// mistral-vibe`) has enable_model_catalog off by default and only knows its
// built-in mistral-medium-3.5, so every model in Mistral's catalog fails with
// "Unknown model: ... Available: mistral-medium-3.5" (gandli on X). Probing
// `--version` once per binary skips copies older than MIN_VIBE_VERSION in
// favor of a newer one on PATH or the plugin's own copy (installing it on
// demand when an already-signed-in user updates the plugin).

const VERSION_TIMEOUT_MS = 30_000
const INSTALL_TIMEOUT_MS = 120_000
const versionReads = new Map()
const versionsSaid = new Map()

function binaryKey(file, env = process.env) {
  try {
    const st = fs.statSync(file)
    const stub = env.VIBE_BRIDGE_STUB_VERSION || ""
    return `${path.resolve(file)}\0${st.size}\0${st.mtimeMs}\0${st.ino}\0${stub}`
  } catch {
    return null
  }
}

function probe(file, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false
    let output = ""
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, output })
    }
    let child
    try {
      const spec = vibeSpawnSpec(file, args)
      child = spawn(spec.file, spec.args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env, ...spec.options })
    } catch {
      return finish(-1)
    }
    const take = (chunk) => {
      if (output.length < 4096) output += chunk
    }
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", take)
    child.stderr?.on("data", take)
    child.on("error", () => finish(-1))
    child.on("close", (code) => finish(code ?? -1))
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(-1)
    }, timeoutMs)
    timer.unref?.()
  })
}

// noteVibeVersion records a binary's version once ACP initialize has told it,
// so a wrapper whose --version didn't answer is still remembered as old.
export function noteVibeVersion(file, version, env = process.env) {
  const key = binaryKey(file, env)
  const v = /\b\d+\.\d+\.\d+\b/.exec(String(version ?? ""))?.[0]
  if (!key || !v) return
  versionsSaid.set(key, v)
  versionReads.set(key, Promise.resolve(v))
}

// vibeVersionOf is what `vibe-acp --version` prints, cached per binary file
// identity so an in-place upgrade is re-read. null when it couldn't be read.
export function vibeVersionOf(file, { env = process.env, timeoutMs = VERSION_TIMEOUT_MS } = {}) {
  const key = binaryKey(file, env)
  if (!key) return Promise.resolve(null)
  if (versionsSaid.has(key)) return Promise.resolve(versionsSaid.get(key))
  let read = versionReads.get(key)
  if (!read) {
    const { file: exe, args } = command(file)
    const childEnv = {}
    for (const [k, v] of Object.entries(env)) {
      if (/^VIBE_/.test(k) && !/^VIBE_BRIDGE_/.test(k)) continue
      if (k === "MISTRAL_API_KEY") continue
      childEnv[k] = v
    }
    childEnv.VIBE_ENABLE_AUTO_UPDATE = "false"
    childEnv.VIBE_ENABLE_UPDATE_CHECKS = "false"
    read = probe(exe, [...args, "--version"], { env: childEnv, timeoutMs }).then((r) => {
      const version = r.code === 0 ? (/\b\d+\.\d+\.\d+\b/.exec(r.output)?.[0] ?? null) : null
      if (version === null) versionReads.delete(key)
      else versionsSaid.set(key, version)
      return version
    })
    versionReads.set(key, read)
  }
  return read
}

// resolveVibeAcp finds the first usable vibe-acp (>= MIN_VIBE_VERSION).
// Outdated copies on PATH are skipped so a newer copy later on PATH or the
// plugin's own copy takes over; an explicit VIBE_ACP_PATH is never swapped.
export async function resolveVibeAcp({ env = process.env, home = os.homedir(), platform = process.platform, timeoutMs = VERSION_TIMEOUT_MS } = {}) {
  const { explicit, given, paths } = vibeAcpCandidates(env, home, platform)
  const own = path.resolve(ownVibeAcpPath(env, home, platform))
  const ownKey = platform === "win32" ? own.toLowerCase() : own
  let outdated = null
  for (const file of paths) {
    const fileKey = platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file)
    if (!explicit && fileKey === ownKey) {
      return { file, version: VIBE_VERSION, outdated, explicit, given }
    }
    const version = await vibeVersionOf(file, { env, timeoutMs })
    if (version && vibeTooOld(version)) {
      outdated ??= { file, version }
      continue
    }
    return { file, version, outdated, explicit, given }
  }
  return { file: null, version: null, outdated, explicit, given }
}

function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v) },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e) },
    )
  })
}

let installing = null
function installOnce({ signal, env = process.env, home = os.homedir(), install = installVibeAcp } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
  const dest = ownVibeAcpPath(env, home)
  if (!installing || installing.dest !== dest || installing.fn !== install) {
    const promise = Promise.resolve()
      .then(() => install({ env, home, signal: AbortSignal.timeout(INSTALL_TIMEOUT_MS) }))
      .then((file) => {
        dropOlderOwnCopies(env, home)
        return file
      })
      .finally(() => {
        if (installing?.promise === promise) installing = null
      })
    promise.catch(() => {})
    installing = { dest, fn: install, promise }
  }
  return raceAbort(installing.promise, signal)
}

// upgradeOwnCopy installs this version's own copy in the background when the
// plugin's copy of an earlier version is all this computer has, so the first
// request after the plugin updates doesn't wait for the download. A request
// that comes sooner waits on the same install (installOnce). Nothing is
// installed when VIBE_ACP_PATH is set or a usable vibe-acp is on PATH.
export async function upgradeOwnCopy({ env = process.env, home = os.homedir(), install = installVibeAcp } = {}) {
  try {
    dropLeftovers(env, home)
    if (!olderOwnCopies(env, home).length) return false
    const found = await resolveVibeAcp({ env, home })
    if (found.file || found.explicit) return false
    await installOnce({ env, home, install })
    return true
  } catch {
    return false
  }
}

// ensureVibeAcp returns a usable vibe-acp, installing the plugin's own copy
// once on demand when none (or only an outdated copy on PATH) is present.
export async function ensureVibeAcp({ signal, env = process.env, home = os.homedir(), platform = process.platform, timeoutMs = VERSION_TIMEOUT_MS, install = installVibeAcp } = {}) {
  const found = await resolveVibeAcp({ env, home, platform, timeoutMs })
  if (found.file) return found.file
  if (found.explicit) {
    const e = new Error(found.outdated
      ? oldVibeError(found.outdated.version, found.outdated.file, "update it or unset VIBE_ACP_PATH")
      : `VIBE_ACP_PATH (${found.given}) isn't runnable`)
    e.status = 503
    throw e
  }
  try {
    await installOnce({ signal, env, home, install })
  } catch (error) {
    if (signal?.aborted) throw error
    const msg = error?.message || String(error)
    const e = new Error(found.outdated
      ? oldVibeError(found.outdated.version, found.outdated.file, `installing ${VIBE_VERSION} failed (${msg}); run \`uv tool upgrade mistral-vibe\``)
      : `vibe-acp isn't installed and installing ${VIBE_VERSION} failed (${msg}): sign in to Mistral Vibe again in magpie, or run \`${VIBE_MANUAL}\``)
    e.status = 503
    throw e
  }
  const after = await resolveVibeAcp({ env, home, platform, timeoutMs })
  if (after.file) return after.file
  const e = new Error("vibe-acp was installed, but the plugin can't run it")
  e.status = 503
  throw e
}
