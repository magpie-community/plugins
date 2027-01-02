// A conversation written into agy's store, for agy to start with
// (--conversation), so a chat longer than one of agy's messages goes to
// the model whole, as turns. agy takes no more than 192,000 bytes in a
// message it is typed, and rebuilds a conversation it starts with from the
// steps in its store: the user's steps (each held to the same 192,000
// bytes) and the model's (taken whole), sent to Gemini as the turns they
// are. So the chat's earlier turns are written there as steps, a user's
// long message as several in a row, and only its newest message is typed.
// (The layout is agy 1.5.20's, read from conversations it wrote, and 1.5.23's the same: the
// tables, the pragmas it checks, user_version 1 above all, without which
// it takes the store for one never set up and starts a conversation of
// its own, and each step's fields.)
import { createRequire } from "node:module"
import { randomUUID } from "node:crypto"
import { Worker } from "node:worker_threads"
import fs from "node:fs"
import path from "node:path"

const require = createRequire(import.meta.url)
const USER_STEP = 14
const MODEL_STEP = 15
const DONE = 3

// ---- a minimal protobuf writer: a message is [[field, value], …]; a
// value is a number (varint), a string or bytes, or an array (a message
// in it); undefined is left out

function varint(n) {
  const out = []
  let v = BigInt(n)
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v) b |= 0x80
    out.push(b)
  } while (v)
  return Buffer.from(out)
}

export function encode(msg) {
  const out = []
  for (const [field, v] of msg) {
    if (v === undefined || v === null) continue
    if (typeof v === "number" || typeof v === "bigint") {
      out.push(varint((field << 3) | 0), varint(v))
      continue
    }
    const b = Array.isArray(v) ? encode(v) : Buffer.isBuffer(v) ? v : Buffer.from(String(v))
    out.push(varint((field << 3) | 2), varint(b.length), b)
  }
  return Buffer.concat(out)
}

const stamp = (ms) => [[1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]]
const hex = () => randomUUID().replace(/-/g, "")

// bun:sqlite under Bun (magpie's plugin host), node:sqlite on Node 22.5+;
// null when neither is there
let opener
function loadOpener() {
  if (opener !== undefined) return opener
  opener = null
  try {
    const { Database } = require("bun:sqlite")
    if (typeof Database === "function") {
      opener = (file) => {
        const db = new Database(file, { create: true })
        return {
          exec: (sql) => db.exec(sql),
          run: (sql, ...args) => db.prepare(sql).run(...args),
          stmt: (sql) => { const s = db.prepare(sql); return (...args) => s.run(...args) },
          all: (sql, ...args) => db.prepare(sql).all(...args),
          // Finalize prepared statements so the database file is released immediately.
          close: () => db.close(true),
        }
      }
      return opener
    }
  } catch {}
  try {
    const { DatabaseSync } = require("node:sqlite")
    if (typeof DatabaseSync === "function") {
      opener = (file) => {
        const db = new DatabaseSync(file)
        return {
          exec: (sql) => db.exec(sql),
          run: (sql, ...args) => db.prepare(sql).run(...args),
          stmt: (sql) => { const s = db.prepare(sql); return (...args) => s.run(...args) },
          all: (sql, ...args) => db.prepare(sql).all(...args),
          close: () => db.close(),
        }
      }
      return opener
    }
  } catch {}
  return opener
}

