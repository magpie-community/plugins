import { execFile } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync } from "node:fs"
import path from "node:path"

function appendMetric(stateDir, record) {
  if (!stateDir) return
  try {
    mkdirSync(stateDir, { recursive: true })
    appendFileSync(path.join(stateDir, "helper_metrics.jsonl"), `${JSON.stringify(record)}\n`, "utf8")
  } catch {}
}

/**
 * Parse trailing JSON object/array from helper stdout that may include
 * diagnostic prefix lines or trailing whitespace.
 */
export function parseTrailingJson(stdout) {
  const text = String(stdout || "").trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {}

  const lines = text.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines.slice(i).join("\n").trim()
    if (!candidate.startsWith("{") && !candidate.startsWith("[")) continue
    try {
      return JSON.parse(candidate)
    } catch {}
  }

  for (let i = text.length - 1; i >= 0; i -= 1) {
    const ch = text[i]
    if (ch !== "{" && ch !== "[") continue
    const slice = text.slice(i).trim()
    try {
      return JSON.parse(slice)
    } catch {}
  }
  return null
}

/**
 * Invoke a pre-installed external Gemini Desktop native helper binary once
 * (no runtime compilation, no resident daemon process).
 * Matches the `{ code, data, stdout, stderr }` contract used by runner.mjs & pool-heal.mjs.
 */
export async function callHelperJson(subcmd, args = [], { helperBin = "", timeoutMs = 30_000, stateDir = "" } = {}) {
  const t0 = Date.now()
  if (!helperBin || !existsSync(helperBin)) {
    const msg =
      "External Gemini Desktop native helper binary not found. Install the helper binary or set GEMINI_DESKTOP_HELPER_BIN."
    return {
      code: 127,
      data: { ok: false, error: msg },
      stdout: "",
      stderr: msg,
    }
  }

  const fullArgs = [String(subcmd || ""), ...(Array.isArray(args) ? args.map(String) : [])]
  return await new Promise((resolve) => {
    execFile(
      helperBin,
      fullArgs,
      {
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0
        const parsed = parseTrailingJson(stdout)
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0
        const ok = code === 0 && Boolean(parsed && parsed.ok !== false)
        appendMetric(stateDir, {
          ts: new Date().toISOString(),
          cmd: String(subcmd || ""),
          mode: "oneshot",
          ok,
          ms,
        })
        resolve({
          code,
          data: parsed && typeof parsed === "object" ? parsed : { ok: false, error: String(stderr || err?.message || "non-JSON output").trim() },
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        })
      }
    )
  })
}
