// Snapshot take/stage worker: VACUUM INTO and recursive copies of up to 64 MiB
// conversation stores are synchronous in Bun/SQLite, so running them on a
// worker thread keeps concurrent turns on the plugin host event loop from
// stalling while a checkpoint is taken or staged.
import { parentPort, workerData } from "node:worker_threads"
import { stageSnapshot, takeSnapshot } from "./snapshot.mjs"

let result = workerData?.op === "stage" ? null : false
try {
  if (workerData?.op === "stage") result = stageSnapshot(workerData.home, workerData.id)
  else if (workerData?.op === "take") result = takeSnapshot(workerData.home, workerData.id)
} catch {}
parentPort.postMessage(result)
