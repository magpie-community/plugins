// The bridge between Anthropic Messages requests and vibe-acp sessions.
//
// Each conversation runs in a vibe-acp of its own, started with the
// account's key (MISTRAL_API_KEY) and the plugin's own VIBE_HOME, so every
// model call is Vibe's own: Vibe's harness, prompt, tools and attribution,
// counted against the plan's Vibe allowance. The client's tools reach Vibe
// as an MCP server (mcp-server.mjs) that relays to this process. Vibe runs
// MCP tools in code mode only (tools.mcp_host.<name>() inside a
// run_typescript program), and asks before it runs one when the session's
// mode is "ask". That question is where a tool call leaves Vibe: it is
// held, the HTTP response ends with the call as a tool_use, and the next
// request, which carries the client's tool_result, answers it (allow
// once), so the program's call gets that result and the same Vibe turn
// goes on into the new response. If the tool list changes, a new Vibe
// process gets the new list and the client's history, including the result.
// Vibe pauses a program's time budget while it waits for an approval,
// so a slow tool doesn't end it.
//
// A request whose history Vibe has (the turn it answered, then the user's
// new message) is prompted with the new message alone; any other starts
// the conversation's session over, prompted with the whole conversation
// rendered as text. Starting over rewinds the session to before its first
// message rather than opening another, so it keeps its id, which Vibe
// sends as x-affinity, and with it Mistral's prompt cache: a client that
// asks the same way again and again (Claude Code's auto mode classifier,
// a request every few seconds with the same rules and a transcript that
// grows in the middle, never a reply to the last) reads all that is the
// same from the cache, not only Vibe's own system prompt.
//
// Which conversation a request is of is the client's session when it
// names one (X-Magpie-Session, with its subagent and the system prompt),
// whatever the first message is; else the system prompt and the first
// message. Requests of one session and system prompt that aren't one
// conversation share those sessions (Bridge.#pick): a side request made
// from the history (Claude Code's prompt suggestion, memory extraction,
// /btw) goes on in the main conversation's session, which is rewound to
// before it when the main conversation's next message comes, so that
// message is prompted alone.
//
// Each response reports the tokens of Vibe's model calls since the one
// before it, read from the usage_update Vibe sends after each call (its
// session's running totals), so a response that ends with tool calls has
// its calls' input, output and cache too, and the turn's last response
// only what is left of the turn's.
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { randomBytes } from "node:crypto"
import { AcpConnection, AcpError, spawnAcp } from "./acp.mjs"
import {
  Writer, jsonError, conversationKey, freshPrompt, hash, hashMessages, nextPrompt, openingOf, prefixHashes, toolsOf, blocksOf,
} from "./anthropic.mjs"
import { command, oldVibeError, vibeTooOld } from "./platform.mjs"

const MCP_SERVER = fileURLToPath(new URL("./mcp-server.mjs", import.meta.url))
const MCP_PREFIX = "mcp_host."
const DISABLED_LOG_PREFIX = "vibe-session-logging-disabled-"
const RUN_DIR_RE = /^p(\d+)-/

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== "ESRCH"
  }
}

// sweepDisabledLogs removes vibe-session-logging-disabled-* directories
// vibe-acp leaves in TMPDIR after session/close while leaving any other
// entries (such as a bundled runtime's extracted files) alone.
function sweepDisabledLogs(dir) {
  if (!dir) return
  let names
  try { names = fs.readdirSync(dir) } catch { return }
  for (const name of names) {
    if (!name.startsWith(DISABLED_LOG_PREFIX)) continue
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }) } catch {}
  }
}

// sweepStaleRuns removes per-process scratch folders left behind in tmpRoot
// by an earlier host process that exited ungracefully (e.g. SIGKILL / OOM).
function sweepStaleRuns(root) {
  if (!root) return
  let names
  try { names = fs.readdirSync(root) } catch { return }
  for (const name of names) {
    const m = RUN_DIR_RE.exec(name)
    if (!m) continue
    const pid = Number(m[1])
    if (pid === process.pid || pidAlive(pid)) continue
    try { fs.rmSync(path.join(root, name), { recursive: true, force: true }) } catch {}
  }
}

const num = (v, d) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : d
}

// acpFailure is how a vibe-acp error is answered: Vibe's own codes
// (vibe/acp/exceptions.py) as HTTP statuses a client knows.
export function acpFailure(error) {
  if (!(error instanceof AcpError)) {
    return { status: 502, message: `Mistral Vibe: ${error?.message || error}` }
  }
  const data = error.data && typeof error.data === "object" ? error.data : {}
  switch (error.code) {
    case -32000:
      return { status: 401, message: "Mistral refused the Vibe key: sign in again", headers: { "X-Magpie-Sign-In": "expired" }, noRetry: true }
    case -31001: {
      if (data.reason !== "usage_limit") return { status: 429, message: error.message || "Mistral's rate limit was reached" }
      const reset = Date.parse(data.resetAt || "")
      const secs = Number.isFinite(reset) ? Math.max(1, Math.ceil((reset - Date.now()) / 1000)) : 0
      return {
        status: 429,
        message: error.message || "You're out of Vibe allowance.",
        headers: secs ? { "retry-after": String(secs) } : {},
        noRetry: true,
      }
    }
    case -31002:
      return { status: 400, message: `Mistral Vibe: ${error.message}`, noRetry: true }
    case -31004:
      return { status: 400, message: `prompt is too long: ${error.message}`, noRetry: true }
    case -31003:
    case -31005:
    case -31007:
    case -31008:
    case -32602:
      return { status: 400, message: `Mistral Vibe: ${error.message}`, noRetry: true }
    default:
      return { status: 502, message: `Mistral Vibe: ${error.message}` }
  }
}

