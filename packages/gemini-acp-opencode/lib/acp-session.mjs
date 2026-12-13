import { spawnSync } from "node:child_process"
import { forgetMadeSession, recordMadeSession, scheduleOrphanPrune, windowsTreeKill } from "./session-ledger.mjs"
import { historyRows, lastAssistantCalls, latestAssistantRunStart, matchesHistory, sameHistory } from "./history.mjs"
import { randomUUID } from "node:crypto"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { accountEnv, accountKeyOf, currentAccount, currentAccountEnv } from "./accounts.mjs"
import {
  anthropicErrorType,
  BridgeError,
  closestEffort,
  toolResultToMcpContent,
} from "./anthropic.mjs"
import {
  createIsolatedWorkspace,
  deleteOrphanSession,
  formatRpcError,
  GOOGLE_PLAN_PREFIX,
  killProcessTree,
  killProcessTreeSync,
  removeDirSafe,
  removeDirSyncSafe,
  spawnOpencode,
} from "./opencode-cli.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MCP_SERVER_PATH = path.resolve(__dirname, "..", "mcp-server.mjs")

const DEFAULT_TOOL_BATCH_WINDOW_MS = 10
const RPC_TIMEOUT_MS = 30_000
const PROMPT_IDLE_WAIT_MS = 5000
const DEFAULT_STANDBY_TTL_MS = 2 * 60 * 1000
const MAX_CONTROL_LINE_BYTES = 16 * 1024 * 1024
const MAX_STDERR_CHUNKS = 64
const MAX_STDERR_CHARS = 16 * 1024

export const activeSessions = new Set()
export const standbyPool = new Map()

function appendCappedStderr(chunks, chunk) {
  let text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
  if (!text) return
  if (text.length > MAX_STDERR_CHARS) {
    text = text.slice(-MAX_STDERR_CHARS)
  }
  chunks.push(text)
  let total = 0
  for (const item of chunks) total += item.length
  while (chunks.length > MAX_STDERR_CHUNKS || (chunks.length > 1 && total > MAX_STDERR_CHARS)) {
    const removed = chunks.shift()
    total -= removed.length
  }
}

function toolBatchWindowMs() {
  const raw = process.env.OPENCODE_ACP_TOOL_BATCH_MS
  if (raw === undefined || raw === "") return DEFAULT_TOOL_BATCH_WINDOW_MS
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_TOOL_BATCH_WINDOW_MS
}

function standbyTtlMs() {
  const raw = process.env.OPENCODE_ACP_STANDBY_TTL_MS
  if (raw === undefined || raw === "") return DEFAULT_STANDBY_TTL_MS
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_STANDBY_TTL_MS
}

export function isStandbyEnabled(cliPath) {
  if (!cliPath) return false
  const raw = process.env.OPENCODE_ACP_STANDBY?.trim()
  return Boolean(raw && /^(?:1|true|on|yes)$/i.test(raw))
}

function standbyKey(cliPath, accountKey) {
  return `${cliPath}\0${accountKey || "default"}`
}

function normalizeStandbyProfile(profile) {
  return {
    instructions: typeof profile?.instructions === "string" ? profile.instructions : "",
    workDir: typeof profile?.workDir === "string" ? profile.workDir : "",
    model: typeof profile?.model === "string" ? profile.model : "",
    effort: typeof profile?.effort === "string" ? profile.effort : null,
    thinkingEnabled: profile?.thinkingEnabled !== false,
    mcpEnabled: Boolean(profile?.mcpEnabled),
    tools: Array.isArray(profile?.tools) ? profile.tools : [],
  }
}

function extractDefaultEffort(configOptions) {
  const effortOpt = (configOptions || []).find(o => o.id === "effort" || o.category === "thought_level")
  if (!effortOpt) return null
  const supported = Array.isArray(effortOpt.options)
    ? effortOpt.options.map(o => String(o.value || "").toLowerCase()).filter(v => v && v !== "default")
    : []
  if (effortOpt.currentValue && effortOpt.currentValue !== "default") {
    return String(effortOpt.currentValue).toLowerCase()
  }
  if (supported.includes("high")) return "high"
  return supported.length ? supported[supported.length - 1] : null
}

function supportedEffortsFrom(configOptions) {
  const opt = (configOptions || []).find(o => o.id === "effort" || o.category === "thought_level")
  if (!opt || !Array.isArray(opt.options)) return []
  return opt.options.map(o => String(o.value || "").toLowerCase()).filter(v => v && v !== "default")
}

function resolveTargetEffort(configOptions, { thinkingEnabled, effort, defaultEffort }) {
  const supported = supportedEffortsFrom(configOptions)
  if (!supported.length) return null
  if (!thinkingEnabled) {
    return supported.includes("minimal") ? "minimal" : (supported.includes("low") ? "low" : null)
  }
  if (effort) {
    return closestEffort(supported, effort)
  }
  if (defaultEffort && supported.includes(defaultEffort)) {
    return defaultEffort
  }
  return null
}

function buildMcpServersSpec(controlPort, controlToken) {
  const mcpEnv = [
    { name: "OPENCODE_BRIDGE_CONTROL_PORT", value: String(controlPort) },
    { name: "OPENCODE_BRIDGE_TOKEN", value: controlToken },
  ]
  if (process.env.OPENCODE_BRIDGE_MCP_TRACE) {
    mcpEnv.push({ name: "OPENCODE_BRIDGE_MCP_TRACE", value: process.env.OPENCODE_BRIDGE_MCP_TRACE })
  }
  return [
    {
      name: "bridge",
      command: process.execPath,
      args: [MCP_SERVER_PATH],
      env: mcpEnv,
    },
  ]
}

function isSessionHeld(entry) {
  const pid = entry.profileId ?? ""
  for (const session of activeSessions) {
    if (session.sessionId === entry.sessionId && (session.ledgerEntry.profileId ?? "") === pid) return true
    if (session.pendingStandby?.sessionId === entry.sessionId && (session.pendingStandby.ledgerEntry?.profileId ?? "") === pid) return true
    if (session.pendingBgDelete?.ledgerEntry?.sessionId === entry.sessionId && (session.pendingBgDelete.ledgerEntry?.profileId ?? "") === pid) return true
    for (const bg of session.bgDeleteEntries) {
      if (bg.sessionId === entry.sessionId && (bg.profileId ?? "") === pid) return true
    }
  }
  for (const standby of standbyPool.values()) {
    if (standby.sessionId === entry.sessionId && (standby.ledgerEntry?.profileId ?? "") === pid) return true
  }
  return false
}

function createControlHost({ tools = [], token = randomUUID(), owner = null } = {}) {
  return {
    token,
    tools,
    toolsJson: null,
    toolsListResponse: null,
    watchSockets: new Set(),
    listWaiters: new Set(),
    owner,
    server: null,
    port: 0,
  }
}

function notifyListWaiters(host, delayMs) {
  if (!host || host.listWaiters.size === 0) return
  const fire = () => {
    for (const resolve of [...host.listWaiters]) resolve()
    host.listWaiters.clear()
  }
  if (delayMs <= 0) {
    fire()
    return
  }
  const t = setTimeout(fire, delayMs)
  t.unref?.()
}

function closeControlHost(host) {
  if (!host) return
  for (const resolve of [...host.listWaiters]) resolve()
  host.listWaiters.clear()
  for (const sock of host.watchSockets) {
    try { sock.destroy() } catch {}
  }
  host.watchSockets.clear()
  try { host.server?.close() } catch {}
  host.server = null
  host.toolsJson = null
  host.toolsListResponse = null
}

function serializedToolsList(host) {
  const src = host.owner || host
  if (src.toolsListResponse === null) {
    src.toolsListResponse = JSON.stringify({ result: { tools: src.tools } }) + "\n"
  }
  return src.toolsListResponse
}

