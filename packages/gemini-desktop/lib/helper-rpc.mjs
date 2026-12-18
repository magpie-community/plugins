import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { callDaemon, defaultDaemonEndpoint, isDaemonDisabled } from "./daemon-client.mjs"

const execFileAsync = promisify(execFile)
const IS_WIN = process.platform === "win32"

function sha256Short(filePath) {
  try {
    return crypto.createHash("sha256").update(readFileSync(filePath)).digest("hex").slice(0, 16)
  } catch {
    return ""
  }
}

export function parseHelperJson(text) {
  const s = String(text || "").trim()
  if (!s) return null
  const lines = s.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ln = lines[i].trim()
    if (ln.startsWith("{") && ln.endsWith("}")) {
      try {
        return JSON.parse(ln)
      } catch {}
    }
  }
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

function recordHelperMetric(stateDir, { subcmd, durationSec, ok, timeout, code }) {
  if (!stateDir) return
  try {
    mkdirSync(stateDir, { recursive: true })
    const row = {
      ts: Number((Date.now() / 1000).toFixed(4)),
      subcmd,
      duration_sec: Number(durationSec.toFixed(4)),
      ok: Boolean(ok),
      timeout: Boolean(timeout),
      code: Number(code),
    }
    appendFileSync(path.join(stateDir, "helper_metrics.jsonl"), `${JSON.stringify(row)}\n`, "utf8")
  } catch {}
}

function isCustomMockHelper(helperBin) {
  const explicit = (process.env.GEMINI_APP_RUN_HELPER_BIN || "").trim()
  if (!explicit) return false
  const base = path.basename(helperBin || explicit).toLowerCase()
  return base !== "gemini-ax-helper" && base !== "gemini-uia-helper.exe"
}

function buildDirectSpawnSpec(helperBin, args) {
  const ext = path.extname(helperBin).toLowerCase()
  if (ext === ".mjs" || ext === ".cjs" || ext === ".js") {
    return { file: process.execPath, argv: [helperBin, ...args] }
  }
  if (IS_WIN && (ext === ".cmd" || ext === ".bat")) {
    return { file: "cmd.exe", argv: ["/c", helperBin, ...args] }
  }
  return { file: helperBin, argv: args }
}

/**
 * Call native macOS gemini-ax-helper or Windows gemini-uia-helper.exe.
 * Routes transparently through the shared resident micro-kernel daemon first (100x fast path + shared TCC),
 * falling back cleanly to direct execution if daemon is unavailable or a custom mock helper is active.
 */