function argsKey(args) {
  const sort = (v) => Array.isArray(v) ? v.map(sort)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v
  return JSON.stringify(sort(args ?? {}))
}

// mcpContent is a tool_result's content as MCP's.
function mcpContent(block) {
  const out = []
  for (const c of blocksOf(block?.content)) {
    if (c.type === "text") out.push({ type: "text", text: String(c.text ?? "") })
    else if (c.type === "image" && c.source?.type === "base64") out.push({ type: "image", data: c.source.data, mimeType: c.source.media_type || "image/png" })
  }
  if (!out.length) out.push({ type: "text", text: "" })
  return { content: out, isError: block?.is_error === true }
}

// METERED are the counts a session's usage_update keeps running totals of
// (vibe/acp/agent.py _send_usage_update: stats.session_prompt_tokens,
// session_completion_tokens, session_cached_tokens), by the names the
// Writer takes.
const METERED = { input: "promptTokens", output: "completionTokens", cachedRead: "cachedTokens" }
const ZERO = () => ({ input: 0, output: 0, cachedRead: 0 })
const count = (v) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0

// MARKS is how many of a session's latest prompts a request can go back
// to, and POOL how many sessions a conversation key keeps for requests
// that start over with another conversation (Bridge.handle).
const MARKS = 8
const POOL = 3

const ALLOW = (p) => ({ outcome: { outcome: "selected", optionId: (p.options || []).find((o) => o.kind === "allow_once")?.optionId ?? "allow_once" } })
const REJECT = (p) => ({ outcome: { outcome: "selected", optionId: (p.options || []).find((o) => o.kind === "reject_once")?.optionId ?? "reject_once" } })
const CANCELLED = { outcome: { outcome: "cancelled" } }

// Starting holds a conversation while its vibe-acp starts and its session
// opens, so a request that comes in meanwhile goes to another. It answers
// everything a Turn is asked (Conv's onExit, onNotify, onRequest and
// control socket, Bridge.close) without throwing. It has no response of
// its own: when vibe-acp exits, its connection rejects the step handle()
// was waiting on, and handle()'s catch answers the request (#2116).
class Starting {
  constructor() {
    this.waiting = false
    this.done = false
    this.sessionId = null
  }

  fail() {}

  cancel() {}

  onUpdate() {}

  permission(p) {
    return REJECT(p)
  }

  control() {
    return { error: "no turn is running" }
  }
}

// Turn is one session/prompt, from the request that started it to its
// end, over as many HTTP responses as it yields tool calls.
class Turn {
  constructor(bridge, conv, sessionId, writer, messages, tools) {
    this.bridge = bridge
    this.conv = conv
    this.sessionId = sessionId
    this.sink = writer
    this.messages = messages
    this.tools = tools
    this.calls = new Map() // Vibe's toolCallId → {safe, name, input, state, toolUseId}
    this.held = new Map() // toolCallId → the held permission's answer
    this.results = new Map() // toolCallId → the client's result, not run yet
    this.ready = [] // allowed calls whose control call hasn't come: {safe, args, result}
    this.waiters = [] // control calls with no result yet: {safe, args, resolve}
    this.buffer = [] // what Vibe said while no response was open
    this.done = false
    this.yieldTimer = null
    this.waitTimer = null
    this.nonce = randomBytes(4).toString("hex")
    // the session's totals when the turn began, what Vibe's own usage for
    // the turn (session/prompt's) is counted from
    this.base = { ...conv.billed }
  }

  emit(kind, ...args) {
    if (this.done && kind !== "end" && kind !== "fail") return
    if (!this.sink || this.sink.finished) {
      this.buffer.push([kind, args])
      return
    }
    this.sink[kind](...args)
  }

  // attach gives the turn a response, with what Vibe said while none was
  // open. Calls yielded then end it at once: the turn waits on their
  // results again, as it does after any response it ends with calls.
  attach(writer) {
    this.sink = writer
    clearTimeout(this.waitTimer)
    const pending = this.buffer
    this.buffer = []
    for (const [kind, args] of pending) writer[kind](...args)
    if (writer.finished && !this.done) this.#wait()
  }

