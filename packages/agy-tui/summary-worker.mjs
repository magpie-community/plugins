// The timer's prune of agy's conversation_summaries.db (seed.mjs's
// pruneSummaryStore), on a worker thread: bun:sqlite is synchronous, and a
// large store's deletes, FTS5 optimize or VACUUM take seconds, which on the
// plugin host's own thread every request would wait out (plugins#2356).
import { parentPort, workerData } from "node:worker_threads"
import { pruneSummaryStore } from "./seed.mjs"

let result = { removed: 0, optimized: false, vacuumed: false }
try {
  result = pruneSummaryStore(workerData.home, new Set(workerData.keepIds), workerData.options)
} catch {}
parentPort.postMessage(result)
