import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { processExists } from "./proc.mjs"
import { OLD_STATE_DIR, STATE_DIR } from "./account.mjs"

// agy keeps every session it opens on disk, in its folder's
// antigravity-cli/conversations/<id>.pb and antigravity-cli/brain/<id>/,
// and never removes one. The bridge resumes a session it parked for
// RESUME_TTL_MS at most, so the ones it opened pile up past that: several
// GB a day on a machine that serves agents all day (plugins#2024).
//
// The bridge removes only the sessions it opened itself, and only those it
// wrote down as it opened them (MADE_SESSIONS_FILE, beside the parked
// sessions' file): agy's folder can be the user's own ~/.gemini, where
// their own agy conversations are, and a conversation of theirs is never
// in that file. Nothing is removed by its age alone. A session goes once
//   - it was opened or resumed longer ago than the retention (historyTtlMs),
//   - none of its files was written since then (a conversation someone
//     carried on in agy itself stays),
//   - no agy of this bridge holds it, and it isn't parked (held()),
// and of it only <agyDir>/conversations/<id> and <id>.* and
// <agyDir>/brain/<id>, each a file or folder of its own (never a link)
// strictly inside agyDir's real path. A file of sessions that can't be
// read, or parked sessions that can't be, mean "unknown": nothing goes.

export const MADE_SESSIONS_FILE = "made-sessions.json"
export const HISTORY_TTL_ENV = "AGY_BRIDGE_HISTORY_TTL_MS"
export const HOUR_MS = 60 * 60 * 1000
const MIN_TTL_MS = 48 * HOUR_MS
// agy's session ids are UUIDs: no dot, so <id>.* names no other session's
// files, and never . or ..
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

function millis(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
  if (typeof value !== "string" || !value.trim()) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}

// historyTtlMs is how long after its last use a session the bridge opened
// is kept: AGY_BRIDGE_HISTORY_TTL_MS, else the plugin's own option
// (history_ttl_ms or historyTtlMs, OpenCode's), else max(48h, twice the
// time a parked session can be resumed). 0 turns the removal off. A
// value under the resume time is taken as the resume time: a session that
// could still be resumed is never removed.
export function historyTtlMs(env = process.env, pluginOptions = {}, resumeTtlMs = 6 * HOUR_MS) {
  let value = millis(env?.[HISTORY_TTL_ENV])
  if (value === null) value = millis(pluginOptions?.history_ttl_ms) ?? millis(pluginOptions?.historyTtlMs)
  if (value === null) return Math.max(MIN_TTL_MS, 2 * resumeTtlMs)
  if (value === 0) return 0
  return Math.max(value, resumeTtlMs)
}

// readMade is the file of sessions the bridge opened: { prunedAt,
// sessions: { id: { dir, at } } }, empty when there is none yet, null when
// it can't be read or isn't one (unknown).
export async function readMade(file) {
  let text
  try {
    text = await fs.promises.readFile(file, "utf8")
  } catch (error) {
    return error?.code === "ENOENT" ? { version: 1, prunedAt: 0, sessions: {}, missing: true } : null
  }
  try {
    const data = JSON.parse(text)
    const sessions = data?.sessions
    if (data?.version !== 1 || !sessions || typeof sessions !== "object" || Array.isArray(sessions)) return null
    return { version: 1, prunedAt: Number.isFinite(data.prunedAt) ? data.prunedAt : 0, sessions }
  } catch {
    return null
  }
}