  onUpdate(u) {
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        if (u.content?.type === "text") this.emit("text", String(u.content.text ?? ""))
        break
      case "agent_thought_chunk":
        if (u.content?.type === "text") this.emit("thinking", String(u.content.text ?? ""))
        break
      case "tool_call": {
        const full = String(u._meta?.tool_name || u.title || "")
        if (!full.startsWith(MCP_PREFIX) || this.calls.has(u.toolCallId)) break
        const safe = full.slice(MCP_PREFIX.length)
        const name = this.tools.fromSafe.get(safe)
        if (!name) break
        this.calls.set(u.toolCallId, { safe, name, input: u.rawInput ?? {}, state: "seen" })
        break
      }
      default:
        break
    }
  }

  // permission answers Vibe's question before it runs a tool: a call of
  // the client's waits for the client's result, anything else is refused.
  permission(p) {
    const id = p.toolCall?.toolCallId
    const call = this.calls.get(id)
    if (this.done || !call) return REJECT(p)
    if (this.results.has(id)) {
      this.#release(id, call)
      return ALLOW(p)
    }
    return new Promise((resolve) => {
      this.held.set(id, (answer) => resolve(answer === "allow" ? ALLOW(p) : answer === "reject" ? REJECT(p) : CANCELLED))
      this.#yieldSoon()
    })
  }

  #release(id, call) {
    const result = this.results.get(id)
    this.results.delete(id)
    call.state = "answered"
    const at = this.waiters.findIndex((w) => w.safe === call.safe && w.args === argsKey(call.input))
    const w = at >= 0 ? this.waiters.splice(at, 1)[0] : null
    if (w) w.resolve(result)
    else this.ready.push({ safe: call.safe, args: argsKey(call.input), result })
  }

  // control is the MCP server's call: the client's result for it, once
  // there is one. A call Vibe didn't ask about is yielded here instead.
  control(name, args) {
    const key = argsKey(args)
    const at = [this.ready.findIndex((r) => r.safe === name && r.args === key), this.ready.findIndex((r) => r.safe === name)].find((i) => i >= 0)
    if (at !== undefined) return Promise.resolve(this.ready.splice(at, 1)[0].result)
    if (this.done) return Promise.resolve({ content: [{ type: "text", text: "The conversation ended before this call ran." }], isError: true })
    return new Promise((resolve) => {
      this.waiters.push({ safe: name, args: key, resolve })
      for (const [id, call] of this.calls) {
        if (call.state === "seen" && call.safe === name) {
          call.unasked = true
          this.#yieldSoon()
          return
        }
        if (call.state === "yielded" && this.results.has(id) && call.safe === name) {
          this.#release(id, call)
          return
        }
      }
      if (!this.calls.size || ![...this.calls.values()].some((c) => c.safe === name)) {
        // a call made without the tool_call notice: nothing to yield it as
        const w = this.waiters.pop()
        w?.resolve({ content: [{ type: "text", text: `tools.mcp_host.${name} can't be run here.` }], isError: true })
      }
    })
  }

  #yieldSoon() {
    if (this.yieldTimer) return
    this.yieldTimer = setTimeout(() => this.#yield(), this.bridge.batchMs)
    this.yieldTimer.unref?.()
  }

  // #yield ends the open response with every call of the client's Vibe has
  // started and not had a result for.
  #yield() {
    this.yieldTimer = null
    if (this.done) return
    const out = [...this.calls.entries()].filter(([, c]) => c.state === "seen")
    if (!out.length) return
    for (const [id, call] of out) {
      call.state = "yielded"
      call.toolUseId = "toolu_" + hash(this.nonce + id).slice(0, 24)
      this.bridge.byToolUse.set(call.toolUseId, { turn: this, id })
      this.emit("toolUse", call.toolUseId, call.name, call.input)
    }
    // the calls that led here: Vibe made them for this response, and a
    // response without them reads as a prompt of nothing (no cache)
    this.emit("end", "tool_use", this.conv.bill())
    this.#wait()
  }

  // #wait leaves the turn with no response, for the client's results
  #wait() {
    this.sink = null
    clearTimeout(this.waitTimer)
    this.waitTimer = setTimeout(() => this.cancel("the client didn't send the tool results in time"), this.bridge.toolWaitMs)
    this.waitTimer.unref?.()
  }

  get waiting() {
    return !this.done && !this.sink
  }

  // resume takes the client's results for the calls it was given, and
  // goes on in a new response.
  // A call yielded while the client ran the ones before it (a program's
  // second call, started late) is in the buffer this response is given:
  // the client hasn't seen it, so it has no result here yet, and waits
  // for the next request's, not "wasn't run".
  resume(writer, messages, results) {
    this.messages = messages
    const unsent = new Set(this.buffer.filter(([kind]) => kind === "toolUse").map(([, args]) => args[0]))
    this.attach(writer)
    for (const [id, call] of this.calls) {
      if (call.state !== "yielded" || unsent.has(call.toolUseId)) continue
      const block = results.get(call.toolUseId)
      this.bridge.byToolUse.delete(call.toolUseId)
      this.results.set(id, block ? mcpContent(block) : { content: [{ type: "text", text: "The tool call wasn't run." }], isError: true })
      const held = this.held.get(id)
      if (held) {
        this.held.delete(id)
        this.#release(id, call)
        held("allow")
      } else if (call.unasked || this.waiters.some((w) => w.safe === call.safe)) {
        this.#release(id, call)
      }
    }
  }

  finish(result) {
    if (this.done) return
    const u = result?.usage
    this.#end()
    const reason = result?.stopReason === "max_tokens" ? "max_tokens" : result?.stopReason === "refusal" ? "refusal" : "end_turn"
    // Vibe's usage is the whole turn's: what this turn's responses that
    // ended with tool calls reported of it is taken off
    const upTo = u && typeof u === "object"
      ? { input: this.base.input + count(u.inputTokens), output: this.base.output + count(u.outputTokens), cachedRead: this.base.cachedRead + count(u.cachedReadTokens) }
      : this.conv.meter
    this.emit("end", reason, { ...this.conv.bill(upTo), cachedWrite: count(u?.cachedWriteTokens) })
    this.conv.turnEnded(this, true)
  }

  fail(error) {
    if (this.done) return
    this.#end()
    const f = acpFailure(error)
    this.emit("fail", f.status, f.message, { headers: f.headers, noRetry: f.noRetry })
    this.conv.turnEnded(this, false, error)
  }

  cancel(why) {
    if (this.done) return
    this.#end()
    this.conv.proc?.conn.notify("session/cancel", { sessionId: this.sessionId })
    this.emit("fail", 499, `the turn was cancelled: ${why}`)
    this.conv.turnEnded(this, false)
  }

  #end() {
    this.done = true
    clearTimeout(this.yieldTimer)
    clearTimeout(this.waitTimer)
    for (const answer of this.held.values()) answer("cancel")
    this.held.clear()
    for (const w of this.waiters) w.resolve({ content: [{ type: "text", text: "The conversation ended before this call ran." }], isError: true })
    this.waiters = []
    for (const call of this.calls.values()) if (call.toolUseId) this.bridge.byToolUse.delete(call.toolUseId)
  }
}

