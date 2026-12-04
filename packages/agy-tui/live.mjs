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

// stepCallsOf is the tool names a PLANNER_RESPONSE step asked for
// (field 20.7.2 of its payload), in order; null when the payload isn't one.
export function stepCallsOf(payload) {
  const buf = bytesOf(payload)
  if (!buf) return null
  let response = null
  if (!fields(buf, (f, w, v) => { if (f === 20 && w === 2) response = v })) return null
  const names = []
  if (!response) return names
  const dec = new TextDecoder()
  if (!fields(response, (f, w, v) => {
    if (f !== 7 || w !== 2) return
    let name = ""
    fields(v, (tf, tw, tv) => { if (tf === 2 && tw === 2) name = dec.decode(tv) })
    if (name) names.push(name)
  })) return null
  return names
}

// pendingToolCalls is the number of matching tool calls (e.g. mcp_magpie_*)
// in the newest PLANNER_RESPONSE step past `after`, with that step's idx:
// { idx, count }. null when the store can't be read or has no matching
// step past `after`.
export function pendingToolCalls(home, id, after = -1, prefix = "mcp_magpie_") {
  const file = conversationDb(home, id)
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
    const rows = db.all(`SELECT idx, step_payload FROM steps WHERE step_type = ${MODEL_STEP} AND idx > ${Number.isFinite(Number(after)) ? Number(after) : -1} ORDER BY idx DESC LIMIT 1`)
    if (!rows.length) return null
    const names = stepCallsOf(rows[0].step_payload)
    if (!names) return null
    const count = prefix ? names.filter((n) => n.startsWith(prefix)).length : names.length
    return { idx: Number(rows[0].idx), count }
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
}

// liveReply is what agy's model has said so far in the conversation id of
// the account at home, past the step `after` (a conversation carried on
// from an earlier request has that one's replies before it): { text,
// thinking }, each the replies' own, in order, a blank line between two;
// null when the store can't be read.
export function liveReply(home, id, after = -1) {
  const file = conversationDb(home, id)
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
    const rows = db.all(`SELECT idx, step_payload FROM steps WHERE step_type = ${MODEL_STEP} AND idx > ${Number.isFinite(Number(after)) ? Number(after) : -1} ORDER BY idx`)
    const texts = []
    const thoughts = []
    for (const row of rows) {
      const step = stepOf(row.step_payload)
      if (step?.text) texts.push(step.text)
      if (step?.thinking) thoughts.push(step.thinking)
    }
    return { text: texts.join("\n\n"), thinking: thoughts.join("\n\n") }
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
}

// lastStep is the conversation's last step (-1 for none), what a turn
// that carries it on reads past; null when the store can't be read.
export function lastStep(home, id) {
  const file = conversationDb(home, id)
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
    const n = db.all("SELECT max(idx) AS n FROM steps")[0]?.n
    return n == null ? -1 : Number(n)
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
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
  if (!file || !fs.existsSync(file)) return null
  const open = loadOpener()
  if (!open) return null
  let db
  try {
    db = open(file)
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
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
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
