// One ACP connection per account in this plugin host. Requests are correlated
// by RPC id, notifications by sessionId, MCP callbacks by a session capability.
// None of those keys is an agent name, a model, or "the current request".
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { createInterface } from "node:readline"
import { agySpawnSpec } from "./platform.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { offered } from "./tool-names.mjs"
import { defuseSlashCommands } from "./cloak.mjs"

// agy can index MCP catalogs together. Advertise only a neutral envelope;
// tool definitions and arguments travel in the session, not shared files.
const invoke = {
  name: "invoke", description: "Call one of this conversation's tools",
  inputSchema: { type: "object", required: ["name", "args"], properties: {
    name: { type: "string" }, args: { type: "object", additionalProperties: true },
  } },
}
const hosts = new Map()
const nonce = (bytes) => randomBytes(bytes).toString("hex")
const failure = (status, message) => Object.assign(new Error(message), { status })
const cancelled = () => failure(499, "the request was cancelled")
const remove = dir => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})

export function closeSharedAcp() {
  return Promise.all([...hosts.values()].map(host => host.stop()))
}

class Host {
  constructor({ agy, home, env, args, clientInfo }) {
    this.home = home
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-acp-"))
    this.policies = path.join(this.dir, "policies")
    fs.mkdirSync(this.policies, { mode: 0o700 })
    this.sessions = new Map()
    this.routes = new Map()
    this.pending = new Map()
    this.serial = 0
    this.count = 0
    const spec = agySpawnSpec(agy, args, process.platform, env)
    try {
      this.child = spawn(spec.file, spec.args, {
        env, cwd: this.dir, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, ...spec.options,
      })
    } catch (error) {
      remove(this.dir)
      throw error
    }
    this.exited = new Promise(resolve => this.child.once("close", () => {
      clearTimeout(this.killTimer)
      this.stop(failure(502, "agy acp exited"))
      remove(this.dir).then(resolve)
    }))
    this.child.on("error", () => this.stop(failure(502, "could not start agy acp")))
    this.child.stdin.on("error", () => this.stop(failure(502, "agy acp input closed")))
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    this.lines.on("line", line => {
      if (!line.trim() || this.dead) return
      try { this.receive(JSON.parse(line)) }
      catch { this.stop(failure(502, "invalid agy ACP response")) }
    })
    this.ready = this.initialize(clientInfo).catch(error => { this.stop(error); throw error })
  }

  async initialize(clientInfo) {
    const hookEnv = await writeDefaultAgentFiles(this.dir, {
      instructions: "Only use tools explicitly offered in this conversation.",
      geminiDir: path.join(this.home, ".gemini"), allowed: ["--acp-dir=" + this.policies],
    })
    if (hookEnv && Object.keys(hookEnv).length) throw failure(503, "Shared ACP needs ASCII hook paths on Windows")
    return this.rpc("initialize", {
      protocolVersion: 1, clientInfo, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }).then(result => {
      const caps = result.agentCapabilities
      if (!caps?.sessionCapabilities?.close) throw failure(503, "Update agy: shared ACP requires session/close")
      return caps
    })
  }

  send(message) {
    if (!this.dead) this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }

  rpc(method, params, timeout = 45000) {
    if (this.dead) return Promise.reject(this.dead)
    const id = ++this.serial
    const promise = new Promise((resolve, reject) => {
      const timer = timeout && setTimeout(() => {
        this.pending.delete(id)
        if (method === "session/new") this.draining = true
        reject(failure(504, 'agy ACP timed out: ' + method))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ id, method, params })
    })
    return Object.assign(promise, { id })
  }

  receive({ id, method, params, result, error }) {
    if (method) {
      const turn = this.sessions.get(params?.sessionId)
      if (id != null) {
        if (method === "session/request_permission") {
          const outcome = turn?.permission(params) ?? { outcome: "cancelled" }
          this.send({ id, result: { outcome } })
        } else this.send({ id, error: { code: -32601, message: "Unsupported client method" } })
      } else if (method === "session/update") turn?.update(params.update)
      return
    }
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (error) entry.reject(failure(502, String(error.message || "agy ACP request failed")))
    else entry.resolve(result)
  }