// withLock runs fn holding file.lock, which names the process holding it;
// one left by a process that is gone is taken over. undefined when it
// can't be had in about two seconds.
async function withLock(file, fn) {
  const lock = `${file}.lock`
  let handle = null
  for (let attempt = 0; attempt < 100 && !handle; attempt++) {
    try {
      handle = await fs.promises.open(lock, "wx", 0o600)
      await handle.writeFile(JSON.stringify({ pid: process.pid }))
    } catch (error) {
      if (handle) break
      if (error?.code !== "EEXIST") return undefined
      try {
        const owner = JSON.parse(await fs.promises.readFile(lock, "utf8"))
        if (Number.isSafeInteger(owner?.pid) && owner.pid > 0 && !processExists(owner.pid)) await fs.promises.rm(lock, { force: true })
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  if (!handle) return undefined
  try {
    return await fn()
  } finally {
    await handle.close().catch(() => {})
    await fs.promises.rm(lock, { force: true }).catch(() => {})
  }
}

// updateMade changes the file under its lock, read again first, and
// writes it through a temp file and a rename. A file that can't be read
// is left as it is (false). create false: no file is made where there is
// none.
async function updateMade(file, change, { create = true } = {}) {
  try {
    if (create) await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    else await fs.promises.access(file)
  } catch {
    return false
  }
  return (await withLock(file, async () => {
    const made = await readMade(file)
    if (!made) return false
    if (made.missing && !create) return false
    if (change(made) === false) return true
    const temp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`
    try {
      await fs.promises.writeFile(temp, JSON.stringify({ version: 1, prunedAt: made.prunedAt, sessions: made.sessions }) + "\n", { mode: 0o600 })
      await fs.promises.rename(temp, file)
    } finally {
      await fs.promises.rm(temp, { force: true }).catch(() => {})
    }
    return true
  })) === true
}

// recordSessions writes down sessions the bridge opened ({ dir, at }: the
// agy folder, antigravity-cli, it opened it in) or used again ({ at }
// alone: only one written down before is moved on).
export function recordSessions(file, notes) {
  return updateMade(file, (made) => {
    let changed = false
    for (const [id, note] of notes) {
      if (!SESSION_ID.test(id) || !Number.isFinite(note?.at)) continue
      const was = Object.hasOwn(made.sessions, id) ? made.sessions[id] : null
      if (was && typeof was === "object") {
        if (!(Number(was.at) >= note.at)) {
          was.at = note.at
          changed = true
        }
      } else if (typeof note.dir === "string" && path.isAbsolute(note.dir)) {
        made.sessions[id] = { dir: note.dir, at: note.at }
        changed = true
      }
    }
    return changed
  })
}

// realInside is the real path of root/name when it is a folder strictly
// inside root (a real path), null when there is none, undefined when it
// can't be told or is elsewhere.
async function realInside(root, name) {
  let real
  try {
    real = await fs.promises.realpath(path.join(root, name))
  } catch (error) {
    return error?.code === "ENOENT" ? null : undefined
  }
  return real.startsWith(root + path.sep) ? real : undefined
}

async function own(at) {
  try {
    return await fs.promises.lstat(at)
  } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
}

// removeSessionFiles removes session id's files in the agy folder agyDir
// when none was written after cutoff: "removed", "gone" (nothing of it is
// there) or "kept" (something newer, or what is there can't be told
// safe). A link is never followed nor removed.
export async function removeSessionFiles(agyDir, id, cutoff) {
  if (typeof id !== "string" || !SESSION_ID.test(id) || typeof agyDir !== "string" || !path.isAbsolute(agyDir)) return "kept"
  let root
  try {
    root = await fs.promises.realpath(agyDir)
  } catch (error) {
    return error?.code === "ENOENT" ? "gone" : "kept"
  }
  const found = []
  let links = 0
  try {
    const conversations = await realInside(root, "conversations")
    if (conversations === undefined) return "kept"
    if (conversations) {
      for (const name of await fs.promises.readdir(conversations)) {
        if (name !== id && !name.startsWith(`${id}.`)) continue
        found.push(path.join(conversations, name))
      }
    }
    const brain = await realInside(root, "brain")
    if (brain === undefined) return "kept"
    if (brain) found.push(path.join(brain, id))
  } catch {
    return "kept"
  }
  const doomed = []
  for (const at of found) {
    let stat
    try {
      stat = await own(at)
    } catch {
      return "kept"
    }
    if (!stat) continue
    if (stat.isSymbolicLink()) {
      links++
      continue
    }
    if (!stat.isFile() && !stat.isDirectory()) continue
    if (stat.mtimeMs > cutoff) return "kept"
    doomed.push({ at, dir: stat.isDirectory() })
  }
  let removed = 0
  for (const { at, dir } of doomed) {
    try {
      // what is there now is still the same, never a link, and still here
      const stat = await own(at)
      if (!stat || stat.isSymbolicLink() || stat.isDirectory() !== dir) continue
      if (await fs.promises.realpath(at) !== at) continue
      await fs.promises.rm(at, { recursive: dir, force: true })
      removed++
    } catch {
      return "kept"
    }
  }
  return removed ? "removed" : links ? "kept" : "gone"
}

function movedStateDir(file, agyDir) {
  if (typeof file !== "string" || typeof agyDir !== "string") return agyDir
  const folder = path.dirname(path.resolve(file))
  if (path.basename(folder) !== STATE_DIR) return agyDir
  const oldPrefix = path.join(path.dirname(folder), OLD_STATE_DIR) + path.sep
  if (!agyDir.startsWith(oldPrefix) || fs.existsSync(agyDir)) return agyDir
  return path.join(folder, agyDir.slice(oldPrefix.length))
}

// pruneHistory removes the sessions the bridge opened that were last used
// over ttlMs ago and that held() (the ids an agy of the bridge holds and
// the parked ones; it throws when it can't tell) doesn't name. At most
// once in minGapMs across the bridges sharing the file. Never throws.
export async function pruneHistory({ file, ttlMs, held, now, minGapMs = HOUR_MS }) {
  try {
    if (!(ttlMs > 0)) return { ran: false, why: "off" }
    const made = await readMade(file)
    if (!made) return { ran: false, why: "unreadable" }
    if (made.missing) return { ran: false, why: "none" }
    if (made.prunedAt <= now && now - made.prunedAt < minGapMs) return { ran: false, why: "recent" }
    let keep
    try {
      keep = await held()
    } catch {
      return { ran: false, why: "held unknown" }
    }
    if (!(keep instanceof Set)) return { ran: false, why: "held unknown" }
    const cutoff = now - ttlMs
    const removed = []
    const kept = []
    for (const [id, entry] of Object.entries(made.sessions)) {
      const at = Number(entry?.at)
      if (!Number.isFinite(at) || at > cutoff || keep.has(id)) continue
      const how = await removeSessionFiles(movedStateDir(file, entry.dir), id, cutoff)
      if (how === "kept") kept.push(id)
      else removed.push({ id, at })
    }
    await updateMade(file, (latest) => {
      for (const { id, at } of removed) {
        // used again meanwhile (another bridge): its entry stays
        if (Object.hasOwn(latest.sessions, id) && Number(latest.sessions[id]?.at) === at) delete latest.sessions[id]
      }
      latest.prunedAt = now
    }, { create: false })
    return { ran: true, removed: removed.map((entry) => entry.id), kept }
  } catch {
    return { ran: false, why: "failed" }
  }
}