// workspaceUri is a folder as the file URI agy keeps a conversation's
// workspace under. On Windows a path is C:\Users\…, and file:// before it
// as it is gave file://C:\Users\…, which agy reads as a host C with a port
// ":\Users\…" and turns the conversation away (lijiho96940561 on X, every
// seeded chat on Windows from 0.1.16): there the drive goes after
// file:/// with forward slashes, and a share (\\server\share) is the
// URI's host. The characters a URI reads as its own (%, # and ?) are
// escaped on every system.
export function workspaceUri(dir, win = process.platform === "win32") {
  const esc = (p) => p.replace(/[%#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  if (!win) return `file://${esc(dir)}`
  const p = dir.replace(/^\\\\[?.]\\(?:UNC\\)?/i, (m) => (/UNC/i.test(m) ? "\\\\" : "")).replace(/\\/g, "/")
  if (p.startsWith("//")) return `file:${esc(p)}`
  return `file:///${esc(p.replace(/^\/+/, ""))}`
}

// canSeed is whether a store can be written here
export function canSeed() {
  return Boolean(loadOpener())
}

const SCHEMA = `CREATE TABLE trajectory_meta (trajectory_id text,cascade_id text,trajectory_type integer,source integer,PRIMARY KEY (trajectory_id));
CREATE TABLE steps (idx integer,step_type integer NOT NULL DEFAULT 0,status integer NOT NULL DEFAULT 0,has_subtrajectory numeric NOT NULL DEFAULT false,metadata blob,error_details blob,permissions blob,task_details blob,render_info blob,step_payload blob,step_format integer NOT NULL DEFAULT 0,PRIMARY KEY (idx));
CREATE INDEX idx_steps_status ON steps(status);
CREATE INDEX idx_steps_step_type ON steps(step_type);
CREATE TABLE gen_metadata (idx integer,data blob,size integer NOT NULL DEFAULT 0,PRIMARY KEY (idx));
CREATE TABLE executor_metadata (idx integer,data blob,PRIMARY KEY (idx));
CREATE TABLE parent_references (idx integer,data blob,PRIMARY KEY (idx));
CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main",data blob,PRIMARY KEY (id));
CREATE TABLE battle_mode_infos (idx integer,data blob,PRIMARY KEY (idx));`

// writeConversation writes steps ({role: "user" | "model", text}, in
// order) as a conversation in the account's store (home), with its brain
// folder, and gives its id; null when no store can be written here. A
// conversation half written is taken away again.
export function writeConversation(home, steps, { ws = home, now = Date.now(), win = process.platform === "win32" } = {}) {
  const open = loadOpener()
  if (!open) return null
  const ac = path.join(home, ".gemini", "antigravity-cli")
  const id = randomUUID()
  const traj = randomUUID()
  const dir = path.join(ac, "conversations")
  const file = path.join(dir, `${id}.db`)
  let db
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(path.join(ac, "brain", id), { recursive: true, mode: 0o700 })
    db = open(file)
    db.exec("PRAGMA page_size=32768; PRAGMA journal_mode=WAL; PRAGMA user_version=1")
    db.exec(SCHEMA)
    db.exec("BEGIN")
    db.run("INSERT INTO trajectory_meta VALUES (?,?,4,17)", traj, id)
    const uri = workspaceUri(ws, win)
    db.run("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)", encode([[1, [[1, uri], [3, ""]]], [2, stamp(now)], [3, randomUUID()], [6, id], [7, uri], [25, 1]]))
    let turn = -1
    steps.forEach((s, idx) => {
      const user = s.role === "user"
      // a user's step after a model's starts the next turn
      if (user && (idx === 0 || steps[idx - 1].role !== "user")) turn++
      const at = now - (steps.length - idx) * 1000
      const meta = [[1, stamp(at)], [3, user ? 4 : 2], [12, randomUUID()], [20, [[1, traj], [2, idx || undefined], [3, Math.max(turn, 0) || undefined], [4, id]]], [35, hex()]]
      const body = user ? [19, [[2, s.text], [3, [[1, s.text]]], [4, ""]]] : [20, [[1, s.text], [8, s.text]]]
      const type = user ? USER_STEP : MODEL_STEP
      db.run("INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?,?,?,?,?)", idx, type, DONE, encode(meta), encode([[1, type], [4, DONE], [5, meta], body]))
    })
    db.exec("COMMIT")
    db.close()
    db = null
    return id
  } catch (error) {
    try { db?.close() } catch {}
    fs.rmSync(path.join(ac, "brain", id), { recursive: true, force: true })
    for (const end of ["", "-wal", "-shm", "-journal"]) fs.rmSync(file + end, { force: true })
    throw error
  }
}

// A workspace URI with a drive letter where a file URL's host goes
// (file://C:\Users\…), as this plugin's seeds wrote it on Windows before
// workspaceUri (0.1.16 to 0.1.19; plugins#1967). agy fails such a
// conversation with "failed to resolve workspace infos: … invalid port",
// and keeps it in its two lists of conversations,
// cache/conversation_metadata.json and conversation_summaries.db, which it
// reconciles with each other.
const brokenURI = (uri) => typeof uri === "string" && /^file:\/\/[A-Za-z]:/.test(uri)

// mendStores takes every conversation with such a workspace out of both of
// agy's lists, and gives their ids, for the caller to remove their files.
// A list that can't be read is left as it is.
export function mendStores(home) {
  const ac = path.join(home, ".gemini", "antigravity-cli")
  const ids = new Set()
  const metaFile = path.join(ac, "cache", "conversation_metadata.json")
  let meta = null
  try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) } catch {}
  const listed = meta?.conversations && typeof meta.conversations === "object" ? meta.conversations : {}
  for (const [id, c] of Object.entries(listed)) {
    const uris = c?.summary?.WorkspaceURIs
    if (Array.isArray(uris) && uris.some(brokenURI)) ids.add(id)
  }
  const dbFile = path.join(ac, "conversation_summaries.db")
  const open = loadOpener()
  if (open && fs.existsSync(dbFile)) {
    let db
    try {
      db = open(dbFile)
      db.exec("PRAGMA busy_timeout = 2000")
      for (const row of db.all("SELECT conversation_id, workspace_uris FROM conversation_summaries")) {
        let uris = null
        try { uris = JSON.parse(row.workspace_uris) } catch {}
        if (Array.isArray(uris) && uris.some(brokenURI)) ids.add(String(row.conversation_id))
      }
      for (const id of ids) {
        db.run("DELETE FROM conversation_summaries WHERE conversation_id = ?", id)
        // agy's own tables beside it; its search index is FTS5, which a
        // SQLite without it can't open
        try { db.run("DELETE FROM conversation_parents WHERE conversation_id = ? OR parent_id = ?", id, id) } catch {}
        try { db.run("DELETE FROM conversations_fts WHERE conversation_id = ?", id) } catch {}
      }
    } catch {} finally {
      try { db?.close() } catch {}
    }
  }
  const gone = (id) => ids.has(id)
  if (Object.keys(listed).some(gone)) {
    for (const id of ids) delete listed[id]
    writeJSON(metaFile, meta)
  }
  const lastFile = path.join(ac, "cache", "last_conversations.json")
  let last = null
  try { last = JSON.parse(fs.readFileSync(lastFile, "utf8")) } catch {}
  if (last && typeof last === "object" && Object.values(last).some(gone)) {
    writeJSON(lastFile, Object.fromEntries(Object.entries(last).filter(([, id]) => !gone(id))))
  }
  return [...ids]
}

