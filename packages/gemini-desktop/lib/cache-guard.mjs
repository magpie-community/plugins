import { execFileSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"

const IS_WIN = process.platform === "win32"

export const GEMINI_BACKUP_HARD_LIMIT = 100_000
export const DEFAULT_HIGH_WATER_FILES = 85_000
export const DEFAULT_LOW_WATER_FILES = 68_000
export const DEFAULT_COUNT_TTL_SEC = 600
const STALE_PASS1_DAYS = 7.0
const COOL_PASS2_DAYS = 1.0
const EMERGENCY_MIN_DAYS = 0.5
const MIN_CANDIDATE_FILES = 50

const PURE_CACHE_DIRS = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".parcel-cache",
  ".turbo",
  ".vite",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".pnpm-store",
])

const MARKER_CACHE_SPECS = {
  node_modules: ["package.json"],
  ".next": ["package.json", "next.config.js", "next.config.mjs", "next.config.ts"],
  target: ["Cargo.toml"],
  ".gradle": ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"],
}

const ALL_CANDIDATE_NAMES = new Set([...PURE_CACHE_DIRS, ...Object.keys(MARKER_CACHE_SPECS)])
const NEVER_PRUNE_INSIDE = new Set([".git", ".hg", ".svn", ".ga-brain", ".gemini", ".agents", ".claude", ".venv", "venv"])
const KEEP_MARKERS = [".ag-turbo-keep", ".keep-cache"]

export function normPathKey(raw) {
  const s = String(raw || "").trim()
  if (!s) return ""
  let resolved = path.resolve(s)
  if (IS_WIN) {
    resolved = path.normalize(resolved).toLowerCase()
    if (resolved.length > 3 && resolved.endsWith("\\")) resolved = resolved.replace(/\\+$/, "")
    return resolved
  }
  resolved = path.normalize(resolved)
  if (resolved.length > 1 && resolved.endsWith("/")) resolved = resolved.replace(/\/+$/, "")
  return resolved
}

export function isSubpath(child, parent) {
  const c = normPathKey(child)
  const p = normPathKey(parent)
  if (!c || !p) return false
  if (c === p) return true
  const sep = IS_WIN ? "\\" : "/"
  const prefix = p.endsWith(sep) ? p : p + sep
  return c.startsWith(prefix)
}

function isSymlinkSafe(p) {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return true
  }
}

function countTreeFilesAndBytes(root) {
  let files = 0
  let totalBytes = 0
  let maxMtimeMs = 0
  try {
    maxMtimeMs = lstatSync(root).mtimeMs
  } catch {}
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    let entries
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name)
      if (ent.isSymbolicLink()) {
        files += 1
        continue
      }
      if (ent.isDirectory()) {
        stack.push(full)
      } else {
        files += 1
        try {
          const st = lstatSync(full)
          totalBytes += st.size || 0
          if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs
        } catch {}
      }
    }
  }
  return { files, totalBytes, maxMtimeSec: maxMtimeMs / 1000 }
}

function estimateProjectLastActiveSec(projectDir, cacheDir, cacheMtimeSec) {
  let latest = cacheMtimeSec
  try {
    const st = lstatSync(cacheDir)
    if (st.mtimeMs / 1000 > latest) latest = st.mtimeMs / 1000
  } catch {}

  const scanShallow = (folder, maxEntries) => {
    let entries
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    let count = 0
    for (const ent of entries) {
      if (ALL_CANDIDATE_NAMES.has(ent.name) || NEVER_PRUNE_INSIDE.has(ent.name)) continue
      count += 1
      if (count > maxEntries) break
      try {
        const st = lstatSync(path.join(folder, ent.name))
        if (st.mtimeMs / 1000 > latest) latest = st.mtimeMs / 1000
      } catch {}
    }
  }

  scanShallow(projectDir, 80)
  for (const subName of ["src", "app", "lib", "pages", "components", "server", "scripts", "core"]) {
    const sub = path.join(projectDir, subName)
    if (existsSync(sub) && !isSymlinkSafe(sub)) scanShallow(sub, 50)
  }
  return latest
}

