// The answer as agy writes it, while it writes it. agy keeps each
// conversation in its home's antigravity-cli/conversations/<id>.db (SQLite,
// in WAL mode, <id> the conversation's brain folder), and commits its
// model's reply there as each piece of it arrives: a row of `steps` with
// step_type 15 (the PLANNER_RESPONSE the transcript gets at the end),
// status 8 while it comes and 3 once whole, its text, as the model wrote
// it, in field 20.1 of step_payload. The transcript is written only when
// the reply is whole, and the screen shows it drawn (markup taken out,
// lines wrapped), so this is the one place the reply can be read as it
// comes. Read-only, never waiting on a lock; anything unreadable is null,
// and the turn's transcript gives the answer at its end as before.
// (The layout was read from agy 1.5.20's store; agy-cli's step-usage.mjs
// reads the same table.)
import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"

const MODEL_STEP = 15
const require = createRequire(import.meta.url)

let opener

// bun:sqlite under Bun (magpie's plugin host), node:sqlite on Node 22.5+;
// read-only, and a busy store is not waited for.
function loadOpener() {
  if (opener !== undefined) return opener
  opener = null
  try {
    const { Database, constants } = require("bun:sqlite")
    if (typeof Database === "function") {
      opener = (file) => {
        const db = new Database(file, constants.SQLITE_OPEN_READONLY)
        return {
          all(sql) {
            const stmt = db.prepare(sql)
            try { return stmt.all() } finally { stmt.finalize() }
          },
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
        const db = new DatabaseSync(file, { readOnly: true, timeout: 0 })
        return { all: (sql) => db.prepare(sql).all(), close: () => db.close() }
      }
      return opener
    }
  } catch {}
  return opener
}

export function conversationDb(home, id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9._-]+$/.test(id)) return null
  return path.join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`)
}

function varint(buf, at) {
  let value = 0
  let scale = 1
  for (let i = 0; i < 10; i++) {
    const byte = buf[at + i]
    if (byte === undefined) return null
    value += (byte & 0x7f) * scale
    if ((byte & 0x80) === 0) return { value, next: at + i + 1 }
    scale *= 128
  }
  return null
}

// fields calls fn(field, wire, value) for each of buf's fields, the bytes
// of a length-delimited one; false when buf isn't a message.
function fields(buf, fn) {
  let at = 0
  while (at < buf.length) {
    const tag = varint(buf, at)
    if (!tag || tag.value < 8) return false
    at = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value % 8
    if (wire === 0) {
      const v = varint(buf, at)
      if (!v) return false
      at = v.next
      fn(field, wire, v.value)
    } else if (wire === 2) {
      const len = varint(buf, at)
      if (!len || len.next + len.value > buf.length) return false
      fn(field, wire, buf.subarray(len.next, len.next + len.value))
      at = len.next + len.value
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4
      if (at > buf.length) return false
    } else {
      return false
    }
  }
  return true
}

const bytesOf = (v) => v instanceof Uint8Array ? v : ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : v instanceof ArrayBuffer ? new Uint8Array(v) : null

// replyOf is a PLANNER_RESPONSE step's text (field 20.1 of its payload),
// "" when it has none yet, null when the payload isn't one.
export function replyOf(payload) {
  const buf = bytesOf(payload)
  if (!buf) return null
  let response = null
  if (!fields(buf, (f, w, v) => { if (f === 20 && w === 2) response = v })) return null
  if (!response) return ""
  let text = ""
  if (!fields(response, (f, w, v) => { if (f === 1 && w === 2) text = new TextDecoder().decode(v) })) return null
  return text
}

// toolCallsOf is a PLANNER_RESPONSE step's tool calls (repeated field 20.7 of
// its payload: 1 id, 2 name, 3 arguments JSON), [] when it has none, null when
// the payload isn't a valid protobuf message.
export function toolCallsOf(payload) {
  const buf = bytesOf(payload)
  if (!buf) return null
  let response = null
  if (!fields(buf, (f, w, v) => { if (f === 20 && w === 2) response = v })) return null
  if (!response) return []
  const dec = new TextDecoder()
  const calls = []
  const ok = fields(response, (f, w, v) => {
    if (f !== 7 || w !== 2) return
    let id = ""
    let name = ""
    let args = ""
    if (!fields(v, (cf, cw, cv) => {
      if (cw !== 2) return
      if (cf === 1) id = dec.decode(cv)
      else if (cf === 2) name = dec.decode(cv)
      else if (cf === 3) args = dec.decode(cv)
    })) return
    if (id || name) calls.push({ id, name, arguments: args })
  })
  return ok ? calls : null
}

// liveText is what agy's model has said so far in the conversation id of
// the account at home: each reply's text, in order, a blank line between
// two; null when the store can't be read.
export function liveText(home, id) {
  const file = conversationDb(home, id)
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
    const rows = db.all(`SELECT idx, step_payload FROM steps WHERE step_type = ${MODEL_STEP} ORDER BY idx`)
    const texts = []
    for (const row of rows) {
      const text = replyOf(row.step_payload)
      if (text) texts.push(text)
    }
    return texts.join("\n\n")
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
}

// liveToolCalls is the tool calls recorded in agy's conversation store for id
// (step_type 15, field 20.7), in step order; null when the store can't be read.
export function liveToolCalls(home, id) {
  const file = conversationDb(home, id)
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
    const rows = db.all(`SELECT idx, step_payload FROM steps WHERE step_type = ${MODEL_STEP} ORDER BY idx`)
    const calls = []
    for (const row of rows) {
      const stepCalls = toolCallsOf(row.step_payload)
      if (stepCalls?.length) calls.push(...stepCalls)
    }
    return calls
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
}
