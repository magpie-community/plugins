// magpie-agy 插件的受控加载夹具（仅供仓内 test-catalog / test-usage-settlement /
// test-repeat-batch 使用）。源自 configs 仓 scripts/continuity/tests/agy_bridge_testkit.mjs。
//
// 用 vm.SourceTextModule 在当前上下文里加载**真实**仓内 index.mjs，相对的 ./usage.mjs、
// ./platform.mjs、./login.mjs 与 ./re2-pattern.mjs 链接到同目录的真实文件；生产文件只读，不落盘任何副本。
// 边界替身：
//   - node:child_process 的 spawn：`agy models` 与 `agy acp` 都换成进程内假子进程，
//     后者讲真实 ACP JSON-RPC（initialize / session/new / set_model / prompt / cancel）。
//     index.mjs 与 platform.mjs（spawnAgy）共用同一个假 spawn。
//   - node:net 的 createServer：控制通道换成进程内假 socket，假 agy 经它走真实
//     handleControlConnection → acceptMcpCall 发起 MCP 工具调用（并行调用可同步投递）。
//   - node:os 的 homedir/tmpdir 与 process.env：全部指向本实例的临时目录。
//   - Date 与 setTimeout 系列：模块顶部插入一行 import 遮蔽全局名，Date 由受控时钟
//     驱动（不真睡 5 分钟），定时器照常真实计时但被登记，便于检查有没有挂住退出。
// 需要观察内部状态时只在内存副本末尾追加测试导出（Turn、allProcs），不改生产导出。
// 运行要求：node --experimental-vm-modules。

import vm from "node:vm"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EventEmitter } from "node:events"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)

export const REPO_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
// AGY_BRIDGE_TEST_INDEX 只用于反向验证（让同一套用例跑修复前的旧副本，确认能抓到旧缺陷）。
export const INDEX_FILE = process.env.AGY_BRIDGE_TEST_INDEX || path.join(REPO_DIR, "index.mjs")
// What agy 1.5.28 logs of a session's MCP servers, from kkunkunya's
// agy-acp.log in plugins#2297: the preload, then, 5s later, its failure
export const SESSION_MCP_PRELOAD_LINE = "I1210 09:18:41.330000     712 session_handlers.go:681] Preloading 1 MCP servers of the session"
export const SESSION_MCP_FAILED_LINE = "E1210 09:18:46.330000     712 session_handlers.go:685] Failed to preload the session's MCP servers: context deadline exceeded"
// What agy 1.6.1 logs of the ide-tools MCP server at a process's first
// session/new, and 15s later when the server hadn't answered (measured with
// a server whose initialize answer was held back 60s; GoldenLoaf12h on X)
export const IDE_TOOLS_PRELOAD_LINE = "I1219 19:10:40.940136      28 launcher.go:332] Preloading the ide-tools MCP server on port 45999"
export const IDE_TOOLS_FAILED_LINE = "W1219 19:10:55.945668     270 launcher.go:337] Failed to preload the ide-tools MCP server: context deadline exceeded"
export const USAGE_FILE = path.join(REPO_DIR, "usage.mjs")
export const MODEL_IDS_FILE = path.join(REPO_DIR, "model-ids.mjs")
export const PLATFORM_FILE = path.join(REPO_DIR, "platform.mjs")
export const ARRAY_ITEMS_FILE = path.join(REPO_DIR, "array-items.mjs")
export const CLOAK_FILE = path.join(REPO_DIR, "cloak.mjs")
export const LOGIN_FILE = path.join(REPO_DIR, "login.mjs")
export const RE2_PATTERN_FILE = path.join(REPO_DIR, "re2-pattern.mjs")
export const STEP_USAGE_FILE = path.join(REPO_DIR, "step-usage.mjs")
export const SIGNIN_FILE = path.join(REPO_DIR, "signin.mjs")
export const TOOL_SCHEMA_FILE = path.join(REPO_DIR, "tool-schema.mjs")
export const TOOL_BUDGET_FILE = path.join(REPO_DIR, "tool-budget.mjs")
export const PROC_FILE = path.join(REPO_DIR, "proc.mjs")
export const INSTALL_FILE = path.join(REPO_DIR, "install.mjs")
export const ACCOUNT_FILE = path.join(REPO_DIR, "account.mjs")
export const IMPORT_FILE = path.join(REPO_DIR, "import.mjs")
export const DOCUMENTS_FILE = path.join(REPO_DIR, "documents.mjs")
export const IMAGE_FILE = path.join(REPO_DIR, "image.mjs")
export const ONESHOT_ACP_FILE = path.join(REPO_DIR, "oneshot-acp.mjs")
export const GATEWAY_FREE_FILE = path.join(REPO_DIR, "gateway-free.mjs")
export const DEFAULT_AGENT_FILE = path.join(REPO_DIR, "default-agent.mjs")
export const AGENT_SUMMARY_FILE = path.join(REPO_DIR, "agent-summary.mjs")
export const HOSTED_SEARCH_FILE = path.join(REPO_DIR, "hosted-search.mjs")
export const HISTORY_GC_FILE = path.join(REPO_DIR, "history-gc.mjs")
export const MESSAGES_URL = "agy://local/v1/messages"
export const COUNT_TOKENS_URL = "agy://local/v1/messages/count_tokens"
export const CATALOG_TTL_MS = 5 * 60 * 1000

const RUNTIME_SPECIFIER = "agy-testkit:runtime"
const RUNTIME_NAMES = ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "process"]
const RUNTIME_PRELUDE = `import { ${RUNTIME_NAMES.join(", ")} } from ${JSON.stringify(RUNTIME_SPECIFIER)};\n`
const TEST_EXPORTS = "\nexport { Turn as __agyTestTurn, allProcs as __agyTestAllProcs, pool as __agyTestPool, " +
  "execOnce as __agyTestExecOnce, findAgy as __agyTestFindAgy, canonicalBody as __agyTestCanonicalBody, " +
  "conversationKey as __agyTestConversationKey, renderInitialPromptParts as __agyTestRenderInitialPromptParts, renderInitialPrompt as __agyTestRenderInitialPrompt, reapOnExit as __agyTestReapOnExit, " +
  "buildModelCatalog as __agyTestBuildModelCatalog };\n"
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/