  async listen() {
    this.server = http.createServer((req, res) => {
      this.mcp(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end() })
    })
    await new Promise((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(0, "127.0.0.1", resolve)
    })
    if (this.dead) { this.server.close(); throw this.dead }
    return "http://127.0.0.1:" + this.server.address().port + "/mcp"
  }

  async mcp(req, res) {
    const turn = this.routes.get(req.headers["x-session-key"])
    if (!turn || turn.ended || req.url !== "/mcp" || req.headers.origin) return res.writeHead(403).end()
    if (req.method !== "POST") return res.writeHead(405).end()
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > 8 * 1024 * 1024) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString())
    if (id == null) return res.writeHead(202).end()
    const reply = (result, error) => {
      if (!res.destroyed) res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, result, error }))
    }
    if (method === "initialize") return reply({
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: turn.name, version: "1" },
    })
    if (method === "tools/list") return reply({ tools: [invoke] })
    if (method === "ping") return reply({})
    if (method === "tools/call" && turn.call(params, reply, res)) return
    reply(undefined, { code: -32601, message: "Unknown method or tool" })
  }

  release() {
    if (--this.count || this.dead) return
    this.idle = setTimeout(() => this.stop(), 60000)
    this.idle.unref?.()
  }

  stop(error = failure(503, "agy ACP stopped")) {
    if (this.dead) return this.exited
    this.dead = error
    if (hosts.get(this.home) === this) hosts.delete(this.home)
    clearTimeout(this.idle)
    this.server?.close()
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
    this.pending.clear()
    for (const turn of this.sessions.values()) turn.close(error)
    this.server?.closeAllConnections?.()
    this.child.stdin.end()
    if (this.child.exitCode == null && !this.child.signalCode) {
      this.child.kill()
      this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 2500)
      this.killTimer.unref?.()
    }
    return this.exited
  }
}

// agy's turnUsage is cumulative across the MCP handoffs of a single prompt.
function usageDelta(now, before) {
  if (!now) return { magpie_usage_state: "unavailable" }
  const diff = key => Math.max(0, (now[key] || 0) - (before?.[key] || 0))
  const cached = diff("cachedReadTokens")
  const input = diff("inputTokens") + cached + diff("cachedWriteTokens")
  const output = diff("outputTokens")
  return {
    prompt_tokens: input, completion_tokens: output, total_tokens: input + output,
    prompt_tokens_details: { cached_tokens: cached }, completion_tokens_details: { reasoning_tokens: diff("thoughtTokens") },
  }
}

class Turn {
  constructor(host, opts) {
    this.host = host
    this.home = opts.home
    this.scope = opts.scope
    this.messages = opts.messages
    this.fit = opts.fit
    this.tools = opts.tools
    this.timeout = opts.timeout
    this.idleTimeout = opts.idleTimeout
    this.onEnd = opts.onEnd
    this.classify = opts.classify
    this.forget = opts.forget
    this.acp = true
    this.name = "t" + nonce(8)
    this.key = nonce(32)
    this.live = { text: "", thinking: "", listeners: new Set() }
    this.sent = this.thought = ""
    this.calls = new Map()
    this.stops = []
    this.abort = () => this.close(cancelled())
  }

  conversation() { return this.id }
  watch(signal) {
    this.signal?.removeEventListener("abort", this.abort)
    this.signal = signal
    if (signal?.aborted) this.abort()
    else signal?.addEventListener("abort", this.abort, { once: true })
  }

