// Adapted from packages/agy-cli/oneshot-acp.mjs (each package is published
// alone): runs a single isolated `agy acp` session in a throwaway working
// folder with default-agent instructions and a PreToolUse tool gate.
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { currentHome } from "./account.mjs"
import { agySpawnSpec, windowsTreeKill } from "./platform.mjs"
import { agyRefusal as googleRefusal } from "./usage-report.mjs"
import { defuseSlashCommands } from "./cloak.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"

export const START_TIMEOUT_MS = 45 * 1000
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"]
const SAFE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRANSCRIPT_CONV_RE = /(?:"(?:conversationId|conversation_id|subagent_conversation_id)"\s*:\s*"|sender=)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi

function collectSubagentIdsFromValue(value, out, depth = 0) {
  if (!value || depth > 5) return
  if (typeof value === "string") {
    for (const m of value.matchAll(TRANSCRIPT_CONV_RE)) out.add(m[1])
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSubagentIdsFromValue(item, out, depth + 1)
    return
  }
  if (typeof value === "object") {
    for (const k of ["conversationId", "conversation_id", "subagent_conversation_id"]) {
      if (typeof value[k] === "string" && SAFE_UUID_RE.test(value[k])) out.add(value[k])
    }
    for (const v of Object.values(value)) collectSubagentIdsFromValue(v, out, depth + 1)
  }
}

async function readHead(filePath, maxBytes = 2_048) {
  try {
    const fh = await fs.promises.open(filePath, "r")
    try {
      const buf = Buffer.alloc(maxBytes)
      const { bytesRead } = await fh.read(buf, 0, maxBytes, 0)
      return buf.subarray(0, bytesRead).toString("utf8")
    } finally {
      await fh.close()
    }
  } catch {
    return ""
  }
}

// heldSessionIds is the ids of the conversations agyDir holds, or null when
// that can't be read. A folder that isn't there yet holds none.
async function heldSessionIds(agyDir) {
  const ids = new Set()
  for (const dir of ["brain", "conversations"]) {
    let names
    try {
      names = await fs.promises.readdir(path.join(agyDir, dir))
    } catch (err) {
      if (err?.code === "ENOENT") continue
      return null
    }
    for (const name of names) ids.add(name.split(".")[0].toLowerCase())
  }
  return ids
}

// newSubagentIds is which of the ids found belong to this run. They are read
// out of a transcript that also holds the user's prompt and the model's words,
// so one of them may name a conversation of the user's own: only one that
// wasn't there before the run is this run's to delete, and none is when what
// was there couldn't be read.
export function newSubagentIds(found, before) {
  return before ? [...found].filter((id) => !before.has(id.toLowerCase())) : []
}

async function collectSubagentIdsBySender(agyDir, sessionId, before, out) {
  if (!before) return
  const brainRoot = path.join(agyDir, "brain")
  const entries = await fs.promises.readdir(brainRoot).catch(() => [])
  const needle = `sender=${sessionId}`
  for (const name of entries) {
    if (name === sessionId || before.has(name.toLowerCase()) || !SAFE_UUID_RE.test(name)) continue
    const head = await readHead(path.join(brainRoot, name, ".system_generated", "logs", "transcript.jsonl"), 2_048)
    if (head.includes(needle)) out.add(name)
  }
}

async function collectSubagentIdsFromTranscript(agyDir, sessionId, out) {
  const transcriptPath = path.join(agyDir, "brain", sessionId, ".system_generated", "logs", "transcript.jsonl")
  const text = await readTail(transcriptPath, 256 * 1024)
  if (!text) return
  for (const m of text.matchAll(TRANSCRIPT_CONV_RE)) out.add(m[1])
}

export class OneshotAgyError extends Error {
  constructor(status, message, { code, headers, signIn, noRetry = false, retryAfter } = {}) {
    super(message)
    this.status = status
    this.statusCode = status
    if (code) this.code = code
    if (headers) this.headers = headers
    if (signIn) this.signIn = signIn
    if (retryAfter) this.retryAfter = retryAfter
    this.noRetry = noRetry
  }
}

function selectValues(options) {
  return (Array.isArray(options) ? options : []).flatMap((opt) =>
    Array.isArray(opt?.options) ? selectValues(opt.options)
      : typeof opt?.value === "string" ? [opt] : [])
}

function configSelect(options, category) {
  return (Array.isArray(options) ? options : []).find((o) => o?.type === "select" && (o.category === category || o.id === category)) || null
}

export function pickConfigDriver(configOptions, preferred) {
  const modelCfg = configSelect(configOptions, "model")
  if (!modelCfg) return null
  const values = selectValues(modelCfg.options).map((o) => o.value)
  if (!values.length) return null
  let wantModel = ""
  let wantEffort = "low"
  if (preferred) {
    const m = /^(.*)-(minimal|low|medium|high|xhigh|max)$/i.exec(preferred)
    const base = m ? m[1] : preferred
    if (m) wantEffort = m[2].toLowerCase()
    wantModel = values.find((v) => v === preferred) || values.find((v) => v === base) || ""
  }
  if (!wantModel) {
    wantModel = values.find((v) => /^gemini-[0-9.]+-flash$/i.test(v)) ||
      values.find((v) => /^gemini-.*flash/i.test(v) && !/orchestrator|image/i.test(v)) ||
      values.find((v) => /^gemini-/i.test(v) && !/orchestrator|image/i.test(v)) ||
      values.find((v) => !/image/i.test(v)) ||
      modelCfg.currentValue ||
      values[0]
  }
  return { modelCfg, wantModel, wantEffort }
}

export function pickLegacyDriver(modelsObj, preferred) {
  const available = (Array.isArray(modelsObj?.availableModels) ? modelsObj.availableModels : [])
    .map((m) => m?.modelId)
    .filter((id) => typeof id === "string" && id && !/orchestrator|image/i.test(id))
  if (preferred && (!available.length || available.includes(preferred))) return preferred
  const flashLow = available.find((id) => /^gemini-.*flash.*-low$/i.test(id))
  if (flashLow) return flashLow
  const flashAny = available.find((id) => /^gemini-.*flash/i.test(id))
  if (flashAny) return flashAny
  if (modelsObj?.currentModelId && /^gemini-.*flash/i.test(modelsObj.currentModelId) && !/image/i.test(modelsObj.currentModelId)) {
    return modelsObj.currentModelId
  }
  return preferred || (modelsObj?.currentModelId && !/image/i.test(modelsObj.currentModelId) ? modelsObj.currentModelId : "") || available[0] || "gemini-3.8-flash-low"
}

class OneshotAcpClient {
  constructor(child, { label, onRequest, onUpdate }) {
    this.child = child
    this.label = label
    this.onRequest = onRequest
    this.onUpdate = onUpdate
    this.nextId = 1
    this.pending = new Map()
    this.buffer = ""
    this.closed = false
    child.stdin?.on("error", () => {})
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => this.#onData(chunk))
  }

  request(method, params, timeoutMs = 0) {
    if (this.closed) return Promise.reject(new Error(`ACP closed before ${method}`))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`agy ${this.label} ACP ${method} timed out after ${Math.round(timeoutMs / 1000)}s`))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      this.pending.set(id, entry)
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  notify(method, params) {
    if (this.closed) return
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n")
    } catch {}
  }

  close(err) {
    if (this.closed) return
    this.closed = true
    const reason = err || new Error("ACP connection closed")
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(reason)
    }
    this.pending.clear()
  }

  #onData(chunk) {
    this.buffer += chunk
    let nl
    while ((nl = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (!msg || typeof msg !== "object") continue
      if (msg.id !== undefined && msg.method === undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) continue
        this.pending.delete(msg.id)
        if (entry.timer) clearTimeout(entry.timer)
        if (msg.error) {
          const err = new Error(msg.error.message || JSON.stringify(msg.error))
          err.acpError = msg.error
          entry.reject(err)
        } else {
          entry.resolve(msg.result)
        }
      } else if (msg.id !== undefined && typeof msg.method === "string") {
        Promise.resolve()
          .then(() => this.onRequest(msg.method, msg.params))
          .then(
            (result) => {
              if (!this.closed) {
                try {
                  this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n")
                } catch {}
              }
            },
            (err) => {
              if (!this.closed) {
                try {
                  this.child.stdin.write(JSON.stringify({
                    jsonrpc: "2.0",
                    id: msg.id,
                    error: { code: err?.code ?? -32603, message: err?.message || String(err) },
                  }) + "\n")
                } catch {}
              }
            },
          )
      } else if (msg.method === "session/update") {
        this.onUpdate(msg.params)
      }
    }
  }
}

