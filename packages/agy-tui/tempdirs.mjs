// The folders a one-off agy works in (a model check, a search, a picture):
// made in the system's temp folder, removed when that agy is done.
import fs from "node:fs"
import path from "node:path"

const HOUR_MS = 60 * 60 * 1000
const HELD = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"])

// pause doesn't keep the process up: a folder left at its end goes with the
// next sweep.
function pause(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms).unref?.() })
}

// ended waits at most ms for the child to be gone.
async function ended(child, ms) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  await Promise.race([new Promise((resolve) => child.once("exit", resolve)), pause(ms)])
}

// removeTempDir deletes a one-off agy's folder once that agy has ended, and
// never throws. The folder is agy's working directory, and Windows doesn't
// delete one a live process is in (EBUSY). Asked right after the kill, it
// stayed: one more folder per model check. rm's own maxRetries doesn't help,
// as Bun, which runs this in magpie, takes the option and doesn't retry.
export async function removeTempDir(dir, child, { exitMs = 5_000, tries = 8, stepMs = 50 } = {}) {
  if (!dir) return
  await ended(child, exitMs)
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt >= tries || !HELD.has(error?.code)) return
    }
    await pause(stepMs * attempt)
  }
}

// sweepTempDirs deletes the folders earlier runs left in tmp: those with one
// of the names given and mkdtemp's six characters after it, not touched for
// an hour (no one-off agy runs that long).
export async function sweepTempDirs(tmp, names, now = Date.now()) {
  const entries = await fs.promises.readdir(tmp, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const name = names.find((n) => entry.name.startsWith(n))
    if (!name || !/^[A-Za-z0-9]{6}$/.test(entry.name.slice(name.length))) continue
    const dir = path.join(tmp, entry.name)
    try {
      if (now - (await fs.promises.stat(dir)).mtimeMs < HOUR_MS) continue
      await fs.promises.rm(dir, { recursive: true, force: true })
    } catch {}
  }
}
