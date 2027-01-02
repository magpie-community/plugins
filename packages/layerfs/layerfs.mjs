// Pure-native LayerFS v2.0+ backend for @magpie-community/tools-layerfs.
//
// Drives the real LayerFS v2.0.0+ CLI & Store engine (`layerfs` +
// `layerfs-daemon`, `--json --detail`) with FastCDC + BLAKE3 + zstd
// content-addressed deduplication, O(1) branch forking, zero-mount headless
// `file` operations, loopback NFSv3 / Linux FUSE mounted workspaces, 3-way
// `branch merge` guarded against upstream #1749 silent dirty-overlay discard
// and #1590 nested-unit drops, `.git` & secret exclusion + `.lww` `.git`
// sanitization on import, Plane-0 physical Store residency separation
// (`LAYERFS_ROOT` / `layerfsRoot`), native-FS scratch directories (avoiding
// macOS NFSv3 SQLite WAL SQLITE_CANTOPEN 14), cooperative unmount & Store
// compaction, and <= 4,096 B lossless 0o600 output spill.
//
// Fail-fast pure-native contract: if no `layerfs` >= 2.0.0 binary is installed,
// `LayerfsBinaryNotFoundError` is thrown immediately — zero fallback.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import { delimiter, dirname, join, parse, resolve, sep } from "node:path"

export const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
).version

export const MAX_INLINE_BYTES = 4096
const DEFAULT_SPILL_DIR = "/tmp/layerfs-plugin-spill"

export const PORTABLE_LAYERFS_ROOT = join(homedir(), ".local", "share", "layerfs-portable")
export const BILI_ROOT_DIR = join(homedir(), "bilibili")
export const BILI_LAYERFS_ROOT = join(BILI_ROOT_DIR, "local", "layerfs-home")

export class LayerfsBinaryNotFoundError extends Error {
  constructor(message = "LayerFS v2.0.0 or newer binary not found on LAYERFS_BIN, ~/.local/bin/layerfs, or PATH") {
    super(message)
    this.name = "LayerfsBinaryNotFoundError"
    this.code = "LAYERFS_BINARY_NOT_FOUND"
  }
}

export class Plane0Violation extends Error {
  constructor(message) {
    super(message)
    this.name = "Plane0Violation"
    this.code = "PLANE0_VIOLATION"
  }
}

// ---- names & paths -----------------------------------------------------------

// Project names follow LayerFS's rule: 1-63 chars of lowercase ASCII letters,
// digits, `_`, `-`, `.`, starting and ending alphanumeric.
export function checkProject(name) {
  if (typeof name !== "string" || !/^[a-z0-9](?:[a-z0-9_.-]{0,61}[a-z0-9])?$/.test(name))
    throw new Error(`project is a LayerFS project name: 1-63 chars of a-z 0-9 _ - ., starting and ending with a letter or digit; got ${JSON.stringify(name)}`)
  return name
}

export function checkBranch(name) {
  if (typeof name !== "string" || !name || name.length > 100 || name.split("/").some((s) => !s || s === "." || s === ".." || !/^[A-Za-z0-9_.-]+$/.test(s)))
    throw new Error(`branch is a name like main or feat/x; got ${JSON.stringify(name)}`)
  return name
}

// A path inside a workspace: relative, and it must stay in.
export function checkInnerPath(p) {
  if (typeof p !== "string" || !p) throw new Error("path is a non-empty relative path")
  const norm = p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "")
  if (!norm || norm.startsWith("/") || norm.split("/").some((s) => !s || s === "." || s === ".."))
    throw new Error(`path must stay inside the workspace; got ${JSON.stringify(p)}`)
  return norm
}

function toStorePath(p) {
  if (typeof p !== "string" || !p || p === "/") return "/"
  const trimmed = p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "").replace(/\/+$/, "")
  if (!trimmed) return "/"
  return "/" + checkInnerPath(trimmed)
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex")
const nowIso = () => new Date().toISOString()

// Case-safe filesystem directory segment encoding for mount/scratch directories
export function encodeBranchName(branch) {
  let out = ""
  for (const ch of branch)
    out += /[a-z0-9._-]/.test(ch)
      ? ch
      : "%" + ch.codePointAt(0).toString(16).toUpperCase().padStart(2, "0")
  return out
}

export function decodeBranchName(stem) {
  return stem.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
}

// Bijective branch-name codec for LayerFS v2.0+ native stores:
// LayerFS v2.0+ branch names accept lowercase `[a-z0-9_-]` (no `/` and no
// uppercase). Plain lowercase names (`agent-2`, `feat`, `b--c`, `feat__x`) pass
// through 1:1; names containing `/`, uppercase, `.`, or our reserved `x-`
// escape prefix encode reversibly as `x-<_xx-escaped>-z` with zero consecutive
// dots or collisions.
const NATIVE_PLAIN_BRANCH = /^(?!main$)(?!x-)[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/
const NATIVE_MAIN_WORK_BRANCH = "x.main.ws"
const isInternalMainWorkBranch = (n) => n === NATIVE_MAIN_WORK_BRANCH || n.startsWith("x.main.ws.")

export function toNativeBranch(branch, nameMap = null) {
  checkBranch(branch)
  if (branch === "main") return "main"
  if (NATIVE_PLAIN_BRANCH.test(branch)) return branch
  let enc = ""
  for (const ch of branch) {
    if (/[a-z0-9-]/.test(ch)) enc += ch
    else enc += "_" + ch.codePointAt(0).toString(16).toLowerCase().padStart(2, "0")
  }
  const candidate = `x-${enc}-z`
  if (candidate.length <= 63) return candidate
  const hashed = `x-h-${sha256(Buffer.from(branch)).slice(0, 48)}-z`
  if (nameMap) nameMap[hashed] = branch
  return hashed
}

export function fromNativeBranch(nativeName, nameMap = null) {
  if (nativeName === "main") return "main"
  if (isInternalMainWorkBranch(nativeName) || nativeName.startsWith("x.tmp.")) return null
  if (nativeName.startsWith("x-h-") && nativeName.endsWith("-z"))
    return (nameMap && nameMap[nativeName]) || nativeName
  if (nativeName.startsWith("x-") && nativeName.endsWith("-z")) {
    const inner = nativeName.slice(2, -2)
    return inner.replace(/_([0-9a-f]{2})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  }
  return nativeName
}

// ---- private writes & <= 4,096 B lossless spill ------------------------------

function writeFileMode(path, data, mode = 0o600) {
  writeFileSync(path, data, { mode })
  chmodSync(path, mode)
}

function writeJson(path, obj, pretty = false) {
  writeFileMode(path, pretty ? JSON.stringify(obj, null, 1) : JSON.stringify(obj))
}

function mkdirPrivate(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { chmodSync(dir, 0o700) } catch { /* mountpoints or foreign dirs */ }
}

// Enforce <= 4,096 B inline output budget with lossless 0o600 spill to disk.
// Small responses (<= maxInlineBytes) return completely untouched.
export function enforceOutputBudget(payload, { maxInlineBytes = MAX_INLINE_BYTES, spillDir = DEFAULT_SPILL_DIR } = {}) {
  if (payload === null || payload === undefined || typeof payload !== "object") return payload
  const budget = Number.isFinite(maxInlineBytes) && maxInlineBytes > 256 ? Math.floor(maxInlineBytes) : MAX_INLINE_BYTES
  const fullJson = JSON.stringify(payload, null, 2)
  const byteLength = Buffer.byteLength(fullJson, "utf8")
  if (byteLength <= budget) return payload

  mkdirPrivate(spillDir)
  const digest = sha256(Buffer.from(fullJson, "utf8")).slice(0, 12)
  const spillPath = join(spillDir, `lfs-${digest}.json`)
  writeFileMode(spillPath, fullJson, 0o600)

  const summary = { spilled: true, byteLength, spillPath }
  const scalarKeys = [
    "ok", "backend", "packageVersion", "version", "project", "branch", "from",
    "commit", "parent", "workspace", "path", "destination", "outcome",
    "exitCode", "timedOut", "changed", "reused", "stale", "projectCreated",
    "files", "logicalBytes", "newBytes", "storedBytes", "savedBytes",
    "dedupRatio", "added", "modified", "deleted", "layer", "overwrote",
    "alreadyPublished", "conflict", "freedBytes", "op",
  ]
  for (const k of scalarKeys) {
    if (payload[k] !== undefined && (typeof payload[k] !== "string" || payload[k].length <= 240))
      summary[k] = payload[k]
  }
  for (const listKey of ["items", "matches", "commits", "projects", "changes", "conflicts", "skippedSecrets"]) {
    if (Array.isArray(payload[listKey])) {
      summary[`${listKey}Count`] = payload[listKey].length
      summary[`${listKey}Preview`] = payload[listKey].slice(0, 5)
    }
  }
  for (const textKey of ["text", "stdout", "stderr"]) {
    if (typeof payload[textKey] === "string" && payload[textKey].length > 0) {
      summary[`${textKey}Bytes`] = Buffer.byteLength(payload[textKey], "utf8")
      summary[`${textKey}Preview`] = payload[textKey].slice(0, 512)
    }
  }

  while (Buffer.byteLength(JSON.stringify(summary), "utf8") > budget) {
    const previewKey = Object.keys(summary).find((k) => k.endsWith("Preview"))
    if (previewKey) delete summary[previewKey]
    else break
  }
  return summary
}

// ---- importing & validating a source tree ------------------------------------

function canonicalForCompare(p) {
  let cur = resolve(p)
  const tail = []
  for (;;) {
    try { return join(realpathSync(cur), ...tail).toLowerCase() } catch { /* not there: walk up */ }
    const parent = dirname(cur)
    if (parent === cur) return resolve(p).toLowerCase()
    tail.unshift(cur.slice(parent.length + 1))
    cur = parent
  }
}

export function isUnderDir(targetPath, parentDir) {
  if (!targetPath || !parentDir) return false
  const t = canonicalForCompare(targetPath)
  const p = canonicalForCompare(parentDir)
  return t === p || t.startsWith(p + sep)
}

export function checkSourceDir(sourceDir, { configDir, storeRoot } = {}) {
  if (typeof sourceDir !== "string" || !sourceDir)
    throw new Error("source is required: the directory to import when the project is first created — pass the directory the user chose for this project")
  const given = resolve(sourceDir)
  if (!existsSync(given) || !statSync(given).isDirectory())
    throw new Error(`source is not a directory: ${sourceDir}`)
  const src = canonicalForCompare(given)
  const overlaps = (a, b) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
  const defaultAppCfg = join(homedir(), ".config", "m" + "agpie")
  const refuses = [
    [defaultAppCfg, "the host application's config directory, which holds plugin credentials (plugin-auth.json)"],
    [join(homedir(), ".ssh"), "the SSH directory"],
    [join(homedir(), ".aws"), "the AWS directory"],
    [join(homedir(), ".gnupg"), "the GnuPG directory"],
  ]
  if (configDir) refuses.unshift([configDir, "the host application's config directory, which holds plugin credentials (plugin-auth.json)"])
  for (const [dir, what] of refuses)
    if (overlaps(src, canonicalForCompare(dir)))
      throw new Error(`refusing to import ${given}: it is, contains, or sits inside ${what}`)
  if (src === canonicalForCompare(homedir()) || src === canonicalForCompare(parse(given).root))
    throw new Error(`refusing to import ${given}: importing a home directory or a filesystem root would sweep far more than one project into the store — pass the project's own directory`)
  if (storeRoot && overlaps(src, canonicalForCompare(storeRoot)))
    throw new Error(`refusing to import ${given}: it overlaps the plugin's own store`)
  return given
}

const KEY_FILE = /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\..*)?$/
export function isSecretPath(rel, { excludeGit = true } = {}) {
  return rel.split("/").some((seg) =>
    (excludeGit && seg === ".git") || seg === ".ssh" || seg === ".aws" || seg === ".gnupg" ||
    seg === ".netrc" || seg === ".env" || seg.startsWith(".env.") ||
    KEY_FILE.test(seg) || /\.(pem|key)$/i.test(seg))
}

const LWW_GIT_LINE = /^\s*!?\s*(?:\*\*\/)?\/?\.git(?:\/|\*|\s|$)/

export function sanitizeLwwGitRules(lwwText, { excludeGit = true } = {}) {
  const lines = String(lwwText ?? "").split(/\r?\n/)
  const hasGitRule = lines.some((line) => LWW_GIT_LINE.test(line))
  if (!hasGitRule) return { sanitized: false, text: String(lwwText ?? "") }
  if (!excludeGit)
    throw new Error("refusing .lww rules targeting .git/** while .git is included — LWW merges corrupt Git metadata")
  const filtered = lines.filter((line) => !LWW_GIT_LINE.test(line))
  return { sanitized: true, text: filtered.join("\n") }
}

function assertNoLwwGitTarget(filePath, content) {
  const norm = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "")
  if (norm === ".lww" || norm.endsWith("/.lww")) {
    const lines = String(content ?? "").split(/\r?\n/)
    if (lines.some((line) => LWW_GIT_LINE.test(line)))
      throw new Error("refusing to write .lww rules targeting .git/** — LWW merges corrupt Git metadata")
  }
}

