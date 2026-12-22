// checkup.mjs — run the local skillseco CLI's read-only population
// checkup and return its score, dimensions and top fixes.
//
// The command is fixed (`skillseco checkup --format json`), run without
// a shell, with no caller-supplied arguments: a tool argument can never
// become a CLI flag. The binary name comes from the plugin option
// (default "skillseco"), set by the user in magpie, not by the agent.
// checkup itself is read-only in the CLI: it writes no ledger, state or
// shadow log, and every fix it suggests stays approval-gated.
import { execFile } from "node:child_process"

const TIMEOUT_MS = 60000
const MAX_BUFFER = 4 * 1024 * 1024

export function trimCheckup(result) {
  if (!result || typeof result !== "object") return null
  const issues = Array.isArray(result.issues) ? result.issues : []
  return {
    overall_score: result.overall_score ?? null,
    grade: result.grade ?? null,
    population: result.population ?? null,
    dimensions: result.dimensions
      ? Object.fromEntries(Object.entries(result.dimensions).map(([k, v]) => [k, v?.score ?? null]))
      : null,
    top_actions: Array.isArray(result.top_actions) ? result.top_actions.slice(0, 3) : [],
    issues: issues.slice(0, 15).map((i) => ({
      severity: i?.severity ?? null,
      dimension: i?.dimension ?? null,
      title: i?.title ?? null,
    })),
    issues_total: issues.length,
  }
}

export function runCheckup({ options, signal } = {}) {
  const bin = typeof options?.cli === "string" && options.cli ? options.cli : "skillseco"
  return new Promise((resolve) => {
    execFile(
      bin,
      ["checkup", "--format", "json"],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, signal, shell: false },
      (err, stdout) => {
        if (err && err.code === "ENOENT") {
          return resolve({
            installed: false,
            summary: "skillseco CLI not found on PATH",
            hint: "pip install skillseco (Python 3.10+, zero runtime dependencies), or set the cli option to its path",
          })
        }
        if (err) {
          return resolve({
            installed: true,
            summary: `skillseco checkup failed: ${String(err.message || err).slice(0, 300)}`,
          })
        }
        let parsed
        try {
          parsed = JSON.parse(stdout)
        } catch {
          return resolve({ installed: true, summary: "skillseco checkup returned non-JSON output" })
        }
        const trimmed = trimCheckup(parsed)
        resolve({
          installed: true,
          ...trimmed,
          summary: `population checkup ${trimmed.overall_score} (${trimmed.grade}), ${trimmed.issues_total} issues`,
        })
      },
    )
  })
}
