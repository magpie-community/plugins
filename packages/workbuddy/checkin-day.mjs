import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

// Manual and automatic check-ins may come from different processes.
// The day changes at 00:00 Beijing time, independently of the host timezone.
export async function checkinDay(file, uid, claim, clock = Date.now) {
  if (!file || !uid) return claim()
  const day = new Date(clock() + 8 * 3600000).toISOString().slice(0, 10)
  const id = createHash("sha256").update(String(uid)).digest("hex").slice(0, 24)
  const path = `${file}.checkin-${id}.json`
  const lock = path + ".lock"
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 })
  } catch (e) {
    if (e.code !== "EEXIST") throw e
    if (Date.now() - statSync(lock, { throwIfNoEntry: false })?.mtimeMs > 300000) unlinkSync(lock)
    return { outcome: "failed", message: "check-in busy; retry later" }
  }
  try {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8"))
      if (saved.day === day) return { outcome: "done", ...(saved.until && { until: saved.until }) }
    } catch (e) { if (e.code !== "ENOENT") throw e }
    const result = await claim()
    if (result.outcome === "claimed" || result.outcome === "done") {
      writeFileSync(path + ".tmp", JSON.stringify({ day, until: result.until }), { mode: 0o600 })
      renameSync(path + ".tmp", path)
    }
    return result
  } finally { unlinkSync(lock) }
}