export const IMPORT_MAX_FILES = 20000
export const IMPORT_MAX_BYTES = 512 * 1024 * 1024

export function checkImportLimits(files, maxFiles = IMPORT_MAX_FILES, maxBytes = IMPORT_MAX_BYTES) {
  let bytes = 0
  for (const f of files) bytes += f.size
  if (files.length > maxFiles)
    throw new Error(`source holds ${files.length} files, over the import limit of ${maxFiles} — pass the project's own directory, not a parent of it`)
  if (bytes > maxBytes)
    throw new Error(`source holds ${bytes} bytes, over the import limit of ${maxBytes} — pass the project's own directory, not a parent of it`)
}

export function walkSourceFiles(dir, { excludeGit = true, skipSecrets = true } = {}) {
  const files = [], skipped = []
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (excludeGit && e.name === ".git") { skipped.push(r); continue }
      if (skipSecrets && isSecretPath(r, { excludeGit })) { skipped.push(r); continue }
      const full = join(d, e.name)
      if (e.isDirectory()) walk(full, r)
      else if (e.isFile()) {
        const st = statSync(full)
        files.push({ rel: r, full, size: st.size, mode: st.mode & 0o777 })
      }
    }
  }
  walk(dir, "")
  return { files, skipped: skipped.sort() }
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n… [${s.length - n} more bytes]` : s)

function runShell(command, dir, timeoutMs, extraEnv = {}) {
  return new Promise((resolvePromise) => {
    const tmpPath = extraEnv.TMPDIR
    const cachePath = extraEnv.XDG_CACHE_HOME
    if (tmpPath) mkdirPrivate(tmpPath)
    if (cachePath) mkdirPrivate(cachePath)
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: dir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...extraEnv },
    })
    let out = "", err = "", timedOut = false, settled = false
    let timer = null
    const finish = (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolvePromise({ code: code ?? -1, stdout: clip(out, 8192), stderr: clip(err, 8192), timedOut })
    }
    timer = setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, "SIGKILL") }
      catch { try { child.kill("SIGKILL") } catch { /* already gone */ } }
      setTimeout(() => finish(-1), 250).unref()
    }, timeoutMs)
    child.stdout.on("data", (d) => { if (out.length < 65536) out += d })
    child.stderr.on("data", (d) => { if (err.length < 65536) err += d })
    child.on("error", (e) => { err += String(e); finish(-1) })
    child.on("exit", (code) => { setTimeout(() => finish(code), 25).unref() })
  })
}

// ---- native LayerFS v2.0.0+ detection & Plane-0 LAYERFS_ROOT routing ---------

const _verifiedBins = new Map()

function osAccountHome() {
  try { return userInfo().homedir } catch { return homedir() }
}

export function parseLayerfsVersion(raw) {
  const m = String(raw || "").trim().match(/layerfs\s+(\d+)\.(\d+)\.(\d+)/i)
  if (!m) return null
  const major = Number(m[1]), minor = Number(m[2]), patch = Number(m[3])
  const supported = major >= 2
  return { raw: `${major}.${minor}.${patch}`, major, minor, patch, supported }
}

export function detectLayerfsBinary(env = process.env, options = {}) {
  const explicit = options?.layerfsBin ?? env?.LAYERFS_BIN
  let candidates = []
  if (explicit !== undefined && explicit !== "") {
    candidates = [String(explicit)]
  } else {
    const homeLocalBin = join(homedir(), ".local", "bin", "layerfs")
    const accountLocalBin = join(osAccountHome(), ".local", "bin", "layerfs")
    const pathBins = String(env?.PATH || "")
      .split(delimiter)
      .filter(Boolean)
      .map((d) => join(d, "layerfs"))
    candidates = [...new Set([homeLocalBin, accountLocalBin, ...pathBins])]
  }

  for (const bin of candidates) {
    try {
      const st = statSync(bin)
      if (!st.isFile()) continue
      const cacheKey = `${bin}:${st.mtimeMs}`
      if (_verifiedBins.has(cacheKey)) return _verifiedBins.get(cacheKey)
      const res = spawnSync(bin, ["--version"], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      if (res.status !== 0) continue
      const parsed = parseLayerfsVersion(res.stdout || res.stderr)
      if (!parsed || !parsed.supported) continue
      const found = { binPath: resolve(bin), version: parsed.raw }
      _verifiedBins.set(cacheKey, found)
      return found
    } catch { /* try next */ }
  }
  return null
}

export function resolveLayerfsRoot(env = process.env, options = {}, workspaceOrSourcePath = "") {
  const explicit = options?.layerfsRoot || env?.LAYERFS_ROOT
  if (explicit) {
    const root = resolve(String(explicit))
    const plane = isUnderDir(root, BILI_ROOT_DIR)
      ? "bili"
      : canonicalForCompare(root) === canonicalForCompare(PORTABLE_LAYERFS_ROOT)
        ? "portable"
        : "custom"
    return { root, plane, explicit: true }
  }
  const target = workspaceOrSourcePath || options?.workspacePath || options?.cwd || process.cwd()
  if (isUnderDir(target, BILI_ROOT_DIR))
    return { root: BILI_LAYERFS_ROOT, plane: "bili", explicit: false }
  return { root: PORTABLE_LAYERFS_ROOT, plane: "portable", explicit: false }
}

export function storeHasProjectsOnDisk(env = process.env, options = {}) {
  const { root } = resolveLayerfsRoot(env, options)
  try {
    return existsSync(join(root, "home", "layerfs.json")) && existsSync(join(root, "home", "store"))
  } catch {
    return false
  }
}

function scanMountedTreeHazards(dir) {
  const sqliteWalFiles = []
  const nfdFiles = []
  const walk = (d, rel, depth) => {
    if (depth > 5 || sqliteWalFiles.length + nfdFiles.length >= 20) return
    let entries = []
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (process.platform === "darwin" && e.name !== e.name.normalize("NFC"))
        nfdFiles.push(r)
      if (/\.(sqlite|sqlite3|db)-wal$/i.test(e.name))
        sqliteWalFiles.push(r)
      if (e.isDirectory()) walk(join(d, e.name), r, depth + 1)
    }
  }
  walk(dir, "", 0)
  return { sqliteWalFiles, nfdFiles }
}

function stageCleanImportDirectory(sourceDir, stagingRoot, {
  excludeGit = true,
  skipSecrets = true,
  maxFiles = IMPORT_MAX_FILES,
  maxBytes = IMPORT_MAX_BYTES,
} = {}) {
  const lwwPath = join(sourceDir, ".lww")
  let lwwCheck = { sanitized: false, text: "" }
  if (existsSync(lwwPath) && statSync(lwwPath).isFile()) {
    lwwCheck = sanitizeLwwGitRules(readFileSync(lwwPath, "utf8"), { excludeGit })
  }

  const { files, skipped } = walkSourceFiles(sourceDir, { excludeGit, skipSecrets })
  checkImportLimits(files, maxFiles, maxBytes)

  mkdirPrivate(stagingRoot)
  const staged = mkdtempSync(join(stagingRoot, "import-stage-"))
  chmodSync(staged, 0o700)

  // Fast path on macOS APFS: clone top-level non-secret, non-.git entries via `cp -cR`
  // (`clonefile(2)` CoW, 0 extra blocks), then prune any nested secret/.git paths.
  const topEntries = readdirSync(sourceDir, { withFileTypes: true })
  let usedApfsClone = false
  if (process.platform === "darwin" && topEntries.length > 0) {
    usedApfsClone = true
    for (const e of topEntries) {
      if (excludeGit && e.name === ".git") continue
      if (skipSecrets && isSecretPath(e.name, { excludeGit })) continue
      const r = spawnSync("/bin/cp", ["-cR", join(sourceDir, e.name), join(staged, e.name)], { stdio: "ignore" })
      if (r.status !== 0) {
        usedApfsClone = false
        rmSync(staged, { recursive: true, force: true })
        mkdirPrivate(staged)
        break
      }
    }
    if (usedApfsClone) {
      for (const rel of skipped) {
        const p = join(staged, ...rel.split("/"))
        if (existsSync(p)) rmSync(p, { recursive: true, force: true })
      }
    }
  }

  if (!usedApfsClone) {
    for (const f of files) {
      const dst = join(staged, ...f.rel.split("/"))
      mkdirSync(dirname(dst), { recursive: true })
      copyFileSync(f.full, dst)
      chmodSync(dst, f.mode ?? 0o644)
    }
  }

  if (lwwCheck.sanitized && existsSync(join(staged, ".lww"))) {
    writeFileSync(join(staged, ".lww"), lwwCheck.text, "utf8")
  }

  const logicalBytes = files.reduce((n, f) => n + f.size, 0)
  return { staged, filesCount: files.length, logicalBytes, skipped, lwwSanitized: lwwCheck.sanitized }
}

function checkNestedMergeUnits(units) {
  if (!Array.isArray(units) || units.length < 2) return
  const patterns = units.flatMap((u) => (typeof u === "string" ? [u] : Array.isArray(u?.patterns) ? u.patterns : []))
    .map((p) => String(p).replace(/\/+$/, ""))
    .filter(Boolean)
  for (let i = 0; i < patterns.length; i++) {
    for (let j = 0; j < patterns.length; j++) {
      if (i !== j && patterns[i].startsWith(patterns[j] + "/"))
        throw new Error(`refusing nested --units patterns (${JSON.stringify(patterns[i])} inside ${JSON.stringify(patterns[j])}): upstream LayerFS v2.0.1 bug #1590 can silently drop winning child files`)
    }
  }
}

// ---- NativeBackend (Pure LayerFS v2.0.0+ CLI/Store Driver) -------------------

