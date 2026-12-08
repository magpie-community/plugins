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
export function resumed(home, id, since) {
  const dir = path.join(home, ".gemini", "antigravity-cli", "log")
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".log")) } catch { return null }
  let took = null
  for (const name of names) {
    const file = path.join(dir, name)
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
// them (agy 1.5.23's experiment_manager.go)
export const EXPERIMENTS = "Experiments refreshed after login"
export const EXPERIMENTS_FAILED = "Failed to refresh experiments"

// experimented is whether agy, started in ws, says in its log that it has
// its experiments, or that it couldn't fetch them: its log is one not among
// `before` (the log folder's names as it started) that names ws as its
// workspace, so the log of an earlier turn in the same folder, or of
// another agy starting beside it, isn't taken for its own. ws is named by
// its folder's own name (agy-tui-XXXXXX, a turn's own), as agy may write
// the path before it otherwise than it is given here (a drive letter's
// case, a short name, the slashes on Windows).
export function experimented(home, ws, before) {
  const dir = path.join(home, ".gemini", "antigravity-cli", "log")
  const base = ws.split(/[\\/]/).pop().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const named = new RegExp(`workspaceDirs=\\[(?:[^\\]\\n]*[\\\\/])?${base}\\]`)
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".log") && !before.has(n)) } catch { return false }
  for (const name of names) {
    let text
    try { text = fs.readFileSync(path.join(dir, name), "utf8") } catch { continue }
    if (named.test(text) && (text.includes(EXPERIMENTS) || text.includes(EXPERIMENTS_FAILED))) return true
  }
  return false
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

// 0.1.33 writes a replayed call with its result, never in the model's own
// text: a model that copies "[called ...]" writes a stop, not a tool call.
const CALL_OPEN = /^[ \t]*\[called[ \t]+(\S+)[ \t]+([\s\S]*)$/
const CALL_CLOSE = /^(.*?)[ \t]+as[ \t]+([^\]\r\n]+)\][ \t]*$/
const LEGACY_RESULT = /^\[(error )?result of ([^\]\r\n]+)\]$/

function callParts(call) {
  const fn = call?.function ?? call
  const name = String(fn?.name ?? call?.name ?? "a tool")
  let args = fn?.arguments ?? call?.arguments ?? call?.input ?? call?.args ?? {}
  if (typeof args === "string") args = args || "{}"
  else {
    try {
      args = JSON.stringify(args)
    } catch {
      args = String(args)
    }
  }
  return { name, args, id: String(call?.id ?? "a call") }
}

export function replayCallDescription(call) {
  const { name, args, id } = callParts(call)
  return `${name} ${args} (${id})`
}

export function replayToolResultText(call, content = "", isError = false) {
  return `[${isError ? "error result" : "result"} of the assistant's call ${replayCallDescription(call)}]\n${String(content ?? "")}`
}

const resultLine = (call, error) =>
  `[${error ? "error result" : "result"} of the assistant's call ${replayCallDescription(call)}]`

// legacyCalls reads a 0.1.32 model step: each [called <name> <args> as
// <id>] may hold JSON arguments over several lines. It gives the step's
// words without the calls, and the calls in order.
function legacyCalls(text) {
  const lines = String(text ?? "").split("\n")
  const kept = []
  const calls = []
  for (let i = 0; i < lines.length; i++) {
    const open = CALL_OPEN.exec(lines[i])
    if (!open) {
      kept.push(lines[i])
      continue
    }
    let args = open[2]
    let close = CALL_CLOSE.exec(args)
    let end = i
    if (close) args = close[1]
    else {
      for (let j = i + 1; j < lines.length; j++) {
        const found = CALL_CLOSE.exec(lines[j])
        if (found) {
          args += `\n${found[1]}`
          close = found
          end = j
          break
        }
        args += `\n${lines[j]}`
      }
    }
    if (!close) {
      kept.push(lines[i])
      continue
    }
    calls.push({ name: open[1], args, id: close[2].trim() })
    i = end
  }
  return { text: kept.join("\n"), calls }
}

// replaySteps rewrites history that seedSteps or turnOf wrote in 0.1.32:
// a model step keeps only its words, and each call is described beside its
// result in the following user or tool step. A call with no result is
// described in the next user or tool step too, so a conversation can never
// teach the model to write a tool call as plain text. Roles user, tool,
// assistant and model are accepted; other fields are kept.
export function replaySteps(steps) {
  if (!Array.isArray(steps)) return steps
  const words = new Map()
  const byStep = new Map()
  const calls = []
  steps.forEach((step, i) => {
    if (step?.role !== "assistant" && step?.role !== "model") return
    const read = legacyCalls(step.text)
    words.set(i, read.text)
    byStep.set(i, read.calls)
    calls.push(...read.calls)
  })
  if (!calls.length) return steps.map((step) => ({ ...step }))

  // results take calls in the order they appear, by id: a missing or
  // repeated id takes the next call with that id, not the last one seen
  const results = []
  steps.forEach((step, i) => {
    if (step?.role === "assistant" || step?.role === "model") return
    for (const line of String(step?.text ?? "").split("\n")) {
      const m = LEGACY_RESULT.exec(line.trim())
      if (m) results.push({ step: i, id: m[2].trim(), error: Boolean(m[1]) })
    }
  })
  const taken = new Set()
  const answered = new Map()
  for (const r of results) {
    const call = calls.find((c) => !taken.has(c) && c.id === r.id)
    if (!call) continue
    taken.add(call)
    answered.set(r, call)
  }

  const out = []
  const unanswered = []
  let resultAt = 0
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (step?.role === "assistant" || step?.role === "model") {
      for (const call of byStep.get(i) ?? []) if (!taken.has(call)) unanswered.push(call)
      const text = String(words.get(i) ?? "").replace(/^\n+|\n+$/g, "")
      if (text) out.push({ ...step, text })
      continue
    }
    let text = String(step?.text ?? "")
    text = text.split("\n").map((line) => {
      const m = LEGACY_RESULT.exec(line.trim())
      if (!m) return line
      const r = results[resultAt++]
      const call = r ? answered.get(r) : null
      return call ? resultLine(call, r.error) : line
    }).join("\n")
    if (unanswered.length) {
      const notes = unanswered.splice(0).map((call) =>
        `[result of the assistant's call ${replayCallDescription(call)}: no result was recorded]`)
      text = [...notes, text].filter(Boolean).join("\n")
    }
    out.push({ ...step, text })
  }
  if (unanswered.length) {
    out.push({
      role: "user",
      text: unanswered.map((call) =>
        `[result of the assistant's call ${replayCallDescription(call)}: no result was recorded]`).join("\n"),
    })
  }
  return out
}