const DEFAULT_VACUUM_MIN_BYTES = 16 * 1024 * 1024
// VACUUM rewrites the whole store, so only when at least this share of its
// pages are free (a real freelist, not one a few deletes left)
const DEFAULT_VACUUM_MIN_RATIO = 0.25
const DEFAULT_PRUNE_CHUNK = 100

// pruneSummaryStore drops conversations whose files are already gone (and not
// in keepIds) from agy's conversation_summaries.db (including its FTS5 search
// index), and optionally prunes cache/conversation_metadata.json and
// cache/last_conversations.json (cleanCache, init-only to avoid racing live
// agy writes) or compacts the DB (compact, timer-only and rate-limited per
// home): FTS5's optimize only when rows went (this pass, or `dirty`: earlier
// passes since the last compact), and VACUUM only when at least
// vacuumMinRatio of the pages, and vacuumMinBytes, are free. Dead IDs are
// deleted in short chunked transactions via a temp table so conversations_fts
// is scanned once per chunk rather than once per ID. It is synchronous: the
// plugin runs it on a worker thread (summary-worker.mjs), never on the
// request path's event loop.
export function pruneSummaryStore(
  home,
  keepIds = new Set(),
  { deleteRows = true, compact = false, dirty = false, cleanCache = false, vacuumMinBytes = DEFAULT_VACUUM_MIN_BYTES, vacuumMinRatio = DEFAULT_VACUUM_MIN_RATIO, chunkSize = DEFAULT_PRUNE_CHUNK } = {},
) {
  const ac = path.join(home, ".gemini", "antigravity-cli")
  const live = new Set(keepIds)
  try {
    for (const name of fs.readdirSync(path.join(ac, "conversations"))) {
      if (name.endsWith(".db")) live.add(name.slice(0, -3))
    }
  } catch {}
  try {
    for (const name of fs.readdirSync(path.join(ac, "brain"))) live.add(name)
  } catch {}

  let removed = 0
  let optimized = false
  let vacuumed = false
  const dbFile = path.join(ac, "conversation_summaries.db")
  const open = (deleteRows || compact) ? loadOpener() : null
  if (open && fs.existsSync(dbFile)) {
    let db
    try {
      db = open(dbFile)
      db.exec("PRAGMA busy_timeout = 2000")
      let hasFts = false
      let hasParents = false
      const dead = new Set()
      if (deleteRows) {
        try {
          for (const row of db.all("SELECT conversation_id FROM conversation_summaries")) {
            const id = String(row.conversation_id ?? "")
            if (id && !live.has(id)) dead.add(id)
          }
        } catch {}
        try {
          for (const row of db.all("SELECT DISTINCT conversation_id FROM conversations_fts")) {
            hasFts = true
            const id = String(row.conversation_id ?? "")
            if (id && !live.has(id)) dead.add(id)
          }
        } catch {}
        try {
          for (const row of db.all("SELECT conversation_id FROM conversation_parents")) {
            hasParents = true
            const id = String(row.conversation_id ?? "")
            if (id && !live.has(id)) dead.add(id)
          }
        } catch {}
      } else if (compact) {
        try { db.all("SELECT 1 FROM conversations_fts LIMIT 1"); hasFts = true } catch {}
      }

      if (dead.size > 0) {
        const deadList = [...dead]
        const step = Math.max(1, Math.floor(chunkSize) || DEFAULT_PRUNE_CHUNK)
        db.exec("CREATE TEMP TABLE IF NOT EXISTS _dead (id TEXT PRIMARY KEY)")
        const insDead = db.stmt("INSERT OR IGNORE INTO temp._dead (id) VALUES (?)")
        const delSummary = (() => { try { return db.stmt("DELETE FROM conversation_summaries WHERE conversation_id IN (SELECT id FROM temp._dead)") } catch { return null } })()
        const delParent = hasParents ? (() => { try { return db.stmt("DELETE FROM conversation_parents WHERE conversation_id IN (SELECT id FROM temp._dead) OR parent_id IN (SELECT id FROM temp._dead)") } catch { return null } })() : null
        const delFts = hasFts ? (() => { try { return db.stmt("DELETE FROM conversations_fts WHERE rowid IN (SELECT rowid FROM conversations_fts WHERE conversation_id IN (SELECT id FROM temp._dead))") } catch { return null } })() : null
        for (let i = 0; i < deadList.length; i += step) {
          const slice = deadList.slice(i, i + step)
          db.exec("BEGIN")
          try {
            db.exec("DELETE FROM temp._dead")
            for (const id of slice) insDead(id)
            if (delSummary) delSummary()
            if (delParent) delParent()
            if (delFts) delFts()
            db.exec("COMMIT")
            removed += slice.length
          } catch (err) {
            try { db.exec("ROLLBACK") } catch {}
            throw err
          }
        }
        try { db.exec("DROP TABLE IF EXISTS temp._dead") } catch {}
        try { db.exec("PRAGMA wal_checkpoint(PASSIVE)") } catch {}
      }

      if (compact && vacuumMinBytes >= 0) {
        if (hasFts && (removed > 0 || dirty)) {
          try {
            db.exec("INSERT INTO conversations_fts(conversations_fts) VALUES('optimize')")
            optimized = true
          } catch {}
        }
        try {
          const pageSize = Number(db.all("PRAGMA page_size")[0]?.page_size ?? 0)
          const pageCount = Number(db.all("PRAGMA page_count")[0]?.page_count ?? 0)
          const freePages = Number(db.all("PRAGMA freelist_count")[0]?.freelist_count ?? 0)
          if (freePages > 0 && pageCount > 0 && freePages / pageCount >= vacuumMinRatio && pageSize * freePages >= vacuumMinBytes) {
            db.exec("VACUUM")
            try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)") } catch {}
            vacuumed = true
          }
        } catch {}
      }
    } catch {} finally {
      try { db?.close() } catch {}
    }
  }

  if (cleanCache) {
    const metaFile = path.join(ac, "cache", "conversation_metadata.json")
    let meta = null
    try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) } catch {}
    const listed = meta?.conversations && typeof meta.conversations === "object" ? meta.conversations : null
    if (listed) {
      let changed = false
      for (const id of Object.keys(listed)) {
        if (!live.has(id)) {
          delete listed[id]
          changed = true
        }
      }
      if (changed) writeJSON(metaFile, meta)
    }

    const lastFile = path.join(ac, "cache", "last_conversations.json")
    let last = null
    try { last = JSON.parse(fs.readFileSync(lastFile, "utf8")) } catch {}
    if (last && typeof last === "object") {
      const entries = Object.entries(last)
      const kept = entries.filter(([, id]) => live.has(String(id ?? "")))
      if (kept.length !== entries.length) writeJSON(lastFile, Object.fromEntries(kept))
    }
  }

  return { removed, optimized, vacuumed }
}