const _rootExecQueues = new Map()

export class NativeBackend {
  kind = "native"

  constructor(options = {}, env = process.env) {
    const opts = typeof options === "string" ? { layerfsRoot: options } : (options || {})
    const detected = opts._detected || detectLayerfsBinary(env, opts)
    if (!detected) throw new LayerfsBinaryNotFoundError()
    this.binPath = detected.binPath
    this.version = detected.version
    this.env = env
    this.options = opts
    const initial = resolveLayerfsRoot(env, opts)
    this.root = initial.root
    this.plane = initial.plane
    this._explicitRoot = initial.explicit
    this.storeName = opts.store || "local"
    this.maxInlineBytes = opts.maxInlineBytes ?? MAX_INLINE_BYTES
    this.spillDir = opts.spillDir || DEFAULT_SPILL_DIR
    this._initializedRoots = new Map() // root -> storeName
    this._projectRoots = new Map()     // project -> root
    this._knownProjects = new Set()    // `${root}::${store}::${project}`
  }

  _metaDir(root = this.root) { return join(root, ".plugin-meta") }
  _mountsRoot(root = this.root) { return join(this._metaDir(root), "mounts") }
  _scratchRoot(root = this.root) { return join(this._metaDir(root), "scratch") }
  _stagingRoot(root = this.root) { return join(this._metaDir(root), "staging") }
  _branchMapPath(root = this.root) { return join(this._metaDir(root), "branch-names.json") }
  _eventsPath(root = this.root) { return join(this._metaDir(root), "events.json") }

  _readBranchMap(root = this.root) {
    try { return JSON.parse(readFileSync(this._branchMapPath(root), "utf8")) } catch { return {} }
  }
  _writeBranchMap(root, map) {
    mkdirPrivate(this._metaDir(root))
    writeJson(this._branchMapPath(root), map)
  }
  _encodeBranch(branch, root = this.root) {
    const map = this._readBranchMap(root)
    const before = Object.keys(map).length
    const encoded = toNativeBranch(branch, map)
    if (Object.keys(map).length > before) this._writeBranchMap(root, map)
    return encoded
  }
  _decodeBranch(nativeBranch, root = this.root) {
    return fromNativeBranch(nativeBranch, this._readBranchMap(root))
  }

  recordEvent(event, root = this.root) {
    mkdirPrivate(this._metaDir(root))
    const p = this._eventsPath(root)
    let events = []
    try { events = JSON.parse(readFileSync(p, "utf8")) } catch { /* first event */ }
    events.push({ t: nowIso(), ...event })
    if (events.length > 500) events = events.slice(-500)
    writeFileMode(p, JSON.stringify(events))
  }

  readEvents(root = this.root) {
    try { return JSON.parse(readFileSync(this._eventsPath(root), "utf8")) } catch { return [] }
  }

  _eventIndexByCommit(root = this.root, project = "") {
    const authoringKinds = new Set(["import", "checkpoint", "merge", "publish", "file_write", "file_apply"])
    const idx = new Map()
    for (const e of this.readEvents(root)) {
      if (!authoringKinds.has(e.kind)) continue
      if (project && e.project && e.project !== project) continue
      if (e.commit && (e.kind !== "publish" || !idx.has(e.commit))) idx.set(e.commit, e)
      if (e.sourceCommit && !idx.has(e.sourceCommit)) idx.set(e.sourceCommit, e)
    }
    return idx
  }

  // Plane-0 auto-routing + fail-closed residency guard:
  // Any source path under ~/bilibili routes strictly to BILI_LAYERFS_ROOT and is
  // NEVER allowed to enter PORTABLE_LAYERFS_ROOT or any non-bili, non-temp store.
  _rootForSource(sourceDir) {
    if (sourceDir && isUnderDir(sourceDir, BILI_ROOT_DIR)) {
      if (this._explicitRoot) {
        const isPortable = canonicalForCompare(this.root) === canonicalForCompare(PORTABLE_LAYERFS_ROOT)
        const inBili = isUnderDir(this.root, BILI_ROOT_DIR)
        const inTmp = isUnderDir(this.root, tmpdir()) || isUnderDir(this.root, "/tmp")
        if (isPortable || (!inBili && !inTmp)) {
          throw new Plane0Violation(
            `Plane-0 residency violation: refusing to import ${sourceDir} into non-bili LayerFS root ${this.root}`,
          )
        }
        return this.root
      }
      return BILI_LAYERFS_ROOT
    }
    if (!this._explicitRoot && sourceDir) return PORTABLE_LAYERFS_ROOT
    return this.root
  }

  async _rootForProject(project, sourceDir = "") {
    if (this._projectRoots.has(project)) {
      const existing = this._projectRoots.get(project)
      if (sourceDir) this._rootForSource(sourceDir) // enforce Plane0Violation even on cached project
      return existing
    }
    if (sourceDir) {
      const r = this._rootForSource(sourceDir)
      this._projectRoots.set(project, r)
      return r
    }
    if (!this._explicitRoot) {
      for (const candidate of [...new Set([this.root, PORTABLE_LAYERFS_ROOT, BILI_LAYERFS_ROOT])]) {
        if (!existsSync(join(candidate, "home", "layerfs.json"))) continue
        const store = await this._ensureRoot(candidate)
        const { code } = await this._execLfs(candidate, ["project", "get", `${store}/${project}`], { check: false })
        if (code === 0) {
          this._projectRoots.set(project, candidate)
          return candidate
        }
      }
    }
    return this.root
  }

  _childEnv(root, caller = "plugin_layerfs") {
    const binDir = dirname(this.binPath)
    const curPath = this.env?.PATH || process.env.PATH || ""
    const idleEnv = {}
    if (
      this.options?.fastIdle === true ||
      this.env?.LAYERFS_TEST_HOST_IDLE_MS ||
      (this.options?.fastIdle !== false && (root.startsWith("/tmp/") || root.startsWith("/private/tmp/")))
    ) {
      idleEnv.LAYERFS_TEST_HOST_IDLE_MS = this.env?.LAYERFS_TEST_HOST_IDLE_MS || "150"
      idleEnv.LAYERFS_TEST_HOST_WORKER_IDLE_MS = this.env?.LAYERFS_TEST_HOST_WORKER_IDLE_MS || "150"
    }
    const safeCaller = (caller || "plugin_layerfs").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "plugin_layerfs"
    return {
      ...process.env,
      ...this.env,
      ...idleEnv,
      PATH: curPath ? `${binDir}${delimiter}${curPath}` : binDir,
      LAYERFS_ROOT: root,
      LAYERFS_CALLER: safeCaller,
    }
  }