async function startControlServerForHost(host) {
  host.server = net.createServer(socket => {
    socket.setNoDelay(true)
    socket.on("error", () => {})
    socket.setEncoding("utf8")
    let buf = ""
    let mode = "init" // "init" | "done" | "mux"
    const muxCalls = new Map()

    const handleMuxLine = line => {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (!msg || typeof msg !== "object") return

      if (msg.kind === "list") {
        const src = host.owner || host
        try {
          if (!socket.destroyed) {
            socket.write(JSON.stringify({ id: msg.id, result: { tools: src.tools } }) + "\n")
          }
        } catch {
          try { socket.destroy() } catch {}
        }
        return
      }

      if (msg.kind === "list_done") {
        notifyListWaiters(host, 2)
        return
      }

      if (msg.kind === "call") {
        const callId = msg.id
        const respond = payload => {
          muxCalls.delete(callId)
          try {
            if (!socket.destroyed) {
              socket.write(JSON.stringify({ id: callId, ...payload }) + "\n")
            }
          } catch {
            try { socket.destroy() } catch {}
          }
        }
        if (host.owner) {
          const call = host.owner._acceptMcpCall(msg, { respond })
          if (call && !call.settled) {
            muxCalls.set(callId, call)
          }
        } else {
          respond({ error: { code: -32000, message: "No active turn" } })
        }
        return
      }

      if (msg.kind === "cancel") {
        const call = muxCalls.get(msg.id)
        if (call) {
          muxCalls.delete(msg.id)
          call.cancel?.()
        }
      }
    }

    socket.on("data", chunk => {
      if (mode === "done") return
      buf += chunk
      if (buf.length > MAX_CONTROL_LINE_BYTES) {
        socket.destroy()
        return
      }

      if (mode === "init") {
        const nl = buf.indexOf("\n")
        if (nl < 0) return
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        let req
        try {
          req = JSON.parse(line)
        } catch {
          mode = "done"
          socket.destroy()
          return
        }
        if (!req || req.token !== host.token) {
          mode = "done"
          socket.destroy()
          return
        }

        if (req.kind === "watch") {
          host.watchSockets.add(socket)
          if (req.mux === true) {
            mode = "mux"
            socket.on("close", () => {
              host.watchSockets.delete(socket)
              for (const call of muxCalls.values()) call.cancel?.()
              muxCalls.clear()
            })
            try {
              socket.write('{"event":"hello","mux":true}\n')
            } catch {
              socket.destroy()
              return
            }
          } else {
            mode = "done"
            socket.on("close", () => host.watchSockets.delete(socket))
            return
          }
        } else if (req.kind === "list") {
          mode = "done"
          socket.once("close", () => notifyListWaiters(host, 5))
          try {
            socket.end(serializedToolsList(host))
          } catch {
            socket.destroy()
          }
          return
        } else if (req.kind === "call") {
          mode = "done"
          const respond = payload => {
            try {
              if (!socket.destroyed) {
                socket.end(JSON.stringify(payload) + "\n")
              }
            } catch {
              try { socket.destroy() } catch {}
            }
          }
          if (host.owner) {
            const call = host.owner._acceptMcpCall(req, { respond })
            if (call) {
              socket.on("close", () => call.cancel?.())
            }
          } else {
            respond({ error: { code: -32000, message: "No active turn" } })
          }
          return
        } else {
          mode = "done"
          socket.destroy()
          return
        }
      }

      if (mode === "mux") {
        let nl
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line) handleMuxLine(line)
        }
      }
    })
  })

  await new Promise((resolve, reject) => {
    host.server.once("error", reject)
    host.server.listen(0, "127.0.0.1", () => {
      host.server.removeListener("error", reject)
      host.port = host.server.address().port
      resolve()
    })
  })
}

async function disposeStandby(entry) {
  if (!entry) return
  if (entry.disposePromise) return entry.disposePromise
  entry.dead = true
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  if (standbyPool.get(entry.key) === entry) {
    standbyPool.delete(entry.key)
  }
  const controlHost = entry.controlHost
  entry.controlHost = null
  closeControlHost(controlHost)

  const deleteFn = entry.deleteSession
  const child = entry.child
  const dir = entry.workspaceDir
  entry.deleteSession = null

  entry.disposePromise = (async () => {
    if (entry.sessionId && deleteFn && child && !child.killed && child.exitCode === null) {
      await deleteFn().catch(() => {})
    } else if (entry.ledgerRecordPromise) {
      await entry.ledgerRecordPromise.catch(() => {})
    }
    for (const [, w] of entry.rpcWaiters) {
      clearTimeout(w.timer)
      w.reject(new Error("Standby disposed"))
    }
    entry.rpcWaiters.clear()
    entry.child = null
    entry.workspaceDir = null
    entry.sessionId = null
    try { child?.stdin?.end() } catch {}
    if (child?.pid) await killProcessTree(child.pid)
    await removeDirSafe(dir)
  })()
  return entry.disposePromise
}

function disposeStandbySync(entry, { killChild = true } = {}) {
  if (!entry) return
  entry.dead = true
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  if (standbyPool.get(entry.key) === entry) {
    standbyPool.delete(entry.key)
  }
  const controlHost = entry.controlHost
  entry.controlHost = null
  closeControlHost(controlHost)
  for (const [, w] of entry.rpcWaiters) {
    clearTimeout(w.timer)
  }
  entry.rpcWaiters.clear()
  const child = entry.child
  const dir = entry.workspaceDir
  entry.child = null
  entry.workspaceDir = null
  entry.sessionId = null
  try { child?.stdin?.end() } catch {}
  if (killChild && child?.pid) killProcessTreeSync(child.pid)
  removeDirSyncSafe(dir)
}