if (typeof vm.SourceTextModule !== "function" || typeof vm.SyntheticModule !== "function") {
  // Keep the documented plain `node test_*.mjs` entry point usable too.
  const child = spawnSync(process.execPath, [...process.execArgv, "--experimental-vm-modules", ...process.argv.slice(1)], { stdio: "inherit" })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}
process.setMaxListeners(Math.max(process.getMaxListeners(), 200))

let instanceSerial = 0

export const tick = () => new Promise((resolve) => setImmediate(resolve))
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function modelsOutput(rows) {
  return rows.map(([id, name]) => `${id}  ${name}`).join("\n") + "\n"
}

// 与 index.mjs 里 FALLBACK_MODELS 同形状的 agy models 输出，外加只在动态目录里出现的型号。
export const BASE_MODEL_ROWS = [
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"],
  ["gemini-4-argon-medium", "Gemini 4 Argon (Medium)"],
  ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
  ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
  ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"],
  ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
]

// ---------------------------------------------------------------- 受控时钟与定时器

function createClock(start) {
  const RealDate = Date
  const state = { now: start }
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args)
      else super(state.now)
    }
    static now() { return state.now }
  }
  return {
    Date: FakeDate,
    now: () => state.now,
    advance(ms) { state.now += ms },
  }
}

function createTimers() {
  const live = new Set()
  return {
    setTimeout(fn, ms, ...args) {
      const handle = globalThis.setTimeout((...inner) => { live.delete(handle); fn(...inner) }, ms, ...args)
      live.add(handle)
      return handle
    },
    clearTimeout(handle) {
      live.delete(handle)
      globalThis.clearTimeout(handle)
    },
    setInterval(fn, ms, ...args) {
      const handle = globalThis.setInterval(fn, ms, ...args)
      live.add(handle)
      return handle
    },
    clearInterval(handle) {
      live.delete(handle)
      globalThis.clearInterval(handle)
    },
    // 仍然持有事件循环引用、会挂住进程退出的模块定时器。
    refed() { return [...live].filter((handle) => typeof handle.hasRef !== "function" || handle.hasRef()) },
  }
}

// ---------------------------------------------------------------- 假子进程

class FakeStream extends EventEmitter {
  setEncoding() { return this }
  destroy() { return this }
}

class FakeChild extends EventEmitter {
  constructor(kit, file, args) {
    super()
    this.kit = kit
    this.file = file
    this.args = args
    this.pid = undefined
    this.exitCode = null
    this.signalCode = null
    this.closed = false
    this.stdout = new FakeStream()
    this.stderr = new FakeStream()
    this.stdin = {
      writable: true,
      write: (chunk) => { this.onStdin?.(String(chunk)); return true },
      end: () => { this.stdin.writable = false },
      on: () => this.stdin,
      once: () => this.stdin,
    }
    kit.children.add(this)
  }

  finish(code, signal = null) {
    if (this.closed) return
    this.closed = true
    this.exitCode = code
    this.signalCode = signal
    this.stdin.writable = false
    this.kit.children.delete(this)
    setImmediate(() => this.emit("close", code, signal))
  }

  kill(signal = "SIGTERM") {
    this.onKill?.(signal)
    this.finish(null, signal)
    return true
  }
}

function spawnModels(kit, file, args) {
  kit.modelsSpawns.push({ file, args, at: kit.clock.now() })
  const raw = typeof kit.modelsBehavior === "function"
    ? kit.modelsBehavior({ file, args, count: kit.modelsSpawns.length })
    : kit.modelsBehavior
  const behavior = raw || { hang: true }
  if (behavior.throwSync) throw Object.assign(new Error("spawn EACCES (test)"), { code: "EACCES" })
  if (behavior.brokenChild) return { stdout: null, stderr: null, on() {}, kill() {} }
  const child = new FakeChild(kit, file, args)
  const deliver = () => {
    if (child.closed) return
    if (behavior.error) {
      child.closed = true
      kit.children.delete(child)
      child.emit("error", Object.assign(new Error("spawn agy ENOENT (test)"), { code: "ENOENT" }))
      return
    }
    if (behavior.killed) {
      child.finish(null, "SIGKILL")
      return
    }
    if (behavior.stdout) child.stdout.emit("data", behavior.stdout)
    if (behavior.stderr) child.stderr.emit("data", behavior.stderr)
    child.finish(behavior.code ?? 0)
  }
  if (!behavior.hang) {
    if (behavior.delayMs) setTimeout(deliver, behavior.delayMs)
    else setImmediate(deliver)
  }
  return child
}

// 进程内的假 agy：讲 ACP JSON-RPC，工具调用经真实控制通道处理函数进入补丁。
class FakeAgy {
  constructor(kit, child, opts) {
    this.kit = kit
    this.child = child
    this.cwd = opts?.cwd || ""
    this.env = opts?.env || {}
    this.token = this.env.AGY_BRIDGE_TOKEN
    this.spawnIndex = kit.acpSpawns.length - 1
    this.sessionId = null
    this.buffer = ""
    this.pendingClient = new Map()
    this.clientReqSerial = 0
    this.cancelWaiters = []
    this.cancelPending = false
    child.onStdin = (chunk) => this.onStdin(chunk)
    // offeredModels may be a function of the agy's HOME: accounts on
    // different plans are offered different models (#1229).
    // and of its args: an agy on ~/.gemini is offered what the app's
    // gateway lists, one on --gemini-dir its Google account's
    this.offered = () => typeof kit.offeredModels === "function" ? kit.offeredModels(this.env.HOME ?? "", child.args) : kit.offeredModels
    // Whether this agy reaches the bridge's MCP server and lists the tools;
    // listTools(env) false stands in for an `nc` agy never runs (nc.cmd
    // under agy 1.5 on Windows, plugins#1239).
    this.listsTools = () => !this.ideToolsGaveUp && (typeof kit.listTools === "function" ? kit.listTools(this.env) : kit.listTools !== false)
    // agy starts its --log-file afresh, and says there, seconds after a
    // session opens, that it is loading the session's MCP servers, and if
    // they missed its 5s, that they did (plugins#2297; kit.sessionMcp)
    const logAt = child.args.indexOf("--log-file")
    this.logFile = logAt >= 0 ? child.args[logAt + 1] : null
    this.sessionMcpFailed = false
    this.sessionMcpTimers = new Set()
    if (this.logFile) {
      try { fs.writeFileSync(this.logFile, "I1210 00:00:00.000000       1 serve.go:30] Starting ACP server (fake)\n") } catch {}
    }
    child.onKill = () => {
      for (const timer of this.sessionMcpTimers) clearTimeout(timer)
      this.watchSocket?.close()
      for (const waiter of this.cancelWaiters.splice(0)) waiter()
    }
  }