  _execLfs(root, args, { stdin = null, caller = "plugin_layerfs", check = true, timeoutMs = 120000 } = {}) {
    const key = resolve(root || this.root)
    const run = () => new Promise((resolvePromise, rejectPromise) => {
      const safeCaller = (caller || "plugin_layerfs").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "plugin_layerfs"
      const fullArgs = [...args, "--caller", safeCaller, "--json", "--detail"]
      const child = spawn(this.binPath, fullArgs, {
        env: this._childEnv(root, safeCaller),
        stdio: [stdin !== null ? "pipe" : "ignore", "pipe", "pipe"],
      })
      let stdout = "", stderr = "", settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill("SIGKILL") } catch { /* ignore */ }
        rejectPromise(new Error(`layerfs ${args.slice(0, 2).join(" ")} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      child.stdout.on("data", (d) => { stdout += d.toString("utf8") })
      child.stderr.on("data", (d) => { stderr += d.toString("utf8") })
      child.on("error", (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        rejectPromise(err)
      })
      child.on("close", (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const raw = (code === 0 ? stdout : (stderr || stdout)).trim()
        let data = {}
        if (raw) {
          const line = raw.split("\n").find((l) => l.trim().startsWith("{")) || raw
          try { data = JSON.parse(line) } catch { data = { raw } }
        }
        if (check && code !== 0) {
          const err = new Error(data?.message ? `LayerFS ${data.error || "Error"}: ${data.message}` : `layerfs ${args.slice(0, 2).join(" ")} failed (exit ${code}): ${raw}`)
          err.exitCode = code
          err.layerfsError = data?.error || null
          err.detail = data
          rejectPromise(err)
          return
        }
        resolvePromise({ code: code ?? -1, data })
      })
      if (stdin !== null) {
        child.stdin.write(typeof stdin === "string" ? Buffer.from(stdin, "utf8") : stdin)
        child.stdin.end()
      }
    })
    const prev = _rootExecQueues.get(key) ?? Promise.resolve()
    const next = prev.then(run, run)
    const tail = next.then(() => undefined, () => undefined).finally(() => {
      if (_rootExecQueues.get(key) === tail) _rootExecQueues.delete(key)
    })
    _rootExecQueues.set(key, tail)
    return next
  }

  async _ensureRoot(root = this.root) {
    if (this._initializedRoots.has(root)) return this._initializedRoots.get(root)
    mkdirPrivate(root)
    if (!existsSync(join(root, "home", "layerfs.json"))) {
      await this._execLfs(root, ["home", "init"])
    }
    const { data: stores } = await this._execLfs(root, ["store", "list"])
    const items = stores?.items || []
    let store = this.storeName
    if (!items.some((s) => s.store === store)) {
      const existingSqlite = items.find((s) => s.engine === "sqlite")
      if (existingSqlite && !this.options?.store) {
        store = existingSqlite.store
      } else {
        await this._execLfs(root, ["store", "create", store])
      }
    }
    this._initializedRoots.set(root, store)
    return store
  }

  _wsName(project, branch) {
    const slug = `${project}-${branch}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 22) || "ws"
    const hash = sha256(Buffer.from(`${project}\0${branch}`)).slice(0, 12)
    return `ws-${slug}-${hash}`
  }

  _mountDir(root, project, branch) {
    return join(this._mountsRoot(root), project, encodeBranchName(branch))
  }

  _scratchDir(root, project, branch) {
    return join(this._scratchRoot(root), project, encodeBranchName(branch))
  }

  async _projectExists(root, store, project) {
    const { code } = await this._execLfs(root, ["project", "get", `${store}/${project}`], { check: false })
    return code === 0
  }

  async _branchGet(root, store, project, branch) {
    const nb = this._encodeBranch(branch, root)
    const { code, data } = await this._execLfs(root, ["branch", "get", `${store}/${project}`, nb], { check: false })
    if (code !== 0) return null
    return data
  }

  async _removeMainWorkBranches(root, store, project, caller = "plugin_layerfs") {
    const { code, data } = await this._execLfs(root, ["branch", "list", `${store}/${project}`], { caller, check: false })
    if (code !== 0) return
    for (const item of data?.items || []) {
      if (item?.branch && isInternalMainWorkBranch(item.branch)) {
        await this._execLfs(root, ["branch", "remove", `${store}/${project}`, item.branch], { caller, check: false })
      }
    }
  }

  async _forkMainWorkBranch(root, store, project, caller = "plugin_layerfs") {
    const first = await this._execLfs(root, ["branch", "fork", `${store}/${project}`, NATIVE_MAIN_WORK_BRANCH, "main"], { caller, check: false })
    if (first.code === 0) return NATIVE_MAIN_WORK_BRANCH
    const rotated = `x.main.ws.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    await this._execLfs(root, ["branch", "fork", `${store}/${project}`, rotated, "main"], { caller })
    return rotated
  }

  async _ensureMainWorkBranch(root, store, project, caller = "plugin_layerfs") {
    const mainInfo = await this._branchGet(root, store, project, "main")
    if (!mainInfo) throw new Error(`no project ${project}`)
    const { code, data } = await this._execLfs(root, ["branch", "list", `${store}/${project}`], { caller, check: false })
    const active = code === 0 ? (data?.items || []).filter((b) => b?.branch && isInternalMainWorkBranch(b.branch)) : []
    const matching = active.find((b) => b.root === mainInfo.root)
    if (matching && active.length === 1) {
      return { commit: mainInfo.commit, workBranch: matching.branch }
    }
    if (active.length) await this._removeMainWorkBranches(root, store, project, caller)
    const workBranch = await this._forkMainWorkBranch(root, store, project, caller)
    return { commit: mainInfo.commit, workBranch }
  }

  async _findMountedWorkspace(root, store, project, branch) {
    const expectedHandle = `host:${this._wsName(project, branch)}`
    const { code, data } = await this._execLfs(root, ["workspace", "list", "--project", `${store}/${project}`], { check: false })
    if (code !== 0) return null
    return (data?.items || []).find((w) => w.workspace === expectedHandle) || null
  }

  // ---- Project Import & Provision --------------------------------------------

  async importProject(project, sourceDir, {
    excludeGit = true,
    skipSecrets = true,
    configDir,
    agent = "",
  } = {}) {
    checkProject(project)
    const root = this._rootForSource(sourceDir)
    const src = checkSourceDir(sourceDir, { configDir, storeRoot: root })
    const store = await this._ensureRoot(root)
    this._projectRoots.set(project, root)

    if (await this._projectExists(root, store, project)) {
      const info = await this._branchGet(root, store, project, "main")
      return { created: false, project, store, root, commit: info?.commit || null, backend: this.kind }
    }

    const { staged, filesCount, logicalBytes, skipped, lwwSanitized } = stageCleanImportDirectory(
      src,
      this._stagingRoot(root),
      {
        excludeGit,
        skipSecrets,
        maxFiles: this.options?.maxImportFiles ?? IMPORT_MAX_FILES,
        maxBytes: this.options?.maxImportBytes ?? IMPORT_MAX_BYTES,
      },
    )
    try {
      const { data } = await this._execLfs(root, ["project", "init", `${store}/${project}`, staged], { caller: agent })
      this.recordEvent({
        kind: "import",
        project,
        branch: "main",
        commit: data.commit,
        message: `Import ${src}`,
        files: filesCount,
        logicalBytes,
        delta: { added: filesCount, modified: 0, deleted: 0 },
        ...(agent ? { agent } : {}),
      }, root)
      return {
        created: true,
        project,
        store,
        root,
        commit: data.commit,
        rootHash: data.root,
        files: filesCount,
        logicalBytes,
        gitExcluded: excludeGit,
        skipped,
        ...(lwwSanitized ? { lwwSanitized: true } : {}),
        backend: this.kind,
      }
    } finally {
      rmSync(staged, { recursive: true, force: true })
    }
  }

  async provision(project, branch = "main", sourceDir, agent = "", opts = {}) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project, sourceDir)
    const store = await this._ensureRoot(root)
    let created = { created: false, skipped: [] }
    const projKey = `${root}::${store}::${project}`

    if (!this._knownProjects.has(projKey) && !(await this._projectExists(root, store, project))) {
      if (!sourceDir)
        throw new Error("source is required: the directory to import when the project is first created — pass the directory the user chose for this project")
      created = await this.importProject(project, sourceDir, {
        excludeGit: opts.excludeGit ?? true,
        skipSecrets: opts.skipSecrets ?? true,
        configDir: opts.configDir,
        agent,
      })
      this._knownProjects.add(projKey)
    } else {
      this._knownProjects.add(projKey)
      if (sourceDir) checkSourceDir(sourceDir, { configDir: opts.configDir, storeRoot: root })
    }

    this._projectRoots.set(project, root)
    const bInfo = await this._branchGet(root, store, project, branch)
    if (!bInfo) throw new Error(`no branch ${branch} in project ${project}`)
    const headId = bInfo.commit

    const makeHeadlessResult = async (mountFallbackReason = "") => {
      const { data: stats } = await this._execLfs(
        root,
        ["project", "stats", `${store}/${project}`, "--branch", branch === "main" ? "main" : this._encodeBranch(branch, root)],
        { caller: agent },
      )
      if (mountFallbackReason) {
        this.recordEvent({
          kind: "provision",
          project,
          branch,
          path: null,
          mode: "headless",
          mountFallbackReason,
          commit: headId,
          ...(agent ? { agent } : {}),
        }, root)
      }
      return {
        path: null,
        mode: "headless",
        ...(mountFallbackReason ? { mountFallbackReason } : {}),
        project,
        branch,
        backend: this.kind,
        commit: headId,
        reused: !created.created,
        files: stats.file_count,
        logicalBytes: stats.size,
        ...(created.created ? { projectCreated: true, gitExcluded: created.gitExcluded } : {}),
        ...(created.lwwSanitized ? { lwwSanitized: true } : {}),
        ...(created.skipped?.length ? { importSkipped: created.skipped.length, skippedSecrets: created.skipped } : {}),
      }
    }

    if (opts.mode === "headless") return makeHeadlessResult()

    if (opts.modeExplicit !== true) {
      const preflightReason = linuxHostMountUnavailableReason({
        pathEnv: this.env?.PATH || process.env.PATH || "",
      })
      if (preflightReason) return makeHeadlessResult(preflightReason)
    }

    const existingWs = await this._findMountedWorkspace(root, store, project, branch)
    const scratchBase = this._scratchDir(root, project, branch)
    for (const sub of [".tmp", ".cache", "sqlite"]) mkdirPrivate(join(scratchBase, sub))

    if (existingWs) {
      const { data: st } = await this._execLfs(root, ["workspace", "status", existingWs.workspace], { caller: agent })
      const effectiveCommit = branch === "main" ? headId : (st.commit || headId)
      return {
        path: existingWs.path,
        workspace: existingWs.workspace,
        project,
        branch,
        backend: this.kind,
        commit: effectiveCommit,
        reused: true,
        stale: Boolean(st.branch_moved || (branch !== "main" && st.commit && st.commit !== headId)),
        scratchDir: scratchBase,
        sqliteScratchDir: join(scratchBase, "sqlite"),
      }
    }

    let mountNativeBranch
    if (branch === "main") {
      const { workBranch } = await this._ensureMainWorkBranch(root, store, project, agent)
      mountNativeBranch = workBranch
    } else {
      mountNativeBranch = this._encodeBranch(branch, root)
    }

    const mountDir = this._mountDir(root, project, branch)
    if (existsSync(mountDir) && !isPathMounted(mountDir)) rmSync(mountDir, { recursive: true, force: true })
    mkdirPrivate(mountDir)
    const wsName = this._wsName(project, branch)
    let mounted
    try {
      if (opts._forceMountUnavailable) throw new Error(String(opts._forceMountUnavailable))
      const res = await this._execLfs(
        root,
        ["workspace", "mount", `${store}/${project}`, mountNativeBranch, "--host", "--name", wsName, "--path", mountDir],
        { caller: agent },
      )
      mounted = res.data
    } catch (mountErr) {
      if (existsSync(mountDir) && !isPathMounted(mountDir)) {
        try { rmSync(mountDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
      if (opts.modeExplicit === true) throw mountErr
      try { rmSync(scratchBase, { recursive: true, force: true }) } catch { /* ignore */ }
      if (branch === "main") {
        await this._removeMainWorkBranches(root, store, project, agent)
      }
      const { code: wCode, data: wList } = await this._execLfs(root, ["workspace", "list"], { check: false })
      if (wCode === 0 && (wList?.items || []).length === 0) {
        stopRootDaemons(root)
      }
      return makeHeadlessResult(String(mountErr?.message || mountErr))
    }
    const { data: stats } = await this._execLfs(
      root,
      ["project", "stats", `${store}/${project}`, "--branch", branch === "main" ? "main" : mountNativeBranch],
      { caller: agent },
    )

    const hazards = scanMountedTreeHazards(mounted.path)
    const warnings = []
    if (hazards.sqliteWalFiles.length)
      warnings.push(`SQLite WAL file(s) detected on loopback NFSv3 mount (${hazards.sqliteWalFiles.slice(0, 3).join(", ")}); route live SQLite WAL DBs to sqliteScratchDir (${join(scratchBase, "sqlite")}) to avoid macOS SQLITE_CANTOPEN (14).`)
    if (hazards.nfdFiles.length)
      warnings.push(`macOS NFD filename(s) detected (${hazards.nfdFiles.slice(0, 3).join(", ")}); loopback NFS -o nfc can create NFC twins (#1621).`)

    this.recordEvent({
      kind: "provision",
      project,
      branch,
      path: mounted.path,
      workspace: mounted.workspace,
      commit: headId,
      ...(agent ? { agent } : {}),
    }, root)
    return {
      path: mounted.path,
      workspace: mounted.workspace,
      project,
      branch,
      backend: this.kind,
      commit: headId,
      reused: false,
      files: stats.file_count,
      logicalBytes: stats.size,
      scratchDir: scratchBase,
      sqliteScratchDir: join(scratchBase, "sqlite"),
      ...(warnings.length ? { warnings } : {}),
      ...(created.created ? { projectCreated: true, gitExcluded: created.gitExcluded } : {}),
      ...(created.lwwSanitized ? { lwwSanitized: true } : {}),
      ...(created.skipped?.length ? { importSkipped: created.skipped.length, skippedSecrets: created.skipped } : {}),
    }
  }

  // ---- Fork, Checkpoint, Publish, Merge --------------------------------------

  async fork(project, branch, from = "main", agent = "", opts = {}) {
    checkProject(project); checkBranch(branch); checkBranch(from)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    if (!(await this._projectExists(root, store, project))) throw new Error(`no project ${project}`)
    if (await this._branchGet(root, store, project, branch))
      throw new Error(`branch ${branch} already exists in project ${project}`)
    const fromInfo = await this._branchGet(root, store, project, from)
    if (!fromInfo) throw new Error(`no branch ${from} in project ${project}`)

    const nb = this._encodeBranch(branch, root)
    const nfrom = from === "main" ? "main" : this._encodeBranch(from, root)
    const args = ["branch", "fork", `${store}/${project}`, nb, nfrom]
    if (opts.at) args.push("--at", String(opts.at))
    const { data } = await this._execLfs(root, args, { caller: agent })
    this.recordEvent({ kind: "fork", project, branch, from, commit: data.commit, ...(agent ? { agent } : {}) }, root)
    return { project, branch, from, commit: data.commit, base: data.base, copiedBytes: 0, backend: this.kind }
  }

  async checkpoint(project, branch = "main", message = "", agent = "") {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const ws = await this._findMountedWorkspace(root, store, project, branch)
    if (!ws) {
      const bInfo = await this._branchGet(root, store, project, branch)
      if (!bInfo) throw new Error(`no workspace for ${project}/${branch}; provision it first`)
      const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
      const { data: stats } = await this._execLfs(root, ["project", "stats", `${store}/${project}`, "--branch", nb], { caller: agent })
      const { data: stores } = await this._execLfs(root, ["store", "list", "--with", "stats"], { caller: agent })
      const storedBytes = (stores?.items || []).find((s) => s.store === store)?.size ?? 0
      const logicalBytes = stats?.size ?? 0
      const files = stats?.file_count ?? 0
      return {
        commit: bInfo.commit,
        parent: bInfo.commit,
        branch,
        mode: "headless",
        message: message || "Checkpoint",
        unchanged: true,
        added: 0,
        modified: 0,
        deleted: 0,
        files,
        logicalBytes,
        newBytes: 0,
        storedBytes,
        savedBytes: logicalBytes,
        backend: this.kind,
      }
    }

    const lwwMounted = join(ws.path, ".lww")
    if (existsSync(lwwMounted) && statSync(lwwMounted).isFile()) {
      assertNoLwwGitTarget(".lww", readFileSync(lwwMounted, "utf8"))
    }

    const prevInfo = await this._branchGet(root, store, project, branch)
    const parent = prevInfo?.commit || null
    const { data: chg } = await this._execLfs(root, ["workspace", "changes", ws.workspace, "--limit", "1000"], { caller: agent })
    let added = 0, modified = 0, deleted = 0
    for (const item of chg?.items || []) {
      if (item.change === "added") added++
      else if (item.change === "deleted" || item.change === "removed") deleted++
      else modified++
    }

    const msg = message || "Checkpoint"
    // Omit `--expected` on `workspace commit` to avoid LayerFS v2.0.1 Direct-route Store bug.
    const { data: committed } = await this._execLfs(root, ["workspace", "commit", ws.workspace, "-m", msg], { caller: agent })
    let finalCommit = committed.commit
    let newBytes = 0

    if (!committed.unchanged) {
      const { data: cmeta } = await this._execLfs(root, ["commit", "get", `${store}/${project}`, committed.commit], { caller: agent })
      newBytes = cmeta?.new_stored_bytes ?? 0
      if (branch === "main") {
        const pubArgs = ["branch", "publish", `${store}/${project}`, ws.branch || NATIVE_MAIN_WORK_BRANCH]
        if (parent) pubArgs.push("--expected", parent)
        const { data: pub } = await this._execLfs(root, pubArgs, { caller: agent })
        finalCommit = pub.commit
      }
    } else if (branch === "main" && parent) {
      finalCommit = parent
    }

    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const { data: stats } = await this._execLfs(root, ["project", "stats", `${store}/${project}`, "--branch", nb], { caller: agent })
    const { data: stores } = await this._execLfs(root, ["store", "list", "--with", "stats"], { caller: agent })
    const storedBytes = (stores?.items || []).find((s) => s.store === store)?.size ?? 0
    const logicalBytes = stats?.size ?? 0
    const files = stats?.file_count ?? 0

    this.recordEvent({
      kind: "checkpoint",
      project,
      branch,
      commit: finalCommit,
      ...(finalCommit !== committed.commit ? { sourceCommit: committed.commit } : {}),
      message: msg,
      added,
      modified,
      deleted,
      files,
      logicalBytes,
      newBytes,
      delta: { added, modified, deleted },
      ...(agent ? { agent } : {}),
    }, root)
    return {
      commit: finalCommit,
      ...(finalCommit !== committed.commit ? { sourceCommit: committed.commit } : {}),
      parent,
      branch,
      message: msg,
      unchanged: Boolean(committed.unchanged),
      added,
      modified,
      deleted,
      files,
      logicalBytes,
      newBytes,
      storedBytes,
      savedBytes: Math.max(0, logicalBytes - newBytes),
      backend: this.kind,
    }
  }

  async _assertCleanOrAutoCommit(root, store, project, branchesToCheck, { autoCommitDirty = false, opName = "merge", agent = "" } = {}) {
    for (const b of [...new Set(branchesToCheck)]) {
      const ws = await this._findMountedWorkspace(root, store, project, b)
      if (!ws) continue
      const { data: st } = await this._execLfs(root, ["workspace", "status", ws.workspace], { caller: agent })
      const dirty = st?.changes || []
      if (dirty.length > 0 || st?.pending_merge) {
        if (autoCommitDirty) {
          await this.checkpoint(project, b, `Auto-checkpoint before ${opName}`, agent)
        } else {
          const sample = dirty.slice(0, 3).map((c) => c.path).join(", ")
          throw new Error(
            `refusing to ${opName} on ${project}/${b} while workspace ${ws.workspace} has ${dirty.length} uncommitted overlay change(s)${sample ? ` (${sample})` : ""} — #1749 silent-discard guard: checkpoint the workspace first, or pass autoCommitDirty: true`,
          )
        }
      }
    }
  }

  async _remountIfOpen(root, store, project, branch, agent = "") {
    const ws = await this._findMountedWorkspace(root, store, project, branch)
    if (!ws) {
      if (branch === "main") {
        await this._removeMainWorkBranches(root, store, project, agent)
      }
      return
    }
    const mountPath = ws.path
    await this._execLfs(root, ["workspace", "unmount", ws.workspace], { caller: agent, check: false })
    if (isPathMounted(mountPath)) {
      if (process.platform === "darwin") spawnSync("/sbin/umount", ["-f", mountPath], { stdio: "ignore" })
      else spawnSync("umount", ["-l", mountPath], { stdio: "ignore" })
    }
    mkdirPrivate(mountPath)
    let mountNativeBranch
    if (branch === "main") {
      await this._removeMainWorkBranches(root, store, project, agent)
      mountNativeBranch = await this._forkMainWorkBranch(root, store, project, agent)
    } else {
      mountNativeBranch = this._encodeBranch(branch, root)
    }
    await this._execLfs(
      root,
      ["workspace", "mount", `${store}/${project}`, mountNativeBranch, "--host", "--name", this._wsName(project, branch), "--path", mountPath],
      { caller: agent },
    )
  }

  async merge(project, targetBranch, sourceBranch, {
    message = "",
    into,
    units,
    autoCommitDirty = false,
    allowNestedUnits = false,
    agent = "",
  } = {}) {
    checkProject(project); checkBranch(targetBranch); checkBranch(sourceBranch)
    if (units && !allowNestedUnits) checkNestedMergeUnits(units)

    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    if (!(await this._projectExists(root, store, project))) throw new Error(`no project ${project}`)

    // #1749 Mechanical Dirty-Overlay Guard across target, source, and destination branches
    const checkedBranches = into ? [targetBranch, sourceBranch, into] : [targetBranch, sourceBranch]
    await this._assertCleanOrAutoCommit(root, store, project, checkedBranches, {
      autoCommitDirty,
      opName: "merge",
      agent,
    })

    const nSource = sourceBranch === "main" ? "main" : this._encodeBranch(sourceBranch, root)
    const msg = message || `Merge ${sourceBranch} into ${into || targetBranch}`

    if (targetBranch === "main" && !into) {
      const mainBefore = (await this._branchGet(root, store, project, "main"))?.commit
      const integ = `x.tmp.m.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      await this._execLfs(root, ["branch", "fork", `${store}/${project}`, integ, "main"], { caller: agent })
      try {
        const mArgs = ["branch", "merge", `${store}/${project}`, integ, nSource, "-m", msg]
        if (units) mArgs.push("--units", JSON.stringify(units))
        const { code, data } = await this._execLfs(root, mArgs, { caller: agent, check: false })
        if (code !== 0) {
          const err = new Error(data?.message || `${targetBranch} + ${sourceBranch} merge failed`)
          if (data?.error === "Conflict") { err.code = "CONFLICT"; err.conflicts = data?.conflicts || [] }
          throw err
        }
        const pubArgs = ["branch", "publish", `${store}/${project}`, integ]
        if (mainBefore) pubArgs.push("--expected", mainBefore)
        const { data: pub } = await this._execLfs(root, pubArgs, { caller: agent })
        await this._remountIfOpen(root, store, project, "main", agent)
        this.recordEvent({
          kind: "merge",
          project,
          branch: "main",
          from: sourceBranch,
          commit: pub.commit,
          sourceCommit: data.commit,
          message: msg,
          ...(agent ? { agent } : {}),
        }, root)
        return {
          project,
          branch: "main",
          from: sourceBranch,
          commit: pub.commit,
          sourceCommit: data.commit,
          outcome: data.outcome || "merged",
          fastForward: Boolean(data.fast_forward),
          parent: data.parent,
          secondParent: data.second_parent,
          mergeBase: data.merge_base,
          backend: this.kind,
        }
      } finally {
        await this._execLfs(root, ["branch", "remove", `${store}/${project}`, integ], { caller: agent, check: false })
      }
    }

    const nTarget = targetBranch === "main" ? "main" : this._encodeBranch(targetBranch, root)
    const mArgs = ["branch", "merge", `${store}/${project}`, nTarget, nSource, "-m", msg]
    if (into) {
      checkBranch(into)
      mArgs.push("--into", this._encodeBranch(into, root))
    }
    if (units) mArgs.push("--units", JSON.stringify(units))

    const { code, data } = await this._execLfs(root, mArgs, { caller: agent, check: false })
    if (code !== 0) {
      const err = new Error(data?.message || `${targetBranch} + ${sourceBranch} merge failed`)
      if (data?.error === "Conflict") { err.code = "CONFLICT"; err.conflicts = data?.conflicts || [] }
      throw err
    }

    const landedBranch = into || targetBranch
    await this._remountIfOpen(root, store, project, landedBranch, agent)
    this.recordEvent({
      kind: "merge",
      project,
      branch: landedBranch,
      from: sourceBranch,
      commit: data.commit,
      message: msg,
      ...(agent ? { agent } : {}),
    }, root)
    return {
      project,
      branch: landedBranch,
      from: sourceBranch,
      commit: data.commit,
      unchanged: Boolean(data.unchanged),
      outcome: data.outcome || "merged",
      fastForward: Boolean(data.fast_forward),
      parent: data.parent,
      secondParent: data.second_parent,
      mergeBase: data.merge_base,
      backend: this.kind,
    }
  }

  async publish(project, branch, { force = false, autoCommitDirty = false, agent = "" } = {}) {
    checkProject(project); checkBranch(branch)
    if (branch === "main") throw new Error("publish names a branch other than main; main is what gets published to")
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)

    await this._assertCleanOrAutoCommit(root, store, project, [branch, "main"], {
      autoCommitDirty,
      opName: "publish",
      agent,
    })

    const bInfo = await this._branchGet(root, store, project, branch)
    if (!bInfo) throw new Error(`no branch ${branch} in project ${project}`)
    const mainInfo = await this._branchGet(root, store, project, "main")
    if (!mainInfo) throw new Error(`no project ${project}`)
    const mainHead = mainInfo.commit

    const { data: mainCommits } = await this._execLfs(root, ["commit", "list", `${store}/${project}`, "main", "--limit", "50"], { caller: agent })
    const mainItems = mainCommits?.items || []
    const publishedLayersSoFar = Math.max(0, mainItems.length - 1)
    const latestMain = mainItems[0]
    if (bInfo.commit === mainHead || (latestMain?.source_commit && latestMain.source_commit === bInfo.commit)) {
      return {
        project,
        branch,
        layer: publishedLayersSoFar,
        commit: mainHead,
        alreadyPublished: true,
        overwrote: false,
        backend: this.kind,
      }
    }

    const nb = this._encodeBranch(branch, root)
    const args = ["branch", "publish", `${store}/${project}`, nb]
    if (force) args.push("--force")
    else args.push("--expected", mainHead)

    const { code, data } = await this._execLfs(root, args, { caller: agent, check: false })
    if (code !== 0) {
      if (data?.error === "Conflict") {
        throw new Error(
          `main has moved since ${branch} forked: main is at ${mainHead}, which is not in ${branch}'s history. Publishing would drop main's newer checkpoints. Fork a fresh branch from main, or pass force: true to overwrite deliberately.`,
        )
      }
      throw new Error(data?.message || `publish failed for ${project}/${branch}`)
    }

    const sameSourceBranch = latestMain?.source_branch === nb
    const overwrote = Boolean(force && bInfo.base && bInfo.base !== mainHead && !sameSourceBranch)
    const layer = publishedLayersSoFar + 1
    await this._remountIfOpen(root, store, project, "main", agent)
    this.recordEvent({
      kind: "publish",
      project,
      branch,
      commit: data.commit,
      sourceCommit: bInfo.commit,
      layer,
      overwrote,
      ...(agent ? { agent } : {}),
    }, root)
    return {
      project,
      branch,
      layer,
      commit: data.commit,
      sourceCommit: bInfo.commit,
      previousMain: data.previous || mainHead,
      overwrote,
      backend: this.kind,
    }
  }

  // ---- Headless File Operations & Diff ---------------------------------------

  async _mutateHeadlessOnMain(root, store, project, mutatorFn, agent = "") {
    const mainBefore = (await this._branchGet(root, store, project, "main"))?.commit
    const tmp = `x.tmp.f.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    await this._execLfs(root, ["branch", "fork", `${store}/${project}`, tmp, "main"], { caller: agent })
    try {
      const mutRes = await mutatorFn(tmp)
      const pubArgs = ["branch", "publish", `${store}/${project}`, tmp]
      if (mainBefore) pubArgs.push("--expected", mainBefore)
      const { data: pub } = await this._execLfs(root, pubArgs, { caller: agent })
      return { ...mutRes, commit: pub.commit, sourceCommit: mutRes.commit }
    } finally {
      await this._execLfs(root, ["branch", "remove", `${store}/${project}`, tmp], { caller: agent, check: false })
    }
  }

  async fileRead(project, branch = "main", filePath, opts = {}) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const sp = toStorePath(filePath)
    const args = ["file", "read", `${store}/${project}`, nb, sp]
    if (opts.at) args.push("--at", String(opts.at))
    if (opts.line) args.push("--line", String(opts.line))
    if (opts.limit) args.push("--limit", String(opts.limit))
    const { data } = await this._execLfs(root, args)
    return enforceOutputBudget({ project, branch, ...data }, { maxInlineBytes: opts.maxInlineBytes ?? this.maxInlineBytes, spillDir: this.spillDir })
  }

  async fileStat(project, branch = "main", filePath, opts = {}) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const args = ["file", "stat", `${store}/${project}`, nb, toStorePath(filePath)]
    if (opts.at) args.push("--at", String(opts.at))
    const { data } = await this._execLfs(root, args)
    return { project, branch, ...data }
  }

  async fileWrite(project, branch = "main", filePath, content, opts = {}) {
    checkProject(project); checkBranch(branch)
    const sp = toStorePath(filePath)
    assertNoLwwGitTarget(sp, content)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    await this._assertCleanOrAutoCommit(root, store, project, [branch], {
      autoCommitDirty: opts.autoCommitDirty === true,
      opName: "file write",
      agent: opts.agent || "",
    })
    const msg = opts.message || `Write ${sp}`
    const runOn = async (nb) => {
      const args = ["file", "write", `${store}/${project}`, nb, sp, "-m", msg]
      if (opts.mode) args.push("--mode", String(opts.mode))
      if (opts.create) args.push("--create")
      if (opts.unchangedSince) args.push("--unchanged-since", String(opts.unchangedSince))
      const { data } = await this._execLfs(root, args, { stdin: content ?? "", caller: opts.agent || "" })
      return data
    }
    const data = branch === "main"
      ? await this._mutateHeadlessOnMain(root, store, project, runOn, opts.agent || "")
      : await runOn(this._encodeBranch(branch, root))
    await this._remountIfOpen(root, store, project, branch, opts.agent || "")
    this.recordEvent({
      kind: "file_write",
      project,
      branch,
      path: sp,
      commit: data.commit,
      ...(data.sourceCommit ? { sourceCommit: data.sourceCommit } : {}),
      message: msg,
      ...(opts.agent ? { agent: opts.agent } : {}),
    }, root)
    return { project, branch, path: sp, commit: data.commit, unchanged: Boolean(data.unchanged), backend: this.kind }
  }

  async fileApply(project, branch = "main", changes, opts = {}) {
    checkProject(project); checkBranch(branch)
    const isPatch = opts.patch === true || typeof changes === "string"
    if (!isPatch && Array.isArray(changes)) {
      for (const op of changes) {
        if (op?.path && (op.content !== undefined || op.new_string !== undefined)) {
          assertNoLwwGitTarget(op.path, op.content ?? op.new_string)
        }
      }
    }
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    await this._assertCleanOrAutoCommit(root, store, project, [branch], {
      autoCommitDirty: opts.autoCommitDirty === true,
      opName: "file apply",
      agent: opts.agent || "",
    })
    const payload = isPatch
      ? String(changes)
      : JSON.stringify(
          (Array.isArray(changes) ? changes : []).map((op) => ({
            ...op,
            ...(op.path ? { path: toStorePath(op.path) } : {}),
            ...(op.to ? { to: toStorePath(op.to) } : {}),
          })),
        )
    const msg = opts.message || "Apply batch changes"
    const runOn = async (nb) => {
      const args = ["file", "apply", `${store}/${project}`, nb, "-m", msg]
      if (isPatch) args.push("--patch")
      if (opts.unchangedSince) args.push("--unchanged-since", String(opts.unchangedSince))
      const { data } = await this._execLfs(root, args, { stdin: payload, caller: opts.agent || "" })
      return data
    }
    const data = branch === "main"
      ? await this._mutateHeadlessOnMain(root, store, project, runOn, opts.agent || "")
      : await runOn(this._encodeBranch(branch, root))
    await this._remountIfOpen(root, store, project, branch, opts.agent || "")
    this.recordEvent({
      kind: "file_apply",
      project,
      branch,
      commit: data.commit,
      ...(data.sourceCommit ? { sourceCommit: data.sourceCommit } : {}),
      message: msg,
      ...(opts.agent ? { agent: opts.agent } : {}),
    }, root)
    return { project, branch, commit: data.commit, unchanged: Boolean(data.unchanged), backend: this.kind }
  }

  async fileGlob(project, branch = "main", pattern = "**/*", opts = {}) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const args = ["file", "glob", `${store}/${project}`, nb, String(pattern || "**/*")]
    if (opts.path && opts.path !== "/") args.push(toStorePath(opts.path))
    if (opts.exclude) args.push("--exclude", String(opts.exclude))
    if (opts.at) args.push("--at", String(opts.at))
    if (opts.limit) args.push("--limit", String(Math.min(1000, Math.max(1, Number(opts.limit) || 100))))
    const { data } = await this._execLfs(root, args)
    return enforceOutputBudget({ project, branch, ...data }, { maxInlineBytes: opts.maxInlineBytes ?? this.maxInlineBytes, spillDir: this.spillDir })
  }

  async fileGrep(project, branch = "main", pattern, opts = {}) {
    checkProject(project); checkBranch(branch)
    if (typeof pattern !== "string" || !pattern) throw new Error("pattern is a non-empty string")
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const args = ["file", "grep", `${store}/${project}`, nb, pattern]
    if (opts.path && opts.path !== "/") args.push(toStorePath(opts.path))
    if (opts.fixed) args.push("--fixed")
    if (opts.ignoreCase) args.push("-i")
    if (opts.include) args.push("--include", String(opts.include))
    if (opts.exclude) args.push("--exclude", String(opts.exclude))
    if (opts.filesOnly) args.push("--files-only")
    if (opts.at) args.push("--at", String(opts.at))
    if (opts.limit) args.push("--limit", String(Math.min(1000, Math.max(1, Number(opts.limit) || 100))))
    const { data } = await this._execLfs(root, args)
    return enforceOutputBudget({ project, branch, ...data }, { maxInlineBytes: opts.maxInlineBytes ?? this.maxInlineBytes, spillDir: this.spillDir })
  }

  async diff(project, branch = "main", { from = "main", path: innerPath, patch = false, limit = 100, maxInlineBytes } = {}) {
    checkProject(project)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const ref = (await this._branchGet(root, store, project, branch)) ? (branch === "main" ? "main" : this._encodeBranch(branch, root)) : branch
    const fromRef = from && (await this._branchGet(root, store, project, from)) ? (from === "main" ? "main" : this._encodeBranch(from, root)) : from
    const args = ["commit", "diff", `${store}/${project}`, ref]
    if (fromRef) args.push("--from", fromRef)
    if (innerPath) args.push("--path", toStorePath(innerPath))
    if (limit) args.push("--limit", String(Math.min(1000, Math.max(1, Number(limit) || 100))))
    if (patch) args.push("--with", "patch")
    const { data } = await this._execLfs(root, args)
    return enforceOutputBudget({ project, branch, ...data }, { maxInlineBytes: maxInlineBytes ?? this.maxInlineBytes, spillDir: this.spillDir })
  }

  async fileOp(op, args = {}) {
    const project = args.project
    const branch = args.branch || "main"
    switch (op) {
      case "read": return this.fileRead(project, branch, args.path, args)
      case "stat": return this.fileStat(project, branch, args.path, args)
      case "write": return this.fileWrite(project, branch, args.path, args.content, args)
      case "apply": return this.fileApply(project, branch, args.changes ?? args.patchContent, { ...args, patch: args.patch === true || typeof args.patchContent === "string" })
      case "glob": return this.fileGlob(project, branch, args.pattern || "**/*", args)
      case "grep": return this.fileGrep(project, branch, args.pattern, args)
      case "diff": return this.diff(project, branch, args)
      default: throw new Error(`unknown file op ${JSON.stringify(op)} (expected read, stat, write, apply, glob, grep, or diff)`)
    }
  }

  // ---- Mounted Exec, Close / Unmount, Restore & Compact ----------------------

  async exec(project, branch = "main", command, message = "", timeoutMs = 50000, agent = "") {
    checkProject(project); checkBranch(branch)
    if (typeof command !== "string" || !command.trim()) throw new Error("command is a non-empty string")
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const ws = await this._findMountedWorkspace(root, store, project, branch)
    if (!ws) throw new Error(`no workspace for ${project}/${branch}; provision it first`)

    const scratchBase = this._scratchDir(root, project, branch)
    const tmpPath = join(scratchBase, ".tmp")
    const cachePath = join(scratchBase, ".cache")
    const sqlitePath = join(scratchBase, "sqlite")
    for (const d of [tmpPath, cachePath, sqlitePath]) mkdirPrivate(d)

    const cappedTimeout = Math.min(Math.max(100, timeoutMs || 50000), 55000)
    const r = await runShell(command, ws.path, cappedTimeout, {
      TMPDIR: tmpPath,
      XDG_CACHE_HOME: cachePath,
      SQLITE_SCRATCH_DIR: sqlitePath,
    })

    const { data: st } = await this._execLfs(root, ["workspace", "status", ws.workspace], { caller: agent })
    const changed = (st?.changes || []).length > 0
    let commit = null
    if (changed) {
      const c = await this.checkpoint(project, branch, message || `exec: ${command.trim().slice(0, 60)}`, agent)
      commit = c.commit
    }
    return enforceOutputBudget({
      project,
      branch,
      workspace: ws.workspace,
      exitCode: r.code,
      ...(r.timedOut ? { timedOut: true } : {}),
      stdout: r.stdout,
      stderr: r.stderr,
      changed,
      commit,
      backend: this.kind,
    }, { maxInlineBytes: this.maxInlineBytes, spillDir: this.spillDir })
  }

  async restore(project, destinationDir, { branch = "main", at, path: innerPath, overwrite = false, configDir } = {}) {
    checkProject(project); checkBranch(branch)
    if (typeof destinationDir !== "string" || !destinationDir)
      throw new Error("destination is required: the folder to export or restore into")
    const dst = resolve(destinationDir)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)

    if (existsSync(dst) && statSync(dst).isDirectory()) {
      checkSourceDir(dst, { configDir, storeRoot: root })
    } else {
      mkdirPrivate(dirname(dst))
      checkSourceDir(dirname(dst), { configDir, storeRoot: root })
    }

    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const buildExportArgs = (targetDir) => {
      const a = ["project", "export", `${store}/${project}`, targetDir, "--branch", nb]
      if (at) a.push("--at", String(at))
      if (innerPath) a.push("--path", toStorePath(innerPath))
      return a
    }

    const hasExistingEntries = existsSync(dst) && readdirSync(dst).length > 0
    if (hasExistingEntries && !overwrite)
      throw new Error(`destination ${dst} is not empty; pass overwrite: true to restore into an existing directory (preserving .git)`)

    let data
    if (!hasExistingEntries) {
      const res = await this._execLfs(root, buildExportArgs(dst))
      data = res.data
    } else {
      mkdirPrivate(this._stagingRoot(root))
      const tmpExp = mkdtempSync(join(this._stagingRoot(root), "export-stage-"))
      rmSync(tmpExp, { recursive: true, force: true })
      try {
        const res = await this._execLfs(root, buildExportArgs(tmpExp))
        data = res.data
        const syncInto = (srcD, dstD) => {
          mkdirSync(dstD, { recursive: true })
          for (const e of readdirSync(srcD, { withFileTypes: true })) {
            if (e.name === ".git") continue
            const s = join(srcD, e.name)
            const d = join(dstD, e.name)
            if (e.isDirectory()) syncInto(s, d)
            else if (e.isFile()) {
              copyFileSync(s, d)
              chmodSync(d, statSync(s).mode & 0o777)
            }
          }
        }
        syncInto(tmpExp, dst)
      } finally {
        rmSync(tmpExp, { recursive: true, force: true })
      }
    }

    return {
      project,
      branch,
      destination: dst,
      commit: data.commit,
      files: data.file_count,
      bytes: data.size,
      gitPreserved: existsSync(join(dst, ".git")),
      backend: this.kind,
    }
  }