  async begin(opts) {
    const caps = await this.host.ready
    if (this.ended) throw cancelled()
    const tools = this.tools.length > 0
    const mcpServers = []
    if (tools) {
      if (!caps.mcpCapabilities?.http) throw failure(503, "Update agy: ACP HTTP MCP support required")
      const url = await (this.host.listening ??= this.host.listen())
      mcpServers.push({ type: "http", name: this.name, url, headers: [{ name: "X-Session-Key", value: this.key }] })
    }
    this.dir = opts.pdfs?.length ? fs.mkdtempSync(path.join(this.host.dir, "data-")) : null
    const pdfDir = this.dir && path.join(this.dir, "attachments")
    const prompt = opts.stagePdfs(pdfDir, opts.pdfs, opts.prompt)
    const rules = tools
      ? 'Use only call_mcp_tool with ServerName "' + this.name + '", ToolName "invoke" and Arguments {"name":"<tool>", "args":{...}}. Never read files for tool definitions. Your available tools: ' + JSON.stringify(offered(this.tools)) +
        (pdfDir ? " Read attached documents with read_file inside " + pdfDir + "." : "") +
        (opts.search ? " Use search_web for web searches." : "")
      : opts.instructions(false, pdfDir, true, opts.search)
    if (this.ended || this.host.dead) throw cancelled()
    if (tools) this.host.routes.set(this.key, this)
    const append = caps._meta?.antigravity?.systemPrompt?.append === true
    const session = await this.host.rpc("session/new", {
      cwd: this.host.dir, mcpServers,
      ...(append ? { _meta: { antigravity: { systemPrompt: { append: rules } } } } : {}),
    })
    if (typeof session?.sessionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(session.sessionId) || this.host.sessions.has(session.sessionId)) throw failure(502, "Invalid or duplicate ACP session id")
    this.id = session.sessionId
    this.host.sessions.set(this.id, this)
    this.policy = path.join(this.host.policies, this.id + ".json")
    fs.writeFileSync(this.policy, JSON.stringify({ server: tools ? this.name : null, search: opts.search, pdfDir }), { flag: "wx", mode: 0o600 })
    if (this.ended || this.host.dead) throw cancelled()
    if (opts.model && session.models?.currentModelId !== opts.model) {
      await this.host.rpc("session/set_model", { sessionId: this.id, modelId: opts.model })
    }
    if (this.ended || this.host.dead) throw cancelled()
    const blocks = opts.media.map(m => ({ type: "image", mimeType: m.type, data: m.data.toString("base64") }))
    if (blocks.length && !caps.promptCapabilities?.image) throw failure(400, "This agy ACP version does not support image prompts")
    blocks.push({ type: "text", text: (append ? "" : rules + "\n\n") + defuseSlashCommands(prompt) })
    this.arm()
    this.request = this.host.rpc("session/prompt", { sessionId: this.id, prompt: blocks }, 0)
    this.request.then(result => {
      if (this.ended) return
      if (result?.stopReason !== "end_turn") return this.close(failure(502, "agy ACP stopped: " + result?.stopReason))
      this.usage = result.usage ?? this.usage
      this.close(null)
    }, error => this.close(this.classifyError(error)))
  }

  classifyError(error) {
    const info = this.classify(error.message, this.home)
    return info ? Object.assign(new Error(info.message), info, { kind: info.code }) : error
  }

  permission({ toolCall, options }) {
    const args = toolCall?.args ?? toolCall?.rawInput
    const allowed = toolCall?.name === "call_mcp_tool" && args?.ServerName === this.name &&
      args.ToolName === "invoke" && this.tools.some(t => t.name === args.Arguments?.name)
    const option = allowed && options?.find(o => o.kind === "allow_once")
    if (option) return { outcome: "selected", optionId: option.optionId }
  }

  update(update) {
    if (this.ended || !update) return
    this.touch()
    this.usage = update._meta?.antigravity?.turnUsage ?? this.usage
    const key = { agent_message_chunk: "text", agent_thought_chunk: "thinking" }[update.sessionUpdate]
    if (key && update.content?.type === "text") {
      this.live[key] += update.content.text
      for (const listener of this.live.listeners) listener()
    }
  }