  onStdin(chunk) {
    this.buffer += chunk
    for (;;) {
      const newline = this.buffer.indexOf("\n")
      if (newline < 0) return
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      if (typeof message.method === "string") this.onMessage(message)
      else if (message.id !== undefined && this.pendingClient.has(message.id)) {
        const resolve = this.pendingClient.get(message.id)
        this.pendingClient.delete(message.id)
        resolve(message)
      }
    }
  }

  send(message) {
    if (this.child.closed) return
    this.child.stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }

  respond(id, result) { this.send({ id, result }) }

  request(method, params) {
    const id = `fake-req-${++this.clientReqSerial}`
    return new Promise((resolve) => {
      this.pendingClient.set(id, resolve)
      this.send({ id, method, params })
    })
  }

  // what agy logs of the session's MCP servers after it opened a session:
  // kit.sessionMcp({ spawn, method, open }) gives { preloadMs, failMs }
  // (failMs null: they loaded, which agy doesn't log) or null (no line);
  // the lines are the reporter's (plugins#2297), in agy's glog format
  preloadSessionMcp(method) {
    if (!this.logFile) return
    const open = this.kit.sessionMcpOpens++
    const drops = this.kit.dropsTools?.({ spawn: this.spawnIndex, method, open })
    if (drops) setImmediate(() => this.dropTools(drops))
    const plan = typeof this.kit.sessionMcp === "function"
      ? this.kit.sessionMcp({ spawn: this.spawnIndex, method, open })
      : this.kit.sessionMcp
    if (!plan) return
    this.sessionMcpFailed = false
    const later = (ms, fn) => {
      const timer = setTimeout(() => {
        this.sessionMcpTimers.delete(timer)
        if (!this.child.closed) fn()
      }, ms)
      timer.unref?.()
      this.sessionMcpTimers.add(timer)
    }
    // a workspace the bridge already removed (an agy ended without a kill
    // the fake sees, as windowsTreeKill does) takes no more lines
    const append = (line) => {
      try { fs.appendFileSync(this.logFile, `${line}\n`); return true } catch { return false }
    }
    later(plan.preloadMs ?? 0, () => {
      if (!append(SESSION_MCP_PRELOAD_LINE) || plan.failMs == null) return
      later(plan.failMs, () => {
        if (append(SESSION_MCP_FAILED_LINE)) this.sessionMcpFailed = true
      })
    })
  }

  // agy 1.6 starts the ide-tools MCP server once, at the process's first
  // session/new: kit.ideTools({ spawn }) gives { failMs } (the 15s it gave
  // up after, scaled; null: it listed them) or null (agy 1.5: no line).
  // One that gave up lists no tool again.
  preloadIdeTools() {
    if (this.ideToolsStarted || !this.logFile || typeof this.kit.ideTools !== "function") return
    this.ideToolsStarted = true
    const plan = this.kit.ideTools({ spawn: this.spawnIndex })
    if (!plan) return
    const append = (line) => {
      try { fs.appendFileSync(this.logFile, `${line}\n`); return true } catch { return false }
    }
    append(IDE_TOOLS_PRELOAD_LINE)
    if (plan.failMs == null) return
    this.ideToolsGaveUp = true
    const timer = setTimeout(() => {
      this.sessionMcpTimers.delete(timer)
      if (!this.child.closed) append(IDE_TOOLS_FAILED_LINE)
    }, plan.failMs)
    timer.unref?.()
    this.sessionMcpTimers.add(timer)
  }