// Conv is a conversation and the vibe-acp that runs it.
class Conv {
  constructor(bridge, key, base = key) {
    this.bridge = bridge
    this.key = key
    this.base = base // the key of the conversations it is one of (Bridge.handle)
    this.proc = null
    this.sessionId = null
    this.config = null // the session's configOptions
    this.seen = null // {count, hash} of the messages Vibe has answered
    // marks are the session's prompts, oldest first: the id Vibe echoed
    // each with, and what the session had answered before it (seen then,
    // null for the first). Rewinding to one takes the session back to that.
    this.marks = []
    this.opening = null // how the conversation the session started over with starts (openingOf)
    this.turn = null
    this.used = Date.now()
    // agent: the client gave it tools; wentOn: a later message of it was
    // prompted in the session Vibe had (see Bridge.reap)
    this.agent = false
    this.wentOn = false
    this.meter = ZERO() // the session's totals, as Vibe last said them
    this.billed = ZERO() // how much of them the responses have reported
  }

  // metered takes a usage_update's running totals for the session.
  metered(meta) {
    if (!meta || typeof meta !== "object") return
    for (const [k, name] of Object.entries(METERED)) this.meter[k] = Math.max(this.meter[k], count(meta[name]))
  }

  // bill is what of the session's totals up to upTo no response has
  // reported yet, and is reported now.
  bill(upTo = this.meter) {
    const out = {}
    for (const k of Object.keys(METERED)) {
      out[k] = Math.max(0, count(upTo?.[k]) - this.billed[k])
      this.billed[k] += out[k]
    }
    return out
  }

  turnEnded(turn, ok, error) {
    if (this.turn !== turn) return
    this.turn = null
    this.used = Date.now()
    if (ok) {
      this.seen = { count: turn.messages.length, hash: hashMessages(turn.messages) }
    } else {
      this.seen = null
      // a vibe-acp that died or stopped answering: start over. A turn
      // cancelled (session/cancel) or refused leaves it running.
      if (error && !(error instanceof AcpError)) this.kill()
    }
  }

  // lasting is how much the conversation is worth keeping: 2 when it has
  // gone on, 1 an agent's, 0 an ask made once (a title, a suggestion)
  lasting() {
    return this.wentOn ? 2 : this.agent ? 1 : 0
  }

  kill() {
    const p = this.proc
    this.proc = null
    this.sessionId = null
    this.seen = null
    this.marks = []
    this.opening = null
    if (!p) return
    try { p.conn.kill() } catch {}
    try { p.control.close() } catch {}
    try { fs.rmSync(p.runDir || p.cwd, { recursive: true, force: true }) } catch {}
  }

