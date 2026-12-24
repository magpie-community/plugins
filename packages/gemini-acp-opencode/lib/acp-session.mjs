import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { forgetMadeSession, recordMadeSession, scheduleOrphanPrune, windowsTreeKill } from "./session-ledger.mjs"
import { appendHistory, historyRows, lastAssistantCalls, latestAssistantRunStart, matchesHistory, sameHistory } from "./history.mjs"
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
import { closeAllHttpMcpSync, registerHttpMcpRoute } from "./mcp-http.mjs"
import { BRIDGE_INFO } from "./bridge-info.mjs"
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

export const activeSessions = new Set()
export const standbyPool = new Map()
export const workerPool = new Map()
const workerFailures = new Map()

function initTimeoutMs() {
  const ms = Number(process.env.OPENCODE_ACP_INIT_TIMEOUT_MS)
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 0x7fffffff ? ms : RPC_TIMEOUT_MS
}

// Let the first crash recover immediately. Repeated crashes before a
// completed prompt must not turn a backlog into a process restart loop.
function recordWorkerFailure(key) {
  const now = Date.now()
  const last = workerFailures.get(key)
  const count = last && now - last.at < 60_000 ? last.count + 1 : 1
  const delay = count === 1 ? 0 : Math.min(30, 2 ** (count - 2)) * 1000
  workerFailures.set(key, { count, at: now, until: now + delay })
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

function wantsHttpMcp(worker) {
  const raw = (process.env.OPENCODE_ACP_MCP_TRANSPORT || "auto").trim().toLowerCase()
  if (raw === "stdio") return false
  if (raw === "http") return true
  return Boolean(worker?.supportsHttpMcp)
}

function buildHttpMcpServersSpec(httpRoute) {
  return [
    {
      type: "http",
      name: "bridge",
      url: httpRoute.url,
      headers: httpRoute.headers,
    },
  ]
}

async function removeWorkspaceDir(worker, dir) {
  if (!dir) return
  await removeDirSafe(dir)
  if (worker && !worker.dead && fs.existsSync(dir)) {
    worker.deferDirCleanup(dir)
  }
}

async function closeAndDeleteRemoteSession(worker, sessionId, ledgerEntry, recordPromise) {
  if (!worker || worker.dead || !sessionId) {
    if (recordPromise) await recordPromise.catch(() => {})
    return
  }
  if (worker.supportsSessionClose) {
    await Promise.race([
      worker.rpc("session/close", { sessionId }, { timeoutMs: 1000, allowDead: true }).catch(() => {}),
      new Promise(r => {
        const t = setTimeout(r, 1000)
        t.unref?.()
      }),
    ])
  }
  await Promise.race([
    worker.rpc("session/delete", { sessionId }, { timeoutMs: 1500, allowDead: true })
      .then(async () => {
        await recordPromise?.catch(() => {})
        if (ledgerEntry) await forgetMadeSession(ledgerEntry).catch(() => {})
      })
      .catch(() => {}),
    new Promise(r => {
      const t = setTimeout(r, 1500)
      t.unref?.()
    }),
  ])
}

// A prompt may wait for tools for up to 30 minutes. Keep the payload out
// of the timer's closure once sendRaw has serialized it to the worker.
function expireRpc(waiters, id) {
  const waiter = waiters.get(id)
  if (!waiter) return
  waiters.delete(id)
  waiter.reject(waiter.method === "initialize"
    ? new BridgeError(503, "opencode acp initialize timed out", "worker_init_timeout", { retryAfter: 1 })
    : new Error(`opencode acp ${waiter.method} timed out`))
}

class AcpProcess {
  constructor({ key, cliPath, accountKey, accountEnv }) {
    this.key = key
    this.cliPath = cliPath
    this.accountKey = accountKey
    this.accountEnv = accountEnv

    this.workerDir = createIsolatedWorkspace("Shared ACP worker")
    this.deferredDirs = new Set()
    try {
      this.child = spawnOpencode(cliPath, ["acp"], {
        cwd: this.workerDir,
        ...(accountEnv ? { env: accountEnv } : {}),
        accountEnv: false,
        // Worker stderr can include data from any of its conversations.
        // Only session-scoped ACP responses may report provider errors.
        stdio: ["pipe", "pipe", "ignore"],
      })
    } catch (error) {
      removeDirSyncSafe(this.workerDir)
      recordWorkerFailure(key)
      throw error
    }

    this.rpcSeq = 1
    this.rpcWaiters = new Map()
    this.stdoutBuffer = ""
    this.holders = new Set()
    this.sessions = new Map()

    this.supportsHttpMcp = false
    this.supportsSessionClose = false
    this.supportsSessionDelete = false

    this.initPromise = null
    this.dead = false
    this.disposing = false
    this.disposePromise = null

    this.child.stdin?.on("error", () => {})
    this.child.stdout?.setEncoding("utf8")
    this.child.stdout?.on("data", chunk => this.#onStdout(chunk))
    this.child.on("error", err => this.#onProcessClose(err))
    this.child.on("close", (code, signal) => {
      this.#onProcessClose(new Error(`opencode acp worker exited (${signal || code})`))
    })
  }

  isAlive() {
    return !this.dead && !this.disposing && Boolean(this.child && !this.child.killed && this.child.exitCode === null)
  }

  acquire(holder) {
    this.holders.add(holder)
  }

  async release(holder) {
    this.holders.delete(holder)
    if (this.holders.size === 0 && !this.disposing) {
      await this.dispose()
    }
  }

  registerSession(sessionId, handler) {
    if (sessionId) this.sessions.set(sessionId, handler)
  }

  unregisterSession(sessionId, handler) {
    if (sessionId && this.sessions.get(sessionId) === handler) {
      this.sessions.delete(sessionId)
      // A wedged prompt can outlive session/cancel by 30 minutes. Forget
      // only this session's requests, leaving its worker siblings intact.
      for (const [id, waiter] of this.rpcWaiters) {
        if (waiter.sessionId !== sessionId) continue
        this.rpcWaiters.delete(id)
        clearTimeout(waiter.timer)
        waiter.reject(new Error("opencode acp session closed"))
      }
    }
  }

  deferDirCleanup(dir) {
    if (dir) this.deferredDirs.add(dir)
  }

  ensureReady() {
    if (this.dead || this.disposing) {
      return Promise.reject(new Error("opencode acp worker is closed"))
    }
    if (!this.initPromise) {
      this.initPromise = this.rpc("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: BRIDGE_INFO,
      }, { timeoutMs: initTimeoutMs() }).then(result => {
        const caps = result?.agentCapabilities || {}
        this.supportsHttpMcp = Boolean(caps.mcpCapabilities?.http)
        this.supportsSessionClose = Boolean(caps.sessionCapabilities?.close)
        this.supportsSessionDelete = Boolean(caps.sessionCapabilities?.delete)
        return result
      }).catch(err => {
        if (!this.dead) {
          this.#onProcessClose(err)
          void this.dispose()
        }
        throw err
      })
    }
    return this.initPromise
  }

  sendRaw(payload, { allowDead = false } = {}) {
    if ((!allowDead && this.dead) || !this.child?.stdin?.writable) return false
    try {
      this.child.stdin.write(JSON.stringify(payload) + "\n")
      return true
    } catch {
      return false
    }
  }

  rpc(method, params, { timeoutMs = RPC_TIMEOUT_MS, allowDead = false } = {}) {
    if (!allowDead && this.dead) return Promise.reject(new Error("opencode acp session is closed"))
    const id = this.rpcSeq++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(expireRpc, timeoutMs, this.rpcWaiters, id)
      timer.unref?.()
      this.rpcWaiters.set(id, { resolve, reject, timer, method, sessionId: params?.sessionId })
      if (!this.sendRaw({ jsonrpc: "2.0", id, method, params }, { allowDead })) {
        this.rpcWaiters.delete(id)
        clearTimeout(timer)
        reject(new Error(`failed to send ${method}`))
      }
    })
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
      if (msg && typeof msg === "object" && !Array.isArray(msg)) this.#handleIncoming(msg)
    }
    this.stdoutBuffer = start < this.stdoutBuffer.length ? this.stdoutBuffer.slice(start) : ""
  }

  #handleIncoming(msg) {
    if (Object.hasOwn(msg, "id") && !msg.method) {
      const w = this.rpcWaiters.get(msg.id)
      if (!w) return
      this.rpcWaiters.delete(msg.id)
      clearTimeout(w.timer)
      if (w.method === "session/prompt" && workerPool.get(this.key) === this) workerFailures.delete(this.key)
      if (msg.error) {
        const data = msg.error.data
        // Keep ACP service metadata out of message-based classification (e.g. provider.quota).
        const serviceError = data?.service === "session" && !data.message && !data.details && !data.error
          && typeof msg.error.message === "string" && msg.error.message.trim()
        const err = new Error(serviceError || formatRpcError(msg.error))
        err.rpcCode = msg.error?.code
        err.rpcData = msg.error?.data
        w.reject(err)
      } else {
        w.resolve(msg.result)
      }
      return
    }

    if (msg.method === "session/update") {
      const sid = msg.params?.sessionId
      const target = (sid ? this.sessions.get(sid) : null)
        || (!sid && this.sessions.size === 1 ? [...this.sessions.values()][0] : null)
      target?._onSessionUpdate?.(msg.params)
      return
    }

    if (msg.method === "session/request_permission" && Object.hasOwn(msg, "id")) {
      const sid = msg.params?.sessionId
      const target = (sid ? this.sessions.get(sid) : null)
        || (!sid && this.sessions.size === 1 ? [...this.sessions.values()][0] : null)
      if (target && typeof target._onPermissionRequest === "function") {
        target._onPermissionRequest(msg.id, msg.params)
      } else {
        this.sendRaw({
          jsonrpc: "2.0",
          id: msg.id,
          result: { outcome: { outcome: "cancelled" } },
        })
      }
      return
    }

    if (Object.hasOwn(msg, "id") && msg.method) {
      this.sendRaw({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      })
    }
  }

  #onProcessClose(err) {
    if (this.dead) return
    this.dead = true
    this.disposing = true
    if (workerPool.get(this.key) === this) {
      workerPool.delete(this.key)
      recordWorkerFailure(this.key)
    }
    // Process-wide stderr is not a quota response for each active model.
    const failure = err instanceof BridgeError ? err
      : new BridgeError(502, err?.message || "opencode acp worker exited", "worker_exited")
    for (const [, w] of this.rpcWaiters) {
      clearTimeout(w.timer)
      w.reject(failure)
    }
    this.rpcWaiters.clear()
    const holders = [...this.holders]
    this.holders.clear()
    this.sessions.clear()
    for (const holder of holders) {
      try { holder._onWorkerClosed?.(failure) } catch {}
    }
    const dir = this.workerDir
    this.workerDir = null
    const extraDirs = [...this.deferredDirs]
    this.deferredDirs.clear()
    void removeDirSafe(dir)
    for (const d of extraDirs) void removeDirSafe(d)
  }

  async dispose() {
    if (this.disposePromise) return this.disposePromise
    this.disposing = true
    if (workerPool.get(this.key) === this) {
      workerPool.delete(this.key)
    }
    this.disposePromise = (async () => {
      this.dead = true
      for (const [, w] of this.rpcWaiters) {
        clearTimeout(w.timer)
        w.reject(new Error("opencode acp worker stopped"))
      }
      this.rpcWaiters.clear()
      this.sessions.clear()
      this.holders.clear()
      const child = this.child
      this.child = null
      try { child?.stdin?.end() } catch {}
      if (child?.pid) await killProcessTree(child.pid)
      const dir = this.workerDir
      this.workerDir = null
      const extraDirs = [...this.deferredDirs]
      this.deferredDirs.clear()
      await removeDirSafe(dir)
      for (const d of extraDirs) await removeDirSafe(d)
    })()
    return this.disposePromise
  }

  disposeSync({ killChild = true } = {}) {
    if (workerPool.get(this.key) === this) {
      workerPool.delete(this.key)
    }
    this.disposing = true
    this.dead = true
    for (const [, w] of this.rpcWaiters) {
      clearTimeout(w.timer)
    }
    this.rpcWaiters.clear()
    this.sessions.clear()
    this.holders.clear()
    const child = this.child
    this.child = null
    try { child?.stdin?.end() } catch {}
    if (killChild && child?.pid) killProcessTreeSync(child.pid)
    removeDirSyncSafe(this.workerDir)
    this.workerDir = null
    for (const d of this.deferredDirs) removeDirSyncSafe(d)
    this.deferredDirs.clear()
  }
}

