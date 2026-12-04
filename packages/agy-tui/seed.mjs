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
          close: () => db.close(),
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