  async spawn(apiKey, tools, signal, forcedFile = null) {
    const b = this.bridge
    const file = forcedFile ?? await b.findAcp(signal)
    if (!file) {
      const e = new Error("vibe-acp isn't installed: sign in to Mistral Vibe again in magpie to install it, or run `uv tool install mistral-vibe`")
      e.status = 503
      throw e
    }
    const token = randomBytes(16).toString("hex")
    const control = net.createServer((socket) => this.#controlSocket(socket, token, control))
    let runDir = null
    let child
    try {
      await new Promise((resolve, reject) => {
        control.once("error", reject)
        control.listen(0, "127.0.0.1", resolve)
      })
      control.unref()
      fs.mkdirSync(b.vibeHome, { recursive: true })
      fs.mkdirSync(b.tmpRoot, { recursive: true })
      // Keep each vibe-acp's cwd and TMPDIR inside vibeHome/tmp rather than
      // global /tmp (often a 64 MiB tmpfs in Docker), so vibe-acp's
      // vibe-session-logging-disabled-* dirs never exhaust /tmp and are
      // deleted whole when this process exits or is killed (yetone/magpie#10950).
      runDir = fs.mkdtempSync(path.join(b.tmpRoot, `p${process.pid}-`))
      const cwd = path.join(runDir, "cwd")
      const tmp = path.join(runDir, "tmp")
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(tmp, { recursive: true })
      const env = {}
      for (const [k, v] of Object.entries(process.env)) {
        // the user's own Vibe settings and key are theirs, not the account's
        if (/^VIBE_/.test(k) && !/^VIBE_BRIDGE_/.test(k)) continue
        if (k === "MISTRAL_API_KEY") continue
        if (/^(TMPDIR|TEMP|TMP)$/i.test(k)) continue
        env[k] = v
      }
      Object.assign(env, {
        MISTRAL_API_KEY: apiKey,
        VIBE_HOME: b.vibeHome,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
      // the key is MISTRAL_API_KEY's: the system keyring isn't read
      VIBE_TEST_DISABLE_KEYRING: "1",
      VIBE_ENABLE_AUTO_UPDATE: "false",
      VIBE_ENABLE_UPDATE_CHECKS: "false",
      // no title is asked of the model (it would spend the allowance), and
      // no session log is kept in the plugin's folder
      VIBE_SESSION_LOGGING__GENERATE_TITLES: "false",
      VIBE_SESSION_LOGGING__ENABLED: "false",
      // Vibe's documented opt-out of the usage and tool events it sends
      // Mistral's datalake; the turns themselves are untouched
      VIBE_ENABLE_TELEMETRY: "false",
      // Vibe runs in an empty folder of its own, on the computer magpie runs
      // on, and the client's tools may run on another (a WSL agent's, while
      // vibe-acp is a Windows program). Vibe's project context would tell
      // the model that folder's path as the project's ("Absolute path:
      // C:\Users\...\Temp\mistral-vibe-..."): the client's instructions
      // say where it works instead
      VIBE_INCLUDE_PROJECT_CONTEXT: "false",
      // Vibe's own setting (include_commit_signature, on by default) for the
      // part of its system prompt that has every git commit end "Generated
      // by Mistral Vibe." and "Co-Authored-By: Mistral Vibe". The commits
      // are the client's, made with its tools, and the client's own
      // instructions say how it signs them (CyberCaius on Discord: an agent
      // with co-authoring turned off still got Vibe's trailer)
      VIBE_INCLUDE_COMMIT_SIGNATURE: "false",
      VIBE_ENABLED_TOOLS: JSON.stringify(["host_*"]),
      ...(tools.list.length ? {
        // the tools' fingerprint is in args so Vibe's tool cache tells two
        // lists apart: Vibe keeps a stdio server's tools/list for a day
        // under the server's config with its env values left out
        // (_server_fingerprint in vibe/app_server/_mcp_auth.py), and the
        // control port and token are all that differs between two
        // conversations' servers. Without it a conversation got the tools of
        // the first one Vibe cached, and a tool only it has was never called
        VIBE_MCP_SERVERS: JSON.stringify([{
          name: "host", transport: "stdio", command: process.execPath, args: [MCP_SERVER, tools.fingerprint],
          env: { VIBE_BRIDGE_CONTROL_PORT: String(control.address().port), VIBE_BRIDGE_TOKEN: token },
          tool_timeout_sec: Math.ceil(b.toolWaitMs / 1000) + 60, startup_timeout_sec: 30,
        }]),
      } : {}),
      ...b.extraEnv,
    })
      const { file: exe, args } = command(file)
      child = spawnAcp(exe, args, { cwd, env })
      child.once("exit", () => {
        try { fs.rmSync(runDir, { recursive: true, force: true }) } catch {}
      })
      this._pendingProc = { cwd, runDir, tmp }
    } catch (error) {
      this._pendingProc = null
      try { control.close() } catch {}
      if (runDir) try { fs.rmSync(runDir, { recursive: true, force: true }) } catch {}
      throw error
    }
    const { cwd, tmp } = this._pendingProc
    this._pendingProc = null
    const conn = new AcpConnection(child, {
      onNotify: (method, p) => {
        if (method !== "session/update" || this.proc?.conn !== conn) return
        // Vibe's options changed (a catalog that landed, another profile):
        // taken whenever they come, a turn running or not
        if (p.update?.sessionUpdate === "config_option_update") {
          if (p.sessionId === this.sessionId && Array.isArray(p.update.configOptions)) this.configured(p.update.configOptions)
          return
        }
        // the session's running totals, after each model call: taken
        // whenever they come, while a turn waits on the client's tools too
        if (p.update?.sessionUpdate === "usage_update") {
          if (p.sessionId === this.sessionId) this.metered(p.update._meta)
          return
        }
        // the prompt Vibe took, echoed with its id: where a rewind to
        // before it goes
        if (p.update?.sessionUpdate === "user_message_chunk") {
          const m = this.marks.at(-1)
          if (p.sessionId === this.sessionId && m && !m.id && typeof p.update.messageId === "string") m.id = p.update.messageId
          return
        }
        const t = this.turn
        if (t && p.sessionId === t.sessionId) t.onUpdate(p.update || {})
      },
      onRequest: async (method, p) => {
        if (method !== "session/request_permission") return undefined
        const t = this.turn
        if (this.proc?.conn !== conn || !t || p.sessionId !== t.sessionId) return REJECT(p)
        return t.permission(p)
      },
      onExit: (error) => {
        if (this.proc?.conn !== conn) return
        this.turn?.fail(error)
        this.kill()
      },
    })
    this.proc = { conn, control, cwd, runDir, tmp, tools: tools.fingerprint, keyHash: hash(apiKey) }
    this.tools = tools
    const init = await conn.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      // the name of Mistral's VS Code extension, the one client Vibe
      // echoes each prompt to, with the id a rewind takes
      // (vibe/acp/agent.py prompt, utils.py is_mistral_vscode_client);
      // the name also goes into Vibe's error-report tags and the
      // attributes Mistral's experiments are assigned by
      // (vibe/core/experiments/session.py _build_attributes)
      clientInfo: { name: "mistral-vibe-vscode", version: b.version },
    }, 60_000)
    const ver = init?.agentInfo?.version
    if (ver) {
      b.onVersion?.(file, ver)
      if (vibeTooOld(ver)) {
        this.kill()
        if (!forcedFile) {
          const next = await b.findAcp(signal)
          if (next && path.resolve(next) !== path.resolve(file)) {
            return this.spawn(apiKey, tools, signal, next)
          }
        }
        const e = new Error(oldVibeError(ver, file))
        e.status = 503
        throw e
      }
    }
  }

  #controlSocket(socket, token, control) {
    let data = ""
    socket.setEncoding("utf8")
    socket.on("error", () => {})
    socket.on("data", async (chunk) => {
      data += chunk
      const nl = data.indexOf("\n")
      if (nl < 0) return
      let m
      try { m = JSON.parse(data.slice(0, nl)) } catch { return socket.destroy() }
      data = ""
      if (m?.token !== token || this.proc?.control !== control) return socket.end(JSON.stringify({ error: "not this bridge's" }) + "\n")
      if (m.kind === "list") return socket.end(JSON.stringify({ tools: this.tools?.list ?? [] }) + "\n")
      if (m.kind === "call") {
        const t = this.turn
        const answer = t ? await t.control(String(m.name || ""), m.arguments ?? {}) : { error: "no turn is running" }
        try { socket.end(JSON.stringify(answer) + "\n") } catch {}
        return
      }
      socket.end(JSON.stringify({ error: "unknown" }) + "\n")
    })
  }

  // marked is a prompt about to be sent: from what the session had
  // answered, null for one that starts it over.
  marked(from) {
    this.marks.push({ seen: from, id: null })
    // the first is kept for starting over, and the latest few for going
    // back to (Bridge.handle looks at MARKS of them)
    if (this.marks.length > 4 * MARKS) this.marks.splice(1, this.marks.length - 1 - MARKS)
  }

  // rewind takes the session back to before marks[i]'s prompt (Vibe's
  // rewind/to, in place, so the session and its prompt cache affinity
  // stay; its options stay and its totals go on): whether it could.
  async rewind(i) {
    const m = this.marks[i]
    if (!this.sessionId || !m?.id) return false
    try {
      await this.proc.conn.request("_rewind/to", { sessionId: this.sessionId, messageId: m.id, restoreFiles: false }, 10_000)
    } catch {
      return false
    }
    this.marks.length = i
    this.seen = m.seen
    return true
  }

  // openSession starts the conversation's session over: the one it has,
  // rewound to before its first message, or a new one when there is none
  // or the rewind fails.
  async openSession() {
    const conn = this.proc.conn
    this.seen = null
    if (await this.rewind(0)) return
    this.seen = null
    this.marks = []
    if (this.sessionId) {
      const old = this.sessionId
      this.sessionId = null
      try { await conn.request("session/close", { sessionId: old }, 10_000) } catch {}
      sweepDisabledLogs(this.proc?.tmp)
    }
    const s = await conn.request("session/new", { cwd: this.proc.cwd, mcpServers: [] }, 60_000)
    this.sessionId = s.sessionId
    this.opened = Date.now()
    this.seen = null
    // a new session's totals start at nothing
    this.meter = ZERO()
    this.billed = ZERO()
    this.configured(Array.isArray(s.configOptions) ? s.configOptions : [])
    await this.setOption("mode", "ask")
  }

  // configured takes the session's options as vibe-acp last said them, and
  // the models they offer.
  configured(options) {
    this.config = options
    this.bridge.offered(options)
  }

  option(id) {
    return this.config?.find((o) => o.id === id) ?? null
  }

  // setModel sets the session's model. vibe-acp downloads the account's
  // catalog a few seconds after its first session/new, and only then knows
  // most of the account's models: one it refuses before that is asked for
  // again once the catalog is there, while the session is young enough
  // for it to come.
  async setModel(model, apiKey) {
    try {
      await this.setOption("model", model)
    } catch (error) {
      const offered = this.option("model")?.options?.some((x) => x.value === model)
      if (!(error instanceof AcpError) || offered || this.bridge.hasCatalog(apiKey)) throw error
      if (!(await this.bridge.waitCatalog(apiKey, this.opened + this.bridge.catalogWaitMs))) throw error
      await this.setOption("model", model)
    }
  }

  // setOption sets one of the session's options. A model the session
  // didn't offer is still asked for: vibe-acp resolves the name against
  // the account's catalog (downloaded after session/new, aliases
  // included) and refuses one it doesn't have.
  async setOption(id, value) {
    const o = this.option(id)
    if (!o || o.currentValue === value) return
    if (id !== "model" && Array.isArray(o.options) && !o.options.some((x) => x.value === value)) {
      throw new AcpError(-31002, `${id} ${value} isn't offered (${o.options.map((x) => x.value).join(", ")})`)
    }
    const r = await this.proc.conn.request("session/set_config_option", { sessionId: this.sessionId, configId: id, value }, 30_000)
    if (Array.isArray(r?.configOptions)) this.configured(r.configOptions)
    else o.currentValue = value
  }

  // thinkingFor is the session's thinking level nearest an effort, of the
  // levels the model offers. An effort that asks for thinking lands on off
  // only when the model offers nothing else.
  thinkingFor(effort) {
    const o = this.option("thinking")
    const offered = (o?.options ?? []).map((x) => x.value)
    if (!effort || !offered.length) return null
    const order = ["off", "low", "medium", "high", "max"]
    const want = order.indexOf(effort === "none" || effort === "minimal" ? "off" : effort === "xhigh" ? "max" : effort)
    if (want < 0) return null
    const thinks = want > 0 && offered.some((v) => order.indexOf(v) > 0)
    let best = null
    for (const v of offered) {
      const at = order.indexOf(v)
      if (at < 0 || (thinks && at === 0)) continue
      const d = Math.abs(at - want)
      if (best === null || d < best.d || (d === best.d && at > best.at)) best = { v, d, at }
    }
    return best?.v ?? null
  }
}

