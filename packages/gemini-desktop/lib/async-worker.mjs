import { existsSync, readFileSync, unlinkSync } from "node:fs"
import { dispatchSync, upsertJobRecord } from "./runtime.mjs"

const payloadPath = process.argv[2]
if (!payloadPath || !existsSync(payloadPath)) {
  process.exit(1)
}

let payload
try {
  payload = JSON.parse(readFileSync(payloadPath, "utf8"))
} finally {
  try {
    unlinkSync(payloadPath)
  } catch {}
}

const { jobId, ...params } = payload
try {
  const res = await dispatchSync(params)
  upsertJobRecord(jobId, {
    ...res,
    status: res.ok ? "done" : "failed",
    finished_at: new Date().toISOString(),
  })
} catch (err) {
  upsertJobRecord(jobId, {
    ok: false,
    status: "failed",
    finished_at: new Date().toISOString(),
    error: err?.message || String(err),
  })
}