function isEligibleCacheDir(name, parentDir) {
  if (PURE_CACHE_DIRS.has(name)) return true
  const markers = MARKER_CACHE_SPECS[name]
  if (!markers) return false
  return markers.some((m) => existsSync(path.join(parentDir, m)))
}

function hasKeepMarker(cacheDir, projectDir) {
  for (const folder of [cacheDir, projectDir]) {
    for (const m of KEEP_MARKERS) {
      if (existsSync(path.join(folder, m))) return true
    }
  }
  return false
}

function collectRunningProcessBlob() {
  try {
    if (IS_WIN) {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine"],
        { encoding: "utf8", timeout: 3000, windowsHide: true }
      )
      return String(out || "").toLowerCase()
    }
    const out = execFileSync("ps", ["-axo", "command"], { encoding: "utf8", timeout: 2000 })
    return String(out || "")
  } catch {
    return ""
  }
}

function projectUsedByLiveProcess(projectDir, procBlob) {
  if (!procBlob) return false
  const canon = normPathKey(projectDir)
  if (IS_WIN) {
    const c1 = projectDir.toLowerCase()
    const c2 = canon.toLowerCase()
    return procBlob.includes(c1) || procBlob.includes(c2) || procBlob.includes(c1.replace(/\\/g, "/"))
  }
  return procBlob.includes(projectDir) || procBlob.includes(canon)
}

export function computeMountFingerprint(mountRoot) {
  const parts = []
  try {
    const st = lstatSync(mountRoot)
    parts.push(`r:${Math.floor(st.mtimeMs)}:${st.nlink || 0}`)
  } catch {
    return ""
  }
  try {
    const entries = readdirSync(mountRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    parts.push(`n:${entries.length}`)
    for (const ent of entries.slice(0, 64)) {
      if (NEVER_PRUNE_INSIDE.has(ent.name) || ent.isSymbolicLink() || !ent.isDirectory()) continue
      try {
        const st = lstatSync(path.join(mountRoot, ent.name))
        parts.push(`${ent.name}:${Math.floor(st.mtimeMs)}`)
      } catch {}
    }
  } catch {
    return ""
  }
  return parts.join("|")
}

function loadCountCache(filePath) {
  if (!existsSync(filePath)) return {}
  try {
    const data = JSON.parse(readFileSync(filePath, "utf8"))
    return data && typeof data === "object" ? data : {}
  } catch {
    return {}
  }
}

function saveCountCache(filePath, data) {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8")
    renameSync(tmp, filePath)
  } catch {}
}

export function resolveMountForDir(targetDir, { mounts = null, stateDir }) {
  let candidates = Array.isArray(mounts) && mounts.length ? [...mounts] : []
  if (!candidates.length && stateDir) {
    const poolFile = path.join(stateDir, "conv_pool.json")
    if (existsSync(poolFile)) {
      try {
        const pool = JSON.parse(readFileSync(poolFile, "utf8"))
        const convs = pool?.conversations && typeof pool.conversations === "object" ? Object.values(pool.conversations) : []
        candidates = [...new Set(convs.map((c) => String(c?.mount_dir || "").trim()).filter((m) => m && m !== "*"))]
      } catch {}
    }
  }
  const existing = candidates.filter((m) => existsSync(m))
  if (targetDir && existing.length) {
    const matches = existing.filter((m) => isSubpath(targetDir, m))
    if (matches.length) {
      matches.sort((a, b) => normPathKey(b).length - normPathKey(a).length)
      return matches[0]
    }
  }
  if (existing.length) return existing[0]
  if (targetDir && existsSync(targetDir)) return path.resolve(targetDir)
  return ""
}