export async function callHelperJson(
  cmd,
  args = [],
  { helperBin, stateDir = "", timeoutMs = 45000, skipDaemon = false } = {}
) {
  const effArgs = [...args]
  let tmpPromptFile = ""

  // On Windows, pass long prompts via UTF-8 temp file to avoid command-line length & encoding limits
  if (IS_WIN) {
    const pIdx = effArgs.indexOf("--prompt")
    if (pIdx >= 0 && pIdx + 1 < effArgs.length) {
      tmpPromptFile = path.join(os.tmpdir(), `mgd-prompt-${process.pid}-${crypto.randomBytes(3).toString("hex")}.txt`)
      writeFileSync(tmpPromptFile, String(effArgs[pIdx + 1] || ""), "utf8")
      effArgs[pIdx] = "--prompt-file"
      effArgs[pIdx + 1] = tmpPromptFile
    }
  }

  const cleanupTmp = () => {
    if (tmpPromptFile) {
      try {
        if (existsSync(tmpPromptFile)) unlinkSync(tmpPromptFile)
      } catch {}
    }
  }

  const t0 = Date.now()
  const useDaemon = !skipDaemon && !isDaemonDisabled() && !isCustomMockHelper(helperBin)

  try {
    if (useDaemon) {
      const d = await callDaemon(cmd, effArgs, { timeoutMs })
      if (d.handled) {
        const elapsed = (Date.now() - t0) / 1000
        const data = parseHelperJson(d.stdout) || {
          ok: d.exitCode === 0,
          code: d.exitCode,
          error: (d.stdout || "").trim() || `daemon exited with code ${d.exitCode}`,
        }
        recordHelperMetric(stateDir, {
          subcmd: cmd,
          durationSec: elapsed,
          ok: Boolean(data.ok) && d.exitCode === 0,
          timeout: false,
          code: Number(data.code ?? d.exitCode),
        })
        return { code: d.exitCode, data, viaDaemon: true }
      }
    }

    if (!helperBin || !existsSync(helperBin)) {
      return {
        code: 15,
        data: { ok: false, code: 15, error: `Native helper binary missing: ${helperBin || "(none)"}` },
        viaDaemon: false,
      }
    }

    const spec = buildDirectSpawnSpec(helperBin, [cmd, ...effArgs])
    try {
      const { stdout, stderr } = await execFileAsync(spec.file, spec.argv, {
        encoding: "utf8",
        timeout: Math.max(4000, timeoutMs),
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      })
      const elapsed = (Date.now() - t0) / 1000
      const data = parseHelperJson(stdout) || parseHelperJson(stderr) || { ok: true, code: 0 }
      recordHelperMetric(stateDir, {
        subcmd: cmd,
        durationSec: elapsed,
        ok: Boolean(data.ok),
        timeout: false,
        code: Number(data.code ?? 0),
      })
      return { code: 0, data, viaDaemon: false }
    } catch (err) {
      const elapsed = (Date.now() - t0) / 1000
      const timedOut = Boolean(err?.killed || err?.signal === "SIGTERM" || /timed out/i.test(String(err?.message || "")))
      const exitCode = timedOut ? 13 : typeof err?.code === "number" ? err.code : 1
      const rawOut = String(err?.stdout || "")
      const rawErr = String(err?.stderr || err?.message || "")
      const data = parseHelperJson(rawOut) ||
        parseHelperJson(rawErr) || {
          ok: false,
          code: exitCode,
          timeout: timedOut,
          error: timedOut ? `${path.basename(helperBin)} ${cmd} timed out` : (rawErr || rawOut).trim() || `exit ${exitCode}`,
        }
      recordHelperMetric(stateDir, {
        subcmd: cmd,
        durationSec: elapsed,
        ok: false,
        timeout: timedOut,
        code: Number(data.code ?? exitCode),
      })
      return { code: exitCode, data, viaDaemon: false }
    }
  } finally {
    cleanupTmp()
  }
}

export async function ensureResidentDaemonBestEffort(helperBin) {
  if (isDaemonDisabled() || !helperBin || !existsSync(helperBin) || isCustomMockHelper(helperBin)) return null
  const pong = await callDaemon("ping", [], { timeoutMs: 800 })
  if (pong.handled && pong.exitCode === 0) {
    return parseHelperJson(pong.stdout)
  }

  const endpoint = defaultDaemonEndpoint()
  const hashFile = IS_WIN
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), "antigravity-turbo", "daemon.sha256")
    : `${endpoint}.sha256`
  const curHash = sha256Short(helperBin)
  try {
    mkdirSync(path.dirname(hashFile), { recursive: true })
    if (curHash) writeFileSync(hashFile, `${curHash}\n`, "utf8")
  } catch {}

  const args = IS_WIN ? ["daemon", "--pipe", endpoint] : ["daemon", "--socket", endpoint]
  if (!IS_WIN) {
    try {
      mkdirSync(path.dirname(endpoint), { recursive: true })
    } catch {}
  }

  try {
    const child = spawn(helperBin, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    })
    child.unref()
  } catch {
    return null
  }

  const deadline = Date.now() + (IS_WIN ? 3000 : 1500)
  while (Date.now() < deadline) {
    const p2 = await callDaemon("ping", [], { timeoutMs: 400 })
    if (p2.handled && p2.exitCode === 0) return parseHelperJson(p2.stdout)
    await new Promise((r) => setTimeout(r, 60))
  }
  return null
}