  async closeWorkspace(project, branch = "main", {
    commit = false,
    discard = false,
    force = false,
    compact = false,
    message = "",
    agent = "",
  } = {}) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const ws = await this._findMountedWorkspace(root, store, project, branch)
    if (!ws) {
      const compactRes = compact ? await this.compact({ root }) : null
      return { project, branch, closed: false, alreadyClosed: true, ...(compactRes ? { compact: compactRes } : {}), backend: this.kind }
    }

    const mountPath = ws.path
    let committed = null
    if (commit && !discard) {
      const { data: st } = await this._execLfs(root, ["workspace", "status", ws.workspace], { caller: agent })
      if ((st?.changes || []).length > 0) {
        committed = await this.checkpoint(project, branch, message || "Close workspace commit", agent)
      }
    } else if (!discard) {
      const { data: st } = await this._execLfs(root, ["workspace", "status", ws.workspace], { caller: agent })
      const dirty = st?.changes || []
      if (dirty.length > 0 || st?.pending_merge) {
        throw new Error(
          `refusing to close workspace ${ws.workspace} with ${dirty.length} uncommitted change(s): pass commit: true to checkpoint first or discard: true to drop uncommitted overlay changes`,
        )
      }
    }

    const uArgs = ["workspace", "unmount", ws.workspace]
    if (discard) uArgs.push("--discard")
    if (force) uArgs.push("--force")
    const { code } = await this._execLfs(root, uArgs, { caller: agent, check: false })