// pruneSummaryStoreOffThread runs pruneSummaryStore in summary-worker.mjs so
// synchronous SQLite deletes, FTS5 optimize, and VACUUM never stall the plugin
// host's event loop.
export function pruneSummaryStoreOffThread(home, keepIds = new Set(), options = {}) {
  const empty = { removed: 0, optimized: false, vacuumed: false }
  return new Promise((resolve) => {
    let settled = false
    const finish = (res) => {
      if (settled) return
      settled = true
      resolve(res && typeof res === "object" ? { removed: Number(res.removed) || 0, optimized: Boolean(res.optimized), vacuumed: Boolean(res.vacuumed) } : empty)
    }
    let worker
    try {
      worker = new Worker(new URL("./summary-worker.mjs", import.meta.url), {
        workerData: { home, keepIds: [...keepIds], options },
      })
    } catch {
      finish(empty)
      return
    }
    worker.unref?.()
    worker.once("message", finish)
    worker.once("error", () => finish(empty))
    worker.once("exit", () => finish(empty))
  })
}

// asWal puts a store this plugin wrote (a copy, never agy's own) in WAL
// mode, as agy keeps its stores, and leaves it closed with nothing beside
// it: whether it could.
export function asWal(file) {
  const open = loadOpener()
  if (!open) return false
  let db
  try {
    db = open(file)
    db.exec("PRAGMA journal_mode=WAL")
    db.close()
    db = null
    // closed, everything is in the file: a sidecar SQLite keeps
    // (macOS's persists its -wal) is empty
    for (const end of ["-wal", "-shm"]) fs.rmSync(file + end, { force: true })
    return true
  } catch {
    try { db?.close() } catch {}
    return false
  }
}