export async function readTail(filePath, maxBytes = 16_384) {
  try {
    const stat = await fs.promises.stat(filePath)
    if (!stat.isFile() || stat.size <= 0) return ""
    const start = Math.max(0, stat.size - maxBytes)
    const fh = await fs.promises.open(filePath, "r")
    try {
      const buf = Buffer.alloc(stat.size - start)
      const { bytesRead } = await fh.read(buf, 0, buf.length, start)
      return buf.subarray(0, bytesRead).toString("utf8")
    } finally {
      await fh.close()
    }
  } catch {
    return ""
  }
}

function waitForClose(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const done = (closed) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off?.("close", onClose)
      child.off?.("exit", onClose)
      resolve(closed)
    }
    const onClose = () => done(true)
    const timer = setTimeout(() => done(false), timeoutMs)
    timer.unref?.()
    child.once("close", onClose)
    child.once("exit", onClose)
  })
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try { child.stdin?.end() } catch {}
  if (process.platform === "win32" && child.pid) {
    const kill = windowsTreeKill([child.pid])
    if (kill) {
      await new Promise((resolve) => {
        try {
          const killer = spawn(kill.file, kill.args, { stdio: "ignore", windowsHide: true })
          const timer = setTimeout(() => { try { killer.kill("SIGKILL") } catch {}; resolve() }, 5_000)
          timer.unref?.()
          killer.once("error", () => { clearTimeout(timer); resolve() })
          killer.once("close", () => { clearTimeout(timer); resolve() })
        } catch {
          resolve()
        }
      })
    }
    try { child.kill("SIGKILL") } catch {}
    await waitForClose(child, 1_000)
    return
  }
  try { child.kill("SIGTERM") } catch {}
  const closed = await waitForClose(child, 1_500)
  if (!closed && child.exitCode === null && child.signalCode === null) {
    try { child.kill("SIGKILL") } catch {}
    await waitForClose(child, 1_000)
  }
}