function acquireWorker(cliPath, accountKey, accountEnv, holder) {
  const key = standbyKey(cliPath, accountKey)
  let worker = workerPool.get(key)
  if (worker && worker.isAlive()) {
    worker.acquire(holder)
    return worker
  }
  const now = Date.now()
  for (const [id, failure] of workerFailures) {
    if (now - failure.at >= 60_000) workerFailures.delete(id)
  }
  const failure = workerFailures.get(key)
  if (failure?.until > now) {
    throw new BridgeError(503, "google-ai-plan: OpenCode worker failed repeatedly, retry shortly", "worker_backoff", {
      retryAfter: Math.ceil((failure.until - now) / 1000),
    })
  }
  worker = new AcpProcess({ key, cliPath, accountKey, accountEnv })
  worker.acquire(holder)
  workerPool.set(key, worker)
  return worker
}

export async function stopWorkersForAccount(accountKey) {
  const matching = [...workerPool.values()].filter(w => (w.accountKey || "default") === accountKey)
  for (const w of matching) {
    if (workerPool.get(w.key) === w) workerPool.delete(w.key)
  }
  await Promise.allSettled(matching.map(w => w.dispose()))
}

export async function stopAllWorkers() {
  workerFailures.clear()
  const workers = [...workerPool.values()]
  workerPool.clear()
  await Promise.allSettled(workers.map(w => w.dispose()))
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
  host.toolsListed = true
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
        host.toolsListed = true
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
  const httpRoute = entry.httpMcpRoute
  entry.httpMcpRoute = null
  httpRoute?.close()
  const controlHost = entry.controlHost
  entry.controlHost = null
  closeControlHost(controlHost)

  const worker = entry.worker
  const sid = entry.sessionId
  const ledger = entry.ledgerEntry
  const recPromise = entry.ledgerRecordPromise
  const dir = entry.workspaceDir
  entry.sessionId = null
  entry.ledgerEntry = null
  entry.ledgerRecordPromise = null
  entry.workspaceDir = null
  entry.worker = null
  entry.child = null

  entry.disposePromise = (async () => {
    if (worker && sid) {
      worker.unregisterSession(sid, entry)
    }
    if (sid && worker && !worker.dead) {
      await closeAndDeleteRemoteSession(worker, sid, ledger, recPromise)
    } else if (recPromise) {
      await recPromise.catch(() => {})
    }
    if (worker) {
      await worker.release(entry)
    }
    await removeWorkspaceDir(worker, dir)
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
  const httpRoute = entry.httpMcpRoute
  entry.httpMcpRoute = null
  httpRoute?.closeSync()
  const controlHost = entry.controlHost
  entry.controlHost = null
  closeControlHost(controlHost)
  const worker = entry.worker
  const sid = entry.sessionId
  const dir = entry.workspaceDir
  entry.worker = null
  entry.child = null
  entry.workspaceDir = null
  entry.sessionId = null
  if (worker) {
    if (sid) worker.unregisterSession(sid, entry)
    worker.holders.delete(entry)
    if (worker.holders.size === 0) {
      worker.disposeSync({ killChild })
    }
  }
  removeDirSyncSafe(dir)
}

function createStandbyEntry(cliPath, account, profile = null) {
  const prof = normalizeStandbyProfile(profile)
  const acctKey = accountKeyOf(account)
  const key = standbyKey(cliPath, acctKey)
  const env = account?.dir ? accountEnv(account.dir, process.env) : undefined
  const workspaceDir = createIsolatedWorkspace(prof.instructions, prof.workDir, { model: prof.model })

  const entry = {
    key,
    cliPath,
    accountKey: acctKey,
    profile: prof,
    tools: prof.tools,
    claimedProfile: null,
    workspaceDir,
    worker: null,
    child: null,
    httpMcpRoute: null,
    controlHost: null,
    sessionId: null,
    configOptions: [],
    currentModel: null,
    currentEffort: null,
    defaultEffort: null,
    ledgerEntry: null,
    ledgerRecordPromise: null,
    ready: false,
    dead: false,
    claimed: false,
    timer: null,
    disposePromise: null,
    readyPromise: null,
    _onWorkerClosed: () => {
      if (entry.dead) return
      entry.dead = true
      if (entry.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      if (standbyPool.get(entry.key) === entry) {
        standbyPool.delete(entry.key)
      }
      const httpRoute = entry.httpMcpRoute
      entry.httpMcpRoute = null
      httpRoute?.close()
      const controlHost = entry.controlHost
      entry.controlHost = null
      closeControlHost(controlHost)
      const dir = entry.workspaceDir
      entry.workspaceDir = null
      entry.worker = null
      entry.child = null
      entry.sessionId = null
      void removeDirSafe(dir)
    },
  }

  let worker
  try {
    worker = acquireWorker(cliPath, acctKey, env, entry)
  } catch (error) {
    removeDirSyncSafe(workspaceDir)
    throw error
  }
  entry.worker = worker
  entry.child = worker.child

  entry.readyPromise = (async () => {
    try {
      await worker.ensureReady()
      if (entry.dead || worker.dead) return false

      // If a mismatched request already claimed this standby before session/new started,
      // skip the speculative session/new so the caller can immediately reuse the initialized worker.
      if (
        entry.claimed
        && entry.claimedProfile
        && (entry.claimedProfile.instructions !== prof.instructions || entry.claimedProfile.workDir !== prof.workDir)
      ) {
        entry.ready = true
        return true
      }

      let mcpServers = []
      if (prof.mcpEnabled) {
        if (wantsHttpMcp(worker)) {
          entry.httpMcpRoute = await registerHttpMcpRoute(entry)
          if (entry.dead || worker.dead) {
            entry.httpMcpRoute.close()
            entry.httpMcpRoute = null
            return false
          }
          mcpServers = buildHttpMcpServersSpec(entry.httpMcpRoute)
        } else {
          entry.controlHost = createControlHost({ tools: prof.tools })
          await startControlServerForHost(entry.controlHost)
          if (entry.dead || worker.dead) {
            closeControlHost(entry.controlHost)
            entry.controlHost = null
            return false
          }
          mcpServers = buildMcpServersSpec(entry.controlHost.port, entry.controlHost.token)
        }
      }

      const warmed = await worker.rpc("session/new", { cwd: workspaceDir, mcpServers })
      if (entry.dead || worker.dead) {
        if (warmed?.sessionId) {
          const orphanLedger = {
            profileId: account?.profileId,
            accountDir: account?.dir,
            sessionId: warmed.sessionId,
          }
          const recPromise = recordMadeSession(orphanLedger).catch(() => {})
          if (!worker.dead) {
            await closeAndDeleteRemoteSession(worker, warmed.sessionId, orphanLedger, recPromise)
          } else {
            await recPromise
          }
        }
        return false
      }
      if (warmed?.sessionId) {
        entry.sessionId = warmed.sessionId
        worker.registerSession(entry.sessionId, entry)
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
        if (!entry.claimed && !entry.dead && !worker.dead && (prof.model || prof.effort !== null || !prof.thinkingEnabled)) {
          try {
            if (prof.model && entry.currentModel !== prof.model) {
              const res = await worker.rpc("session/set_config_option", {
                sessionId: entry.sessionId,
                configId: "model",
                value: prof.model,
              }, { timeoutMs: 5000 })
              if (Array.isArray(res?.configOptions)) {
                entry.configOptions = res.configOptions
                const nextEff = entry.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
                entry.currentEffort = nextEff?.currentValue ? String(nextEff.currentValue).toLowerCase() : null
                entry.defaultEffort = extractDefaultEffort(entry.configOptions)
              }
              entry.currentModel = prof.model
            }
            if (!entry.claimed && !entry.dead && !worker.dead) {
              const targetEffort = resolveTargetEffort(entry.configOptions, {
                thinkingEnabled: prof.thinkingEnabled,
                effort: prof.effort,
                defaultEffort: entry.defaultEffort,
              })
              if (targetEffort && entry.currentEffort !== targetEffort) {
                const res = await worker.rpc("session/set_config_option", {
                  sessionId: entry.sessionId,
                  configId: "effort",
                  value: targetEffort,
                }, { timeoutMs: 5000 })
                if (Array.isArray(res?.configOptions)) {
                  entry.configOptions = res.configOptions
                }
                entry.currentEffort = targetEffort
              }
            }
          } catch {}
        }
      }
      if (entry.dead || worker.dead) return false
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
  try {
    const entry = createStandbyEntry(cliPath, account, profile)
    standbyPool.set(key, entry)
    return entry.readyPromise
  } catch {
    // A speculative startup must never fail a prompt already in flight.
    return Promise.resolve(false)
  }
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

function parseRetryAfterSeconds(text, valid) {
  // A short automatic retry notice can precede a credible reset in the same error.
  const duration = /\b(?:resets?\s+(?:after|in)|retry[- ]after|retry in)[:\s]+((?:\d+\s*(?:d|days?|h|hours?|m|mins?|minutes?|s|secs?|seconds?)\b\s*)+)/gi
  for (const [, valueText] of text.matchAll(duration)) {
    let total = 0
    for (const [, raw, unit] of valueText.matchAll(/(\d+)\s*([a-z]+)\b/gi)) {
      const value = Number.parseInt(raw, 10)
      const u = unit.toLowerCase()
      if (u.startsWith("d")) total += value * 86400
      else if (u.startsWith("h")) total += value * 3600
      else if (u.startsWith("m")) total += value * 60
      else total += value
    }
    if (valid(total)) return total
  }
  // Do not reinterpret an invalid duration (e.g. 32 days or 500 ms) as seconds.
  for (const [, raw] of text.matchAll(/\bretry[- ]after[:\s]+(\d+)\b(?!\.\d|\s*(?:[dhms]|days?|hours?|mins?|minutes?|secs?|seconds?|ms|msecs?|milliseconds?|weeks?|months?)\b)/gi)) {
    if (valid(Number(raw))) return Number(raw)
  }
}

export function classifyAcpError(detail) {
  if (detail instanceof BridgeError) return detail
  const text = String(detail?.message ?? detail ?? "").trim()
  if (!text) return new BridgeError(502, "opencode acp failed without details", "acp_error")
  if (/\b(?:not (?:logged|signed) in|authentication required|unauthorized|unauthenticated|invalid_grant|expired token|please (?:log|sign) in|sign[- ]in expired)\b/i.test(text)) {
    return new BridgeError(
      401,
      `opencode Google AI plan is not signed in (${text}). Run \`opencode auth login\` or sign in again.`,
      "auth_expired",
      { noRetry: false, headers: { "X-Magpie-Sign-In": "expired" } },
    )
  }
  if (/\b(?:account(?: is)? disabled|permission_denied|forbidden|not eligible|ineligible|doesn't have an eligible|region not supported|location is not supported|isn't available in your region)\b/i.test(text)) {
    return new BridgeError(403, `google-ai-plan: ${text}`, "permission_error", { noRetry: false })
  }
  // OpenCode wraps both unsupported models and exhausted plans as provider.quota (402).
  // The error name alone must never trigger an account-wide limit.
  if (/isn't available on the .*?google ai|not supported for per-user quota/i.test(text)) {
    return new BridgeError(400, `google-ai-plan: ${text}`, "invalid_request_error", { noRetry: true })
  }
  const data = detail?.rpcData
  const monthly = /\b(?:reached|exceeded|exhausted|used up) (?:your |the )?monthly\b[^.\n]*?\b(?:allowance|quota|limit)\b|\bmonthly\b[^.\n]*?\b(?:allowance|quota|limit) (?:has been |is )?(?:exhausted|reached|exceeded|depleted|used up)\b/i.test(text)
  if (!monthly && (data?.status === 402 || /\bHTTP 402\b/i.test(text))) {
    return new BridgeError(402, `google-ai-plan: ${text}`, "payment_required")
  }
  if (monthly || data?.status === 429 || /\b(?:quota|rate[_ ]limit|too many requests|exhausted|429|resource_exhausted|limiting requests)\b|monthly .*?allowance/i.test(text)) {
    // A short default backoff is not a monthly reset. Validate before rounding.
    const ms = data?.retryAfterMs
    const minimum = monthly ? 300 : 0
    const valid = seconds => Number.isFinite(seconds) && seconds > 0 && seconds >= minimum && seconds <= 31 * 86400
    const seconds = Number.isFinite(ms) && valid(ms / 1000) ? ms / 1000 : parseRetryAfterSeconds(text, valid)
    const error = new BridgeError(429, `google-ai-plan: ${text}`, "rate_limit_error", {
      retryAfter: valid(seconds) ? Math.ceil(seconds) : undefined,
    })
    error.monthly = monthly
    return error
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
    this.worker = null
    this.child = null
    this.sessionId = null
    this.configOptions = []
    this.currentModel = null
    this.currentEffort = null
    this.defaultEffort = null

    this.httpMcpRoute = null
    this.mcpTransport = null
    this.controlHost = null
    this.controlServer = null
    this.controlPort = 0
    this.controlToken = randomUUID()
    this.watchSockets = new Set()
    this.listWaiters = new Set()

    this.lastRetryNotice = ""

    this.turn = null
    this.completedTurns = 0
    this.expectedMessages = []
    this.historyInvalid = false
    this.dead = false
    this.stopping = false
    this.stopPromise = null
    this.lastUsedAt = Date.now()

    activeSessions.add(this)
  }

  #scheduleBgDelete(bg) {
    if (!bg?.sessionId) return
    const { sessionId, ledgerEntry, recordPromise } = bg
    const worker = this.worker
    if (ledgerEntry) this.bgDeleteEntries.add(ledgerEntry)
    const task = closeAndDeleteRemoteSession(worker, sessionId, ledgerEntry, recordPromise).finally(() => {
      this.bgDeletes.delete(task)
      if (ledgerEntry) this.bgDeleteEntries.delete(ledgerEntry)
    })
    this.bgDeletes.add(task)
  }

  async start({ mark } = {}) {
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
      if (ready && !standby.dead && standby.worker && standby.worker.isAlive()) {
        const sameContext =
          standby.profile.instructions === this.instructions
          && standby.profile.workDir === this.workDir
        const mcpCompatible =
          standby.profile.mcpEnabled === this.mcpEnabled
          || (standby.profile.mcpEnabled && !this.mcpEnabled && this.explicitEnableMcp !== false)

        const worker = standby.worker
        worker.acquire(this)
        worker.holders.delete(standby)
        this.worker = worker
        this.child = worker.child
        standby.worker = null
        standby.child = null
        adoptedStandby = true

        if (sameContext && mcpCompatible && standby.sessionId) {
          // Tier 1: exact context + compatible MCP -> adopt pre-created workspace, session, and MCP channel (~0.5ms)
          this.workspaceDir = standby.workspaceDir
          standby.workspaceDir = null
          this.sessionId = standby.sessionId
          standby.sessionId = null
          worker.registerSession(this.sessionId, this)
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
          if (standby.profile.mcpEnabled && standby.httpMcpRoute) {
            const requestedTools = this.tools
            this.mcpEnabled = true
            this.mcpTransport = "http"
            this.httpMcpRoute = standby.httpMcpRoute
            standby.httpMcpRoute = null
            this.tools = standby.tools
            this.toolsJson = null
            this.toolsListResponse = null
            this.httpMcpRoute.setOwner(this)
            await this.updateTools(requestedTools)
          } else if (standby.profile.mcpEnabled && standby.controlHost) {
            const requestedTools = this.tools
            this.mcpEnabled = true
            this.mcpTransport = "stdio"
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
          if (standby.httpMcpRoute) {
            standby.httpMcpRoute.close()
            standby.httpMcpRoute = null
          }
          if (standby.controlHost) {
            closeControlHost(standby.controlHost)
            standby.controlHost = null
          }
          if (standby.sessionId) {
            worker.unregisterSession(standby.sessionId, standby)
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
      mark?.("standby")
      scheduleOrphanPrune({
        held: isSessionHeld,
        deleteSession: (entry, signal) => deleteOrphanSession(this.cliPath, entry, signal),
      })
      return
    }

    if (!adoptedStandby) {
      this.worker = acquireWorker(this.cliPath, this.accountKey, this.accountEnv, this)
      this.child = this.worker.child
    }

    try {
      if (!reusedWorkspace) {
        this.workspaceDir = createIsolatedWorkspace(this.instructions, this.workDir, { model: this.initialModel })
      }
      mark?.("worker")
      await this.worker.ensureReady()
      mark?.("initialize")
      if (this.stopping || this.dead) {
        throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
      }

      let mcpServers = []
      if (this.mcpEnabled) {
        if (wantsHttpMcp(this.worker)) {
          this.httpMcpRoute = await registerHttpMcpRoute(this)
          this.mcpTransport = "http"
          mcpServers = buildHttpMcpServersSpec(this.httpMcpRoute)
        } else {
          await this.#startControlServer()
          this.mcpTransport = "stdio"
          mcpServers = buildMcpServersSpec(this.controlPort, this.controlToken)
        }
      }
      if (this.stopping || this.dead) {
        throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
      }

      mark?.("mcp")
      // An abort releases this.worker immediately. The worker may still
      // serve other sessions and return a new session we must close.
      const creatingWorker = this.worker
      const created = await this.#rpc("session/new", {
        cwd: this.workspaceDir,
        mcpServers,
      })
      mark?.("session")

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
      if (this.stopping || this.dead) {
        if (!creatingWorker.dead) {
          await closeAndDeleteRemoteSession(creatingWorker, this.sessionId, this.ledgerEntry, this.ledgerRecordPromise)
        }
        throw new BridgeError(503, "google-ai-plan session closed", "session_closed")
      }
      this.worker.registerSession(this.sessionId, this)
      scheduleOrphanPrune({
        held: isSessionHeld,
        deleteSession: (entry, signal) => deleteOrphanSession(this.cliPath, entry, signal),
      })
      const modelOpt = this.configOptions.find(o => o.id === "model")
      if (modelOpt?.currentValue) this.currentModel = modelOpt.currentValue
      const effortOpt = this.configOptions.find(o => o.id === "effort" || o.category === "thought_level")
      if (effortOpt?.currentValue) this.currentEffort = String(effortOpt.currentValue).toLowerCase()
      this.defaultEffort = extractDefaultEffort(this.configOptions)
    } catch (err) {
      if (!this.sessionId) {
        this.#closeControlResources()
        if (this.pendingBgDelete && this.worker && !this.worker.dead) {
          const bg = this.pendingBgDelete
          this.pendingBgDelete = null
          await closeAndDeleteRemoteSession(this.worker, bg.sessionId, bg.ledgerEntry, bg.recordPromise).catch(() => {})
        }
        const worker = this.worker
        this.worker = null
        this.child = null
        if (worker) await worker.release(this)
      }
      throw err
    }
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
    if (this.httpMcpRoute) {
      if (!this.dead) {
        await this.httpMcpRoute.notifyToolsChanged({ waitMs })
      }
      return true
    }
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
      baseMessages: historyRows(baseMessages),
      assistantBlocks: [],
      currentText: "",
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

  startTurn(promptParts, baseMessages, sse, { thinkingEnabled = true, signal = null, onQuotaResult, onSettled } = {}) {
    if (this.dead || !this.sessionId) {
      throw new BridgeError(502, "opencode acp session is not running")
    }
    if (this.turn && !this.turn.done) {
      throw new BridgeError(503, "google-ai-plan: conversation already has an active turn")
    }

    this.lastUsedAt = Date.now()
    this.lastRetryNotice = ""
    const turn = this.#createTurn(baseMessages, sse, { thinkingEnabled, signal })
    turn.onQuotaResult = onQuotaResult
    turn.onSettled = onSettled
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
      turn.baseMessages = historyRows(baseMessages)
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
    turn.toolsDispatched = true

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
    this.expectedMessages = appendHistory(turn.baseMessages, assistantMsg)
    this.turn = null
    this.lastUsedAt = Date.now()

    if (result?.stopReason === "end_turn" || result?.stopReason === "max_tokens") {
      this.completedTurns++
      turn.onQuotaResult?.(null)
    }
    turn.onSettled?.()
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
      : {
          message: [err?.message, err?.rpcData?.status === 402 ? null : this.lastRetryNotice].filter(Boolean).join(" — "),
          rpcData: err?.rpcData,
        }
    let classified = classifyAcpError(detail)
    // A worker exit can be shared by unrelated turns. Do not mutate the
    // shared error when only this turn has already handed tools to the client.
    if (turn.toolsDispatched && !classified.noRetry) {
      const original = classified
      classified = new BridgeError(original.statusCode, original.message, original.code, { ...original, noRetry: true })
      classified.monthly = original.monthly
    }
    if (classified.statusCode === 429) turn.onQuotaResult?.(classified)
    turn.onSettled?.()
    const wasStarted = Boolean(turn.sse?.isStarted())

    if (!wasStarted && !turn.stepSettled) {
      turn.resolveStep?.({ ok: false, error: classified })
      return
    }

    if (turn.sse && !turn.sse.isClosed()) {
      turn.sse.fail(classified.message, anthropicErrorType(classified.statusCode), classified)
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
      if (turn.done) return
      turn.done = true
      turn.abortCleanup?.()
      turn.abortCleanup = null
      if (this.turn === turn) {
        this.turn = null
        this.lastUsedAt = Date.now()
      }
      if (turn.sse && !turn.sse.isClosed()) turn.sse.finish({ stopReason: "end_turn" })
      turn.resolveStep?.({ ok: true })
      turn.onSettled?.()
      this.onCancelled?.()
    })()
    return turn.cancelPromise
  }

  _onPermissionRequest(id, params) {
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

  _onSessionUpdate(params) {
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
    if (this.dead || !this.worker) return false
    return this.worker.sendRaw(payload)
  }

  #rpc(method, params, { timeoutMs = RPC_TIMEOUT_MS } = {}) {
    if (this.dead || !this.worker) return Promise.reject(new Error("opencode acp session is closed"))
    return this.worker.rpc(method, params, { timeoutMs })
  }

  _onWorkerClosed(err) {
    this.#onProcessClose(err)
  }

  #onProcessClose(err) {
    if (this.dead) return
    this.dead = true
    this.worker = null
    this.child = null
    this.pendingBgDelete = null
    this.bgDeleteEntries.clear()
    if (this.turn && !this.turn.done) {
      this.#finalizeTurnError(this.turn, err)
    }
    this.#closeControlResources()
    activeSessions.delete(this)
    this.onClosed?.()
    const dir = this.workspaceDir
    const standbyDir = this.standbyWorkspaceDir
    this.workspaceDir = null
    this.standbyWorkspaceDir = null
    void removeDirSafe(dir)
    if (standbyDir) void removeDirSafe(standbyDir)
  }

  #closeControlResources() {
    if (this.httpMcpRoute) {
      const route = this.httpMcpRoute
      this.httpMcpRoute = null
      route.close()
    }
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
      clearTimeout(turn.batchTimer)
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
      turn.onSettled?.()
    }
    const worker = this.worker
    if (worker && this.sessionId) {
      worker.unregisterSession(this.sessionId, this)
    }
    const pendingBg = this.pendingBgDelete
    this.pendingBgDelete = null
    if (pendingBg) {
      if (!skipDelete && !this.dead && worker && !worker.dead) {
        this.#scheduleBgDelete(pendingBg)
      } else if (pendingBg.recordPromise) {
        await pendingBg.recordPromise.catch(() => {})
      }
    }
    const deleteTasks = []
    if (!skipDelete && this.sessionId && !this.dead && worker && !worker.dead) {
      deleteTasks.push(
        closeAndDeleteRemoteSession(worker, this.sessionId, this.ledgerEntry, this.ledgerRecordPromise),
      )
    } else if (skipDelete && this.sessionId && !this.dead && worker && !worker.dead && worker.holders.size > 1 && worker.supportsSessionClose) {
      deleteTasks.push(
        Promise.race([
          worker.rpc("session/close", { sessionId: this.sessionId }, { timeoutMs: 1000, allowDead: true }).catch(() => {}),
          new Promise(r => {
            const t = setTimeout(r, 1000)
            t.unref?.()
          }),
        ]),
      )
      if (this.ledgerRecordPromise) {
        deleteTasks.push(this.ledgerRecordPromise.catch(() => {}))
      }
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
    this.#closeControlResources()
    const syntheticChild = !worker ? this.child : null
    this.worker = null
    this.child = null
    if (worker) {
      await worker.release(this)
    } else if (syntheticChild?.pid) {
      try { syntheticChild.stdin?.end() } catch {}
      await killProcessTree(syntheticChild.pid)
    }
    activeSessions.delete(this)
    const dir = this.workspaceDir
    const standbyDir = this.standbyWorkspaceDir
    this.workspaceDir = null
    this.standbyWorkspaceDir = null
    await removeWorkspaceDir(worker, dir)
    if (standbyDir) await removeWorkspaceDir(worker, standbyDir)
  }

  stopSync({ killChild = true } = {}) {
    if (this.pendingStandby) {
      const standby = this.pendingStandby
      this.pendingStandby = null
      disposeStandbySync(standby, { killChild })
    }
    this.pendingBgDelete = null
    this.bgDeleteEntries.clear()
    if (this.dead && !this.workspaceDir && !this.standbyWorkspaceDir && !this.worker && !this.child) return
    this.dead = true
    this.stopping = true
    if (this.turn && !this.turn.done) {
      this.#rejectWaitingCalls(this.turn, "Process exiting")
      this.turn.done = true
      this.turn = null
    }
    this.#closeControlResources()
    const worker = this.worker
    const syntheticChild = !worker ? this.child : null
    this.worker = null
    this.child = null
    if (worker) {
      if (this.sessionId) worker.unregisterSession(this.sessionId, this)
      worker.holders.delete(this)
      if (worker.holders.size === 0) {
        worker.disposeSync({ killChild })
      }
    } else if (syntheticChild) {
      try { syntheticChild.stdin?.end() } catch {}
      if (killChild && syntheticChild.pid) killProcessTreeSync(syntheticChild.pid)
    }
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
  const workers = [...workerPool.values()]
  standbyPool.clear()
  workerPool.clear()
  closeAllHttpMcpSync()
  if (platform === "win32") {
    const pids = [
      ...workers.map(worker => worker.child?.pid),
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
  for (const worker of workers) worker.disposeSync({ killChild: platform !== "win32" })
}