function scanMountAndCandidates(mountRoot, nowSec) {
  let totalFiles = 0
  const candidates = []
  const stack = [{ dir: mountRoot, insideProtected: false }]

  while (stack.length > 0) {
    const { dir, insideProtected } = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isSymbolicLink()) {
        totalFiles += 1
        continue
      }
      if (!ent.isDirectory()) {
        totalFiles += 1
        continue
      }
      if (NEVER_PRUNE_INSIDE.has(ent.name)) {
        const sub = countTreeFilesAndBytes(full)
        totalFiles += sub.files
        continue
      }
      if (!insideProtected && ALL_CANDIDATE_NAMES.has(ent.name) && isEligibleCacheDir(ent.name, dir)) {
        const sub = countTreeFilesAndBytes(full)
        totalFiles += sub.files
        if (sub.files >= MIN_CANDIDATE_FILES && !hasKeepMarker(full, dir)) {
          const lastActive = estimateProjectLastActiveSec(dir, full, sub.maxMtimeSec)
          candidates.push({
            path: full,
            project_dir: dir,
            kind: ent.name,
            files: sub.files,
            bytes: sub.totalBytes,
            last_active_ts: Number(lastActive.toFixed(2)),
            idle_days: Number(Math.max(0, (nowSec - lastActive) / 86400).toFixed(2)),
          })
        }
        continue
      }
      stack.push({ dir: full, insideProtected })
    }
  }

  candidates.sort((a, b) => a.last_active_ts - b.last_active_ts || b.files - a.files)
  return { totalFiles, candidates }
}