function createStandbyEntry(cliPath, account, profile = null) {
  const prof = normalizeStandbyProfile(profile)
  const acctKey = accountKeyOf(account)
  const key = standbyKey(cliPath, acctKey)
  const env = account?.dir ? accountEnv(account.dir, process.env) : undefined
  const workspaceDir = createIsolatedWorkspace(prof.instructions, prof.workDir, { model: prof.model })
  const child = spawnOpencode(cliPath, ["acp"], {
    cwd: workspaceDir,
    ...(env ? { env } : {}),
    accountEnv: false,
    stdio: ["pipe", "pipe", "pipe"],
  })

  const entry = {
    key,
    cliPath,
    accountKey: acctKey,
    profile: prof,
    claimedProfile: null,
    workspaceDir,
    child,
    controlHost: null,
    sessionId: null,
    configOptions: [],
    currentModel: null,
    currentEffort: null,
    defaultEffort: null,
    ledgerEntry: null,
    ledgerRecordPromise: null,
    deleteSession: null,
    rpcSeq: 1,
    rpcWaiters: new Map(),
    stdoutBuffer: "",
    stderrChunks: [],
    ready: false,
    dead: false,
    claimed: false,
    timer: null,
    disposePromise: null,
    readyPromise: null,
    detachListeners: null,
  }

  const sendRaw = (payload, { allowDead = false } = {}) => {
    if ((!allowDead && entry.dead) || !entry.child?.stdin?.writable) return false
    try {
      entry.child.stdin.write(JSON.stringify(payload) + "\n")
      return true
    } catch {
      return false
    }
  }

  const rpc = (method, params, timeoutMs = RPC_TIMEOUT_MS, { allowDead = false } = {}) => {
    if (!allowDead && entry.dead) return Promise.reject(new Error("Standby closed"))
    const id = entry.rpcSeq++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.rpcWaiters.delete(id)
        reject(new Error(`standby ${method} timed out`))
      }, timeoutMs)
      timer.unref?.()
      entry.rpcWaiters.set(id, { resolve, reject, timer })
      if (!sendRaw({ jsonrpc: "2.0", id, method, params }, { allowDead })) {
        entry.rpcWaiters.delete(id)
        clearTimeout(timer)
        reject(new Error(`standby failed to send ${method}`))
      }
    })
  }

  entry.deleteSession = async () => {
    const sid = entry.sessionId
    const ledger = entry.ledgerEntry
    const recPromise = entry.ledgerRecordPromise
    if (!sid) return
    entry.sessionId = null
    await Promise.race([
      rpc("session/delete", { sessionId: sid }, 1500, { allowDead: true })
        .then(async () => {
          await recPromise?.catch(() => {})
          if (ledger) await forgetMadeSession(ledger).catch(() => {})
        })
        .catch(() => {}),
      new Promise(r => {
        const t = setTimeout(r, 1500)
        t.unref?.()
      }),
    ])
  }

  const onStdout = chunk => {
    entry.stdoutBuffer += chunk.toString("utf8")
    let start = 0
    let nl
    while ((nl = entry.stdoutBuffer.indexOf("\n", start)) >= 0) {
      const line = entry.stdoutBuffer.slice(start, nl).trim()
      start = nl + 1
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (Object.hasOwn(msg, "id") && !msg.method) {
        const w = entry.rpcWaiters.get(msg.id)
        if (!w) continue
        entry.rpcWaiters.delete(msg.id)
        clearTimeout(w.timer)
        if (msg.error) w.reject(new Error(formatRpcError(msg.error)))
        else w.resolve(msg.result)
      }
    }
    entry.stdoutBuffer = start < entry.stdoutBuffer.length ? entry.stdoutBuffer.slice(start) : ""
  }

  const onStderr = chunk => {
    appendCappedStderr(entry.stderrChunks, chunk)
  }

  const onDead = err => {
    if (entry.dead) return
    entry.dead = true
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    if (standbyPool.get(entry.key) === entry) {
      standbyPool.delete(entry.key)
    }
    const controlHost = entry.controlHost
    entry.controlHost = null
    closeControlHost(controlHost)
    for (const [, w] of entry.rpcWaiters) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    entry.rpcWaiters.clear()
    const dir = entry.workspaceDir
    entry.workspaceDir = null
    entry.child = null
    entry.sessionId = null
    void removeDirSafe(dir)
  }

  const onError = err => onDead(err)
  const onClose = code => onDead(new Error(entry.stderrChunks.join("").trim() || `standby exited (${code})`))

  child.stdin?.on("error", () => {})
  child.stdout?.on("data", onStdout)
  child.stderr?.on("data", onStderr)
  child.on("error", onError)
  child.on("close", onClose)

  entry.detachListeners = () => {
    child.stdout?.removeListener("data", onStdout)
    child.stderr?.removeListener("data", onStderr)
    child.removeListener("error", onError)
    child.removeListener("close", onClose)
  }

  entry.readyPromise = (async () => {
    try {
      const initRpc = rpc("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "magpie-opencode-acp", version: "0.1.0" },
      })
      let hostReady = Promise.resolve()
      if (prof.mcpEnabled) {
        entry.controlHost = createControlHost({ tools: prof.tools })
        hostReady = startControlServerForHost(entry.controlHost)
      }
      await Promise.all([initRpc, hostReady])
      if (entry.dead) return false

      // If a mismatched request already claimed this standby before session/new started,
      // skip the speculative session/new so the caller can immediately reuse the initialized child.
      if (
        entry.claimed
        && entry.claimedProfile
        && (entry.claimedProfile.instructions !== prof.instructions || entry.claimedProfile.workDir !== prof.workDir)
      ) {
        if (entry.controlHost) {
          closeControlHost(entry.controlHost)
          entry.controlHost = null
        }
        entry.ready = true
        return true
      }

      const mcpServers = prof.mcpEnabled && entry.controlHost
        ? buildMcpServersSpec(entry.controlHost.port, entry.controlHost.token)
        : []
      const warmed = await rpc("session/new", { cwd: workspaceDir, mcpServers })
      if (entry.dead) {
        if (warmed?.sessionId) {
          entry.sessionId = warmed.sessionId
          entry.ledgerEntry = {
            profileId: account?.profileId,
            accountDir: account?.dir,
            sessionId: warmed.sessionId,
          }
          entry.ledgerRecordPromise = recordMadeSession(entry.ledgerEntry).catch(() => {})
        }
        return false
      }
      if (warmed?.sessionId) {
        entry.sessionId = warmed.sessionId
        entry.configOptions = Array.isArray(warmed.configOptions) ? warmed.configOptions : []
        entry.ledgerEntry = {
          profileId: account?.profileId,
          accountDir: account?.dir,
          sessionId: warmed.sessionId,
        }
        entry.ledgerRecordPromise = recordMadeSession(entry.ledgerEntry).catch(() => {})
        const modelOpt = entry.configOptions.find(o => o.id === "model")
        if (modelOpt?.currentValue) entry.currentModel = modelOpt.currentValue
        const effortOpt = entry.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
        if (effortOpt?.currentValue) entry.currentEffort = String(effortOpt.currentValue).toLowerCase()
        entry.defaultEffort = extractDefaultEffort(entry.configOptions)

        // Pre-configure model/effort while sitting idle so Tier 1 adoption takes ~0ms in configureModelAndEffort
        if (!entry.claimed && !entry.dead && (prof.model || prof.effort !== null || !prof.thinkingEnabled)) {
          try {
            if (prof.model && entry.currentModel !== prof.model) {
              const res = await rpc("session/set_config_option", {
                sessionId: entry.sessionId,
                configId: "model",
                value: prof.model,
              }, 5000)
              if (Array.isArray(res?.configOptions)) {
                entry.configOptions = res.configOptions
                const nextEff = entry.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
                entry.currentEffort = nextEff?.currentValue ? String(nextEff.currentValue).toLowerCase() : null
                entry.defaultEffort = extractDefaultEffort(entry.configOptions)
              }
              entry.currentModel = prof.model
            }
            if (!entry.claimed && !entry.dead) {
              const targetEffort = resolveTargetEffort(entry.configOptions, {
                thinkingEnabled: prof.thinkingEnabled,
                effort: prof.effort,
                defaultEffort: entry.defaultEffort,
              })
              if (targetEffort && entry.currentEffort !== targetEffort) {
                const res = await rpc("session/set_config_option", {
                  sessionId: entry.sessionId,
                  configId: "effort",
                  value: targetEffort,
                }, 5000)
                if (Array.isArray(res?.configOptions)) {
                  entry.configOptions = res.configOptions
                }
                entry.currentEffort = targetEffort
              }
            }
          } catch {}
        }
      }
      if (entry.dead) return false
      entry.ready = true
      if (!entry.claimed) {
        entry.timer = setTimeout(() => {
          void disposeStandby(entry)
        }, standbyTtlMs())
        entry.timer.unref?.()
      }
      return true
    } catch {
      await disposeStandby(entry)
      return false
    }
  })()

  return entry
}

export function countStandbyForAccount(accountKey, cliPath = null) {
  let count = 0
  for (const entry of standbyPool.values()) {
    if (entry.dead || entry.claimed) continue
    if ((entry.accountKey || "default") !== accountKey) continue
    if (cliPath && entry.cliPath !== cliPath) continue
    count++
  }
  return count
}

export function countAllStandby() {
  let count = 0
  for (const entry of standbyPool.values()) {
    if (!entry.dead && !entry.claimed) count++
  }
  return count
}

export function takeEvictableStandby({ accountKey = null, excludeAccountKey = null } = {}) {
  for (const [key, entry] of standbyPool) {
    if (entry.dead || entry.claimed) continue
    const entryAccount = entry.accountKey || "default"
    if (accountKey && entryAccount !== accountKey) continue
    if (excludeAccountKey && entryAccount === excludeAccountKey) continue
    standbyPool.delete(key)
    entry.claimed = true
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    return { stop: () => disposeStandby(entry) }
  }
  return null
}

export function warmStandby(cliPath, account = currentAccount(), profile = null) {
  if (!isStandbyEnabled(cliPath)) return null
  const acctKey = accountKeyOf(account)
  const key = standbyKey(cliPath, acctKey)
  const existing = standbyPool.get(key)
  if (existing && !existing.dead && !existing.claimed) {
    return existing.readyPromise
  }
  const entry = createStandbyEntry(cliPath, account, profile)
  standbyPool.set(key, entry)
  return entry.readyPromise
}

