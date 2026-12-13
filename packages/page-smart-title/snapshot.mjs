import { randomUUID } from "node:crypto";
import { open, readFile, rename, stat, unlink } from "node:fs/promises";
import { resolve as absolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const prefix = "globalThis.smartTitleSessions = ";
const suffix = ";\n";
const capacity = 200;
const leaseMs = 30_000;
const queues = new Map();
const columns = ["title", "topic", "status", "category", "agent", "kind", "label"];
// Hints contain only session hashes and event numbers, never user text.
const confirmed = new Map();

function missing(error) {
  if (error.code !== "ENOENT") throw error;
}

export function encodeSnapshot(rows) {
  const safe = JSON.stringify(rows).replace(/[<>&\u2028\u2029]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return prefix + safe + suffix;
}

async function readSnapshot(target) {
  const data = await readFile(target, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  if (!data) return [];
  if (!data.startsWith(prefix) || !data.endsWith(suffix)) throw new Error("invalid title snapshot");
  const rows = JSON.parse(data.slice(prefix.length, -suffix.length));
  if (!Array.isArray(rows)) throw new Error("invalid title snapshot");
  return rows;
}

function sameFile(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino &&
    a.birthtimeMs === b.birthtimeMs && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

// Keep the page format deliberately narrow. Never spread request state into
// a script consumed by the Magpie UI, even when a new adapter adds fields.
function materialize(next, key, event) {
  const row = { key, event };
  for (const column of columns) {
    const value = next[column];
    if (value == null) continue;
    if (typeof value !== "string") throw new TypeError("invalid title column: " + column);
    row[column] = value;
  }
  if (Number.isFinite(next.updatedAt)) row.updatedAt = next.updatedAt;
  return row;
}

async function acquireLock(lock, batch) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (batch.every(job => job.signal?.aborted)) return;
    try {
      return await open(lock, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const locked = await stat(lock).catch(missing);
      if (locked && Date.now() - locked.mtimeMs > leaseMs) {
        // Normal writes fit well within a gateway hook's one-second budget.
        // An expired lease allows recovery after a crashed host.
        const beforeCleanup = await stat(lock).catch(missing);
        if (sameFile(beforeCleanup, locked)) await unlink(lock).catch(missing);
      }
      await delay(10 + Math.floor(Math.random() * 10));
    }
  }
  throw new Error("title snapshot is busy");
}

// Derivations are synchronous and side-effect free. If a request is cancelled
// during I/O, rebuild without it so its topic cannot leak into a later turn.
function applyBatch(rows, batch) {
  const sessions = new Map(rows.map(row => [row.key, row]));
  let dirty = false;
  for (const job of batch) {
    if (job.failed || job.signal?.aborted) continue;
    const { key, event, derive } = job;
    const prior = sessions.get(key);
    if (prior && prior.event >= event) continue;
    try {
      const next = derive(prior && { ...prior });
      if (!next) continue;
      sessions.set(key, materialize(next, key, event));
      dirty = true;
    } catch (error) {
      job.failed = true;
      job.error = error;
    }
  }
  if (dirty) return [...sessions.values()].sort((a, b) => b.event - a.event).slice(0, capacity);
}

async function commit(target, batch) {
  const hint = confirmed.get(target);
  if (hint && batch.every(job => hint.events.get(job.key) >= job.event)) {
    // Honour external edits and the user's "clear history" action even if
    // this process already saw these exact events before.
    if (sameFile(hint.file, await stat(target).catch(missing))) return;
    confirmed.delete(target);
  }
  const lockPath = target + ".lock";
  const lock = await acquireLock(lockPath, batch);
  if (!lock) return;
  const temp = target + "." + randomUUID() + ".tmp";
  let staged = false;
  let held;
  try {
    held = await lock.stat();
    const rows = await readSnapshot(target);
    batch.sort((a, b) => a.event - b.event);
    let active = batch.filter(job => !job.signal?.aborted);
    while (active.length) {
      const updated = applyBatch(rows, active);
      if (!updated) return;
      const file = await open(temp, "wx", 0o600);
      staged = true;
      let version;
      try {
        await file.writeFile(encodeSnapshot(updated));
        version = await file.stat();
      } finally {
        await file.close();
      }
      if (!sameFile(held, await stat(lockPath).catch(missing))) throw new Error("title snapshot lease lost");
      if (active.some(job => job.signal?.aborted)) {
        await unlink(temp);
        staged = false;
        active = active.filter(job => !job.signal?.aborted);
        continue;
      }
      await rename(temp, target);
      staged = false;
      confirmed.set(target, { file: version, events: new Map(updated.map(row => [row.key, row.event])) });
      if (confirmed.size > 8) confirmed.delete(confirmed.keys().next().value);
      return;
    }
  } finally {
    try {
      if (staged) await unlink(temp).catch(missing);
    } finally {
      await lock.close();
      if (sameFile(held, await stat(lockPath).catch(missing))) await unlink(lockPath).catch(missing);
    }
  }
}

async function drain(target, queue) {
  while (queue.length) {
    const batch = queue.splice(0);
    let failure;
    try {
      await commit(target, batch);
    } catch (error) {
      failure = error;
    }
    for (const job of batch) {
      if (job.signal?.aborted) job.reject(job.signal.reason);
      else if (job.failed) job.reject(job.error);
      else if (failure) job.reject(failure);
      else job.resolve();
    }
  }
  queues.delete(target);
}

// Only one writer per file in this runtime. Resolve after the atomic rename;
// independent Magpie runtimes still synchronise using the on-disk lease.
export function updateSnapshot(dir, key, event, derive, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (typeof key !== "string" || !key || !Number.isFinite(event)) throw new TypeError("invalid session event");
    const target = absolute(dir, "sessions.generated.js");
    let queue = queues.get(target);
    if (!queue) {
      queue = [];
      queues.set(target, queue);
      setImmediate(() => drain(target, queue));
    }
    queue.push({ key, event, derive, signal, resolve, reject });
  });
}