function writeJSON(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

// resumed is whether agy, started at `since` (ms) with the conversation
// id, says in its log that it took it: true when it is resuming it, false
// when it ignored it (and started one of its own), null while its log
// says neither.
export function resumed(home, id, since, logFile = null) {
  const dir = path.join(home, ".gemini", "antigravity-cli", "log")
  const direct = typeof logFile === "string" && logFile && fs.existsSync(logFile)
  let names = []
  if (direct) {
    names = [path.basename(logFile)]
  } else {
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".log")) } catch { return null }
  }
  let took = null
  for (const name of names) {
    const file = direct ? logFile : path.join(dir, name)
    let text
    try {
      if (fs.statSync(file).mtimeMs < since - 2000) continue
      text = fs.readFileSync(file, "utf8")
    } catch { continue }
    if (!text.includes(id)) continue
    if (text.includes(`Conversation ${id} not found`)) return false
    if (text.includes(`Resuming conversation ${id}`)) took = true
  }
  return took
}

// EXPERIMENTS is what agy's log says once it has the experiments it fetches
// after signing in, EXPERIMENTS_FAILED what it says when it couldn't fetch
// them (agy 1.5.23's experiment_manager.go). Anchored to agy's own glog line
// head (or fake-tui-helper's simple "I " head) to reduce accidental matches
// against prose; "ready" is terminal once seen.
export const EXPERIMENTS = "Experiments refreshed after login"
export const EXPERIMENTS_FAILED = "Failed to refresh experiments"
const EXPERIMENTS_READY_LINE = /^[IWEF](?:\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+[^\]\n]+\]\s*|\s+)Experiments refreshed after login\b/m
const EXPERIMENTS_FAILED_LINE = /^[IWEF](?:\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+[^\]\n]+\]\s*|\s+)Failed to refresh experiments\b/m
const SCAN_OVERLAP_BYTES = 128