function claimStandby(cliPath, accountKey, wantProfile = null) {
  const key = standbyKey(cliPath, accountKey)
  const entry = standbyPool.get(key)
  if (!entry || entry.dead || entry.claimed) return null
  standbyPool.delete(key)
  entry.claimed = true
  entry.claimedProfile = wantProfile
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  return entry
}

export async function stopStandbyForAccount(accountKey) {
  const matching = [...standbyPool.values()].filter(entry => entry.accountKey === accountKey)
  for (const entry of matching) standbyPool.delete(entry.key)
  await Promise.allSettled(matching.map(entry => disposeStandby(entry)))
}

export async function stopAllStandby() {
  const entries = [...standbyPool.values()]
  standbyPool.clear()
  await Promise.allSettled(entries.map(entry => disposeStandby(entry)))
}

function parseRetryAfterSeconds(text) {
  const secMatch = /\bretry[- ]after[:\s]+(\d+)\b/i.exec(text)
  if (secMatch) {
    const sec = Number.parseInt(secMatch[1], 10)
    if (Number.isFinite(sec) && sec > 0) return sec
  }
  const resetMatch = /\breset(?:s)?\s+(?:after|in)\s+(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hours?)\b/i.exec(text)
  if (resetMatch) {
    const value = Number.parseInt(resetMatch[1], 10)
    const unit = resetMatch[2].toLowerCase()
    if (Number.isFinite(value) && value > 0) {
      if (unit.startsWith("h")) return value * 3600
      if (unit.startsWith("m")) return value * 60
      return value
    }
  }
  return undefined
}

export function classifyAcpError(detail) {
  if (detail instanceof BridgeError) return detail
  const text = String(detail?.message ?? detail ?? "").trim()
  if (!text) return new BridgeError(502, "opencode acp failed without details", "acp_error")
  if (/\b(?:not (?:logged|signed) in|authentication required|unauthorized|unauthenticated|invalid_grant|expired token|please (?:log|sign) in)\b/i.test(text)) {
    return new BridgeError(
      401,
      `opencode Google AI plan is not signed in (${text}). Run \`opencode auth login\` or sign in again.`,
      "auth_expired",
      { noRetry: false, headers: { "X-Magpie-Sign-In": "expired" } },
    )
  }
  if (/\b(?:account(?: is)? disabled|permission_denied|forbidden|not eligible|ineligible|region not supported|location is not supported)\b/i.test(text)) {
    return new BridgeError(403, `google-ai-plan: ${text}`, "permission_error", { noRetry: false })
  }
  if (/\b(?:quota|rate[_ ]limit|too many requests|exhausted|429|resource_exhausted)\b/i.test(text)) {
    const retryAfter = parseRetryAfterSeconds(text)
    return new BridgeError(429, `google-ai-plan: ${text}`, "rate_limit_error", {
      noRetry: false,
      ...(retryAfter ? { retryAfter } : {}),
    })
  }
  if (/\b(?:overloaded|service unavailable|503|529|capacity)\b/i.test(text)) {
    return new BridgeError(503, `google-ai-plan: ${text}`, "overloaded_error", { noRetry: false })
  }
  if (/\b(?:invalid_argument|invalid request|bad request|prompt is too long|context length exceeded|exceeds maximum)\b/i.test(text)) {
    return new BridgeError(400, `google-ai-plan: ${text}`, "invalid_request_error", { noRetry: true })
  }
  return new BridgeError(502, `google-ai-plan: ${text}`, "acp_error", { noRetry: false })
}

export class OpencodeAcpSession {
  constructor({ cliPath, convKey, workDir, instructions, tools = [], enableMcp, initialModel = "" } = {}) {
    this.id = randomUUID()
    this.cliPath = cliPath
    this.convKey = convKey
    this.workDir = workDir || ""
    this.instructions = instructions || ""
    this.tools = tools
    this.toolsJson = null
    this.toolsListResponse = null
    this.explicitEnableMcp = typeof enableMcp === "boolean" ? enableMcp : null
    this.mcpEnabled = typeof enableMcp === "boolean" ? enableMcp : this.tools.length > 0
    this.initialModel = typeof initialModel === "string" ? initialModel : ""
    const activeAccount = currentAccount()
    this.accountKey = accountKeyOf(activeAccount)
    this.ledgerEntry = { profileId: activeAccount?.profileId, accountDir: activeAccount?.dir }
    this.ledgerRecordPromise = null
    this.accountEnv = activeAccount?.dir ? currentAccountEnv(process.env) : undefined

    this.workspaceDir = null
    this.standbyWorkspaceDir = null
    this.pendingStandby = null
    this.pendingBgDelete = null
    this.bgDeletes = new Set()
    this.bgDeleteEntries = new Set()
    this.child = null
    this.sessionId = null
    this.configOptions = []
    this.currentModel = null
    this.currentEffort = null
    this.defaultEffort = null

    this.controlHost = null
    this.controlServer = null
    this.controlPort = 0
    this.controlToken = randomUUID()
    this.watchSockets = new Set()
    this.listWaiters = new Set()

    this.rpcSeq = 1
    this.rpcWaiters = new Map()
    this.stdoutBuffer = ""
    this.stderrChunks = []
    this.lastRetryNotice = ""

    this.turn = null
    this.expectedMessages = []
    this.historyInvalid = false
    this.dead = false
    this.stopping = false
    this.stopPromise = null
    this.lastUsedAt = Date.now()

    activeSessions.add(this)
  }

  #attachChildListeners(child) {
    child.stdin?.on("error", () => {})
    child.stdout?.on("data", chunk => this.#onStdout(chunk))
    child.stderr?.on("data", chunk => {
      appendCappedStderr(this.stderrChunks, chunk)
    })
    child.on("error", err => this.#onProcessClose(err))
    child.on("close", code => {
      const detail = this.stderrChunks.join("").trim()
      this.#onProcessClose(new Error(detail || `opencode acp exited (${code})`))
    })
  }

  #scheduleBgDelete(bg) {
    if (!bg?.sessionId) return
    const { sessionId, ledgerEntry, recordPromise } = bg
    if (ledgerEntry) this.bgDeleteEntries.add(ledgerEntry)
    const task = Promise.race([
      this.#rpc("session/delete", { sessionId }, { timeoutMs: 1500 })
        .then(async () => {
          await recordPromise?.catch(() => {})
          if (ledgerEntry) await forgetMadeSession(ledgerEntry).catch(() => {})
        })
        .catch(() => {}),
      new Promise(r => {
        const t = setTimeout(r, 1500)
        t.unref?.()
      }),
    ]).finally(() => {
      this.bgDeletes.delete(task)
      if (ledgerEntry) this.bgDeleteEntries.delete(ledgerEntry)
    })
    this.bgDeletes.add(task)
  }