  onMessage(message) {
    const { id, method, params } = message
    this.kit.acpLog.push({ method, params, sessionId: this.sessionId, spawn: this.spawnIndex })
    if (method === "initialize") {
      const reply = () => {
        this.kit.initialized++
        this.respond(id, {
          protocolVersion: 1,
          agentInfo: { name: "fake-agy", version: this.kit.agentVersion },
          agentCapabilities: {
            ...(this.kit.promptImages ? { promptCapabilities: { image: true } } : {}),
            ...(this.kit.sessionResume || this.kit.sessionClose ? { sessionCapabilities: {
              ...(this.kit.sessionResume ? { resume: {} } : {}),
              ...(this.kit.sessionClose ? { close: {} } : {}),
            } } : {}),
            // agy 1.5's session instructions (AGY_BRIDGE_SYSTEM_APPEND=1)
            ...(this.kit.appendable ? { _meta: { antigravity: { systemPrompt: { append: true } } } } : {}),
          },
        })
      }
      // agy's own start: spawn to initialize is ~0.25s warm, ~1s cold on Linux
      if (this.kit.initializeDelayMs) setTimeout(reply, this.kit.initializeDelayMs)
      else reply()
    } else if (method === "session/new" && this.kit.sessionNewError) {
      // Real agy 1.5.3 not signed in: {"code":-32000,"message":"Authentication required"}.
      // sessionNewLog: what agy logged on the way, e.g. why its renewal failed
      if (this.kit.sessionNewLog && this.logFile) {
        try { fs.appendFileSync(this.logFile, this.kit.sessionNewLog) } catch {}
      }
      this.send({ id, error: this.kit.sessionNewError })
    } else if (method === "session/resume" && this.kit.sessionResume && this.kit.sessionResumeError) {
      this.send({ id, error: this.kit.sessionResumeError })
    } else if (method === "session/resume" && this.kit.sessionResume && params?.sessionId) {
      this.sessionId = params.sessionId
      if (this.token && this.listsTools()) this.listAndWatch()
      const models = this.kit.initialAgyModel == null ? {} : { currentModelId: this.kit.initialAgyModel }
      if (this.offered()) models.availableModels = this.offered().map(([modelId, name]) => ({ modelId, name }))
      this.configOptions = Array.isArray(this.kit.sessionConfig) ? structuredClone(this.kit.sessionConfig) : null
      this.respond(id, {
        sessionId: this.sessionId,
        models,
        ...(this.kit.sessionConfig !== undefined ? { configOptions: this.configOptions } : {}),
      })
      this.preloadSessionMcp(method)
    } else if (method === "session/new") {
      // and when agy started its session anyway (a turn's 401 comes later)
      if (this.kit.sessionNewLog && this.logFile) {
        try { fs.appendFileSync(this.logFile, this.kit.sessionNewLog) } catch {}
      }
      this.sessionId = `fake-session-${++this.kit.sessionSerial}`
      if (this.token) this.preloadIdeTools()
      // Only the bridge's own processes carry a control token; the catalog's
      // model probe runs agy without one, as real agy does without --ide-mcp-port.
      if (this.token && this.listsTools()) this.listAndWatch()
      const models = this.kit.initialAgyModel == null ? {} : { currentModelId: this.kit.initialAgyModel }
      // What agy offers this client in the session; unset, the session names none.
      if (this.offered()) models.availableModels = this.offered().map(([modelId, name]) => ({ modelId, name }))
      this.configOptions = Array.isArray(this.kit.sessionConfig) ? structuredClone(this.kit.sessionConfig) : null
      // A real signed-in agy takes ~3s to open a session (#1064).
      const sendNew = () => {
        // the tier agy acp names for the signed-in account (agy 1.5.18)
        this.respond(id, {
          sessionId: this.sessionId,
          models,
          ...(this.kit.sessionConfig !== undefined ? { configOptions: this.configOptions } : {}),
          ...(this.kit.sessionTier ? { _meta: { antigravity: { tier: this.kit.sessionTier } } } : {}),
        })
        this.preloadSessionMcp(method)
        if (Array.isArray(this.kit.availableCommands)) {
          this.send({
            method: "session/update",
            params: {
              sessionId: this.sessionId,
              update: { sessionUpdate: "available_commands_update", availableCommands: this.kit.availableCommands },
            },
          })
        }
      }
      const delay = (this.kit.sessionNewDelayMs || 0) + (this.booted ? 0 : this.kit.bootDelayMs || 0)
      this.booted = true
      if (delay) setTimeout(sendNew, delay)
      else sendNew()
    } else if (method === "session/close" && this.kit.sessionClose) {
      this.respond(id, {})
    } else if (method === "session/set_config_option" && Array.isArray(this.configOptions)) {
      this.kit.setConfigs.push({ configId: params.configId, value: params.value })
      const option = this.configOptions.find(item => item.id === params.configId)
      if (!option) {
        this.send({ id, error: { code: -32602, message: `Unknown config option: ${params.configId}` } })
      } else {
        option.currentValue = params.value
        this.respond(id, { configOptions: structuredClone(this.configOptions) })
      }
    } else if (method === "session/set_model") {
      this.kit.setModels.push(params.modelId)
      // agy whose account Google turned away offers no model: every one is unknown
      const err = typeof this.kit.setModelError === "function" ? this.kit.setModelError(params) : this.kit.setModelError
      if (err) this.send({ id, error: err })
      else this.respond(id, {})
    } else if (method === "session/prompt") {
      this.runPrompt(id, params)
    } else if (method === "session/cancel") {
      // 取消可能先于脚本进入等待到达，记下来，避免丢失。
      this.cancelPending = true
      for (const waiter of this.cancelWaiters.splice(0)) waiter()
    } else if (id !== undefined) {
      this.send({ id, error: { code: -32601, message: `fake agy does not serve ${method}` } })
    }
  }

  async runPrompt(id, params) {
    const index = this.kit.promptSerial++
    // whether agy had logged that this session's MCP servers failed to load
    this.kit.promptSessionMcp.push({ spawn: this.spawnIndex, failed: this.sessionMcpFailed })
    this.cancelPending = false
    const handler = this.kit.prompts[index] ?? this.kit.defaultPrompt
    if (typeof handler !== "function") {
      this.send({ id, error: { code: -32603, message: `fake agy has no script for prompt #${index + 1}` } })
      return
    }
    const agent = this.agentApi(params, index)
    try {
      const result = await handler(agent)
      await tick()
      this.respond(id, result ?? { stopReason: "end_turn" })
    } catch (error) {
      this.send({ id, error: { code: -32603, message: String(error?.message ?? error) } })
    }
  }

  update(update) {
    this.send({ method: "session/update", params: { sessionId: this.sessionId, update } })
  }

  // As mcp-server.mjs does: list the tools, and keep a watch open that
  // lists them again on each tools_changed the bridge pushes.
  listAndWatch({ listed = false } = {}) {
    this.toolsDropped = false
    if (!listed) this.list()
    if (this.watchSocket || this.kit.watchTools === false) return
    const socket = new FakeSocket()
    socket.write = (data) => {
      socket.written += data
      if (String(data).includes("tools_changed") && !this.child.closed && !this.toolsDropped) setImmediate(() => this.list())
      return true
    }
    this.watchSocket = socket
    this.kit.connectControl(socket, this.env)
    socket.emit("data", JSON.stringify({ token: this.token, kind: "watch" }) + "\n")
  }

  // What agy 1.6.1 does now and then once the account is signed in, with
  // nothing in its log: the new MCP session it begins has no ide-tools
  // server, and the old one is closed (kit.dropsTools({ spawn, method,
  // open }), GoldenLoaf12h on X). "deaf": its watch stays open a while, and
  // agy lists nothing on its word. "restarts": it starts the server anew,
  // which lists the tools and opens its watch a moment later.
  dropTools(how = true) {
    this.toolsDropped = true
    if (how === "deaf") return
    this.watchSocket?.close()
    this.watchSocket = null
    if (how !== "restarts") return
    this.toolsDropped = false
    this.list()
    setTimeout(() => this.listAndWatch({ listed: true }), 1000)
  }

  // kit.listings records, per agy, the tool names each tools/list returned.
  list() {
    return this.control({ kind: "list" }).then((reply) => {
      this.kit.listings.push({ spawn: this.spawnIndex, tools: (reply?.result?.tools || []).map((tool) => tool.name) })
      return reply
    })
  }

  control(message) {
    const socket = new FakeSocket()
    this.kit.connectControl(socket, this.env)
    socket.emit("data", JSON.stringify({ token: this.token, ...message }) + "\n")
    return socket.reply
  }