const liveChildren = new Set()
let exitHookRegistered = false

function ensureExitHook() {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once("exit", reapOneshotChildren)
}

export function reapOneshotChildren() {
  const windows = process.platform === "win32"
  const pids = []
  for (const item of liveChildren) {
    const child = item.child
    if (!child || child.exitCode !== null || child.signalCode !== null) continue
    if (windows && child.pid) pids.push(child.pid)
    else {
      try { child.kill("SIGKILL") } catch {}
    }
  }
  const kill = windows ? windowsTreeKill(pids) : null
  if (kill) {
    try { spawnSync(kill.file, kill.args, { stdio: "ignore", windowsHide: true, timeout: 10_000 }) } catch {}
  }
  for (const item of liveChildren) {
    if (item.root) {
      try { fs.rmSync(item.root, { recursive: true, force: true, maxRetries: windows ? 5 : 0, retryDelay: 50 }) } catch {}
    }
  }
  liveChildren.clear()
}

async function classifyFailure({
  label,
  replyText,
  errMessage,
  stderrTail,
  logPath,
  agyPath,
  refusalNow,
  classifyAgyFailure,
  isUnavailableReply,
  unavailableMessage,
  emptyFallbackMessage,
}) {
  const logTail = logPath ? await readTail(logPath) : ""

  if (typeof classifyAgyFailure === "function") {
    const classified = classifyAgyFailure({ replyText, errMessage, stderrTail, logTail })
    if (classified) {
      return new OneshotAgyError(classified.status, classified.message, {
        code: classified.code,
        headers: classified.headers,
        signIn: classified.signIn,
        noRetry: classified.noRetry,
        retryAfter: classified.retryAfter,
      })
    }
  } else {
    const systemDetail = [errMessage, stderrTail, logTail].filter(Boolean).join("\n")
    const refused = googleRefusal(systemDetail)
    if (refused) return new OneshotAgyError(403, refused, { noRetry: true })
  }

  if (typeof isUnavailableReply === "function" && isUnavailableReply(replyText)) {
    const msg = typeof unavailableMessage === "function"
      ? unavailableMessage(replyText)
      : `this Antigravity account is not offered ${label}`
    return new OneshotAgyError(403, msg, { noRetry: true })
  }

  if (typeof refusalNow === "function") {
    const refused = await refusalNow(agyPath).catch(() => "")
    if (refused) return new OneshotAgyError(403, refused, { noRetry: true })
  }

  const trimmedReply = String(replyText || "").trim()
  const trimmedErr = String(errMessage || "").trim()
  if (typeof emptyFallbackMessage === "function") {
    return new OneshotAgyError(502, emptyFallbackMessage(trimmedReply, trimmedErr))
  }
  const reason = trimmedErr || trimmedReply
  const summary = reason
    ? `Antigravity ${label} failed (${reason.slice(0, 240)})`
    : `Antigravity ${label} failed without usable output`
  return new OneshotAgyError(502, summary)
}

