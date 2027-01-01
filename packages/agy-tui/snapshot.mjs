// A conversation as it was at a checkpoint, so the request that comes back
// to that checkpoint after another request carried the conversation on
// gets it as it was (plugins#2014).
//
// agy writes a conversation's id, its artifact folder (brain/<id>) and its
// workspace into the model's instructions, ahead of the chat. A copy under
// another id, or agy's own /fork (a new id too), changes them, and
// Gemini's cache misses from there on. So a conversation is never copied
// to another id: what is kept is its store and its brain folder as they
// were, under its own id, for putting back in place.
//
// Each is in the account's home, SNAPSHOTS/<id>: conversation.db (a
// consistent copy of agy's store, in WAL mode as agy keeps it), when the
// conversation has one, and brain (its brain folder). Written in a folder
// beside and renamed into place; put back the same way.
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Worker } from "node:worker_threads"
import { copyStore } from "./live.mjs"
import { asWal } from "./seed.mjs"

export const SNAPSHOTS = "agy-tui-snapshots"
// one a conversation, MAX_SNAPSHOTS an account (the oldest go first), and
// none of a conversation larger than SNAPSHOT_MAX_BYTES (store and folder)
export const MAX_SNAPSHOTS = 8
export const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024

const appData = (home) => path.join(home, ".gemini", "antigravity-cli")
const storeOf = (home, id) => path.join(appData(home), "conversations", `${id}.db`)
const brainDir = (home, id) => path.join(appData(home), "brain", id)
export const snapshotOf = (home, id) => path.join(home, SNAPSHOTS, id)
const scratch = (home, what, id) => path.join(home, SNAPSHOTS, `.${what}-${id}-${process.pid}-${randomBytes(4).toString("hex")}`)

// sizeOf is a file's or a folder's bytes, links not followed; Infinity
// past `max`
function sizeOf(p, max = Infinity) {
  let st
  try { st = fs.lstatSync(p) } catch { return 0 }
  if (!st.isDirectory()) return st.size
  let total = 0
  for (const name of fs.readdirSync(p)) {
    total += sizeOf(path.join(p, name), max - total)
    if (total > max) return Infinity
  }
  return total
}

// takeSnapshot keeps the conversation as it is now, in place of any it had:
// whether it could. One larger than SNAPSHOT_MAX_BYTES, or one it couldn't
// read whole, has none.
export function takeSnapshot(home, id) {
  const brain = brainDir(home, id)
  const store = storeOf(home, id)
  if (!fs.existsSync(brain)) return false
  if (sizeOf(brain, SNAPSHOT_MAX_BYTES) + sizeOf(store) + sizeOf(`${store}-wal`) > SNAPSHOT_MAX_BYTES) return false
  const tmp = scratch(home, "take", id)
  try {
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 })
    if (fs.existsSync(store)) {
      const out = path.join(tmp, "conversation.db")
      if (!copyStore(store, out) || !asWal(out)) throw new Error("the store couldn't be copied")
    }
    fs.cpSync(brain, path.join(tmp, "brain"), { recursive: true })
    const dir = snapshotOf(home, id)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(tmp, dir)
    return true
  } catch {
    fs.rmSync(tmp, { recursive: true, force: true })
    return false
  }
}

export function hasSnapshot(home, id) {
  return fs.existsSync(path.join(snapshotOf(home, id), "brain"))
}

export function dropSnapshot(home, id) {
  try { fs.rmSync(snapshotOf(home, id), { recursive: true, force: true }) } catch {}
}

// stageSnapshot copies a conversation's snapshot beside it, ready to put
// back (putBack) without touching what it is now: the copy's folder, or
// null.
export function stageSnapshot(home, id) {
  if (!hasSnapshot(home, id)) return null
  const stage = scratch(home, "restore", id)
  try {
    fs.cpSync(snapshotOf(home, id), stage, { recursive: true })
    return stage
  } catch {
    fs.rmSync(stage, { recursive: true, force: true })
    return null
  }
}

export function dropStage(stage) {
  if (stage) fs.rmSync(stage, { recursive: true, force: true })
}

// putBack puts a staged snapshot in the conversation's place, its store
// first: agy's sidecars go before the store is renamed over (a -wal left
// beside another store would be read into it), then the brain folder is
// swapped. Only for a conversation no agy has open. Throws when it fails
// part way: the conversation is then in no state anything knows.
export function putBack(home, id, stage) {
  const store = storeOf(home, id)
  for (const end of ["-wal", "-shm", "-journal"]) fs.rmSync(store + end, { force: true })
  const staged = path.join(stage, "conversation.db")
  if (fs.existsSync(staged)) {
    fs.mkdirSync(path.dirname(store), { recursive: true, mode: 0o700 })
    fs.renameSync(staged, store)
  } else {
    fs.rmSync(store, { force: true })
  }
  const brain = brainDir(home, id)
  const old = scratch(home, "old", id)
  if (fs.existsSync(brain)) fs.renameSync(brain, old)
  fs.mkdirSync(path.dirname(brain), { recursive: true, mode: 0o700 })
  fs.renameSync(path.join(stage, "brain"), brain)
  fs.rmSync(old, { recursive: true, force: true })
  fs.rmSync(stage, { recursive: true, force: true })
}

// sweepSnapshots removes every snapshot but those of `ids`, and whatever a
// run that ended part way left (a snapshot being taken or put back)
export function sweepSnapshots(home, ids) {
  let names = []
  try { names = fs.readdirSync(path.join(home, SNAPSHOTS)) } catch { return }
  for (const name of names) {
    if (ids.has(name)) continue
    try { fs.rmSync(path.join(home, SNAPSHOTS, name), { recursive: true, force: true }) } catch {}
  }
}

function runSnapshotWorker(op, home, id, fallback) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let worker
    try {
      worker = new Worker(new URL("./snapshot-worker.mjs", import.meta.url), {
        workerData: { op, home, id },
      })
    } catch {
      finish(fallback())
      return
    }
    worker.unref?.()
    worker.once("message", finish)
    worker.once("error", () => finish(op === "stage" ? null : false))
    worker.once("exit", () => finish(op === "stage" ? null : false))
  })
}

export function takeSnapshotOffThread(home, id) {
  return runSnapshotWorker("take", home, id, () => takeSnapshot(home, id))
}

export function stageSnapshotOffThread(home, id) {
  return runSnapshotWorker("stage", home, id, () => stageSnapshot(home, id))
}
