import { readFile, rm } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createCli } from "./cli.mjs"

export async function reap({
  stateFile,
  stop,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollMs = 15_000,
}) {
  for (;;) {
    let state
    try {
      state = JSON.parse(await readFile(stateFile, "utf8"))
    } catch {
      return "gone"
    }
    const deadline = Number(state?.deadline)
    if (!Number.isFinite(deadline)) return "gone"
    const at = now()
    if (at >= deadline) {
      await rm(stateFile, { force: true }).catch(() => {})
      await Promise.resolve(stop()).catch(() => {})
      return "stopped"
    }
    await sleep(Math.min(pollMs, deadline - at))
  }
}

const main = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (main) {
  try {
    const payload = JSON.parse(process.argv[2] ?? "{}")
    const cli = createCli({ colabBin: payload.colabBin })
    await reap({
      stateFile: payload.stateFile,
      stop: () => cli.stopSession(payload.profile, payload.session),
    })
  } catch (error) {
    console.error(error?.message || error)
    process.exitCode = 1
  }
}