  agentApi(params, index) {
    const self = this
    return {
      index,
      prompt: params.prompt,
      sessionId: this.sessionId,
      cwd: this.cwd,
      env: this.env,
      requestPermission(toolCall, options) {
        return self.request("session/request_permission", {
          sessionId: self.sessionId,
          toolCall,
          options: options ?? [
            { optionId: "allow", name: "Allow once", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        })
      },
      get cancelPending() { return self.cancelPending },
      update(u) { self.update(u) },
      async text(text) { self.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }); await tick() },
      async thought(text) { self.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } }); await tick() },
      // 同一批调用在同一个同步块里投递，等价于 agy 并行发起；返回各自的 MCP 回包。
      tools(calls) {
        const replies = calls.map(([name, args]) => self.control({ kind: "call", name, arguments: args }))
        return Promise.all(replies)
      },
      async toolsAcrossTicks(calls) {
        const replies = []
        for (const [name, args] of calls) {
          await tick()
          replies.push(self.control({ kind: "call", name, arguments: args }))
        }
        return Promise.all(replies)
      },
      async tool(name, args) { return (await this.tools([[name, args]]))[0] },
      listTools() { return self.control({ kind: "list" }) },
      waitCancel() {
        if (self.cancelPending) return Promise.resolve()
        return new Promise((resolve) => self.cancelWaiters.push(resolve))
      },
    }
  }
}

class FakeSocket extends EventEmitter {
  constructor() {
    super()
    this.writable = true
    this.closed = false
    this.written = ""
    this.reply = new Promise((resolve) => { this.resolveReply = resolve })
  }

  setEncoding() { return this }
  write(data) { this.written += data; return true }

  end(data) {
    if (data) this.written += data
    this.writable = false
    const line = this.written.split("\n").find((item) => item.trim())
    this.resolveReply(line ? JSON.parse(line) : null)
    this.close()
  }

  destroy() {
    this.writable = false
    this.resolveReply(null)
    this.close()
  }

  close() {
    if (this.closed) return
    this.closed = true
    setImmediate(() => this.emit("close"))
  }
}

// ---------------------------------------------------------------- 模块装载

function builtinModule(name, overrides) {
  const real = require(name)
  // the rest is read from the real module when used, so a test that swaps
  // one of its functions (fs.renameSync) reaches the bridge with an
  // override beside it
  const exported = overrides
    ? new Proxy(real, { get: (target, key) => Object.hasOwn(overrides, key) ? overrides[key] : Reflect.get(target, key) })
    : real
  const names = [...new Set([...Object.keys({ ...real, ...overrides }).filter((key) => IDENTIFIER_RE.test(key)), "default"])]
  return new vm.SyntheticModule(names, function init() {
    for (const key of names) this.setExport(key, key === "default" ? exported : exported[key])
  }, { identifier: `${name}?agy-testkit` })
}

function sourceModule(file, extraSource, url, transform) {
  const original = fs.readFileSync(file, "utf8")
  const source = RUNTIME_PRELUDE + (transform ? transform(original) : original) + (extraSource || "")
  return new vm.SourceTextModule(source, {
    identifier: `${pathToFileURL(file).href}?agy-testkit=${++instanceSerial}`,
    initializeImportMeta(meta) { meta.url = url },
  })
}