  async start() {
    if (this.stopping || this.dead) {
      throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
    }

    const wantProfile = {
      instructions: this.instructions,
      workDir: this.workDir,
      mcpEnabled: this.mcpEnabled,
    }
    let adoptedStandby = false
    let adoptedSession = false
    let reusedWorkspace = false

    const standby = isStandbyEnabled(this.cliPath)
      ? claimStandby(this.cliPath, this.accountKey, wantProfile)
      : null
    if (standby) {
      this.pendingStandby = standby
      const ready = await standby.readyPromise.catch(() => false)
      if (this.pendingStandby === standby) this.pendingStandby = null
      if (this.stopping || this.dead) {
        await disposeStandby(standby)
        throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
      }
      if (ready && !standby.dead && standby.child && !standby.child.killed && standby.child.exitCode === null) {
        const sameContext =
          standby.profile.instructions === this.instructions
          && standby.profile.workDir === this.workDir
        const mcpCompatible =
          standby.profile.mcpEnabled === this.mcpEnabled
          || (standby.profile.mcpEnabled && !this.mcpEnabled && this.explicitEnableMcp !== false)

        standby.detachListeners?.()
        this.child = standby.child
        this.rpcSeq = standby.rpcSeq
        this.stderrChunks = standby.stderrChunks
        const leftoverStdout = standby.stdoutBuffer
        standby.child = null
        standby.stdoutBuffer = ""
        this.#attachChildListeners(this.child)
        if (leftoverStdout) this.#onStdout(Buffer.from(leftoverStdout, "utf8"))
        adoptedStandby = true

        if (sameContext && mcpCompatible && standby.sessionId) {
          // Tier 1: exact context + compatible MCP -> adopt pre-created workspace, session, and MCP control server (~0.5ms)
          this.workspaceDir = standby.workspaceDir
          standby.workspaceDir = null
          this.sessionId = standby.sessionId
          standby.sessionId = null
          this.configOptions = standby.configOptions
          this.currentModel = standby.currentModel
          this.currentEffort = standby.currentEffort
          this.defaultEffort = standby.defaultEffort
          if (standby.ledgerEntry) {
            this.ledgerEntry = standby.ledgerEntry
            this.ledgerRecordPromise = standby.ledgerRecordPromise
            standby.ledgerEntry = null
            standby.ledgerRecordPromise = null
          }
          if (standby.profile.mcpEnabled && standby.controlHost) {
            const requestedTools = this.tools
            this.mcpEnabled = true
            this.controlHost = standby.controlHost
            standby.controlHost = null
            this.controlServer = this.controlHost.server
            this.controlPort = this.controlHost.port
            this.controlToken = this.controlHost.token
            this.watchSockets = this.controlHost.watchSockets
            this.listWaiters = this.controlHost.listWaiters
            this.tools = this.controlHost.tools
            this.toolsJson = this.controlHost.toolsJson
            this.toolsListResponse = this.controlHost.toolsListResponse
            this.controlHost.toolsListResponse = null
            this.controlHost.owner = this
            await this.updateTools(requestedTools)
          }
          adoptedSession = true
        } else {
          if (standby.controlHost) {
            closeControlHost(standby.controlHost)
            standby.controlHost = null
          }
          if (standby.sessionId) {
            this.pendingBgDelete = {
              sessionId: standby.sessionId,
              ledgerEntry: standby.ledgerEntry,
              recordPromise: standby.ledgerRecordPromise,
            }
            standby.sessionId = null
            standby.ledgerEntry = null
            standby.ledgerRecordPromise = null
          }
          if (sameContext && !standby.profile.mcpEnabled && standby.workspaceDir) {
            // Tier 2: same (instructions, workDir) without prior MCP -> reuse cwd for fast same-Instance session/new
            this.workspaceDir = standby.workspaceDir
            standby.workspaceDir = null
            reusedWorkspace = true
          } else {
            // Tier 3: different context -> new cwd with initialModel pre-set, delete old workspace on stop
            this.standbyWorkspaceDir = standby.workspaceDir
            standby.workspaceDir = null
          }
        }
      } else {
        await disposeStandby(standby)
      }
    }

    if (adoptedSession) {
      scheduleOrphanPrune({
        held: isSessionHeld,
        deleteSession: (entry, signal) => deleteOrphanSession(this.cliPath, entry, signal),
      })
      return
    }

    if (!reusedWorkspace) {
      this.workspaceDir = createIsolatedWorkspace(this.instructions, this.workDir, { model: this.initialModel })
    }
    if (this.mcpEnabled) {
      await this.#startControlServer()
    }
    if (this.stopping || this.dead) {
      throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
    }

    if (!adoptedStandby) {
      this.child = spawnOpencode(this.cliPath, ["acp"], {
        cwd: this.workspaceDir,
        ...(this.accountEnv ? { env: this.accountEnv } : {}),
        accountEnv: false,
        stdio: ["pipe", "pipe", "pipe"],
      })
      this.#attachChildListeners(this.child)

      await this.#rpc("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "magpie-opencode-acp", version: "0.1.0" },
      })
    }

    const mcpServers = this.mcpEnabled ? buildMcpServersSpec(this.controlPort, this.controlToken) : []

    const created = await this.#rpc("session/new", {
      cwd: this.workspaceDir,
      mcpServers,
    })

    if (this.pendingBgDelete) {
      const bg = this.pendingBgDelete
      this.pendingBgDelete = null
      this.#scheduleBgDelete(bg)
    }

    this.sessionId = created?.sessionId
    this.configOptions = Array.isArray(created?.configOptions) ? created.configOptions : []
    if (!this.sessionId) {
      throw new BridgeError(502, "opencode acp did not return a sessionId")
    }
    this.ledgerEntry.sessionId = this.sessionId
    this.ledgerRecordPromise = recordMadeSession(this.ledgerEntry).catch(() => {})
    scheduleOrphanPrune({
      held: isSessionHeld,
      deleteSession: (entry, signal) => deleteOrphanSession(this.cliPath, entry, signal),
    })
    const modelOpt = this.configOptions.find(o => o.id === "model")
    if (modelOpt?.currentValue) this.currentModel = modelOpt.currentValue
    const effortOpt = this.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
    if (effortOpt?.currentValue) this.currentEffort = String(effortOpt.currentValue).toLowerCase()
    this.defaultEffort = extractDefaultEffort(this.configOptions)
  }

  async #startControlServer() {
    this.controlHost = createControlHost({
      tools: this.tools,
      token: this.controlToken,
      owner: this,
    })
    this.controlHost.watchSockets = this.watchSockets
    this.controlHost.listWaiters = this.listWaiters
    await startControlServerForHost(this.controlHost)
    this.controlServer = this.controlHost.server
    this.controlPort = this.controlHost.port
  }

  async updateTools(newTools, { waitMs = 500 } = {}) {
    if (!this.mcpEnabled && newTools.length > 0) {
      throw new BridgeError(500, "google-ai-plan: session was started without MCP tools support", "mcp_not_enabled")
    }
    if (newTools === this.tools) return false
    if (this.toolsJson === null) {
      this.toolsJson = JSON.stringify(this.tools)
    }
    const nextJson = JSON.stringify(newTools)
    if (this.toolsJson === nextJson) {
      this.tools = newTools
      if (this.controlHost) {
        this.controlHost.tools = newTools
        this.controlHost.toolsListResponse = null
      }
      return false
    }
    this.tools = newTools
    this.toolsJson = nextJson
    this.toolsListResponse = null
    if (this.controlHost) {
      this.controlHost.tools = newTools
      this.controlHost.toolsJson = nextJson
      this.controlHost.toolsListResponse = null
    }
    let liveWatchers = 0
    const notice = JSON.stringify({ event: "tools_changed" }) + "\n"
    for (const sock of this.watchSockets) {
      if (!sock.destroyed) {
        try {
          sock.write(notice)
          liveWatchers++
        } catch {}
      }
    }
    if (liveWatchers > 0 && waitMs > 0 && !this.dead) {
      await new Promise(resolve => {
        const onList = () => {
          clearTimeout(timer)
          this.listWaiters.delete(onList)
          resolve()
        }
        const timer = setTimeout(() => {
          this.listWaiters.delete(onList)
          resolve()
        }, waitMs)
        timer.unref?.()
        this.listWaiters.add(onList)
      })
    }
    return true
  }

  supportedEfforts() {
    return supportedEffortsFrom(this.configOptions)
  }

  async configureModelAndEffort(shortModelId, { thinkingEnabled, effort }) {
    if (this.dead || !this.sessionId) return
    const targetAcpModel = shortModelId.includes("/") ? shortModelId : `${GOOGLE_PLAN_PREFIX}${shortModelId}`
    if (this.currentModel !== targetAcpModel) {
      const res = await this.#rpc("session/set_config_option", {
        sessionId: this.sessionId,
        configId: "model",
        value: targetAcpModel,
      })
      if (Array.isArray(res?.configOptions)) {
        this.configOptions = res.configOptions
        const effortOpt = this.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
        this.currentEffort = effortOpt?.currentValue ? String(effortOpt.currentValue).toLowerCase() : null
        this.defaultEffort = extractDefaultEffort(this.configOptions)
      }
      this.currentModel = targetAcpModel
    }

    const targetEffort = resolveTargetEffort(this.configOptions, {
      thinkingEnabled,
      effort,
      defaultEffort: this.defaultEffort,
    })
    if (targetEffort && this.currentEffort !== targetEffort) {
      const res = await this.#rpc("session/set_config_option", {
        sessionId: this.sessionId,
        configId: "effort",
        value: targetEffort,
      })
      if (Array.isArray(res?.configOptions)) {
        this.configOptions = res.configOptions
      }
      this.currentEffort = targetEffort
    }
  }

  matchesHistoryPrefix(historyMessages) {
    return !this.dead && !this.historyInvalid && this.expectedMessages.length > 0 &&
      matchesHistory(this.expectedMessages, historyMessages)
  }

  matchesIdlePrefix(historyMessages) {
    return !this.turn && this.matchesHistoryPrefix(historyMessages)
  }

  matchesWaitingToolResults(toolResults) {
    const waiting = this.turn?.waitingCalls
    if (this.dead || this.turn?.done || this.turn?.cancelRequested || !waiting?.size) return false
    const ids = new Set(toolResults.map((block) => block.tool_use_id))
    return toolResults.length === waiting.size && ids.size === waiting.size &&
      [...ids].every((id) => waiting.has(id))
  }

  matchRenamedToolResults(history, toolResults) {
    const turn = this.turn
    if (this.dead || !turn || turn.done || turn.cancelRequested || turn.waitingCalls.size !== toolResults.length) return null
    const calls = lastAssistantCalls(history)
    const pending = [...turn.waitingCalls.values()]
    if (!pending.length || calls.length !== pending.length || !matchesHistory(turn.baseMessages, history.slice(0, latestAssistantRunStart(history)))) return null
    const expected = { role: "assistant", content: pending.map(({ id, name, input }) => ({ type: "tool_use", id, name, input })) }
    if (!sameHistory([expected], [{ role: "assistant", content: calls }])) return null
    const ids = new Map(calls.map((call, index) => [call.id, pending[index].id]))
    const mapped = toolResults.map((block) => ({ ...block, tool_use_id: ids.get(block.tool_use_id) }))
    return this.matchesWaitingToolResults(mapped) ? mapped : null
  }

  #resetStepReady(turn) {
    let resolveFn
    turn.stepSettled = false
    turn.stepReady = new Promise(resolve => {
      resolveFn = outcome => {
        if (turn.stepSettled) return
        turn.stepSettled = true
        resolve(outcome)
      }
    })
    turn.resolveStep = resolveFn
  }

  notifyStreamStarted(turn = this.turn) {
    if (!turn) return
    if (turn.sse?.isStarted() || turn.sse?.isClosed()) {
      turn.resolveStep?.({ ok: true })
    }
  }

  #createTurn(baseMessages, sse, { thinkingEnabled, signal }) {
    const turn = {
      id: randomUUID(),
      sse,
      thinkingEnabled,
      baseMessages: Array.isArray(baseMessages) ? [...baseMessages] : [],
      assistantBlocks: [],
      currentText: "",
      currentThinking: "",
      pendingBatch: [],
      batchTimer: null,
      waitingCalls: new Map(),
      done: false,
      cancelRequested: false,
      promptPromise: null,
      abortCleanup: null,
      stepSettled: false,
      stepReady: null,
      resolveStep: null,
    }
    this.#resetStepReady(turn)
    this.turn = turn
    this.#bindAbort(turn, signal)
    return turn
  }

  #bindAbort(turn, signal) {
    if (turn.abortCleanup) {
      turn.abortCleanup()
      turn.abortCleanup = null
    }
    if (!signal) return
    const onAbort = () => {
      if (turn === this.turn && !turn.done) {
        void this.cancelTurn(turn)
      }
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener("abort", onAbort, { once: true })
    turn.abortCleanup = () => signal.removeEventListener("abort", onAbort)
  }

  attachTurnStream(turn, sse, { thinkingEnabled, signal }) {
    turn.sse = sse
    turn.thinkingEnabled = thinkingEnabled
    turn.assistantBlocks = []
    turn.currentText = ""
    turn.currentThinking = ""
    this.#resetStepReady(turn)
    this.#bindAbort(turn, signal)
  }

  #scheduleBatchFlush(turn) {
    if (turn.done || turn.cancelRequested || !turn.pendingBatch.length) return
    if (!turn.sse || turn.sse.isClosed() || turn.waitingCalls.size > 0) return
    if (turn.batchTimer) return
    turn.batchTimer = setTimeout(() => {
      turn.batchTimer = null
      this.#flushToolBatch(turn)
    }, toolBatchWindowMs())
    turn.batchTimer.unref?.()
  }

  startTurn(promptParts, baseMessages, sse, { thinkingEnabled = true, signal = null } = {}) {
    if (this.dead || !this.sessionId) {
      throw new BridgeError(502, "opencode acp session is not running")
    }
    if (this.turn && !this.turn.done) {
      throw new BridgeError(503, "google-ai-plan: conversation already has an active turn")
    }

    this.lastUsedAt = Date.now()
    this.lastRetryNotice = ""
    const turn = this.#createTurn(baseMessages, sse, { thinkingEnabled, signal })
    if (turn.cancelRequested) return turn

    turn.promptPromise = this.#rpc("session/prompt", {
      sessionId: this.sessionId,
      prompt: promptParts,
    }, { timeoutMs: 30 * 60 * 1000 })
      .then(result => {
        if (this.turn !== turn || turn.done || turn.cancelRequested) return
        this.#finalizeTurnSuccess(turn, result)
      })
      .catch(err => {
        if (this.turn !== turn || turn.done || turn.cancelRequested) return
        this.#finalizeTurnError(turn, err)
      })

    return turn
  }

  continueWith(turn, toolResults, extraUserBlocks = [], baseMessages = null) {
    if (!turn || turn !== this.turn || turn.done || turn.cancelRequested) return 0
    this.lastUsedAt = Date.now()
    if (Array.isArray(baseMessages)) {
      turn.baseMessages = [...baseMessages]
    }

    const matchingBlocks = []
    for (const block of toolResults) {
      const call = turn.waitingCalls.get(block.tool_use_id)
      if (call && !call.settled) matchingBlocks.push(block)
    }

    let delivered = 0
    for (let i = 0; i < matchingBlocks.length; i++) {
      const block = matchingBlocks[i]
      const call = turn.waitingCalls.get(block.tool_use_id)
      if (!call || call.settled) continue
      call.settled = true
      turn.waitingCalls.delete(block.tool_use_id)
      const extras = i === matchingBlocks.length - 1 ? extraUserBlocks : []
      const content = toolResultToMcpContent(block, extras)
      call.respond({
        result: {
          content,
          isError: !!block.is_error,
        },
      })
      delivered++
    }

    // Prevent deadlock if client omitted a tool_result for any parallel call in the batch.
    if (delivered > 0 && turn.waitingCalls.size > 0) {
      for (const [id, call] of [...turn.waitingCalls]) {
        turn.waitingCalls.delete(id)
        if (!call.settled) {
          call.settled = true
          call.respond({
            result: {
              content: [{ type: "text", text: "Tool execution skipped: client did not return a tool_result for this call." }],
              isError: true,
            },
          })
        }
      }
    }

    if (delivered > 0 && turn.pendingBatch.length > 0) {
      this.#scheduleBatchFlush(turn)
    }

    return delivered
  }

  _acceptMcpCall(req, { respond }) {
    const turn = this.turn
    if (!turn || turn.done || turn.cancelRequested) {
      respond({ error: { code: -32000, message: "No active turn" } })
      return null
    }
    const call = {
      id: "toolu_" + randomUUID().replace(/-/g, "").slice(0, 24),
      name: req.name,
      input: req.arguments ?? {},
      respond,
      settled: false,
      cancel: () => {
        if (!call.settled) {
          call.settled = true
          turn.waitingCalls.delete(call.id)
          const idx = turn.pendingBatch.indexOf(call)
          if (idx >= 0) turn.pendingBatch.splice(idx, 1)
        }
      },
    }
    turn.pendingBatch.push(call)
    this.#scheduleBatchFlush(turn)
    return call
  }

  #flushTextBuffersToHistory(turn) {
    if (turn.currentText) {
      turn.assistantBlocks.push({ type: "text", text: turn.currentText })
      turn.currentText = ""
    }
  }

  #flushToolBatch(turn) {
    if (turn.done || turn.cancelRequested || !turn.pendingBatch.length) return
    if (turn.waitingCalls.size > 0) return
    const sse = turn.sse
    if (!sse || sse.isClosed()) {
      // Keep pendingBatch queued until the next continuation stream attaches,
      // unless the turn itself has ended.
      return
    }

    const batch = turn.pendingBatch.splice(0, turn.pendingBatch.length)
    this.#flushTextBuffersToHistory(turn)

    for (const call of batch) {
      if (call.settled) continue
      turn.waitingCalls.set(call.id, call)
      turn.assistantBlocks.push({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: call.input,
      })
      sse.pushToolUse({ id: call.id, name: call.name, input: call.input })
    }

    if (turn.waitingCalls.size === 0) return

    // Pause HTTP stream with stop_reason: "tool_use" while holding MCP sockets open.
    turn.abortCleanup?.()
    turn.abortCleanup = null
    sse.finish({ stopReason: "tool_use" })
    turn.resolveStep?.({ ok: true })
    turn.sse = null
  }

  #finalizeTurnSuccess(turn, result) {
    if (turn.batchTimer) {
      clearTimeout(turn.batchTimer)
      turn.batchTimer = null
    }
    if (turn.pendingBatch.length) {
      this.#flushToolBatch(turn)
      if (turn.waitingCalls.size > 0) return
    }
    this.#flushTextBuffersToHistory(turn)
    turn.done = true
    turn.abortCleanup?.()
    turn.abortCleanup = null

    const assistantMsg = {
      role: "assistant",
      content: turn.assistantBlocks.length ? turn.assistantBlocks : [{ type: "text", text: "" }],
    }
    this.expectedMessages = historyRows([...turn.baseMessages, assistantMsg])
    this.turn = null
    this.lastUsedAt = Date.now()
    this.stderrChunks.length = 0

    const stopReason = result?.stopReason === "max_tokens" ? "max_tokens" : "end_turn"
    if (turn.sse && !turn.sse.isClosed()) {
      turn.sse.finish({
        stopReason,
        usage: result?.usage || null,
      })
    }
    turn.resolveStep?.({ ok: true })
  }

  #finalizeTurnError(turn, err) {
    if (turn.batchTimer) {
      clearTimeout(turn.batchTimer)
      turn.batchTimer = null
    }
    turn.done = true
    turn.abortCleanup?.()
    turn.abortCleanup = null
    this.#rejectWaitingCalls(turn, err?.message || "Turn failed")
    if (this.turn === turn) {
      this.turn = null
      this.expectedMessages = []
    }

    const detail = err instanceof BridgeError
      ? err
      : [err?.message, this.lastRetryNotice].filter(Boolean).join(" — ")
    const classified = classifyAcpError(detail)
    const wasStarted = Boolean(turn.sse?.isStarted())

    if (!wasStarted && !turn.stepSettled) {
      turn.resolveStep?.({ ok: false, error: classified })
      return
    }

    if (turn.sse && !turn.sse.isClosed()) {
      turn.sse.fail(classified.message, anthropicErrorType(classified.statusCode))
    }
    turn.resolveStep?.({ ok: true })
  }

  #rejectWaitingCalls(turn, message) {
    for (const call of turn.pendingBatch.splice(0)) {
      if (!call.settled) {
        call.settled = true
        call.respond({ error: { code: -32000, message } })
      }
    }
    for (const [, call] of turn.waitingCalls) {
      if (!call.settled) {
        call.settled = true
        call.respond({ error: { code: -32000, message } })
      }
    }
    turn.waitingCalls.clear()
  }

  async cancelTurn(turn = this.turn) {
    if (!turn || turn.done || this.turn !== turn) return
    if (turn.cancelRequested) return turn.cancelPromise
    turn.cancelRequested = true
    this.historyInvalid = true
    this.expectedMessages = []
    clearTimeout(turn.batchTimer)
    turn.batchTimer = null
    this.#rejectWaitingCalls(turn, "Cancelled")
    turn.cancelPromise = (async () => {
      let promptSettled = false
      const prompt = Promise.resolve(turn.promptPromise).finally(() => { promptSettled = true })
      const cancelRpc = this.sessionId && !this.dead
        ? this.#rpc("session/cancel", { sessionId: this.sessionId }, { timeoutMs: PROMPT_IDLE_WAIT_MS })
        : Promise.resolve()
      let timer
      const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, 1500)
        timer.unref()
      })
      try {
        await Promise.race([Promise.allSettled([cancelRpc, prompt]), deadline])
      } finally {
        clearTimeout(timer)
      }
      if (!promptSettled) {
        await this.stop({ skipDelete: true })
        this.onCancelled?.()
        return
      }
      turn.done = true
      turn.abortCleanup?.()
      turn.abortCleanup = null
      if (this.turn === turn) {
        this.turn = null
        this.lastUsedAt = Date.now()
      }
      if (turn.sse && !turn.sse.isClosed()) turn.sse.finish({ stopReason: "end_turn" })
      turn.resolveStep?.({ ok: true })
      this.onCancelled?.()
    })()
    return turn.cancelPromise
  }

  #onStdout(chunk) {
    this.stdoutBuffer += chunk.toString("utf8")
    let start = 0
    let nl
    while ((nl = this.stdoutBuffer.indexOf("\n", start)) >= 0) {
      const line = this.stdoutBuffer.slice(start, nl).trim()
      start = nl + 1
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      this.#handleIncoming(msg)
    }
    this.stdoutBuffer = start < this.stdoutBuffer.length ? this.stdoutBuffer.slice(start) : ""
  }

  #handleIncoming(msg) {
    if (Object.hasOwn(msg, "id") && !msg.method) {
      const w = this.rpcWaiters.get(msg.id)
      if (!w) return
      this.rpcWaiters.delete(msg.id)
      clearTimeout(w.timer)
      if (msg.error) {
        const err = new Error(formatRpcError(msg.error))
        err.rpcCode = msg.error?.code
        err.rpcData = msg.error?.data
        w.reject(err)
      } else {
        w.resolve(msg.result)
      }
      return
    }

    if (msg.method === "session/update") {
      this.#onSessionUpdate(msg.params)
      return
    }

    if (msg.method === "session/request_permission" && Object.hasOwn(msg, "id")) {
      this.#onPermissionRequest(msg.id, msg.params)
      return
    }

    if (Object.hasOwn(msg, "id") && msg.method) {
      this.#sendRaw({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      })
    }
  }

  #onPermissionRequest(id, params) {
    const toolCall = params?.toolCall || {}
    const rawName = String(toolCall.name || toolCall.title || params?.permission || "")
    const stripped = rawName.replace(/^bridge[_/:]/, "")
    const allowed = stripped !== rawName && this.tools.some(t => t.name === stripped)
    const options = Array.isArray(params?.options) ? params.options : []
    const allowOpt = options.find(o => o.kind === "allow_once" || o.kind === "allow_always") || options[0]
    const rejectOpt = options.find(o => o.kind === "reject_once" || o.kind === "reject_always") || options[options.length - 1]
    const chosen = allowed ? allowOpt : rejectOpt
    this.#sendRaw({
      jsonrpc: "2.0",
      id,
      result: chosen
        ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
        : { outcome: { outcome: "cancelled" } },
    })
  }

  #onSessionUpdate(params) {
    const update = params?.update
    if (!update) return
    const turn = this.turn
    if (update.sessionUpdate === "session_info_update") {
      const retryMeta = update._meta?.["opencode/retry"]
      if (retryMeta?.message) {
        this.lastRetryNotice = String(retryMeta.message)
      }
      return
    }
    if (!turn || turn.done || turn.cancelRequested || !turn.sse || turn.sse.isClosed()) return

    if (update.sessionUpdate === "agent_thought_chunk") {
      const text = update.content?.type === "text" ? update.content.text : ""
      if (text && turn.thinkingEnabled && !/^(?:0|false|off)$/i.test(process.env.OPENCODE_ACP_THINKING?.trim() ?? "")) {
        turn.currentThinking += text
        turn.sse.pushThinking(text)
        turn.resolveStep?.({ ok: true })
      }
      return
    }

    if (update.sessionUpdate === "agent_message_chunk") {
      const text = update.content?.type === "text" ? update.content.text : ""
      if (text) {
        turn.currentText += text
        turn.sse.pushText(text)
        turn.resolveStep?.({ ok: true })
      }
    }
  }

  #sendRaw(payload) {
    if (this.dead || !this.child?.stdin?.writable) return false
    try {
      this.child.stdin.write(JSON.stringify(payload) + "\n")
      return true
    } catch {
      return false
    }
  }

  #rpc(method, params, { timeoutMs = RPC_TIMEOUT_MS } = {}) {
    if (this.dead) return Promise.reject(new Error("opencode acp session is closed"))
    const id = this.rpcSeq++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rpcWaiters.delete(id)
        reject(new Error(`opencode acp ${method} timed out`))
      }, timeoutMs)
      timer.unref?.()
      this.rpcWaiters.set(id, { resolve, reject, timer })
      if (!this.#sendRaw({ jsonrpc: "2.0", id, method, params })) {
        this.rpcWaiters.delete(id)
        clearTimeout(timer)
        reject(new Error(`failed to send ${method}`))
      }
    })
  }

  #onProcessClose(err) {
    if (this.dead) return
    this.dead = true
    this.pendingBgDelete = null
    this.bgDeleteEntries.clear()
    for (const [, w] of this.rpcWaiters) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    this.rpcWaiters.clear()
    if (this.turn && !this.turn.done) {
      this.#finalizeTurnError(this.turn, err)
    }
    this.#closeControlResources()
    activeSessions.delete(this)
    const dir = this.workspaceDir
    const standbyDir = this.standbyWorkspaceDir
    this.workspaceDir = null
    this.standbyWorkspaceDir = null
    void removeDirSafe(dir)
    if (standbyDir) void removeDirSafe(standbyDir)
  }

  #closeControlResources() {
    if (this.controlHost) {
      const host = this.controlHost
      this.controlHost = null
      host.owner = null
      closeControlHost(host)
    }
    for (const resolve of [...this.listWaiters]) resolve()
    this.listWaiters.clear()
    for (const sock of this.watchSockets) {
      try { sock.destroy() } catch {}
    }
    this.watchSockets.clear()
    try { this.controlServer?.close() } catch {}
    this.controlServer = null
    this.toolsJson = null
    this.toolsListResponse = null
  }

  async stop({ skipDelete = false } = {}) {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    this.stopPromise = this.#doStop(skipDelete)
    return this.stopPromise
  }

  async #doStop(skipDelete) {
    if (this.pendingStandby) {
      const standby = this.pendingStandby
      this.pendingStandby = null
      await disposeStandby(standby)
    }
    if (this.turn && !this.turn.done) {
      const turn = this.turn
      this.#rejectWaitingCalls(turn, "Session stopped")
      turn.done = true
      turn.abortCleanup?.()
      turn.abortCleanup = null
      const wasStarted = Boolean(turn.sse?.isStarted())
      if (!wasStarted && !turn.stepSettled) {
        turn.resolveStep?.({ ok: false, error: new BridgeError(503, "google-ai-plan session closed", "session_closed") })
      } else {
        if (turn.sse && !turn.sse.isClosed()) {
          turn.sse.fail("Session closed", "overloaded_error")
        }
        turn.resolveStep?.({ ok: true })
      }
      this.turn = null
    }
    const pendingBg = this.pendingBgDelete
    this.pendingBgDelete = null
    if (pendingBg) {
      if (!skipDelete && !this.dead) {
        this.#scheduleBgDelete(pendingBg)
      } else if (pendingBg.recordPromise) {
        await pendingBg.recordPromise.catch(() => {})
      }
    }
    const deleteTasks = []
    if (!skipDelete && this.sessionId && !this.dead) {
      deleteTasks.push(Promise.race([
        this.#rpc("session/delete", { sessionId: this.sessionId }, { timeoutMs: 1500 })
          .then(async () => {
            await this.ledgerRecordPromise?.catch(() => {})
            await forgetMadeSession(this.ledgerEntry)
          })
          .catch(() => {}),
        new Promise(r => {
          const t = setTimeout(r, 1500)
          t.unref?.()
        }),
      ]))
    } else if (this.ledgerRecordPromise) {
      deleteTasks.push(this.ledgerRecordPromise.catch(() => {}))
    }
    if (this.bgDeletes.size > 0) {
      deleteTasks.push(...this.bgDeletes)
    }
    if (deleteTasks.length > 0) {
      await Promise.allSettled(deleteTasks)
    }
    this.bgDeleteEntries.clear()
    this.dead = true
    for (const [, w] of this.rpcWaiters) {
      clearTimeout(w.timer)
      w.reject(new Error("Session stopped"))
    }
    this.rpcWaiters.clear()
    this.#closeControlResources()
    try { this.child?.stdin?.end() } catch {}
    if (this.child?.pid) await killProcessTree(this.child.pid)
    this.stderrChunks.length = 0
    activeSessions.delete(this)
    const dir = this.workspaceDir
    const standbyDir = this.standbyWorkspaceDir
    this.workspaceDir = null
    this.standbyWorkspaceDir = null
    await removeDirSafe(dir)
    if (standbyDir) await removeDirSafe(standbyDir)
  }

  stopSync({ killChild = true } = {}) {
    if (this.pendingStandby) {
      const standby = this.pendingStandby
      this.pendingStandby = null
      disposeStandbySync(standby, { killChild })
    }
    this.pendingBgDelete = null
    this.bgDeleteEntries.clear()
    if (this.dead && !this.workspaceDir && !this.standbyWorkspaceDir) return
    this.dead = true
    this.stopping = true
    if (this.turn && !this.turn.done) {
      this.#rejectWaitingCalls(this.turn, "Process exiting")
      this.turn.done = true
      this.turn = null
    }
    this.#closeControlResources()
    try { this.child?.stdin?.end() } catch {}
    if (killChild && this.child?.pid) killProcessTreeSync(this.child.pid)
    this.stderrChunks.length = 0
    activeSessions.delete(this)
    removeDirSyncSafe(this.workspaceDir)
    removeDirSyncSafe(this.standbyWorkspaceDir)
    this.workspaceDir = null
    this.standbyWorkspaceDir = null
  }
}

export function reapAllSessionsSync({ platform = process.platform, spawn = spawnSync } = {}) {
  const sessions = [...activeSessions]
  const standbys = [...standbyPool.values()]
  standbyPool.clear()
  if (platform === "win32") {
    const pids = [
      ...sessions.map(session => session.child?.pid),
      ...sessions.map(session => session.pendingStandby?.child?.pid),
      ...standbys.map(entry => entry.child?.pid),
    ]
    const spec = windowsTreeKill(pids)
    if (spec) {
      try { spawn(spec.file, spec.args, { timeout: 4000, windowsHide: true, stdio: "ignore" }) } catch {}
    }
  }
  for (const session of sessions) session.stopSync({ killChild: platform !== "win32" })
  for (const entry of standbys) disposeStandbySync(entry, { killChild: platform !== "win32" })
}