// Run a single isolated `agy acp` session on agy's default agent, with a
// throwaway working folder holding its instructions and tool gate
// (default-agent.mjs: instructions, allowedTools), cleaning up the process,
// brain artifacts and temp folder afterwards.
export async function runOneshotAgySession({
  label,
  tempPrefix,
  instructions,
  allowedTools = [],
  driverEnvVar,
  model,
  timeoutMs,
  signal,
  deps,
  setupWorkdir,
  buildPrompt,
  isAllowedPermission,
  onUpdate,
  afterPrompt,
  isUnavailableReply,
  unavailableMessage,
  emptyFallbackMessage,
}) {
  if (signal?.aborted) throw new OneshotAgyError(499, `${label} cancelled`)

  const {
    agyPath,
    home,
    env: baseEnv,
    agyTooOld,
    clientInfo,
    noDefaultCustomizationsArgs,
    telemetryArgs,
    geminiDirArgs,
    quietSummaries,
    refusalNow,
    classifyAgyFailure,
  } = deps

  const rawRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), tempPrefix))
  const root = await fs.promises.realpath(rawRoot).catch(() => rawRoot)
  const wd = path.join(root, "wd")
  const logPath = path.join(root, "agy.log")

  let child = null
  let conn = null
  let sessionId = ""
  let closable = false
  let agyDir = ""
  let replyText = ""
  let stderrTail = ""
  const subagentSessionIds = new Set()
  let before = null
  const tracked = { child: null, root }

  try {
    await fs.promises.mkdir(wd, { recursive: true, mode: 0o700 })
    const own = typeof geminiDirArgs === "function" ? await geminiDirArgs(agyPath) : { dir: "", args: [] }
    if (typeof quietSummaries === "function") await quietSummaries(own?.quiet)
    const accountHome = home || currentHome() || os.homedir()
    const geminiDir = own?.dir || path.join(accountHome, ".gemini")
    agyDir = path.join(geminiDir, "antigravity-cli")
    before = await heldSessionIds(agyDir)
    const resolvedAllowed = typeof allowedTools === "function" ? allowedTools(wd) : allowedTools
    const hookEnv = await writeDefaultAgentFiles(wd, { instructions, allowed: resolvedAllowed, geminiDir })

    const workdirState = typeof setupWorkdir === "function" ? await setupWorkdir(wd) : undefined

    const noDefaults = typeof noDefaultCustomizationsArgs === "function" ? await noDefaultCustomizationsArgs(agyPath) : []
    const telemetry = typeof telemetryArgs === "function" ? await telemetryArgs(agyPath) : []
    const args = [
      "acp",
      "--log-file", logPath,
      ...noDefaults,
      ...telemetry,
      ...(own?.args || []),
    ]

    if (signal?.aborted) throw new OneshotAgyError(499, `${label} cancelled`)

    const spawnEnv = { ...(baseEnv || process.env), ...(hookEnv || {}) }
    const spec = agySpawnSpec(agyPath, args, process.platform, spawnEnv)
    child = spawn(spec.file, spec.args, {
      cwd: wd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: spawnEnv,
      ...spec.options,
    })
    tracked.child = child
    ensureExitHook()
    liveChildren.add(tracked)

    let configOptions = []
    child.stderr?.setEncoding?.("utf8")
    child.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-8_192)
    })

    conn = new OneshotAcpClient(child, {
      label,
      onRequest: async (method, params) => {
        if (method === "session/request_permission") {
          const options = Array.isArray(params?.options) ? params.options : []
          if (typeof isAllowedPermission === "function" && isAllowedPermission(params?.toolCall, wd)) {
            const allow = options.find((o) => o?.kind === "allow_once")
            if (allow?.optionId) return { outcome: { outcome: "selected", optionId: allow.optionId } }
          }
          const reject = options.find((o) => o?.kind === "reject_once") ||
            options.find((o) => o?.kind === "reject_always")
          return reject?.optionId
            ? { outcome: { outcome: "selected", optionId: reject.optionId } }
            : { outcome: { outcome: "cancelled" } }
        }
        const err = new Error(`Unsupported ACP client request: ${method}`)
        err.code = -32601
        throw err
      },
      onUpdate: (params) => {
        if (sessionId && params?.sessionId && params.sessionId !== sessionId) return
        const update = params?.update
        if (!update) return
        if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
          configOptions = update.configOptions
          return
        }
        if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
          replyText += update.content.text
        }
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
          collectSubagentIdsFromValue(update, subagentSessionIds)
        }
        if (typeof onUpdate === "function") onUpdate(update, params)
      },
    })

    child.once("error", (err) => conn?.close(err))
    child.once("close", (code, sig) => {
      conn?.close(new Error(`agy ${label} ACP exited (${code ?? sig ?? "closed"})${stderrTail.trim() ? ": " + stderrTail.trim() : ""}`))
    })

    const onAbort = () => {
      if (sessionId && conn && !conn.closed) conn.notify("session/cancel", { sessionId })
      conn?.close(new OneshotAgyError(499, `${label} cancelled`))
      stopChild(child).catch(() => {})
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      throw new OneshotAgyError(499, `${label} cancelled`)
    }

    try {
      const initRes = await conn.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo,
      }, START_TIMEOUT_MS)
      const tooOld = agyTooOld?.(initRes?.agentInfo?.version)
      if (tooOld) throw new OneshotAgyError(503, tooOld, { noRetry: true })
      const caps = initRes?.agentCapabilities ?? {}
      closable = Boolean(caps.sessionCapabilities?.close ?? caps.session_capabilities?.close)

      const session = await conn.request("session/new", {
        cwd: wd,
        mcpServers: [],
      }, START_TIMEOUT_MS)
      sessionId = session?.sessionId || ""
      if (!sessionId) throw new Error(`agy ${label} session/new returned no sessionId`)

      // a caller's model (an agy id it already resolved) comes before the
      // driver's env setting
      const preferred = (typeof model === "string" && model.trim()) ||
        (driverEnvVar ? (process.env[driverEnvVar] || "").trim() : "")
      if (Array.isArray(session?.configOptions) && session.configOptions.length) {
        configOptions = session.configOptions
      }
      const picked = configOptions.length ? pickConfigDriver(configOptions, preferred) : null
      if (picked) {
        try {
          if (picked.wantModel && picked.wantModel !== picked.modelCfg.currentValue) {
            const res = await conn.request("session/set_config_option", {
              sessionId,
              configId: picked.modelCfg.id,
              value: picked.wantModel,
            }, START_TIMEOUT_MS)
            if (Array.isArray(res?.configOptions)) configOptions = res.configOptions
          }
          const effortCfg = configSelect(configOptions, "thought_level")
          if (effortCfg) {
            const effortValues = selectValues(effortCfg.options).map((o) => o.value)
            const targetEffort = effortValues.includes(picked.wantEffort)
              ? picked.wantEffort
              : EFFORT_ORDER.find((e) => effortValues.includes(e)) || ""
            if (targetEffort && targetEffort !== effortCfg.currentValue) {
              await conn.request("session/set_config_option", {
                sessionId,
                configId: effortCfg.id,
                value: targetEffort,
              }, START_TIMEOUT_MS)
            }
          }
        } catch (err) {
          if (err?.acpError?.code !== -32601) throw err
          const modelId = pickLegacyDriver(session?.models, preferred)
          if (modelId && modelId !== session?.models?.currentModelId) {
            await conn.request("session/set_model", { sessionId, modelId }, START_TIMEOUT_MS)
          }
        }
      } else {
        const modelId = pickLegacyDriver(session?.models, preferred)
        if (modelId && modelId !== session?.models?.currentModelId) {
          await conn.request("session/set_model", { sessionId, modelId }, START_TIMEOUT_MS)
        }
      }

      // a command name in the prompt would run that command (cloak.mjs)
      const promptText = defuseSlashCommands(buildPrompt(workdirState))
      const promptResult = await conn.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: promptText }],
      }, timeoutMs)

      if (signal?.aborted) throw new OneshotAgyError(499, `${label} cancelled`)

      const outcome = await afterPrompt({
        sessionId,
        agyDir,
        wd,
        replyText,
        promptResult,
        state: workdirState,
      })
      if (!outcome?.ok) {
        throw await classifyFailure({
          label,
          replyText,
          stderrTail,
          logPath,
          agyPath,
          refusalNow,
          classifyAgyFailure,
          isUnavailableReply,
          unavailableMessage,
          emptyFallbackMessage,
        })
      }
      return outcome.value
    } finally {
      signal?.removeEventListener("abort", onAbort)
    }
  } catch (err) {
    if (err instanceof OneshotAgyError) throw err
    if (signal?.aborted) throw new OneshotAgyError(499, `${label} cancelled`)
    throw await classifyFailure({
      label,
      replyText,
      errMessage: err?.message || String(err),
      stderrTail,
      logPath,
      agyPath,
      refusalNow,
      classifyAgyFailure,
      isUnavailableReply,
      unavailableMessage,
      emptyFallbackMessage,
    })
  } finally {
    if (sessionId && closable && conn && !conn.closed) {
      await conn.request("session/close", { sessionId }, 2_000).catch(() => {})
    }
    conn?.close()
    await stopChild(child)
    const rmOpts = { recursive: true, force: true, maxRetries: process.platform === "win32" ? 5 : 0, retryDelay: 50 }
    if (agyDir && sessionId) {
      await collectSubagentIdsFromTranscript(agyDir, sessionId, subagentSessionIds).catch(() => {})
      await collectSubagentIdsBySender(agyDir, sessionId, before, subagentSessionIds).catch(() => {})
      const idsToClean = new Set([sessionId, ...newSubagentIds(subagentSessionIds, before)])
      const convDir = path.join(agyDir, "conversations")
      const convEntries = await fs.promises.readdir(convDir).catch(() => [])
      for (const id of idsToClean) {
        await fs.promises.rm(path.join(agyDir, "brain", id), rmOpts).catch(() => {})
        for (const name of convEntries) {
          if (name.startsWith(`${id}.`)) {
            await fs.promises.rm(path.join(convDir, name), rmOpts).catch(() => {})
          }
        }
      }
    }
    await fs.promises.rm(root, rmOpts).catch(() => {})
    liveChildren.delete(tracked)
  }
}
