// The bridge between Anthropic Messages requests and vibe-acp sessions.
//
// Each conversation runs in a session of a vibe-acp started with the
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
// session gets the new list and the client's history, including the result.
// Vibe pauses a program's time budget while it waits for an approval,
// so a slow tool doesn't end it.
//
// What a request puts beside its tool results (text the user typed while
// the tools ran, a system reminder, a hook's context, an image) is the
// user's next message. ACP can't add a message to a running turn, and in
// a tool result it would be part of the program's value (a JSON result
// would read as a string), so it is prompted once the turn is over, in
// the same session and response (Turn.finish). Lines that say nothing to
// the model (a hook's bare success line, token counts) are left out.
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
  Writer, jsonError, conversationKey, freshPrompt, hash, hashMessages, nextPrompt, openingOf, prefixHashes, refusal, toolsOf, blocksOf, sideOf,
  VIBE_BUILTINS,
} from "./anthropic.mjs"
import { command, oldVibeError, vibeTooOld } from "./platform.mjs"
import { processExists } from "./proc.mjs"

const MCP_SERVER = fileURLToPath(new URL("./mcp-server.mjs", import.meta.url))

// Vibe refuses a call of its own bash, read_file, write_file or edit with a
// bare "tool_denied", which doesn't say what to call instead. Vibe asks a
// hook of its home before it refuses, and gives the model the hook's reason,
// so each built-in has one that prints the answer for the conversation it
// runs in: a file in that conversation's own folder, the hook's cwd. With no
// file the hook fails and Vibe refuses as before. A hook is matched by the
// tool's full name: a bare "bash" would match the client's own tool too.
const HOOKS_MARK = "# Written by the Mistral Vibe plugin"
const refusalFile = (builtin) => `.refused-${builtin.name}.json`

export function hooksToml(windows = process.platform === "win32") {
  // On Windows the hook's shell is cmd, PowerShell or Git Bash, and findstr
  // prints a file the same way in all three.
  const print = windows ? 'findstr "^" ' : "cat "
  return HOOKS_MARK + ": what a refused call of Vibe's own tools says.\n" + VIBE_BUILTINS.map((b) => `
[[hooks]]
name = "refused-${b.name}"
type = "pre_tool"
match = "${b.tool}"
command = '${print}${refusalFile(b)}'
timeout = 10
`).join("")
}

// writeHooks puts the hooks in Vibe's home, unless someone wrote their own.
function writeHooks(vibeHome) {
  if (!vibeHome) return
  const file = path.join(vibeHome, "hooks.toml")
  const want = hooksToml()
  try {
    let have = null
    try {
      have = fs.readFileSync(file, "utf8")
    } catch (e) {
      if (e.code !== "ENOENT") throw e
    }
    if (have === want || (have?.trim() && !have.startsWith(HOOKS_MARK))) return
    const tmp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}`
    fs.writeFileSync(tmp, want)
    fs.renameSync(tmp, file)
  } catch (e) {
    console.error(`mistral-vibe: ${file} can't be written, a refused tool call won't say what to call instead: ${e.message}`)
  }
}

// writeRefusals puts what each hook prints in a conversation's folder.
function writeRefusals(cwd, tools, host) {
  // ASCII only: PowerShell reads and writes a program's output in the
  // computer's own code page
  const line = (b, about) => JSON.stringify({ decision: "deny", reason: refusal(b, tools, host, about) })
    .replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
  for (const b of VIBE_BUILTINS) {
    let said = line(b, true)
    // findstr reads no line over 8191 characters
    if (said.length > 8000) said = line(b, false)
    try {
      fs.writeFileSync(path.join(cwd, refusalFile(b)), said + "\n")
    } catch (e) {
      console.error(`mistral-vibe: a refused ${b.name} call won't say what to call instead: ${e.message}`)
      return
    }
  }
}
const DISABLED_LOG_PREFIX = "vibe-session-logging-disabled-"
const RUN_DIR_RE = /^p(\d+)-/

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
    if (pid === process.pid || processExists(pid)) continue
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
// everything a Turn is asked without throwing (#2116). Remember a
// shutdown even during waits outside ACP, like fetching the catalog.
class Starting {
  constructor(signal) {
    this.signal = signal
    this.waiting = false
  }

  fail(error) {
    this.error = error
  }

  cancel(why) {
    this.error = Object.assign(new Error(why), { status: 499 })
  }