function scanExperiments(text) {
  if (EXPERIMENTS_READY_LINE.test(text)) return "ready"
  if (EXPERIMENTS_FAILED_LINE.test(text)) return "failed"
  return null
}

const LOG_HEAD_BYTES = 64 * 1024
const logScanCache = new WeakMap()

function readSlice(file, start, length) {
  let fd
  try {
    fd = fs.openSync(file, "r")
    const buf = Buffer.allocUnsafe(length)
    const n = fs.readSync(fd, buf, 0, length, start)
    return buf.subarray(0, n).toString("utf8")
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch {}
  }
}

// experimentsState is agy's own experiment-fetch outcome in ws's log:
// "ready" once agy logged EXPERIMENTS (even after an earlier failure),
// "failed" when it logged EXPERIMENTS_FAILED without recovering, or null
// while still pending.
export function experimentsState(home, ws, before) {
  return ownLogs(home, ws, before, { scan: scanExperiments })
}

// experimented is whether agy, started in ws, says in its log that it has
// its experiments, or that it couldn't fetch them: its log is one not among
// `before` (the log folder's names as it started) that names ws as its
// workspace, so the log of an earlier turn in the same folder, or of
// another agy starting beside it, isn't taken for its own. ws is named by
// its folder's own name (agy-tui-XXXXXX, a turn's own), as agy may write
// the path before it otherwise than it is given here (a drive letter's
// case, a short name, the slashes on Windows).
export function experimented(home, ws, before) {
  return experimentsState(home, ws, before) !== null
}

// turnLog is the text of agy's own log of the turn started in ws (as
// experimented finds it), its last `max` characters, or "": what agy said while
// it ran, its renewal of the sign-in among it (plugins#2305)
// With since (logMarks'), only what agy added after it: a spare agy's log
// holds its earlier turns too.
export function turnLog(home, ws, before, max = 256 * 1024, since = null) {
  return ownLogs(home, ws, before, { max, since }).map((text) => text.length > max ? text.slice(-max) : text).join("\n")
}

// logMarks is how far each of agy's own logs (as turnLog finds them)
// reaches now, by name, for turnLog's since
export function logMarks(home, ws, before) {
  return new Map(ownLogs(home, ws, before, { sizes: true }).map(({ name, size }) => [name, size]))
}