    let forcedOsUnmount = false
    if (isPathMounted(mountPath)) {
      forcedOsUnmount = true
      if (process.platform === "darwin") spawnSync("/sbin/umount", ["-f", mountPath], { stdio: "ignore" })
      else spawnSync("umount", ["-l", mountPath], { stdio: "ignore" })
    }

    if (!isPathMounted(mountPath)) {
      try { rmSync(mountPath, { recursive: true, force: true }) } catch { /* ignore */ }
      try { rmSync(this._scratchDir(root, project, branch), { recursive: true, force: true }) } catch { /* ignore */ }
    }

    this.recordEvent({ kind: "close", project, branch, workspace: ws.workspace, ...(agent ? { agent } : {}) }, root)
    const compactRes = compact ? await this.compact({ root }) : null
    return {
      project,
      branch,
      workspace: ws.workspace,
      closed: code === 0 || !isPathMounted(mountPath),
      stillMounted: isPathMounted(mountPath),
      ...(forcedOsUnmount ? { forcedOsUnmount: true } : {}),
      ...(committed ? { commit: committed.commit } : {}),
      ...(compactRes ? { compact: compactRes } : {}),
      backend: this.kind,
    }
  }

  async closeAll({ discard = true, stopDaemons = false } = {}) {
    const roots = new Set([this.root, ...this._initializedRoots.keys(), ...this._projectRoots.values()])
    let closedCount = 0
    for (const root of roots) {
      if (!existsSync(join(root, "home", "layerfs.json"))) continue
      const { code, data } = await this._execLfs(root, ["workspace", "list"], { check: false })
      if (code === 0) {
        for (const w of data?.items || []) {
          const uArgs = ["workspace", "unmount", w.workspace]
          if (discard) uArgs.push("--discard")
          uArgs.push("--force")
          await this._execLfs(root, uArgs, { check: false })
          if (w.path && isPathMounted(w.path)) {
            if (process.platform === "darwin") spawnSync("/sbin/umount", ["-f", w.path], { stdio: "ignore" })
            else spawnSync("umount", ["-l", w.path], { stdio: "ignore" })
          }
          closedCount++
        }
      }
      if (stopDaemons) stopRootDaemons(root)
    }
    return { closedCount }
  }

  async compact({ root, store, pruneBranches = [] } = {}) {
    const targetRoot = root || this.root
    const targetStore = store || (await this._ensureRoot(targetRoot))
    for (const item of pruneBranches) {
      const [proj, br] = Array.isArray(item) ? item : [item.project, item.branch]
      if (proj && br && br !== "main") {
        await this._execLfs(targetRoot, ["branch", "remove", `${targetStore}/${proj}`, this._encodeBranch(br, targetRoot)], { check: false })
      }
    }
    const { code: wCode, data: wList } = await this._execLfs(targetRoot, ["workspace", "list"], { check: false })
    const noOpenWorkspaces = wCode === 0 && (wList?.items || []).length === 0
    if (noOpenWorkspaces) {
      stopRootDaemons(targetRoot)
    }
    let res = await this._execLfs(targetRoot, ["store", "compact", targetStore], { check: false })
    if (res.code !== 0 && noOpenWorkspaces && /sidecar remains after seal/i.test(String(res.data?.message || res.data?.raw || ""))) {
      stopRootDaemons(targetRoot)
      sleepSync(200)
      res = await this._execLfs(targetRoot, ["store", "compact", targetStore], { check: false })
    }
    if (res.code !== 0) {
      const data = res.data
      const err = new Error(data?.message ? `LayerFS ${data.error || "Error"}: ${data.message}` : `layerfs store compact failed (exit ${res.code})`)
      err.exitCode = res.code
      err.layerfsError = data?.error || null
      err.detail = data
      throw err
    }
    const { data } = res
    return {
      store: targetStore,
      root: targetRoot,
      outcome: data.outcome,
      freedBytes: data.freed_bytes ?? 0,
      deadBytes: data.dead_bytes ?? 0,
      reusableBytes: data.reusable_bytes ?? 0,
      keptWaste: data.kept_waste ?? null,
      backend: this.kind,
    }
  }

  // ---- History, Resolve, Status & Trajectory --------------------------------

  async history(project, branch = "main", limit = 20) {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const bInfo = await this._branchGet(root, store, project, branch)
    if (!bInfo) throw new Error(`no branch ${branch} in project ${project}`)
    const nb = branch === "main" ? "main" : this._encodeBranch(branch, root)
    const { data } = await this._execLfs(root, ["commit", "list", `${store}/${project}`, nb, "--limit", String(Math.min(200, Math.max(1, limit)))])
    const items = [...(data?.items || [])]

    if (branch !== "main" && items.length < limit) {
      const { data: mainData } = await this._execLfs(root, ["commit", "list", `${store}/${project}`, "main", "--limit", String(Math.min(200, limit))])
      const startLayer = data?.forked_from || bInfo.base
      let include = !startLayer
      for (const mc of mainData?.items || []) {
        if (mc.commit === startLayer) include = true
        if (include && items.length < limit && !items.some((x) => x.commit === mc.commit)) items.push(mc)
      }
    }

    const eventIdx = this._eventIndexByCommit(root, project)
    const commits = items.slice(0, limit).map((c) => {
      const ev = eventIdx.get(c.commit) || (c.source_commit ? eventIdx.get(c.source_commit) : null)
      const caller = (c.caller && c.caller !== "plugin_layerfs" ? c.caller : "") || ev?.agent || ""
      return {
        commit: c.commit,
        message: c.message || ev?.message || (c.via === "init" || branch === "main" ? `Import ${project}` : "Commit"),
        time: c.created_at || ev?.t || nowIso(),
        files: ev?.files ?? null,
        logicalBytes: c.size ?? ev?.logicalBytes ?? 0,
        newBytes: c.new_stored_bytes ?? ev?.newBytes ?? 0,
        ...(caller ? { agent: caller } : {}),
      }
    })
    return enforceOutputBudget({ project, branch, commits }, { maxInlineBytes: this.maxInlineBytes, spillDir: this.spillDir })
  }

  async resolve(project, branch = "main", inner = "") {
    checkProject(project); checkBranch(branch)
    const root = await this._rootForProject(project)
    const store = await this._ensureRoot(root)
    const bInfo = await this._branchGet(root, store, project, branch)
    if (!bInfo) throw new Error(`no branch ${branch} in project ${project}`)
    const headId = bInfo.commit
    const ws = await this._findMountedWorkspace(root, store, project, branch)
    if (!ws) {
      const out = { path: null, project, branch, commit: headId, provisioned: false, hint: "call provision to materialize this workspace", backend: this.kind }
      if (inner) {
        const cleanInner = checkInnerPath(inner)
        const st = await this._execLfs(root, ["file", "stat", `${store}/${project}`, branch === "main" ? "main" : this._encodeBranch(branch, root), "/" + cleanInner], { check: false })
        if (st.code === 0) { out.size = st.data.size; out.inHead = true }
        else out.inHead = false
      }
      return out
    }
    const cleanInner = inner ? checkInnerPath(inner) : ""
    const targetPath = cleanInner ? join(ws.path, ...cleanInner.split("/")) : ws.path
    const out = { path: targetPath, workspace: ws.workspace, project, branch, commit: headId, provisioned: true, backend: this.kind }
    if (cleanInner) {
      const st = await this._execLfs(root, ["file", "stat", `${store}/${project}`, branch === "main" ? "main" : this._encodeBranch(branch, root), "/" + cleanInner], { check: false })
      out.inHead = st.code === 0
      if (existsSync(targetPath) && statSync(targetPath).isFile()) {
        const buf = readFileSync(targetPath)
        out.sha = sha256(buf)
        out.size = buf.length
      } else if (st.code === 0) {
        out.size = st.data.size
      }
    }
    return out
  }

  async status() {
    const root = this.root
    if (!existsSync(join(root, "home", "layerfs.json"))) {
      return {
        backend: this.kind,
        packageVersion: PACKAGE_VERSION,
        version: this.version,
        binPath: this.binPath,
        root,
        plane: this.plane,
        projects: [],
        workspaces: 0,
        logicalBytes: 0,
        storedBytes: 0,
        savedBytes: 0,
        dedupRatio: 1,
      }
    }
    const store = await this._ensureRoot(root)
    const { data: pList } = await this._execLfs(root, ["project", "list", "--store", store, "--with", "stats"])
    const { data: sList } = await this._execLfs(root, ["store", "list", "--with", "stats"])
    const { data: wList } = await this._execLfs(root, ["workspace", "list"], { check: false })

    const projects = []
    let logicalBytes = 0
    for (const p of pList?.items || []) {
      const shortName = String(p.project).includes("/") ? String(p.project).split("/").slice(1).join("/") : String(p.project)
      const { data: bList } = await this._execLfs(root, ["branch", "list", `${store}/${shortName}`])
      const branches = []
      let commitsCount = 0
      for (const b of bList?.items || []) {
        const decoded = this._decodeBranch(b.branch, root)
        if (!decoded) continue
        branches.push(decoded)
        const { data: cList } = await this._execLfs(root, ["commit", "list", `${store}/${shortName}`, b.branch, "--limit", "100"])
        commitsCount += (cList?.items || []).length
        for (const c of cList?.items || []) logicalBytes += c.size ?? 0
      }
      if (!logicalBytes && p.size) logicalBytes += p.size
      projects.push({ name: shortName, branches: branches.sort(), commits: commitsCount })
    }

    const storedBytes = (sList?.items || []).find((s) => s.store === store)?.size ?? 0
    const workspaces = (wList?.items || []).length
    return {
      backend: this.kind,
      packageVersion: PACKAGE_VERSION,
      version: this.version,
      binPath: this.binPath,
      root,
      plane: this.plane,
      store,
      projects,
      workspaces,
      logicalBytes,
      storedBytes,
      savedBytes: Math.max(0, logicalBytes - storedBytes),
      dedupRatio: storedBytes ? +(Math.max(logicalBytes, storedBytes) / storedBytes).toFixed(2) : 1,
    }
  }

  async trajectory() {
    this._trajectoryInFlight ??= this._buildTrajectory().finally(() => {
      this._trajectoryInFlight = null
    })
    return this._trajectoryInFlight
  }

  async _buildTrajectory() {
    const st = await this.status()
    const projects = []
    if (st.projects.length) {
      const root = this.root
      const store = st.store || "local"
      for (const p of st.projects) {
        const eventIdx = this._eventIndexByCommit(root, p.name)
        const branches = []
        const { data: bList } = await this._execLfs(root, ["branch", "list", `${store}/${p.name}`])
        for (const b of bList?.items || []) {
          const decoded = this._decodeBranch(b.branch, root)
          if (!decoded) continue
          const { data: cList } = await this._execLfs(root, ["commit", "list", `${store}/${p.name}`, b.branch, "--limit", "100"])
          const items = [...(cList?.items || [])].reverse()
          const commits = items.map((c, idx) => {
            const ev = eventIdx.get(c.commit) || (c.source_commit ? eventIdx.get(c.source_commit) : null)
            const caller = (c.caller && c.caller !== "plugin_layerfs" ? c.caller : "") || ev?.agent || ""
            return {
              id: c.commit.slice(0, 12),
              parent: idx > 0 ? items[idx - 1].commit.slice(0, 12) : (c.base ? c.base.slice(0, 12) : null),
              message: c.message || ev?.message || (decoded === "main" ? `Layer ${idx}` : "Commit"),
              time: c.created_at || ev?.t || nowIso(),
              files: ev?.files ?? 0,
              logicalBytes: c.size ?? ev?.logicalBytes ?? 0,
              newBytes: c.new_stored_bytes ?? ev?.newBytes ?? 0,
              delta: ev?.delta ?? { added: 0, modified: 0, deleted: 0 },
              ...(caller ? { agent: caller } : {}),
            }
          })
          branches.push({ name: decoded, commits })
        }
        projects.push({ name: p.name, branches })
      }
    }
    const events = this.readEvents(this.root).map((e) =>
      e.kind === "publish" && (e.sourceCommit || e.commit)
        ? { ...e, commit: String(e.sourceCommit || e.commit).slice(0, 12) }
        : e,
    )
    return {
      generatedAt: nowIso(),
      backend: this.kind,
      projects,
      events,
      totals: {
        logicalBytes: st.logicalBytes,
        storedBytes: st.storedBytes,
        savedBytes: st.savedBytes,
        dedupRatio: st.dedupRatio,
        workspaces: st.workspaces,
      },
    }
  }
}