  check() {
    if (this.error) throw this.error
    if (this.signal?.aborted) throw Object.assign(new Error("the request ended before the prompt"), { status: 499 })
  }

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
    this.prefix = "mcp_" + conv.host + "."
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
    // what the client sent beside its tool results (resume), not given to
    // Vibe yet; the cache writes Vibe reported for the turn's prompts; and
    // how the prompt before a follow-up ended, while nothing of the
    // follow-up has gone to the client as a call (Turn.fail)
    this.aside = []
    this.written = 0
    this.answered = null
  }

  // send prompts the turn's session; what Vibe answers ends the turn
  send(prompt) {
    const conn = this.conv.proc?.conn
    if (!conn) return this.fail(new Error("vibe-acp went away"))
    conn.request("session/prompt", { sessionId: this.sessionId, prompt }).then((r) => this.finish(r), (e) => this.fail(e))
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
        if (!full.startsWith(this.prefix) || this.calls.has(u.toolCallId)) break
        const safe = full.slice(this.prefix.length)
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
        w?.resolve({ content: [{ type: "text", text: `tools.${this.prefix}${name} can't be run here.` }], isError: true })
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
    this.answered = null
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
    const side = sideOf(messages.at(-1))
    if (side) this.aside.push(side)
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
    // Vibe's usage is the prompt's: what this turn's responses that ended
    // with tool calls reported of it is taken off
    const upTo = u && typeof u === "object"
      ? { input: this.base.input + count(u.inputTokens), output: this.base.output + count(u.outputTokens), cachedRead: this.base.cachedRead + count(u.cachedReadTokens) }
      : { ...this.conv.meter }
    this.written += count(u?.cachedWriteTokens)
    const reason = result?.stopReason === "max_tokens" ? "max_tokens" : result?.stopReason === "refusal" ? "refusal" : "end_turn"
    // what came beside the results is the user's next message: ACP can't
    // add it to a running turn, so it is prompted once the turn is over,
    // in the same session and response
    if (this.aside.length) {
      this.base = upTo
      this.answered = reason
      this.emit("split")
      return this.send(nextPrompt(this.aside.splice(0)))
    }
    this.#end()
    this.emit("end", reason, { ...this.conv.bill(upTo), cachedWrite: this.written })
    this.conv.turnEnded(this, true)
  }

  fail(error) {
    if (this.done) return
    this.#end()
    if (this.answered) {
      // a follow-up that failed before it called a tool: the turn it
      // followed was answered, and ends as it did. The session isn't
      // taken to hold the follow-up, so the next request's history, with
      // what came beside the results, is given to Vibe again.
      this.emit("end", this.answered, { ...this.conv.bill(this.base), cachedWrite: this.written })
    } else {
      const f = acpFailure(error)
      this.emit("fail", f.status, f.message, { headers: f.headers, noRetry: f.noRetry })
    }
    this.conv.turnEnded(this, false, error)
  }

  cancel(why) {
    if (this.done) return
    this.#end()
    this.conv.proc?.conn.notify("session/cancel", { sessionId: this.sessionId })
    this.emit("fail", 499, `the turn was cancelled: ${why}`)
    this.conv.turnEnded(this, false)
    // Its last updates can still be in flight. Retire just this session
    // before the next prompt can take its place on a shared connection.
    if (this.bridge.sessionsPerProc > 1) this.conv.kill()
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

// A Worker owns one account's connection. convs includes reservations
// made before initialize and session/new return. sessions routes only
// those whose ids Vibe has given us.
class Worker {
  constructor(bridge, keyHash) {
    this.bridge = bridge
    this.keyHash = keyHash
    this.convs = new Set()
    this.sessions = new Map()
    this.earlyUsage = null
    this.closing = new Set()
    this.hosts = new Set()
    this.registration = Promise.resolve()
  }

  accepts(keyHash) {
    return !this.retiring && this.keyHash === keyHash
  }

  async acquire(conv, apiKey, signal) {
    this.convs.add(conv)
    conv.proc = this
    if (this.bridge.sessionsPerProc === 1) {
      // Preserve Vibe's process-wide MCP config and custom timeouts.
      conv.host = "host"
      await this.spawn(apiKey, await conv.mcpServer(), signal)
      conv.cwd = this.cwd
    } else {
      // The first client's abort signal mustn't cancel a sibling's startup.
      await (this.ready ??= this.spawn(apiKey))
      if (this.convs.size + this.closing.size > this.bridge.sessionsPerProc) await Promise.all(this.closing)
      conv.turn.check()
      // Vibe resolves MCP authorization by server name across sessions.
      // Reuse a bounded set of names, only after session/close returns.
      let slot = 0
      while (this.hosts.has("host_" + slot)) slot++
      conv.host = "host_" + slot
      this.hosts.add(conv.host)
      conv.cwd = fs.mkdtempSync(path.join(this.runDir, "cwd-"))
    }
  }

  release(conv) {
    this.convs.delete(conv)
    if (!this.convs.size) {
      this.bridge.workers.delete(this)
      this.stop()
      return
    }
    if (this.bridge.closed || this.conn?.closed) return
    const { sessionId, cwd, host } = conv
    // Reserve the old session's place until Vibe has closed it. The same
    // Conv may already be starting a new session when the reply arrives.
    const closing = this.closeSession(sessionId)
    this.closing.add(closing)
    closing.then(() => {
      this.closing.delete(closing)
      this.hosts.delete(host)
      if (cwd) try { fs.rmSync(cwd, { recursive: true, force: true }) } catch {}
    })
  }

  stop() {
    this.sessions.clear()
    this.conn?.kill()
    this.conn = null
    if (this.runDir) try { fs.rmSync(this.runDir, { recursive: true, force: true }) } catch {}
  }

  async spawn(apiKey, server, signal, forcedFile = null) {
    const b = this.bridge
    const file = forcedFile ?? await b.findAcp(signal)
    if (!file) {
      const e = new Error("vibe-acp isn't installed: sign in to Mistral Vibe again in magpie to install it, or run `uv tool install mistral-vibe`")
      e.status = 503
      throw e
    }
    if (b.closed) throw new Error("the plugin is closing")
    fs.mkdirSync(b.tmpRoot, { recursive: true })
    writeHooks(b.vibeHome)
    // Keep each vibe-acp's cwd and TMPDIR inside vibeHome/tmp rather than
    // global /tmp (often a 64 MiB tmpfs in Docker), so vibe-acp's
    // vibe-session-logging-disabled-* dirs never exhaust /tmp and are
    // deleted whole when this process exits or is killed (yetone/magpie#10950).
    const runDir = this.runDir = fs.mkdtempSync(path.join(b.tmpRoot, `p${process.pid}-`))
    const cwd = this.cwd = path.join(runDir, "cwd")
    const tmp = this.tmp = path.join(runDir, "tmp")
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
      ...(server ? {
        VIBE_MCP_SERVERS: JSON.stringify([{
          ...server, transport: "stdio",
          tool_timeout_sec: Math.ceil(b.toolWaitMs / 1000) + 60, startup_timeout_sec: 30,
        }]),
      } : {}),
      ...b.extraEnv,
    })
    const { file: exe, args } = command(file)
    const child = spawnAcp(exe, args, { cwd, env })
    child.once("exit", () => {
      try { fs.rmSync(runDir, { recursive: true, force: true }) } catch {}
    })
    const conn = this.conn = new AcpConnection(child, {
      onNotify: (method, { sessionId, update }) => {
        if (method !== "session/update" || !update || this.conn !== conn) return
        const c = this.sessions.get(sessionId)
        if (c) c.update(update)
        // Vibe sends the initial usage before session/new answers.
        else if (update.sessionUpdate === "usage_update") this.earlyUsage?.set(sessionId, update._meta)
      },
      onRequest: (method, p) => {
        if (method !== "session/request_permission") return undefined
        return this.sessions.get(p.sessionId)?.turn?.permission(p) ?? REJECT(p)
      },
      onExit: (error) => {
        if (this.conn !== conn) return
        for (const c of this.convs) {
          c.turn?.fail(error)
          c.kill()
        }
      },
    })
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
        this.stop()
        if (!forcedFile) {
          const next = await b.findAcp(signal)
          if (next && path.resolve(next) !== path.resolve(file)) {
            return this.spawn(apiKey, server, signal, next)
          }
        }
        const e = new Error(oldVibeError(ver, file))
        e.status = 503
        throw e
      }
    }
  }

  openSession(conv, mcpServers) {
    // Vibe installs each session's tool list (even an empty one) through
    // a shared host. Queue only session/new. A refusal belongs to its
    // caller; the next session can still open and prompt independently.
    const open = () => this.#open(conv, mcpServers)
    this.registration = this.registration.then(open, open)
    return this.registration
  }

  async #open(conv, mcpServers) {
    conv.turn.check()
    if (this.retiring) throw this.retiring
    this.earlyUsage = new Map()
    writeRefusals(conv.cwd, conv.tools, conv.host)
    try {
      const s = await this.conn.request("session/new", { cwd: conv.cwd, mcpServers }, 60_000)
      if (conv.turn.error) throw conv.turn.error
      if (!s?.sessionId || this.sessions.has(s.sessionId)) throw new Error("vibe-acp returned an invalid session id")
      this.sessions.set(s.sessionId, conv)
      conv.sessionId = s.sessionId
      conv.metered(this.earlyUsage.get(s.sessionId))
      return s
    } catch (error) {
      // A timeout can leave an unacknowledged session in Vibe. Don't
      // reassign its name, but let the other sessions finish.
      if (!(error instanceof AcpError)) this.retiring = error
      throw error
    } finally {
      this.earlyUsage = null
    }
  }

  async closeSession(sessionId) {
    if (!sessionId) return
    this.sessions.delete(sessionId)
    try {
      await this.conn.request("session/close", { sessionId }, 10_000)
    } catch (error) {
      if (this.bridge.sessionsPerProc > 1) this.retiring = error
      return
    }
    // TMPDIR is shared with siblings, including sessions still opening.
    if (!this.sessions.size && !this.earlyUsage) sweepDisabledLogs(this.tmp)
  }
}

