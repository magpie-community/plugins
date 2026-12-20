// Optional on-disk continuity for the fork's native conversation table.
//
// Only idle resumable states (awaiting tool results or completed final answer)
// are persisted. An in-flight stream is never saved. The file contains native
// message/prompt/tool metadata and SHA-256 token fingerprints, never the raw
// OAuth token. It lives inside the plugin data directory with owner-only mode
// where supported. Every I/O failure is non-fatal: the worker continues with
// its in-memory table (and the normal stateless round fallback).
//
// A live process takes an exclusive lock before enabling disk persistence.
// This makes the state table a single-writer record even when two workers
// accidentally point at one directory: later workers stay in memory only.
// Same-process persistence users share the process-wide directory lease so the
// sequential plugin instances used during graceful reload do not freeze each
// other out. A clean exit releases the lease; a dead PID's lock is recovered.
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

const FILE_NAME = ".catpaw-native-sessions.json"
const LOCK_NAME = ".catpaw-native-sessions.lock"
const registry = (globalThis.__dshCatpawNativeSessionLocks ??= new Map())

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e?.code === "EPERM" }
}

function releaseLease(directory, token) {
  const current = registry.get(directory)
  if (current?.token !== token) return false
  registry.delete(directory)
  try {
    const lockFile = path.join(directory, LOCK_NAME)
    const existing = JSON.parse(fs.readFileSync(lockFile, "utf8"))
    if (existing?.token === token) fs.unlinkSync(lockFile)
  } catch { /* stale/absent lock is fine */ }
  return true
}

function acquireLease(directory) {
  const prior = registry.get(directory)
  // Another live persistence user in this same process already owns the
  // directory. Returning null (memory-only for the second user) is safer than
  // letting two stores overwrite each other's snapshots.
  if (prior) return null
  const lockFile = path.join(directory, LOCK_NAME)
  try { fs.mkdirSync(directory, { recursive: true }) } catch { return null }
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = randomUUID()
    try {
      const fd = fs.openSync(lockFile, "wx", 0o600)
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), "utf8") } finally { fs.closeSync(fd) }
      try { fs.chmodSync(lockFile, 0o600) } catch {}
      const lease = { pid: process.pid, token }
      registry.set(directory, lease)
      process.once("exit", () => { releaseLease(directory, token) })
      return lease
    } catch (e) {
      if (e?.code !== "EEXIST") return null
      let existing
      try { existing = JSON.parse(fs.readFileSync(lockFile, "utf8")) } catch { return null }
      let alive = false
      try { alive = pidAlive(existing?.pid) } catch { alive = false }
      if (alive) return null
      try { fs.unlinkSync(lockFile) } catch { return null }
    }
  }
  return null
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
    save(sessions) {
      if (!active || registry.get(resolved)?.token !== lease.token) return false
      try {
        fs.mkdirSync(resolved, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), sessions }), { encoding: "utf8", mode: 0o600 })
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