export function ensureMountUnderLimit(
  targetDir,
  {
    activeDir = "",
    mounts = null,
    highWater = null,
    lowWater = null,
    ttlSec = null,
    dryRun = false,
    forceScan = false,
    checkProcesses = true,
    stateDir,
  } = {}
) {
  const hw = Number(highWater ?? process.env.AG_TURBO_CACHE_MAX_FILES ?? DEFAULT_HIGH_WATER_FILES)
  let lw = Number(lowWater ?? process.env.AG_TURBO_CACHE_TARGET_FILES ?? DEFAULT_LOW_WATER_FILES)
  if (lw >= hw) lw = Math.max(1, Math.floor(hw * 0.8))
  const ttl = Number(ttlSec ?? process.env.AG_TURBO_CACHE_TTL_SEC ?? DEFAULT_COUNT_TTL_SEC)
  const nowSec = Date.now() / 1000

  const mountRoot = resolveMountForDir(targetDir, { mounts, stateDir })
  if (!mountRoot || !existsSync(mountRoot)) {
    return { ok: true, action: "skipped_unmounted", mount_dir: "", before_files: 0, after_files: 0, pruned: [] }
  }

  const mountKey = normPathKey(mountRoot)
  const cacheFile = path.join(stateDir, "mount_file_counts.json")
  const curFp = forceScan ? "" : computeMountFingerprint(mountRoot)

  if (!forceScan && !dryRun && ttl > 0) {
    const cached = loadCountCache(cacheFile)[mountKey]
    if (cached && typeof cached === "object") {
      const checkedAt = Number(cached.checked_ts || 0)
      const cachedFiles = Number(cached.total_files || 0)
      const cachedFp = String(cached.fingerprint || "")
      const age = nowSec - checkedAt
      const ttlOk = age < ttl && cachedFiles > 0 && cachedFiles <= hw
      const fpOk = Boolean(curFp && cachedFp && curFp === cachedFp && cachedFiles > 0 && cachedFiles <= hw * 0.85 && age < Math.max(ttl * 3, 1800))
      if (ttlOk || fpOk) {
        return {
          ok: true,
          action: "cached_healthy",
          mount_dir: mountRoot,
          before_files: cachedFiles,
          after_files: cachedFiles,
          high_water: hw,
          low_water: lw,
          pruned: [],
        }
      }
    }
  }

  const scan = scanMountAndCandidates(mountRoot, nowSec)
  const beforeFiles = scan.totalFiles
  let remaining = beforeFiles

  if (beforeFiles <= hw) {
    if (!dryRun) {
      const all = loadCountCache(cacheFile)
      all[mountKey] = {
        mount_dir: mountRoot,
        total_files: beforeFiles,
        fingerprint: curFp || computeMountFingerprint(mountRoot),
        checked_ts: Number(nowSec.toFixed(2)),
        checked_at: new Date().toISOString().slice(0, 19),
      }
      saveCountCache(cacheFile, all)
    }
    return {
      ok: true,
      action: "healthy",
      mount_dir: mountRoot,
      before_files: beforeFiles,
      after_files: beforeFiles,
      high_water: hw,
      low_water: lw,
      candidates_found: scan.candidates.length,
      pruned: [],
    }
  }

  let activeTarget = activeDir || targetDir || ""
  if (activeTarget && isSubpath(mountRoot, activeTarget)) activeTarget = ""
  const procBlob = checkProcesses ? collectRunningProcessBlob() : ""
  const pruned = []
  const skippedProtected = []
  const handled = new Set()

  const pass2Floor = beforeFiles >= 98_000 ? EMERGENCY_MIN_DAYS : COOL_PASS2_DAYS
  const floors = [STALE_PASS1_DAYS, pass2Floor]

  for (let i = 0; i < floors.length; i += 1) {
    const minIdle = floors[i]
    if (remaining <= (i === 0 ? lw : hw)) break
    for (const cand of scan.candidates) {
      if (remaining <= lw) break
      if (handled.has(cand.path) || cand.idle_days < minIdle) continue
      if (activeTarget && (isSubpath(activeTarget, cand.project_dir) || isSubpath(cand.project_dir, activeTarget))) {
        handled.add(cand.path)
        skippedProtected.push({ path: cand.path, reason: "active_workspace" })
        continue
      }
      if (projectUsedByLiveProcess(cand.project_dir, procBlob)) {
        handled.add(cand.path)
        skippedProtected.push({ path: cand.path, reason: "running_process" })
        continue
      }
      handled.add(cand.path)
      if (dryRun) {
        remaining = Math.max(0, remaining - cand.files)
        pruned.push({ ...cand, pass: i + 1, dry_run: true })
      } else {
        try {
          if (!isSymlinkSafe(cand.path)) {
            rmSync(cand.path, { recursive: true, force: true })
            remaining = Math.max(0, remaining - cand.files)
            pruned.push({ ...cand, pass: i + 1 })
          }
        } catch (err) {
          skippedProtected.push({ path: cand.path, reason: `rmtree_error: ${err?.message || err}` })
        }
      }
    }
  }

  const action = dryRun && pruned.length ? "dry_run_pruned" : pruned.length ? "pruned" : "over_limit_no_eligible_cache"
  const record = {
    ts: Number(nowSec.toFixed(2)),
    iso: new Date().toISOString().slice(0, 19),
    ok: remaining < GEMINI_BACKUP_HARD_LIMIT,
    action,
    mount_dir: mountRoot,
    before_files: beforeFiles,
    after_files: remaining,
    files_freed: beforeFiles - remaining,
    bytes_freed: pruned.reduce((sum, p) => sum + Number(p.bytes || 0), 0),
    high_water: hw,
    low_water: lw,
    pruned,
    skipped_protected: skippedProtected,
  }

  if (!dryRun) {
    const all = loadCountCache(cacheFile)
    all[mountKey] = {
      mount_dir: mountRoot,
      total_files: remaining,
      fingerprint: computeMountFingerprint(mountRoot),
      checked_ts: Number(nowSec.toFixed(2)),
      checked_at: new Date().toISOString().slice(0, 19),
    }
    saveCountCache(cacheFile, all)
    if (pruned.length || !record.ok) {
      try {
        mkdirSync(stateDir, { recursive: true })
        appendFileSync(path.join(stateDir, "cache_cleanup.jsonl"), `${JSON.stringify(record)}\n`, "utf8")
      } catch {}
    }
  }
  return record
}