// Conv owns one session, its history and its MCP server.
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
      // A transport error invalidates the session. An ACP refusal
      // leaves it available for rewind.
      if (error && !(error instanceof AcpError)) this.kill()
    }
  }

  // lasting is how much the conversation is worth keeping: 2 when it has
  // gone on, 1 an agent's, 0 an ask made once (a title, a suggestion)
  lasting() {
    return this.wentOn ? 2 : this.agent ? 1 : 0
  }

  kill() {
    this.control?.close()
    this.control = null
    this.proc?.release(this)
    this.proc = null
    this.cwd = null
    this.host = null
    this.sessionId = null
    this.seen = null
    this.marks = []
    this.opening = null
  }

  async mcpServer() {
    if (!this.tools.list.length) return null
    const token = randomBytes(16).toString("hex")
    const control = net.createServer((socket) => this.#controlSocket(socket, token, control))
    await new Promise((resolve, reject) => {
      control.once("error", reject)
      control.listen(0, "127.0.0.1", resolve)
    })
    this.control = control
    this.turn.check()
    control.unref()
    // Vibe caches tools/list by server config with env values left out.
    // Keep the list's fingerprint in args even for per-session servers.
    return {
      name: this.host, command: process.execPath, args: [MCP_SERVER, this.tools.fingerprint],
      env: { VIBE_BRIDGE_CONTROL_PORT: String(control.address().port), VIBE_BRIDGE_TOKEN: token },
    }
  }

  update(u) {
    if (u.sessionUpdate === "config_option_update") {
      if (Array.isArray(u.configOptions)) this.configured(u.configOptions)
    } else if (u.sessionUpdate === "usage_update") {
      this.metered(u._meta)
    } else if (u.sessionUpdate === "user_message_chunk") {
      const m = this.marks.at(-1)
      if (m && !m.id && typeof u.messageId === "string") m.id = u.messageId
    } else {
      this.turn?.onUpdate(u)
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
      if (m?.token !== token || this.control !== control) return socket.end(JSON.stringify({ error: "not this bridge's" }) + "\n")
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
    const p = this.proc
    if (await this.rewind(0)) return
    this.seen = null
    this.marks = []
    if (this.sessionId) {
      const old = this.sessionId
      this.sessionId = null
      await p.closeSession(old)
    }
    this.turn.check()
    const mcpServers = []
    if (this.bridge.sessionsPerProc > 1) {
      this.control?.close()
      this.control = null
      const server = await this.mcpServer()
      if (server) {
        const env = Object.entries(server.env).map(([name, value]) => ({ name, value }))
        mcpServers.push({ ...server, env })
      }
    }
    this.meter = ZERO()
    const s = await p.openSession(this, mcpServers)
    this.opened = Date.now()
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
      if (!(await this.bridge.waitCatalog(apiKey, this.opened + this.bridge.catalogWaitMs, this.turn))) throw error
      await this.setOption("model", model)
    }
  }

  // setOption sets one of the session's options. A model the session
  // didn't offer is still asked for: vibe-acp resolves the name against
  // the account's catalog (downloaded after session/new, aliases
  // included) and refuses one it doesn't have.
  async setOption(id, value) {
    this.turn.check()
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
  constructor({ findAcp, onVersion, vibeHome, version = "0.1.0", extraEnv = {}, maxProcs, sessionsPerProc, idleMs, keepMs, toolWaitMs, reclaimMs, batchMs, catalogWaitMs, onOffered } = {}) {
    this.findAcp = findAcp
    this.onVersion = onVersion
    this.vibeHome = vibeHome
    this.tmpRoot = vibeHome ? path.join(vibeHome, "tmp") : path.join(os.tmpdir(), "mistral-vibe-tmp")
    sweepStaleRuns(this.tmpRoot)
    this.version = version
    this.extraEnv = extraEnv
    this.maxProcs = num(maxProcs, 8)
    const n = Number(sessionsPerProc)
    this.sessionsPerProc = Number.isSafeInteger(n) && n > 0 ? n : 1
    this.workers = new Set()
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
  async waitCatalog(apiKey, deadline, turn) {
    for (;;) {
      turn.check()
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

  // Reserve before the first await so concurrent starts count against
  // both caps and can share initialize. A different account needs a whole
  // process: reclaim one only if all its conversations can give it up.
  async #room(conv, keyHash, apiKey, tools, signal) {
    const since = Date.now()
    const rank = (a, b) => Number(!!a.turn) - Number(!!b.turn) || a.lasting() - b.lasting() || a.used - b.used
    for (;;) {
      if (signal?.aborted || this.closed) {
        const e = new Error("the request ended while it waited for a free vibe-acp (VIBE_BRIDGE_MAX_PROCS)")
        e.status = 499
        throw e
      }
      const workers = [...this.workers]
      let p = workers.find((w) => w.accepts(keyHash) && w.convs.size < this.sessionsPerProc)
      if (!p && workers.length < this.maxProcs) {
        p = new Worker(this, keyHash)
        this.workers.add(p)
      }
      if (p) {
        conv.tools = tools
        return p.acquire(conv, apiKey, signal)
      }
      // Prefer idle sessions. A waiting tool turn may yield after reclaimMs
      // (a subagent at the cap); never displace an answering turn.
      const reclaim = Date.now() - since >= this.reclaimMs
      const available = (c) => !c.turn || (reclaim && c.turn.waiting)
      const candidates = []
      for (const w of workers) {
        const all = [...w.convs].filter(available).sort(rank)
        if (!all.length) continue
        if (w.accepts(keyHash)) candidates.push([all[0]])
        else if (all.length === w.convs.size) candidates.push(all)
      }
      const victims = candidates.sort((a, b) => rank(a.at(-1), b.at(-1)) || a.length - b.length)[0]
      if (victims) {
        for (const c of victims) {
          c.turn?.cancel("another conversation needed its vibe-acp (VIBE_BRIDGE_MAX_PROCS)")
          c.kill()
        }
        continue
      }
      await new Promise((r) => setTimeout(r, 100))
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
    // A different tool list needs a new session.
    const same = idle.filter((c) => c.sessionId && c.tools?.fingerprint === tools.fingerprint)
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
    const rank = (c) => [alike(c) ? 0 : 1, c.tools?.fingerprint === tools.fingerprint ? 0 : 1, c.seen ? 1 : 0, c.lasting(), c.used]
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
      if (!t?.waiting || t.conv.proc?.keyHash !== keyHash) continue
      if (!Array.isArray(body.tools) || tools.fingerprint === t.tools.fingerprint) {
        watch(t, writer, signal)
        t.resume(writer, messages, results)
        return writer.ready
      }
      // Vibe has the old tool list for this session. Cancel this account's
      // waiting turn and replay the supplied history with the new list.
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
    const placeholder = new Starting(signal)
    conv.turn = placeholder
    try {
      if (conv.proc && (conv.tools.fingerprint !== tools.fingerprint || conv.proc.keyHash !== keyHash)) conv.kill()
      if (!conv.proc) await this.#room(conv, keyHash, apiKey, tools, signal)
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
        prompt = freshPrompt(body, tools, conv.host)
        conv.opening = openingOf(messages)
      }
      if (tools.list.length) conv.agent = true
      if (model) await conv.setModel(model, apiKey)
      const level = conv.thinkingFor(effort)
      if (level) await conv.setOption("thinking", level)
      placeholder.check()
      const turn = new Turn(this, conv, conv.sessionId, writer, messages, tools)
      conv.turn = turn
      conv.marked(went)
      watch(turn, writer, signal)
      turn.send(prompt)
    } catch (error) {
      if (conv.turn === placeholder) conv.turn = null
      if (!(error instanceof AcpError) || !conv.sessionId) conv.kill()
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