export function linuxHostMountUnavailableReason({
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : -1,
  hasDevFuse = existsSync("/dev/fuse"),
  pathEnv = process.env.PATH || "",
} = {}) {
  if (platform !== "linux") return ""
  if (uid === 0) return "Linux host workspace mount refuses uid=0 (root)"
  if (!hasDevFuse) return "/dev/fuse is unavailable in this environment"
  const dirs = String(pathEnv || "").split(delimiter).filter(Boolean)
  const hasFusermount = dirs.some((d) =>
    ["fusermount3", "fusermount"].some((bin) => {
      try {
        const p = join(d, bin)
        return existsSync(p) && statSync(p).isFile()
      } catch {
        return false
      }
    }),
  )
  if (!hasFusermount) return "fusermount3/fusermount not found on PATH"
  return ""
}

export function parseProcMountTarget(rawMp) {
  if (!rawMp) return ""
  return rawMp
    .replace(/\\040/g, " ")
    .replace(/\\011/g, "\t")
    .replace(/\\012/g, "\n")
    .replace(/\\134/g, "\\")
}

export function isPathMounted(targetPath, { procMountsText } = {}) {
  if (!targetPath) return false
  let canonical = targetPath
  try { canonical = realpathSync(targetPath) } catch { /* may already be gone */ }
  const procText = typeof procMountsText === "string"
    ? procMountsText
    : (existsSync("/proc/mounts") ? (() => { try { return readFileSync("/proc/mounts", "utf8") } catch { return null } })() : null)
  if (typeof procText === "string") {
    return procText.split("\n").some((line) => {
      if (!line) return false
      const mp = parseProcMountTarget(line.split(" ")[1])
      return Boolean(mp) && (mp === canonical || mp === targetPath)
    })
  }
  const mountCmd = existsSync("/sbin/mount") ? "/sbin/mount" : "mount"
  const res = spawnSync(mountCmd, [], { encoding: "utf8" })
  if (res.status !== 0 || !res.stdout) return false
  return res.stdout.split("\n").some((line) => line.includes(` on ${canonical} `) || line.includes(` on ${targetPath} `))
}