// ownLogs is the text of each log agy, started in ws, wrote: one not among
// `before` that names ws as its workspace. Caches per-`before` file ownership
// so polling experimented() under concurrent turns never re-reads other
// terminals' multi-megabyte logs on every tick. When `scan` is given, returns
// "ready" | "failed" | null, caching "ready" as terminal while re-scanning
// growing files after "failed" so a subsequent refresh is observed.
function ownLogs(home, ws, before, { max = Infinity, scan = null, since = null, sizes = false } = {}) {
  const dir = path.join(home, ".gemini", "antigravity-cli", "log")
  const logFile = typeof before?.logFile === "string" && before.logFile ? before.logFile : null
  const direct = Boolean(logFile && fs.existsSync(logFile))
  const base = ws.split(/[\\/]/).pop().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const named = new RegExp(`workspaceDirs=\\[(?:[^\\]\\n]*[\\\\/])?${base}\\]`)
  let names = []
  if (direct) {
    names = [path.basename(logFile)]
  } else {
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".log") && !before.has(n)) } catch { return scan ? null : [] }
  }
  let seen = before && typeof before === "object" ? logScanCache.get(before) : null
  if (!seen && before && typeof before === "object") {
    seen = new Map()
    logScanCache.set(before, seen)
  }
  const out = []
  let scanned = null
  for (const name of names) {
    const file = direct ? logFile : path.join(dir, name)
    let st
    try { st = fs.statSync(file) } catch { continue }
    const cacheKey = `${ws}\0${name}`
    let entry = seen?.get(cacheKey)
    if (entry?.mine === false) continue
    if (scan && entry?.mine === true && entry.state === "ready") return "ready"
    if (entry && entry.mine === null && entry.size === st.size) continue
    let head = null
    let headFull = false
    if (!entry || entry.mine !== true) {
      if (direct) {
        entry = { mine: true, size: st.size, checkedSize: -1, state: null }
      } else {
        const headLen = Math.min(st.size, LOG_HEAD_BYTES)
        try { head = headLen ? readSlice(file, 0, headLen) : "" } catch { continue }
        headFull = headLen === st.size
        if (named.test(head)) {
          entry = { mine: true, size: st.size, checkedSize: -1, state: null }
        } else if (/workspaceDirs=\[[^\]]+\]/.test(head)) {
          seen?.set(cacheKey, { mine: false, size: st.size, checkedSize: st.size, state: null })
          continue
        } else if (st.size > headLen) {
          let full
          try { full = fs.readFileSync(file, "utf8") } catch { continue }
          if (named.test(full)) {
            entry = { mine: true, size: st.size, checkedSize: -1, state: null }
            head = full
            headFull = true
          } else {
            seen?.set(cacheKey, { mine: /workspaceDirs=\[[^\]]+\]/.test(full) ? false : null, size: st.size, checkedSize: st.size, state: null })
            continue
          }
        } else {
          seen?.set(cacheKey, { mine: null, size: st.size, checkedSize: st.size, state: null })
          continue
        }
      }
      seen?.set(cacheKey, entry)
    }
    if (scan && entry.checkedSize === st.size) {
      if (entry.state === "failed") scanned = "failed"
      continue
    }
    if (sizes) {
      out.push({ name, size: st.size })
      continue
    }
    const from = since
      ? Math.min(st.size, since.get(name) ?? 0)
      : scan && entry.checkedSize > 0
        ? Math.max(0, entry.checkedSize - SCAN_OVERLAP_BYTES)
        : 0
    let text
    if (from > 0) {
      const start = Math.max(from, st.size - max)
      try { text = readSlice(file, start, st.size - start) } catch { continue }
    } else if (head !== null && headFull && st.size <= max) {
      text = head
    } else if (Number.isFinite(max) && st.size > max) {
      try { text = readSlice(file, Math.max(0, st.size - max), max) } catch { continue }
    } else {
      try { text = fs.readFileSync(file, "utf8") } catch { continue }
    }
    if (scan) {
      entry.checkedSize = st.size
      // When reading a tail slice (from > 0), drop any partial leading line
      // so the slice boundary is never mistaken for a line start (^).
      const body = from > 0 ? text.slice(text.indexOf("\n") + 1) : text
      const next = scan(body)
      if (next === "ready") {
        entry.state = "ready"
        return "ready"
      }
      if (next === "failed") entry.state = "failed"
      if (entry.state === "failed") scanned = "failed"
      continue
    }
    out.push(text)
  }
  return scan ? scanned : out
}

// chunks cuts text into pieces of at most max bytes, at a line's end where
// one is near, never inside a character
export function chunks(text, max) {
  const buf = Buffer.from(text)
  if (buf.length <= max) return [text]
  const out = []
  let at = 0
  while (buf.length - at > max) {
    let end = at + max
    // a character's continuation bytes stay with it
    while (end > at && (buf[end] & 0xc0) === 0x80) end--
    const nl = buf.lastIndexOf(0x0a, end - 1)
    if (nl >= at + max * 0.8) end = nl + 1
    out.push(buf.subarray(at, end).toString())
    at = end
  }
  out.push(buf.subarray(at).toString())
  return out
}
