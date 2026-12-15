// Zero-dependency Node/Bun bridge for GeminiAgent Magpie plugin tools.
import { spawn } from "node:child_process"
import { delimiter, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
export const PACKAGE_ROOT = resolve(HERE, "..")

export const DEFAULT_MAX_BYTES = 16 * 1024 * 1024
export const STRICT_BACKGROUND_BLOCKED_CODE = 12
export const APP_UNAVAILABLE_CODE = 11

const shellQuote = (s) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`)

export const PREPARE_POOL_DISABLED_RESULT = Object.freeze({
  ok: false,
  code: STRICT_BACKGROUND_BLOCKED_CODE,
  error:
    "prepare_pool is disabled by default to preserve strict zero-popup mode. " +
    "Enable plugin option allowPreparePool=true (or autoPrepareSlot=true) in Magpie, or run " +
    `\`PYTHONPATH=${shellQuote(PACKAGE_ROOT)} python3 -m gemini_agent.cli --json prepare-pool --project <dir> --count 1\` manually.`,
})

export const RENAME_SLOT_DISABLED_RESULT = Object.freeze({
  ok: false,
  code: STRICT_BACKGROUND_BLOCKED_CODE,
  action: "rename_slot",
  error:
    "manage_pool(action='rename_slot') opens the Gemini.app sidebar menu and is disabled by default " +
    "to preserve strict zero-popup mode. Enable plugin option allowPreparePool=true in Magpie, or run " +
    `\`PYTHONPATH=${shellQuote(PACKAGE_ROOT)} python3 -m gemini_agent.cli --json rename-slot --conv-id <conv_id> --name <new_name>\` manually.`,
})

export class GeminiAgentToolError extends Error {
  constructor(payload) {
    const details =
      payload && typeof payload === "object"
        ? payload
        : { ok: false, error: String(payload ?? "GeminiAgent tool failed") }
    const summary = typeof details.error === "string" && details.error.trim()
      ? details.error.trim()
      : "GeminiAgent tool failed"
    super(`${summary} | ${JSON.stringify(details)}`)
    this.name = "GeminiAgentToolError"
    this.code = details.code
    this.details = details
  }
}

export function checkPlatform(platform = process.platform) {
  if (platform !== "darwin") {
    return {
      ok: false,
      code: APP_UNAVAILABLE_CODE,
      error: "GeminiAgent requires macOS and /Applications/Gemini.app.",
    }
  }
  return null
}

export function buildCallerId(execCtx, pluginCtx) {
  const raw = execCtx?.agent ?? pluginCtx?.agent ?? ""
  const s = typeof raw === "string" ? raw.trim() : ""
  if (!s || s === "*") return "magpie_tools"
  const clean = s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._-]+|[._-]+$/g, "")
  if (!clean || clean === "*") return "magpie_tools"
  return (clean.startsWith("magpie_") ? clean : `magpie_${clean}`).slice(0, 64)
}

export async function invokeBridge(tool, args, execCtx, pluginCtx, extra = {}) {
  const platformErr = checkPlatform(extra.platform ?? process.platform)
  if (platformErr) {
    throw new GeminiAgentToolError(platformErr)
  }
  if (execCtx?.abort?.aborted) {
    throw new Error("GeminiAgent tool call aborted")
  }

  const pythonBin = process.env.GEMINI_AGENT_PYTHON || "python3"
  const callerId = buildCallerId(execCtx, pluginCtx)
  const payloadObj = {
    tool,
    arguments: args && typeof args === "object" && !Array.isArray(args) ? args : {},
    caller_id: callerId,
  }
  if (extra.allowPreparePool === true) {
    payloadObj.allow_prepare_pool = true
  }
  if (extra.autoPrepareSlot === true) {
    payloadObj.auto_prepare_slot = true
  }
  const payload = JSON.stringify(payloadObj)

  const env = { ...process.env }
  env.PYTHONPATH = env.PYTHONPATH ? `${PACKAGE_ROOT}${delimiter}${env.PYTHONPATH}` : PACKAGE_ROOT

  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, ["-m", "gemini_agent.plugin_bridge"], {
      cwd: PACKAGE_ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    })

    const outChunks = []
    const errChunks = []
    let outLen = 0
    let errLen = 0
    let outOverflow = false
    let settled = false
    let aborted = false
    let killTimer = null

    const cleanupAbort = () => {
      if (killTimer !== null) {
        clearTimeout(killTimer)
        killTimer = null
      }
      if (execCtx?.abort && typeof execCtx.abort.removeEventListener === "function") {
        execCtx.abort.removeEventListener("abort", onAbort)
      }
    }

    const finishErr = (err) => {
      if (settled) return
      settled = true
      cleanupAbort()
      rejectPromise(err)
    }

    const finishOk = (val) => {
      if (settled) return
      settled = true
      cleanupAbort()
      resolvePromise(val)
    }

    const onAbort = () => {
      aborted = true
      try {
        // Send SIGTERM first so plugin_bridge.py can cancel any newly created daemon task before exiting.
        child.kill("SIGTERM")
      } catch {}
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {}
        finishErr(new Error("GeminiAgent tool call aborted"))
      }, 1200)
      if (typeof killTimer.unref === "function") {
        killTimer.unref()
      }
    }

    if (execCtx?.abort && typeof execCtx.abort.addEventListener === "function") {
      execCtx.abort.addEventListener("abort", onAbort, { once: true })
    }

    child.stdout.on("data", (chunk) => {
      outLen += chunk.length
      if (outLen <= DEFAULT_MAX_BYTES) {
        outChunks.push(chunk)
      } else {
        outOverflow = true
      }
    })
    child.stderr.on("data", (chunk) => {
      errLen += chunk.length
      if (errLen <= 65536) errChunks.push(chunk)
    })
    child.on("error", (err) => {
      if (aborted || err?.name === "AbortError") {
        finishErr(new Error("GeminiAgent tool call aborted"))
      } else {
        finishErr(new Error(`Failed to launch python3 for GeminiAgent: ${err.message}`))
      }
    })
    child.on("close", (code) => {
      if (settled) return
      if (aborted) {
        finishErr(new Error("GeminiAgent tool call aborted"))
        return
      }
      if (outOverflow) {
        finishErr(new Error(`GeminiAgent bridge output exceeded ${DEFAULT_MAX_BYTES} bytes limit`))
        return
      }
      const stdout = Buffer.concat(outChunks).toString("utf8").trim()
      const stderr = Buffer.concat(errChunks).toString("utf8").trim()
      if (!stdout) {
        finishErr(new Error(`GeminiAgent bridge exited (${code}) without output${stderr ? `: ${stderr}` : ""}`))
        return
      }
      let envelope
      try {
        envelope = JSON.parse(stdout)
      } catch (parseErr) {
        finishErr(new Error(`Invalid GeminiAgent bridge JSON: ${parseErr.message}`))
        return
      }
      const result = envelope?.result ?? envelope
      const failed =
        envelope?.is_error === true ||
        envelope?.ok === false ||
        (result && typeof result === "object" && result.ok === false)
      if (failed) {
        finishErr(new GeminiAgentToolError(result))
        return
      }
      finishOk(result)
    })

    child.stdin.on("error", () => {})
    child.stdin.end(payload, "utf8")
  })
}
