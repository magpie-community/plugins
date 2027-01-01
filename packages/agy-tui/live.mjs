// The answer as agy writes it, while it writes it. agy keeps each
// conversation in its home's antigravity-cli/conversations/<id>.db (SQLite,
// in WAL mode, <id> the conversation's brain folder), and commits its
// model's reply there as each piece of it arrives: a row of `steps` with
// step_type 15 (the PLANNER_RESPONSE the transcript gets at the end),
// status 8 while it comes and 3 once whole, its text, as the model wrote
// it, in field 20.1 of step_payload, and its thinking (the thought parts
// Gemini streams before the text, which agy asks for with includeThoughts)
// in field 20.3, filled in first. The transcript is written only when
// the reply is whole, and the screen shows it drawn (markup taken out,
// lines wrapped), so this is the one place the reply can be read as it
// comes. Read-only, never waiting on a lock; anything unreadable is null,
// and the turn's transcript gives the answer at its end as before.
// (The layout was read from agy 1.5.20's store; agy-cli's step-usage.mjs
// reads the same table.)
import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const MODEL_STEP = 15
// the step a message the user steered in is written as: it sits between two
// model steps and is no model step itself (plugins#2958)
const USER_STEP = 14
const require = createRequire(import.meta.url)

let opener

// bun:sqlite under Bun (magpie's plugin host), node:sqlite on Node 22.5+;
// read-only, URI-capable (for ?immutable=1 on a cleanly closed WAL store),
// and a busy store is not waited for.
function loadOpener() {
  if (opener !== undefined) return opener
  opener = null
  try {
    const { Database, constants } = require("bun:sqlite")
    if (typeof Database === "function") {
      // Bun's bundled SQLite on Linux/Windows disables URI filenames unless SQLITE_OPEN_URI is passed.
      const flags = constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI
      opener = (target) => {
        const db = new Database(target, flags)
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
      opener = (target) => {
        const db = new DatabaseSync(target, { readOnly: true, timeout: 0 })
        return { all: (sql) => db.prepare(sql).all(), close: () => db.close() }
      }
      return opener
    }
  } catch {}
  return opener
}

function isCheckpointedWal(file) {
  if (fs.existsSync(`${file}-wal`) || fs.existsSync(`${file}-shm`) || fs.existsSync(`${file}-journal`)) return false
  let fd
  try {
    fd = fs.openSync(file, "r")
    const header = new Uint8Array(20)
    if (fs.readSync(fd, header, 0, 20, 0) < 20) return false
    return header[18] === 2 && header[19] === 2
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

// SQLite rejects non-localhost URI authorities (`file://server/share/...`)
// unless compiled with SQLITE_ALLOW_URI_AUTHORITY, and pathToFileURL rejects
// `\\?\...` extended paths; prefixing Windows `\\...` paths directly after
// `file:` avoids any `//authority` segment.
function immutableUri(resolved) {
  if (process.platform === "win32" && resolved.startsWith("\\\\")) {
    return `file:${resolved.replace(/[%?# ]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)}?immutable=1`
  }
  return `${pathToFileURL(resolved).href}?immutable=1`
}

function runReadOnly(open, target, fn) {
  let db
  try {
    db = open(target)
    return fn(db)
  } finally {
    try { db?.close() } catch {}
  }
}

// When agy exits cleanly, SQLite checkpoints the WAL store and removes its
// -wal and -shm sidecars, leaving only the main file with WAL header bytes
// (18..19 = 2, 2). Opening that file with SQLITE_OPEN_READONLY fails with
// SQLITE_CANTOPEN under macOS libsqlite3 and creates sidecar files under
// upstream SQLite. Open with ?immutable=1 when no sidecars are on disk, and
// re-read once against the live resolved path if -wal appears mid-read.
function withStore(file, fn) {
  if (typeof file !== "string" || !file || file.includes("\0")) return null
  const resolved = path.resolve(file)
  if (!fs.existsSync(resolved)) return null
  const open = loadOpener()
  if (!open) return null
  if (isCheckpointedWal(resolved)) {
    try {
      const result = runReadOnly(open, immutableUri(resolved), fn)
      if (!fs.existsSync(`${resolved}-wal`)) return result
    } catch {
      if (!fs.existsSync(`${resolved}-wal`)) return null
    }
  }
  try {
    return runReadOnly(open, resolved, fn)
  } catch {
    return null
  }
}

// copyStore writes a copy of a conversation's store to dest, whole and
// consistent (SQLite's VACUUM INTO, from a read-only connection, so an agy
// that has the store open is never waited on or written under); false
// when it couldn't. The copy keeps the store's page size and
// user_version, in rollback-journal mode (asWal in seed.mjs turns it
// back).
export function copyStore(file, dest) {
  const quoted = String(dest).replace(/'/g, "''")
  const ok = withStore(file, (db) => {
    // a read again (withStore's second try) writes it again
    fs.rmSync(dest, { force: true })
    db.all(`VACUUM INTO '${quoted}'`)
    return true
  })
  if (ok) return true
  fs.rmSync(dest, { force: true })
  return false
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

// The workspace URI in a new conversation's trajectory metadata.
// null when it can't be read (agy may still be writing the store).
export function conversationWorkspace(home, id) {
  const file = conversationDb(home, id)
  if (!file) return null
  return withStore(file, (db) => {
    const metadata = bytesOf(db.all("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")[0]?.data)
    let uri = null
    if (metadata && fields(metadata, (field, wire, value) => {
      if (field === 7 && wire === 2) uri = new TextDecoder().decode(value)
    })) return uri
    return null
  })
}

// stepOf is a PLANNER_RESPONSE step's text (field 20.1 of its payload)
// and thinking (field 20.3), each "" when it has none yet; null when the
// payload isn't one.
export function stepOf(payload) {
  const buf = bytesOf(payload)
  if (!buf) return null
  let response = null
  if (!fields(buf, (f, w, v) => { if (f === 20 && w === 2) response = v })) return null
  const step = { text: "", thinking: "" }
  if (!response) return step
  const dec = new TextDecoder()
  if (!fields(response, (f, w, v) => {
    if (w !== 2) return
    if (f === 1) step.text = dec.decode(v)
    else if (f === 3) step.thinking = dec.decode(v)
  })) return null
  return step
}

// replyOf is a PLANNER_RESPONSE step's text, "" when it has none yet, null
// when the payload isn't one.
export function replyOf(payload) {
  return stepOf(payload)?.text ?? null
}

// RETRIED is the thinking put between two of agy's model steps with no
// call of the client's between them: agy turned the first one's call down
// before it reached the client (a call's arguments its own check refused,
// one of its own tools declined, a step that failed), and the model is
// writing it again (Blues on Discord, plugins#2530)
export const RETRIED = "[agy turned the step above down before it reached the client; the model is trying again]"

// liveReply is what agy's model has said so far in the conversation id of
// the account at home, past the step `after` (a conversation carried on
// from an earlier request has that one's replies before it): { text,
// thinking, bytes, last }, text and thinking each the replies' own, in
// order, a blank line between two; bytes all their steps' payloads, which
// grow while the model writes a call's arguments and nothing else does;
// last the newest model step (-1 for none). A step that follows one no
// call of the client's ended (`called`, the steps that did) is agy trying
// again: RETRIED goes in the thinking before it. null when the store can't
// be read.
export function liveReply(home, id, after = -1, called = null) {
  const file = conversationDb(home, id)
  if (!file) return null
  return withStore(file, (db) => {
    // the user's own steered-in message (a step of its own, 14) is read too: it
    // is what tells a model step that follows it apart from one agy turned
    // down and the model wrote again (plugins#2958)
    const rows = db.all(`SELECT idx, step_type, step_payload FROM steps WHERE step_type IN (${MODEL_STEP}, ${USER_STEP}) AND idx > ${Number.isFinite(Number(after)) ? Number(after) : -1} ORDER BY idx`)
    const texts = []
    const thoughts = []
    let bytes = 0
    let last = -1
    let steered = false
    for (const row of rows) {
      if (Number(row.step_type) !== MODEL_STEP) {
        // the message went in between the two model steps: the next one is
        // the model answering it, not a retry of the one before
        steered = true
        continue
      }
      const idx = Number(row.idx)
      if (called && last >= 0 && !called.has(last) && !steered) thoughts.push(RETRIED)
      steered = false
      bytes += bytesOf(row.step_payload)?.length ?? 0
      last = idx
      const step = stepOf(row.step_payload)
      if (step?.text) texts.push(step.text)
      if (step?.thinking) thoughts.push(step.thinking)
    }
    return { text: texts.join("\n\n"), thinking: thoughts.join("\n\n"), bytes, last }
  })
}

// lastStep is the conversation's last step (-1 for none), what a turn
// that carries it on reads past; null when the store can't be read.
export function lastStep(home, id) {
  const file = conversationDb(home, id)
  if (!file) return null
  return withStore(file, (db) => {
    const n = db.all("SELECT max(idx) AS n FROM steps")[0]?.n
    return n == null ? -1 : Number(n)
  })
}

// modelStepStatus is the status of the conversation's last model step
// past the step `after` (3 once whole, 8 while it comes), and of none
// there yet null: { status }; null when the store can't be read.
export function modelStepStatus(home, id, after = -1) {
  const file = conversationDb(home, id)
  if (!file) return null
  return withStore(file, (db) => {
    const row = db.all(`SELECT status FROM steps WHERE step_type = ${MODEL_STEP} AND idx > ${Number.isFinite(Number(after)) ? Number(after) : -1} ORDER BY idx DESC LIMIT 1`)[0]
    return { status: row ? Number(row.status) : null }
  })
}

// finishedStep is whether the conversation has a whole model step past the
// step `after`: a message or a call the model finished; null when the
// store can't be read.
export function finishedStep(home, id, after = -1) {
  const file = conversationDb(home, id)
  if (!file || !Number.isFinite(after)) return null
  return withStore(file, (db) => db.all(`SELECT 1 AS n FROM steps WHERE step_type = ${MODEL_STEP} AND status = 3 AND idx > ${Math.trunc(after)} LIMIT 1`).length > 0)
}

// liveText is liveReply's text alone.
export function liveText(home, id) {
  return liveReply(home, id)?.text ?? null
}

// ---- what each model call cost
//
// agy writes a model call's token counts to the same store: a row of
// gen_metadata when the call ends (the usage message at field 1.4 of
// `data`), and, in older stores, field 9 of a finished (status 3)
// PLANNER_RESPONSE step's `metadata`. Either message has 2 the uncached
// input, 3 the output (thinking included), 4 the cache write, 5 the cache
// read, 9 the thinking. One table is read for a conversation, never both:
// they hold the same calls. (Layout as agy-cli's step-usage.mjs reads it.)

const STEP_DONE = 3
const count = (n) => Number.isSafeInteger(n) && n > 0 ? n : 0

function counts(buf) {
  const u = { input: 0, output: 0, write: 0, read: 0, thinking: 0 }
  const ok = fields(buf, (f, w, n) => {
    if (w !== 0) return
    if (f === 2) u.input = count(n)
    else if (f === 3) u.output = count(n)
    else if (f === 4) u.write = count(n)
    else if (f === 5) u.read = count(n)
    else if (f === 9) u.thinking = count(n)
  })
  return ok ? u : null
}

// generationUsage is a gen_metadata row's counts, null with none.
export function generationUsage(data) {
  const buf = bytesOf(data)
  if (!buf) return null
  let u = null
  if (!fields(buf, (f, w, chat) => {
    if (f !== 1 || w !== 2) return
    fields(chat, (g, gw, v) => { if (g === 4 && gw === 2) u = counts(v) })
  })) return null
  return u && u.input + u.output + u.write + u.read + u.thinking ? u : null
}

// stepUsage is a finished step's counts from its metadata, null with none.
export function stepUsage(metadata) {
  const buf = bytesOf(metadata)
  if (!buf) return null
  let u = null
  if (!fields(buf, (f, w, v) => { if (f === 9 && w === 2) u = counts(v) })) return null
  return u && u.input + u.output + u.write + u.read + u.thinking ? u : null
}

const rowsOf = (db, sql) => {
  try { return db.all(sql) } catch (e) {
    if (/no such table|no such column/i.test(String(e?.message ?? ""))) return null
    throw e
  }
}

// callsAfter is the model calls the conversation id has made since
// cursor ({ source, idx }; null for none read yet), oldest first, and the
// cursor past them: { calls: [{ input, output, write, read, thinking }],
// cursor }. null when the store can't be read.
export function callsAfter(home, id, cursor = null) {
  const file = conversationDb(home, id)
  if (!file) return null
  return withStore(file, (db) => {
    const read = (source) => {
      const after = cursor?.source === source ? cursor.idx : -1
      const rows = source === "gen_metadata"
        ? rowsOf(db, `SELECT idx, data AS v FROM gen_metadata WHERE idx > ${Number(after)} ORDER BY idx`)
        : rowsOf(db, `SELECT idx, metadata AS v FROM steps WHERE step_type = ${MODEL_STEP} AND status = ${STEP_DONE} AND idx > ${Number(after)} ORDER BY idx`)
      if (!rows) return null
      const calls = []
      let idx = after
      for (const row of rows) {
        const u = source === "gen_metadata" ? generationUsage(row.v) : stepUsage(row.v)
        if (!u) continue
        calls.push(u)
        idx = Math.max(idx, Number(row.idx))
      }
      return { calls, cursor: { source, idx } }
    }
    if (cursor?.source) return read(cursor.source)
    const gen = read("gen_metadata")
    if (gen?.calls.length) return gen
    const steps = read("steps")
    if (steps?.calls.length) return steps
    return { calls: [], cursor: null }
  })
}

// usageOf is calls as an OpenAI usage: the prompt the last call sent
// (uncached, cache read and cache write), every call's output; null for
// no calls.
export function usageOf(calls) {
  if (!calls?.length) return null
  const last = calls.at(-1)
  const prompt = last.input + last.read + last.write
  const completion = calls.reduce((n, c) => n + c.output, 0)
  const thinking = calls.reduce((n, c) => n + c.thinking, 0)
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: last.read },
    completion_tokens_details: { reasoning_tokens: thinking },
  }
}
