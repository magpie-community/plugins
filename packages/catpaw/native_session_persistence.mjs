// Optional on-disk continuity for the plugin's native conversation table.
//
// Only idle resumable states (awaiting tool results or completed final answer)
// are persisted. An in-flight stream is never saved. The file contains native
// message/prompt/tool metadata and SHA-256 token fingerprints, never the raw
// OAuth token. It lives inside the plugin data directory with owner-only mode
// where supported. Every I/O failure is non-fatal: the worker continues with
// its in-memory table (and the normal stateless round fallback).
//
// A live process takes an exclusive lock before enabling disk persistence.
// The lock is published only after its complete JSON was written to a private
// temp file (atomic hard-link, EEXIST fails the second writer), so a crash can
// never leave an empty half-written visible lock. A dead-PID or old corrupt
// lock is reclaimed under a short-lived exclusive mkdir guard: only the guard
// owner may delete a stale lock and publish the replacement. Another starter
// that loses the guard stays memory-only instead of unlinking a fresh lock.
// The guard is intentionally never stolen by age: a descheduled owner could
// otherwise lose it mid-reclaim and later delete the new owner's lock. A crash
// inside that tiny sync section therefore fails closed (memory-only) until an
// operator removes the stale `.reclaim.d` directory.
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { processAlive } from "./proc.mjs"

const FILE_NAME = ".catpaw-native-sessions.json"
const LOCK_NAME = ".catpaw-native-sessions.lock"
const RECLAIM_GUARD_NAME = ".catpaw-native-sessions.reclaim.d"
const RECLAIM_GRACE_MS = 5000
const registry = (globalThis.__catpawNativeSessionLocks ??= new Map())

function pidAlive(pid) {
  // Repo invariant: a package never probes liveness with kill(pid, 0) itself;
  // it goes through the canonical proc.mjs copy synced by scripts/sync-proc.mjs.
  return processAlive(pid)
}

function releaseLease(directory, token) {
  const current = registry.get(directory)
  if (current?.token !== token) return false
  if (typeof current.onExit === "function") {
    try { process.off("exit", current.onExit) } catch {}
  }
  registry.delete(directory)
  try {
    const lockFile = path.join(directory, LOCK_NAME)
    const existing = JSON.parse(fs.readFileSync(lockFile, "utf8"))
    if (existing?.token === token) fs.unlinkSync(lockFile)
  } catch { /* stale/absent lock is fine */ }
  return true
}

function readLock(lockFile) {
  let text
  try { text = fs.readFileSync(lockFile, "utf8") } catch (e) { return e?.code === "ENOENT" ? { state: "absent" } : { state: "corrupt", old: false } }
  try {
    const value = JSON.parse(text)
    if (!value || !Number.isInteger(value.pid) || typeof value.token !== "string" || !value.token) return { state: "corrupt", old: lockAgeOld(lockFile) }
    return { state: "ok", value }
  } catch { return { state: "corrupt", old: lockAgeOld(lockFile) } }
}

function lockAgeOld(lockFile) {
  try { return Date.now() - fs.statSync(lockFile).mtimeMs >= RECLAIM_GRACE_MS } catch { return false }
}

function publishLock(lockFile, payload) {
  const tmp = `${lockFile}.${process.pid}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 })
    try { fs.chmodSync(tmp, 0o600) } catch {}
    try { fs.linkSync(tmp, lockFile); return true } catch (e) {
      if (e?.code === "EEXIST") return false
      // Filesystems without hard-link support: exclusive create is still
      // safe for the common path; the temp file publishes no partial lock.
      try {
        const fd = fs.openSync(lockFile, "wx", 0o600)
        try { fs.writeFileSync(fd, JSON.stringify(payload), "utf8") } finally { fs.closeSync(fd) }
        return true
      } catch { return false }
    }
  } catch { return false } finally { try { fs.unlinkSync(tmp) } catch {} }
}

function acquireReclaimGuard(directory) {
  const guard = path.join(directory, RECLAIM_GUARD_NAME)
  try { fs.mkdirSync(guard); return guard } catch { return null }
}

function releaseReclaimGuard(guard) {
  if (!guard) return
  try { fs.rmdirSync(guard) } catch {}
}

function acquireLease(directory) {
  // Another live persistence user in this same process already owns the
  // directory. Returning null (memory-only for the second user) is safer than
  // letting two stores overwrite each other's snapshots.
  if (registry.get(directory)) return null
  const lockFile = path.join(directory, LOCK_NAME)
  try { fs.mkdirSync(directory, { recursive: true }) } catch { return null }
  const token = randomUUID()
  const payload = { pid: process.pid, token, createdAt: Date.now() }
  const install = () => {
    if (!publishLock(lockFile, payload)) return null
    const onExit = () => { releaseLease(directory, token) }
    const lease = { pid: process.pid, token, onExit }
    registry.set(directory, lease)
    process.once("exit", onExit)
    return lease
  }
  const direct = install()
  if (direct) return direct
  const existing = readLock(lockFile)
  if (existing.state === "absent") return null // another starter won the race; do not steal it
  if (existing.state === "ok") {
    if (pidAlive(existing.value.pid)) return null
  } else if (!existing.old) return null // a just-crashed/malformed lock: stay memory-only for now

  const guard = acquireReclaimGuard(directory)
  if (!guard) return null // another starter is recovering; never unlink without the guard
  try {
    // Re-read under the guard: the lock may have been replaced since our first
    // read. Never unconditionally unlink at this point (that caused two live
    // writers to both believe they owned a stale lock).
    const again = readLock(lockFile)
    if (again.state === "absent") return install()
    if (again.state === "ok" && pidAlive(again.value.pid)) return null
    if (again.state === "corrupt" && !again.old) return null
    if (again.state === "ok" || again.state === "corrupt") {
      try { fs.unlinkSync(lockFile) } catch { return null }
    }
    return install()
  } finally { releaseReclaimGuard(guard) }
}

export function createNativeSessionPersistence(directory) {
  if (typeof directory !== "string" || !directory) return null
  const resolved = path.resolve(directory)
  const lease = acquireLease(resolved)
  if (!lease) return null
  const file = path.join(resolved, FILE_NAME)
  let active = true
  return {
    file,
    load() {
      if (!active) return []
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sessions)) return []
        return parsed.sessions
      } catch { return [] }
    },
    loadArchive() {
      if (!active) return []
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
        if (!parsed || parsed.version !== 1) return []
        return Array.isArray(parsed.archive) ? parsed.archive : []
      } catch { return [] }
    },
    save(sessions, archive = []) {
      if (!active || registry.get(resolved)?.token !== lease.token) return false
      try {
        fs.mkdirSync(resolved, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), sessions, archive: Array.isArray(archive) ? archive : [] }), { encoding: "utf8", mode: 0o600 })
        fs.renameSync(tmp, file)
        try { fs.chmodSync(file, 0o600) } catch {}
        return true
      } catch { return false }
    },
    release() {
      if (!active) return false
      active = false
      return releaseLease(resolved, lease.token)
    },
  }
}