// fs.promises whose access(file, X_OK) fails EACCES, as Linux's does on a
// noexec mount, for each file kit.noexec(file) names.
function noexecPromises(kit) {
  const real = fs.promises
  return new Proxy(real, {
    get(target, property) {
      if (property === "access") {
        return async (file, mode) => {
          if (mode & fs.constants.X_OK && kit.noexec?.(String(file))) {
            throw Object.assign(new Error(`EACCES: permission denied, access '${file}'`), { code: "EACCES" })
          }
          return target.access(file, mode)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

/**
 * 新建一个隔离的补丁模块实例。每个实例有自己的模块级状态（目录缓存、进程池）、
 * 自己的临时目录、受控时钟与假 agy。用完必须 await kit.dispose()。
 */
export async function createBridgeKit(options = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-bridge-test-"))
  const home = path.join(tmp, "home")
  const bin = path.join(tmp, "empty-bin")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(bin, { recursive: true })
  const clock = createClock(options.clockStart ?? Date.UTC(2026, 10, 4, 12, 0, 0))
  const timers = createTimers()
  const kit = {
    tmp,
    home,
    clock,
    timers,
    children: new Set(),
    modelsSpawns: [],
    acpSpawns: [],
    // the fake agy of each spawn, in the same order
    agents: [],
    otherSpawns: [],
    helpSpawns: [],
    topHelpSpawns: [],
    spawnSyncs: [],
    execFiles: [],
    modelsBehavior: options.modelsBehavior ?? { stdout: modelsOutput(BASE_MODEL_ROWS) },
    prompts: [],
    promptSerial: 0,
    defaultPrompt: null,
    availableCommands: options.availableCommands ?? null,
    sessionSerial: 0,
    initialAgyModel: options.initialAgyModel === undefined ? "gemini-3.8-flash-low" : options.initialAgyModel,
    offeredModels: options.offeredModels ?? null,
    sessionConfig: options.sessionConfig,
    sessionNewError: options.sessionNewError ?? null,
    sessionNewLog: options.sessionNewLog ?? "",
    sessionTier: options.sessionTier ?? null,
    setModelError: options.setModelError ?? null,
    sessionNewDelayMs: options.sessionNewDelayMs ?? 0,
    initializeDelayMs: options.initializeDelayMs ?? 0,
    initialized: 0,
    sessionResume: options.sessionResume ?? false,
    sessionResumeError: options.sessionResumeError ?? null,
    // agy 1.5.14 lists session/close, and boots its backend on a
    // process's first session/new only (~3s signed in; later ones ~10ms)
    sessionClose: options.sessionClose ?? false,
    promptImages: options.promptImages ?? false,
    bootDelayMs: options.bootDelayMs ?? 0,
    sessionMcp: options.sessionMcp === undefined ? { preloadMs: 0, failMs: null } : options.sessionMcp,
    sessionMcpOpens: 0,
    promptSessionMcp: [],
    appendable: options.appendable ?? false,
    listTools: options.listTools ?? true,
    watchTools: options.watchTools ?? true,
    dropsTools: options.dropsTools ?? null,
    ideTools: options.ideTools ?? null,
    listings: [],
    agentVersion: options.agentVersion ?? "1.5.19",
    setModels: [],
    setConfigs: [],
    acpLog: [],
    controlHandler: null,
    turns: [],
    env: null,
    module: null,
    noexec: options.noexec ?? null,
  }
  kit.agyPath = makeFakeAgy(tmp, "agy-a")
  kit.makeFakeAgy = (name) => makeFakeAgy(tmp, name)
  kit.env = {
    PATH: bin,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(tmp, "localappdata"),
    XDG_STATE_HOME: path.join(tmp, "state"),
    AGY_PATH: options.agyPath === undefined ? kit.agyPath : options.agyPath,
    // agy's stored sign-in is read only when a test says what it is
    // (options.storedSignIn, macOS keychain output or "missing")
    ...(options.storedSignIn === undefined ? { AGY_BRIDGE_STORED_SIGNIN: "skip" } : {}),
    // no spare agy unless a test asks: suites count spawns and ACP calls
    AGY_BRIDGE_SPARE: "0",
    // agy's preload of a session's MCP servers is waited for this long
    // (6s for real): a suite's sessions open in milliseconds
    AGY_BRIDGE_SESSION_MCP_MS: "20",
    ...(options.env || {}),
  }
  for (const [key, value] of Object.entries(kit.env)) {
    if (value === undefined || value === null) delete kit.env[key]
  }
  const fakeProcess = new Proxy(process, {
    get(target, property) {
      if (property === "env") return kit.env
      // Windows paths (nc.exe, taskkill) run on any test machine.
      if (property === "platform" && options.platform) return options.platform
      if (property === "execPath" && options.execPath) return options.execPath
      if (property === "versions" && options.versions) return options.versions
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const spawn = (file, args = [], opts = {}) => {
    // agy's own flags before the subcommand (--settings for `agy models`)
    const sub = args[0] === "--settings" ? args[2] : args[0]
    if (args[0] === "--help") {
      kit.topHelpSpawns.push({ file, args })
      const child = new FakeChild(kit, file, args)
      setImmediate(() => {
        if (options.topHelp) child.stderr.emit("data", options.topHelp)
        child.finish(0)
      })
      return child
    }
    if (options.onSignIn && (sub === "models" || (sub === "acp" && args.includes("--login")))) {
      const child = new FakeChild(kit, file, args)
      options.onSignIn(child, opts)
      return child
    }
    if (sub === "models") return spawnModels(kit, file, args)
    if (args[0] === "acp" && args.includes("--help")) {
      // agy's flag usage goes to stderr; an older agy doesn't list the flag
      kit.helpSpawns.push({ file, args })
      const child = new FakeChild(kit, file, args)
      setImmediate(() => {
        if (options.acpHelp) child.stderr.emit("data", options.acpHelp)
        child.finish(0)
      })
      return child
    }
    if (args[0] === "acp") {
      const child = new FakeChild(kit, file, args)
      kit.acpSpawns.push({ file, args, env: opts.env, cwd: opts.cwd, child })
      kit.agents.push(new FakeAgy(kit, child, opts))
      return child
    }
    kit.otherSpawns.push({ file, args, opts })
    const child = new FakeChild(kit, file, args)
    // onSpawn answers an exit code, or { code, stdout }
    const said = options.onSpawn ? options.onSpawn(file, args, opts) : 0
    const { code, stdout } = said && typeof said === "object" ? said : { code: said }
    if (stdout) setImmediate(() => child.stdout.emit("data", Buffer.from(stdout)))
    if (stdout) setImmediate(() => child.finish(code ?? 0))
    else child.finish(code ?? 0)
    return child
  }
  const spawnSync = (file, args = [], opts = {}) => {
    kit.spawnSyncs.push({ file, args, opts })
    return { status: 0, signal: null, stdout: "", stderr: "", pid: 0, output: [] }
  }
  // signin.mjs's keyring read; never the real keychain
  const execFile = (file, args = [], opts, callback) => {
    if (typeof opts === "function") callback = opts
    kit.execFiles.push({ file, args })
    // the keychains `security` searches (options.keychains, its output)
    if (args[0] === "list-keychains" && options.keychains !== undefined) {
      setImmediate(() => callback(null, options.keychains, ""))
      return
    }
    const stored = options.storedSignIn
    setImmediate(() => stored === "missing" || stored === undefined
      ? callback(Object.assign(new Error("not found (test)"), { code: 44 }), "", "")
      : callback(null, stored, ""))
  }
  // The control server: each one the bridge makes listens on a port of
  // its own (the first 45999), or the one it asks for unless a server or
  // kit.busyPorts holds it. An agy's MCP server connects to the port in its
  // environment, and reaches nothing once that server closed (#1766).
  kit.controlServers = []
  kit.busyPorts = new Set()
  let nextPort = 45999
  const listeningOn = (port) => kit.controlServers.find((server) => server.listening && server.port === port)
  class FakeServer extends EventEmitter {
    constructor(handler) {
      super()
      this.handler = handler
      this.listening = false
      this.port = 0
    }
    listen(port, _host, callback) {
      setImmediate(() => {
        if (port && (kit.busyPorts.has(port) || listeningOn(port))) {
          this.emit("error", Object.assign(new Error(`listen EADDRINUSE: address already in use 127.0.0.1:${port}`), { code: "EADDRINUSE" }))
          return
        }
        this.port = port || nextPort++
        this.listening = true
        kit.controlServers.push(this)
        callback()
      })
      return this
    }
    unref() { return this }
    close() {
      if (!this.listening) return this
      this.listening = false
      setImmediate(() => this.emit("close"))
      return this
    }
    address() { return this.listening ? { address: "127.0.0.1", family: "IPv4", port: this.port } : null }
  }
  // where the bridge's agy connect: the server on their port, or none
  kit.connectControl = (socket, env) => {
    const port = Number(env?.AGY_BRIDGE_CONTROL_PORT)
    const server = port ? listeningOn(port) : kit.controlServers.findLast((item) => item.listening)
    if (!server) {
      setImmediate(() => socket.destroy())
      return
    }
    server.handler(socket)
  }
  kit.controlServer = () => kit.controlServers.findLast((server) => server.listening) ?? null
  const overrides = {
    "node:child_process": { spawn, spawnSync, execFile },
    "node:net": {
      createServer(handler) {
        kit.controlHandler = handler
        return new FakeServer(handler)
      },
    },
    "node:os": { homedir: () => home, tmpdir: () => options.tmpdir ?? tmp },
    // kit.noexec(file): a file on a filesystem mounted noexec, which
    // access(X_OK) turns away (plugins#2135)
    "node:fs": { promises: noexecPromises(kit) },
  }
  const runtime = new vm.SyntheticModule(RUNTIME_NAMES, function init() {
    this.setExport("Date", clock.Date)
    this.setExport("setTimeout", timers.setTimeout)
    this.setExport("clearTimeout", timers.clearTimeout)
    this.setExport("setInterval", timers.setInterval)
    this.setExport("clearInterval", timers.clearInterval)
    this.setExport("process", fakeProcess)
  }, { identifier: RUNTIME_SPECIFIER })
  const cache = new Map([[RUNTIME_SPECIFIER, runtime]])
  const indexUrl = pathToFileURL(path.join(REPO_DIR, "index.mjs")).href
  const usageUrl = pathToFileURL(USAGE_FILE).href
  const modelIdsUrl = pathToFileURL(MODEL_IDS_FILE).href
  const platformUrl = pathToFileURL(PLATFORM_FILE).href
  const arrayItemsUrl = pathToFileURL(ARRAY_ITEMS_FILE).href
  const cloakUrl = pathToFileURL(CLOAK_FILE).href
  const loginUrl = pathToFileURL(LOGIN_FILE).href
  const re2Url = pathToFileURL(RE2_PATTERN_FILE).href
  const stepUsageUrl = pathToFileURL(STEP_USAGE_FILE).href
  const signinUrl = pathToFileURL(SIGNIN_FILE).href
  const toolSchemaUrl = pathToFileURL(TOOL_SCHEMA_FILE).href
  const toolBudgetUrl = pathToFileURL(TOOL_BUDGET_FILE).href
  const procUrl = pathToFileURL(PROC_FILE).href
  const installUrl = pathToFileURL(INSTALL_FILE).href
  const accountUrl = pathToFileURL(ACCOUNT_FILE).href
  const importUrl = pathToFileURL(IMPORT_FILE).href
  const documentsUrl = pathToFileURL(DOCUMENTS_FILE).href
  const imageUrl = pathToFileURL(IMAGE_FILE).href
  const oneshotAcpUrl = pathToFileURL(ONESHOT_ACP_FILE).href
  const gatewayFreeUrl = pathToFileURL(GATEWAY_FREE_FILE).href
  const defaultAgentUrl = pathToFileURL(DEFAULT_AGENT_FILE).href
  const agentSummaryUrl = pathToFileURL(AGENT_SUMMARY_FILE).href
  const hostedSearchUrl = pathToFileURL(HOSTED_SEARCH_FILE).href
  const linker = (specifier) => {
    const key = specifier.startsWith("node:") || specifier.startsWith("./") || specifier === RUNTIME_SPECIFIER
      ? specifier
      : `node:${specifier}`
    if (cache.has(key)) return cache.get(key)
    let module
    if (key === "./usage.mjs") module = sourceModule(USAGE_FILE, "", usageUrl)
    else if (key === "./model-ids.mjs") module = sourceModule(MODEL_IDS_FILE, "", modelIdsUrl)
    else if (key === "./platform.mjs") module = sourceModule(PLATFORM_FILE, "", platformUrl)
    else if (key === "./array-items.mjs") module = sourceModule(ARRAY_ITEMS_FILE, "", arrayItemsUrl)
    else if (key === "./cloak.mjs") module = sourceModule(CLOAK_FILE, "", cloakUrl)
    else if (key === "./login.mjs") module = sourceModule(LOGIN_FILE, "", loginUrl)
    else if (key === "./re2-pattern.mjs") module = sourceModule(RE2_PATTERN_FILE, "", re2Url)
    else if (key === "./step-usage.mjs") module = sourceModule(STEP_USAGE_FILE, "", stepUsageUrl)
    else if (key === "./signin.mjs") module = sourceModule(SIGNIN_FILE, "", signinUrl)
    else if (key === "./tool-schema.mjs") module = sourceModule(TOOL_SCHEMA_FILE, "", toolSchemaUrl)
    else if (key === "./tool-budget.mjs") module = sourceModule(TOOL_BUDGET_FILE, "", toolBudgetUrl)
    else if (key === "./proc.mjs") module = sourceModule(PROC_FILE, "", procUrl)
    else if (key === "./install.mjs") module = sourceModule(INSTALL_FILE, "", installUrl)
    else if (key === "./account.mjs") module = sourceModule(ACCOUNT_FILE, "", accountUrl)
    else if (key === "./import.mjs") module = sourceModule(IMPORT_FILE, "", importUrl)
    else if (key === "./documents.mjs") module = sourceModule(DOCUMENTS_FILE, "", documentsUrl)
    else if (key === "./spilled.mjs") {
      const file = path.join(REPO_DIR, "spilled.mjs")
      module = sourceModule(file, "", pathToFileURL(file).href)
    }
    else if (key === "./image.mjs") module = sourceModule(IMAGE_FILE, "", imageUrl)
    else if (key === "./oneshot-acp.mjs") module = sourceModule(ONESHOT_ACP_FILE, "", oneshotAcpUrl)
    else if (key === "./gateway-free.mjs") module = sourceModule(GATEWAY_FREE_FILE, "", gatewayFreeUrl)
    else if (key === "./default-agent.mjs") module = sourceModule(DEFAULT_AGENT_FILE, "", defaultAgentUrl)
    else if (key === "./agent-summary.mjs") module = sourceModule(AGENT_SUMMARY_FILE, "", agentSummaryUrl)
    else if (key === "./hosted-search.mjs") module = sourceModule(HOSTED_SEARCH_FILE, "", hostedSearchUrl)
    else if (key === "./history-gc.mjs") module = sourceModule(HISTORY_GC_FILE, "", pathToFileURL(HISTORY_GC_FILE).href)
    else if (key === "./agy-version.mjs") {
      const file = path.join(REPO_DIR, "agy-version.mjs")
      module = sourceModule(file, "", pathToFileURL(file).href)
    }
    else if (key === "./tempdirs.mjs") {
      const file = path.join(REPO_DIR, "tempdirs.mjs")
      module = sourceModule(file, "", pathToFileURL(file).href)
    }
    else if (key === "./unc.mjs") {
      const file = path.join(REPO_DIR, "unc.mjs")
      module = sourceModule(file, "", pathToFileURL(file).href)
    } else if (key.startsWith("node:")) module = builtinModule(key, overrides[key])
    else throw new Error(`testkit: 未登记的依赖 ${specifier}`)
    cache.set(key, module)
    return module
  }
  const root = sourceModule(options.indexPath || INDEX_FILE, TEST_EXPORTS, indexUrl, options.indexTransform)
  await root.link(linker)
  await root.evaluate()
  const ns = root.namespace
  kit.module = ns
  // 只做观察：记下每个真实 Turn 实例，便于核对原始 ACP 累计对象，不改其行为。
  const Turn = ns.__agyTestTurn
  const originalRegister = Turn.prototype.registerResponse
  Turn.prototype.registerResponse = function registerResponseSpy(...args) {
    if (!kit.turns.includes(this)) kit.turns.push(this)
    return originalRegister.apply(this, args)
  }
  kit.plugin = await ns.AntigravityBridgePlugin(options.pluginInput, options.pluginOptions)
  kit.loaded = await kit.plugin.auth.loader()

  // ctx as magpie's host gives it; { refresh: true } is the user refreshing
  // the list (kit.refresh)
  kit.models = (ctx) => kit.plugin.provider.models(undefined, ctx)
  kit.refresh = () => kit.models({ refresh: true })
  kit.fetch = (url, init) => kit.loaded.fetch(url, init)
  kit.request = (body, init = {}) => kit.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(body), ...init })
  kit.countTokens = async (body) => {
    const response = await kit.fetch(COUNT_TOKENS_URL, { method: "POST", body: JSON.stringify(body) })
    if (response.status !== 200) throw new Error(`count_tokens ${response.status}: ${await response.text()}`)
    return (await response.json()).input_tokens
  }
  kit.finishChildren = async () => {
    for (const child of [...kit.children]) child.kill("SIGKILL")
    await tick()
    await tick()
  }
  kit.dispose = async () => {
    Turn.prototype.registerResponse = originalRegister
    for (const proc of [...(ns.__agyTestAllProcs || [])]) {
      await proc.stop().catch(() => {})
    }
    await kit.finishChildren()
    // the sessions written down (history-gc.mjs) land before tmp goes
    await ns.madeSessionsSettled?.()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  return kit
}

function makeFakeAgy(tmp, name) {
  const dir = path.join(tmp, "agy-bin", name)
  fs.mkdirSync(dir, { recursive: true })
  // Windows discovery (platform.mjs agyCandidates) only considers agy.exe/.cmd/.bat;
  // the fake spawn never executes the file, so its content does not matter.
  const file = path.join(dir, process.platform === "win32" ? "agy.exe" : "agy")
  fs.writeFileSync(file, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
  return file
}

// ---------------------------------------------------------------- 客户端侧

/** 解析一次 SSE 响应：内容块、最终 usage、stop_reason 与原始事件。 */
export async function readSse(response) {
  if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
  const text = await response.text()
  const events = []
  for (const frame of text.split("\n\n")) {
    if (!frame.trim()) continue
    let event = ""
    let data = ""
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("data:")) data += line.slice(5).trim()
    }
    if (data) events.push({ event, data: JSON.parse(data) })
  }
  const blocks = new Map()
  const content = []
  let usage = null
  let stopReason = null
  let model = null
  let error = null
  for (const { event, data } of events) {
    if (event === "message_start") model = data.message?.model ?? null
    else if (event === "content_block_start") blocks.set(data.index, { ...data.content_block, json: "" })
    else if (event === "content_block_delta") {
      const block = blocks.get(data.index)
      if (data.delta.type === "text_delta") block.text += data.delta.text
      else if (data.delta.type === "thinking_delta") block.thinking += data.delta.thinking
      else if (data.delta.type === "signature_delta") block.signature = data.delta.signature
      else if (data.delta.type === "input_json_delta") block.json += data.delta.partial_json
    } else if (event === "content_block_stop") {
      const block = blocks.get(data.index)
      blocks.delete(data.index)
      if (block.type === "tool_use" || block.type === "server_tool_use") block.input = block.json ? JSON.parse(block.json) : {}
      delete block.json
      content.push(block)
    } else if (event === "message_delta") {
      usage = data.usage ?? null
      stopReason = data.delta?.stop_reason ?? null
    } else if (event === "error") {
      error = data.error
    }
  }
  return { events, content, usage, stopReason, model, error }
}

/** stream:false 的 JSON 响应，整理成与 readSse 相同的形状。 */
export async function readJson(response) {
  if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
  const message = await response.json()
  return { content: message.content, usage: message.usage, stopReason: message.stop_reason, model: message.model, error: null }
}

export function usageTotal(usage) {
  return usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
}

/** 把一次响应接成下一轮请求：追加 assistant 原样内容与对应的 tool_result。 */
export function continueWithToolResults(body, parsed, resultFor = (block, index) => `result ${index} for ${block.name}`) {
  const toolUses = parsed.content.filter((block) => block.type === "tool_use")
  const assistant = parsed.content.map((block) => block.type === "tool_use"
    ? { type: "tool_use", id: block.id, name: block.name, input: block.input }
    : block.type === "thinking"
      ? { type: "thinking", thinking: block.thinking, signature: block.signature }
      : { type: "text", text: block.text })
  return {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: assistant },
      {
        role: "user",
        content: toolUses.map((block, index) => ({
          type: "tool_result",
          tool_use_id: block.id,
          content: resultFor(block, index),
        })),
      },
    ],
  }
}

export const READ_TOOL = {
  name: "Read",
  description: "Read a file from the local filesystem.",
  input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
}

export function baseBody(overrides = {}) {
  return {
    model: "agy-cli/gemini-4-argon[1m]",
    max_tokens: 4096,
    stream: true,
    system: "You are a test agent.",
    messages: [{ role: "user", content: "start the task" }],
    tools: [READ_TOOL],
    ...overrides,
  }
}

/** 调整 system 长度，使真实 estimateInputTokens(body)（经 count_tokens 入口）等于目标值。 */
export async function padBodyToTokens(kit, body, target) {
  const base = await kit.countTokens({ ...body, system: "" })
  if (base >= target) throw new Error(`夹具基础体积 ${base} 已超过目标 ${target}`)
  const unit = "context padding line for the agy bridge usage fixture. "
  const needed = (target - base) * 4
  const system = unit.repeat(Math.ceil(needed / unit.length)).slice(0, needed)
  const padded = { ...body, system }
  const actual = await kit.countTokens(padded)
  if (actual !== target) throw new Error(`夹具估算 ${actual} 未命中目标 ${target}`)
  return padded
}