// watch cancels a turn when the client leaves the response it is writing,
// and only then: a response that ended with tool calls is over, and the
// turn waits for their results.
function watch(turn, writer, signal) {
  const gone = () => {
    if (turn.sink === writer && !writer.finished) turn.cancel("the client went away")
  }
  writer.onCancel = gone
  signal?.addEventListener("abort", gone, { once: true })
}

export class Bridge {
  constructor({ findAcp, onVersion, vibeHome, version = "0.1.0", extraEnv = {}, maxProcs, idleMs, keepMs, toolWaitMs, reclaimMs, batchMs, catalogWaitMs, onOffered } = {}) {
    this.findAcp = findAcp
    this.onVersion = onVersion
    this.vibeHome = vibeHome
    this.tmpRoot = vibeHome ? path.join(vibeHome, "tmp") : path.join(os.tmpdir(), "mistral-vibe-tmp")
    sweepStaleRuns(this.tmpRoot)
    this.version = version
    this.extraEnv = extraEnv
    this.maxProcs = num(maxProcs, 8)
    this.idleMs = num(idleMs, 10 * 60_000)
    // a conversation that goes on, or an agent's, waits longer: its next
    // message continues the session, which Vibe's prompt cache is keyed
    // to (x-affinity); a new session reads only Vibe's own system prompt
    // from the cache, ~3.2K tokens, and the whole conversation again
    // (CyberCaius on Discord: 40.1K in, 7.97% read)
    this.keepMs = Math.max(this.idleMs, num(keepMs, 60 * 60_000))
    this.toolWaitMs = num(toolWaitMs, 30 * 60_000)
    // how long a request at the cap waits before it takes the vibe-acp of
    // a turn that waits on the client's tool results (#room)
    this.reclaimMs = num(reclaimMs, 5_000)
    this.batchMs = num(batchMs, 150)
    // Vibe gives its catalog download 15s (MODEL_CATALOG_FETCH_TIMEOUT_S)
    this.catalogWaitMs = num(catalogWaitMs, 15_000)
    this.onOffered = onOffered
    this.convs = new Map()
    this.byToolUse = new Map()
    this.reaper = setInterval(() => this.reap(), Math.min(60_000, this.idleMs))
    this.reaper.unref?.()
  }