const _sleepBuf = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms) => { Atomics.wait(_sleepBuf, 0, 0, ms) }

export function stopRootDaemons(root) {
  if (!root) return
  let targets = [root]
  try { targets.push(realpathSync(root)) } catch { /* ignore */ }
  try {
    const homeReal = realpathSync(join(root, "home"))
    targets.push(dirname(homeReal))
  } catch { /* ignore */ }
  targets = [...new Set(targets)]
  // Allow fast-idle (150ms) host workers (`layerfs worker --host`, which carry
  // LAYERFS_ROOT in their environment rather than argv) to flush worker-close.jsonl
  // and exit cleanly before the caller deletes `root`.
  sleepSync(250)
  const psFlags = process.platform === "darwin" ? "axwwE" : "axwwe"
  const psBin = existsSync("/bin/ps") ? "/bin/ps" : "ps"
  for (let attempt = 0; attempt < 16; attempt++) {
    let pids = []
    if (existsSync("/proc")) {
      try {
        for (const entry of readdirSync("/proc")) {
          if (!/^\d+$/.test(entry)) continue
          const pid = Number(entry)
          if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue
          try {
            const statTxt = readFileSync(`/proc/${pid}/stat`, "utf8")
            const rparen = statTxt.lastIndexOf(")")
            if (rparen > 0 && statTxt.slice(rparen + 2).trim().startsWith("Z")) continue
          } catch { /* ignore */ }
          let cmd = "", env = ""
          try { cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ") } catch { continue }
          if (!cmd.includes("layerfs")) continue
          try { env = readFileSync(`/proc/${pid}/environ`, "utf8").replace(/\0/g, " ") } catch { /* ignore */ }
          if (targets.some((t) => cmd.includes(t) || env.includes(`LAYERFS_ROOT=${t}`))) pids.push(pid)
        }
      } catch { /* ignore */ }
    }
    for (const pat of targets) {
      const p = spawnSync("pgrep", ["-fl", pat], { encoding: "utf8" })
      if (p.status === 0 && p.stdout?.trim()) {
        for (const line of p.stdout.trim().split("\n")) {
          if (!line.includes("layerfs")) continue
          const pid = Number(line.trim().split(/\s+/)[0])
          if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) pids.push(pid)
        }
      }
    }
    const pse = spawnSync(psBin, [psFlags, "-o", "pid=,command="], { encoding: "utf8" })
    if (pse.status === 0 && pse.stdout) {
      for (const line of pse.stdout.split("\n")) {
        if (!line.includes("layerfs")) continue
        if (!targets.some((t) => line.includes(t) || line.includes(`LAYERFS_ROOT=${t}`))) continue
        const pid = Number(line.trim().split(/\s+/)[0])
        if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) pids.push(pid)
      }
    }
    pids = [...new Set(pids)]
    if (!pids.length) return
    if (attempt >= 2) {
      for (const pid of pids) {
        try { process.kill(pid, attempt >= 12 ? "SIGKILL" : "SIGTERM") } catch { /* gone */ }
      }
    }
    sleepSync(75)
  }
}

// ---- pure-native factory -----------------------------------------------------

const OPTION_KEYS = new Set([
  "layerfsRoot", "layerfsBin", "workspacePath", "cwd", "store",
  "maxInlineBytes", "spillDir", "fastIdle", "maxImportFiles", "maxImportBytes",
])

function looksLikeOptionsObject(obj) {
  if (!obj || typeof obj !== "object" || obj === process.env) return false
  const keys = Object.keys(obj)
  return keys.length > 0 && keys.some((k) => OPTION_KEYS.has(k)) && !("PATH" in obj) && !("LAYERFS_ROOT" in obj) && !("LAYERFS_BIN" in obj)
}

export async function createBackend(envOrOptions = process.env, options = {}) {
  let env = envOrOptions || process.env
  let opts = options || {}
  if (arguments.length === 1 && looksLikeOptionsObject(envOrOptions)) {
    env = process.env
    opts = envOrOptions
  }
  const detected = detectLayerfsBinary(env, opts)
  if (!detected) throw new LayerfsBinaryNotFoundError()
  return new NativeBackend({ ...opts, _detected: detected }, env)
}