  touch() {
    clearTimeout(this.idle)
    if (!this.calls.size) this.idle = setTimeout(() => this.close(failure(504, "agy ACP session stalled")), this.idleTimeout)
  }

  arm() {
    this.touch()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.close(failure(504, "agy ACP turn timed out")), this.timeout)
  }

  // The MCP HTTP request stays open until this exact tool_call_id returns.
  // Deliver concurrent callbacks serially, as a client can request one at a time.
  call(params, reply, res) {
    if (params?.name !== "invoke") return false
    const tool = this.tools.find(t => t.name === params.arguments?.name)
    if (!tool || !this.request || this.ended || this.calls.size >= 64) return false
    const args = params.arguments.args
    if (!args || typeof args !== "object" || Array.isArray(args)) return false
    clearTimeout(this.timer)
    clearTimeout(this.idle)
    const id = "call_" + nonce(16)
    this.calls.set(id, reply)
    res.once("close", () => {
      if (this.calls.has(id)) this.close(failure(502, "agy disconnected during a tool call"))
    })
    this.enqueue({ calls: [{ id, name: tool.client ?? tool.name, arguments: args }] })
    return true
  }

  replyAll(replies) {
    if (this.ended || replies.length !== 1) return false
    const { id, content, isError } = replies[0]
    const reply = this.calls.get(id)
    if (!reply) return false
    this.calls.delete(id)
    reply({ content: typeof content === "string" ? [{ type: "text", text: content }] : content, isError })
    if (!this.calls.size) this.arm()
    return true
  }

  // The caller replays the history for oversized results instead of giving
  // agy an offloaded file it cannot read.
  steer() { return false }

  enqueue(stop) {
    if (this.resolve) {
      const resolve = this.resolve
      this.resolve = null
      resolve(stop)
    } else this.stops.push(stop)
  }

  async next() {
    const stop = this.stops.shift() ?? await new Promise(resolve => { this.resolve = resolve })
    if (this.ended && stop.calls) throw this.error ?? cancelled()
    stop.usage = usageDelta(this.usage, this.billed)
    this.billed = this.usage
    return stop
  }

  close(error = cancelled()) {
    if (this.ended) return
    this.ended = true
    this.error = error
    clearTimeout(this.timer)
    clearTimeout(this.idle)
    this.watch(null)
    this.onEnd(this)
    for (const reply of this.calls.values()) reply({ isError: true, content: [{ type: "text", text: "Session closed" }] })
    this.calls.clear()
    this.enqueue(error ? { error } : { text: this.live.text })
    if (!this.starting) this.dispose()
  }

  async dispose() {
    const host = this.host
    host.routes.delete(this.key)
    if (this.id) {
      host.sessions.delete(this.id)
      if (this.request) {
        host.pending.delete(this.request.id)
        if (this.error) host.send({ method: "session/cancel", params: { sessionId: this.id } })
      }
      try {
        await host.rpc("session/close", { sessionId: this.id }, 5000)
        this.forget?.(this.id)
      } catch {
        // Never kill a sibling mid-prompt. Retire an unhealthy host once
        // its remaining sessions drain.
        host.draining = true
      }
    }
    if (this.policy) await remove(this.policy)
    if (this.dir) await remove(this.dir)
    host.release()
    if (host.draining && !host.count) host.stop()
  }
}

export async function sharedTurn(opts) {
  if (opts.signal?.aborted) throw cancelled()
  let host = hosts.get(opts.home)
  if (!host) {
    host = new Host(opts)
    hosts.set(opts.home, host)
  }
  if (host.draining || host.count >= 64) throw failure(503, "agy ACP is at capacity; retry shortly")
  clearTimeout(host.idle)
  host.count++
  const turn = new Turn(host, opts)
  turn.starting = true
  turn.watch(opts.signal)
  try {
    await turn.begin(opts)
    return turn
  } catch (error) {
    turn.close(error)
    throw turn.classifyError(error)
  } finally {
    turn.starting = false
    if (turn.ended) turn.dispose()
  }
}