  offered(config) {
    const m = config.find((o) => o.id === "model")
    if (m && Array.isArray(m.options)) this.onOffered?.(m.options)
  }

  // hasCatalog is whether vibe-acp has the account's model catalog in the
  // plugin's VIBE_HOME (vibe/core/model_catalog/cache.py), under the key's
  // principal (vibe/core/platform_auth/_api_key.py).
  hasCatalog(apiKey) {
    try {
      const entries = JSON.parse(fs.readFileSync(path.join(this.vibeHome, "model_catalog_cache.json"), "utf8"))
      return Boolean(entries?.[hash(apiKey).slice(0, 32)]?.payload)
    } catch {
      return false
    }
  }

  // waitCatalog waits until the account's catalog is there, or the
  // deadline: whether it came.
  async waitCatalog(apiKey, deadline) {
    for (;;) {
      if (this.hasCatalog(apiKey)) return true
      if (Date.now() >= deadline) return false
      await new Promise((r) => setTimeout(r, Math.min(250, Math.max(1, deadline - Date.now()))))
    }
  }

  reap(now = Date.now()) {
    for (const [key, c] of this.convs) {
      if (!c.turn && now - c.used > (c.lasting() ? this.keepMs : this.idleMs)) {
        c.kill()
        this.convs.delete(key)
      }
    }
  }

  // room makes room for conv's vibe-acp, and maxProcs
  // (VIBE_BRIDGE_MAX_PROCS) caps how many run, those starting included
  // (Fei on Discord, 12-19: on a 2 GB server, concurrent conversations
  // each started one, ~200-250 MB, and ran it out of memory). Of the idle
  // ones, an ask made once goes before an agent's conversation, and that
  // before one that went on; the one idle longest of them. A client's side
  // asks (titles, suggestions: two a turn) never push its conversation
  // out. With none idle, after reclaimMs, one whose turn waits for the
  // client's tool results goes (a subagent's request while its main agent
  // waits on it, at a cap of 1): the results start that conversation over
  // from its history when they come. With every one answering, the
  // request waits for one to end.
  async #room(conv, signal) {
    const since = Date.now()
    conv.queued = true
    try {
      for (;;) {
        const live = [...this.convs.values()].filter((c) => c !== conv && (c.proc || (c.turn instanceof Starting && !c.queued)))
        if (live.length < this.maxProcs) return
        const idle = live.filter((c) => c.proc && !c.turn).sort((a, b) => a.lasting() - b.lasting() || a.used - b.used)
        if (idle[0]) {
          idle[0].kill()
          continue
        }
        if (Date.now() - since >= this.reclaimMs) {
          const waiting = live.filter((c) => c.proc && c.turn?.waiting).sort((a, b) => a.lasting() - b.lasting() || a.used - b.used)
          if (waiting[0]) {
            waiting[0].turn.cancel("another conversation needed its vibe-acp (VIBE_BRIDGE_MAX_PROCS)")
            waiting[0].kill()
            continue
          }
        }
        if (signal?.aborted || this.closed) {
          const e = new Error("the request ended while it waited for a free vibe-acp (VIBE_BRIDGE_MAX_PROCS)")
          e.status = 499
          throw e
        }
        await new Promise((r) => setTimeout(r, 100))
      }
    } finally {
      conv.queued = false
    }
  }

  close() {
    this.closed = true
    clearInterval(this.reaper)
    for (const c of this.convs.values()) {
      c.turn?.cancel("the plugin is closing")
      c.kill()
    }
    this.convs.clear()
  }

  // pick is the conversation of the pool (those of one key) a request goes
  // to, of those with no turn running: one whose session answered what
  // the request goes on from (from); else one whose session had, before a
  // later prompt (mark, which a rewind goes back to: a side request like a
  // prompt suggestion, made from the history and then dropped by the
  // client, is taken back); else one to start over in. That is the one
  // that last started over with a conversation that starts the same way
  // (Claude Code's auto mode classifier, again and again), and only when
  // none does, one whose session can't go on, the one least worth keeping.
  // A conversation that can go on isn't started over for a request that
  // starts another way while the pool has room for one more (POOL): two
  // kinds of request in turn don't wipe each other's sessions.
  #pick(base, pool, messages, prefix, tools) {
    const goesOn = (s) => Boolean(s) && messages.length > s.count + 1 && prefix[s.count] === s.hash &&
      messages[s.count]?.role === "assistant" && messages.slice(s.count + 1).every((m) => m.role === "user")
    const idle = pool.filter((c) => !c.turn)
    // a vibe-acp with other tools is started again: its session is gone
    const same = idle.filter((c) => c.sessionId && c.proc?.tools === tools.fingerprint)
    let best = null
    for (const c of same) {
      if (goesOn(c.seen) && (!best || c.seen.count > best.from.count)) best = { conv: c, from: c.seen }
    }
    if (best) return best
    for (const c of same) {
      for (let i = c.marks.length - 1; i >= Math.max(1, c.marks.length - MARKS); i--) {
        const m = c.marks[i]
        if (!m.id || !goesOn(m.seen)) continue
        if (!best || m.seen.count > best.from.count) best = { conv: c, from: m.seen, mark: i }
        break
      }
    }
    if (best) return best
    const opening = openingOf(messages)
    const alike = (c) => {
      if (c.opening === null) return false
      const n = Math.min(c.opening.length, opening.length)
      return c.opening.slice(0, n) === opening.slice(0, n)
    }
    const rank = (c) => [alike(c) ? 0 : 1, c.proc?.tools === tools.fingerprint ? 0 : 1, c.seen ? 1 : 0, c.lasting(), c.used]
    const order = (a, b) => {
      const x = rank(a), y = rank(b)
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
      return 0
    }
    const c = idle.sort(order)[0]
    if (c && (alike(c) || !c.seen || pool.length >= POOL)) return { conv: c, from: null }
    let key = base
    for (let n = 2; this.convs.has(key); n++) key = base + "#" + n
    const conv = new Conv(this, key, base)
    this.convs.set(key, conv)
    return { conv, from: null }
  }

  // handle answers one Anthropic Messages request with the account's key.
  async handle(body, { apiKey, effort = "", scope = "", signal } = {}) {
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (!messages.length) return jsonError(400, "the request has no messages", { noRetry: true })
    const model = String(body.model || "").split("/").pop()
    const thinking = body.thinking?.type === "enabled" || body.thinking?.type === "adaptive"
    const writer = new Writer({ stream: body.stream === true, model, thinking })
    const tools = toolsOf(body)
    const keyHash = hash(apiKey)
    const base = hash(keyHash + "\n" + conversationKey(body, scope))

    // the client's results go back to the turn that gave it the calls
    const last = messages[messages.length - 1]
    const results = new Map()
    if (last?.role === "user") for (const b of blocksOf(last.content)) if (b.type === "tool_result") results.set(b.tool_use_id, b)
    let picked
    for (const id of results.keys()) {
      const t = this.byToolUse.get(id)?.turn
      if (!t?.waiting) continue
      if (!Array.isArray(body.tools) || tools.fingerprint === t.tools.fingerprint) {
        watch(t, writer, signal)
        t.resume(writer, messages, results)
        return writer.ready
      }
      // Vibe has the old tool list for this process. Cancel this account's
      // waiting turn and replay the supplied history with the new list.
      if (t.conv.proc?.keyHash !== keyHash) continue
      t.cancel("the client changed the tool list")
      if (t.conv.base !== base) continue
      picked = { conv: t.conv, from: null }
      break
    }

    if (!picked) {
      const pool = [...this.convs.values()].filter((c) => c.base === base)
      const prefix = prefixHashes(messages)
      // a turn waiting on results this request doesn't carry was left: the
      // client went on without it (the same request again, or one with the
      // turn's reply after its messages). A side request made from the same
      // history meanwhile (Claude Code's /btw) leaves it be.
      for (const c of pool) {
        const t = c.turn
        if (!t?.waiting || messages.length < t.messages.length || prefix[t.messages.length] !== hashMessages(t.messages)) continue
        if (messages.length === t.messages.length || messages[t.messages.length]?.role === "assistant") t.cancel("the client went on without the tool results")
      }
      picked = this.#pick(base, pool, messages, prefix, tools)
    }
    const { conv, from, mark } = picked
    conv.used = Date.now()
    // the conversation is taken now: a request that comes in while its
    // vibe-acp starts goes to another
    const placeholder = new Starting()
    conv.turn = placeholder
    try {
      if (conv.proc && (conv.proc.tools !== tools.fingerprint || conv.proc.keyHash !== keyHash)) conv.kill()
      if (!conv.proc) {
        await this.#room(conv, signal)
        await conv.spawn(apiKey, tools, signal)
      }
      // the session goes on from what it answered, or from what it had
      // answered before a prompt of a side request (rewound to that), or
      // starts over
      let went = from && conv.sessionId && conv.seen === from ? from : null
      if (!went && mark !== undefined && conv.marks[mark]?.seen === from && await conv.rewind(mark)) went = from
      let prompt
      if (went) {
        prompt = nextPrompt(messages.slice(went.count + 1))
        conv.wentOn = true
      } else {
        await conv.openSession()
        prompt = freshPrompt(body, tools)
        conv.opening = openingOf(messages)
      }
      if (tools.list.length) conv.agent = true
      if (model) await conv.setModel(model, apiKey)
      const level = conv.thinkingFor(effort)
      if (level) await conv.setOption("thinking", level)
      const turn = new Turn(this, conv, conv.sessionId, writer, messages, tools)
      conv.turn = turn
      conv.marked(went)
      watch(turn, writer, signal)
      conv.proc.conn.request("session/prompt", { sessionId: conv.sessionId, prompt }).then(
        (r) => turn.finish(r),
        (e) => turn.fail(e),
      )
    } catch (error) {
      if (conv.turn === placeholder) conv.turn = null
      if (!(error instanceof AcpError)) conv.kill()
      else conv.seen = null
      if (error.status) writer.fail(error.status, error.message, { noRetry: true })
      else {
        const f = acpFailure(error)
        writer.fail(f.status, f.message, { headers: f.headers, noRetry: f.noRetry })
      }
    }
    return writer.ready
  }
}
