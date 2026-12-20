// CatPaw-native tool transport, loaded lazily only when the user enables the
// default-off `nativeTools` plugin option. It maps OpenAI tool history to the
// native round/turn payloads and turns cumulative native snapshots into the
// OpenAI chunks the gateway expects. The hardened text-tool path remains the
// default and the fallback for every request this transport does not accept.

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/
const MAX_DESCRIPTION_CHARS = 8000
// Keep the actual native round/turn JSON below our safe budget under the
// measured ~1 MiB ingress limit.
const NATIVE_BODY_BUDGET = 1_000_000

function invalid(message) {
  return new TypeError(message)
}

function validName(name) {
  return typeof name === "string" && TOOL_NAME.test(name)
}

/** Convert OpenAI function tools into CatPaw native toolConfigs + availableTools. */
export function prepareNativeTools(body = {}) {
  const raw = body.tools
  if (raw === undefined || raw === null) return { configs: [], available: [], choice: nativeChoice(body.tool_choice) }
  if (!Array.isArray(raw) || raw.length > 256) throw invalid("tools must be an array of at most 256 functions")
  const seen = new Set()
  const configs = []
  const available = []
  for (const tool of raw) {
    if (!tool || tool.type !== "function") throw invalid("native tools accept type=function only")
    const fn = tool.function
    if (!fn || typeof fn !== "object") throw invalid("tool.function must be an object")
    const name = fn.name
    if (!validName(name)) throw invalid(`invalid tool name: ${String(name)}`)
    if (seen.has(name)) throw invalid(`duplicate tool name: ${name}`)
    seen.add(name)
    if (fn.strict === true) throw invalid("strict=true is not supported by the native tool transport")
    const inputSchema = fn.parameters && typeof fn.parameters === "object" ? fn.parameters : { type: "object", properties: {} }
    const description = fn.description === undefined || fn.description === null ? "" : String(fn.description)
    if (description.length > MAX_DESCRIPTION_CHARS) throw invalid("tool description too long")
    const config = { name, enable: true, fromClient: true, inputSchema }
    if (description) config.description = description
    configs.push(config)
    available.push(name)
  }
  const choice = nativeChoice(body.tool_choice)
  if (choice === "required" && !configs.length) throw invalid("required tool_choice needs at least one tool")
  if (choice && typeof choice === "object" && !configs.some((c) => c.name === choice.function?.name)) throw invalid("named tool_choice is not declared")
  return { configs, available, choice }
}

export function nativeChoice(value) {
  if (value === undefined || value === null || value === "auto") return "auto"
  if (value === "none" || value === "required") return value
  if (typeof value === "string") return { type: "function", function: { name: value } }
  if (typeof value === "object") {
    if (value.type === "function" || value.type === "tool") {
      const name = value.function?.name || value.name
      return name ? { type: "function", function: { name } } : "required"
    }
    if (value.type === "required" || value.type === "any") return "required"
    if (value.type === "none") return "none"
  }
  return "auto"
}

/** Convert OpenAI text content to native text blocks; images stay on the refusing text path. */
export function nativeContentBlocks(content) {
  if (content === undefined || content === null) return []
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content) || content.length > 256) throw invalid("content must be text or <=256 blocks")
  const out = []
  for (const part of content) {
    if (typeof part === "string") { out.push({ type: "text", text: part }); continue }
    if (!part || typeof part !== "object") throw invalid("content block must be an object or string")
    if (part.type !== "text" && part.type !== "output_text") throw invalid(`unsupported content block type: ${String(part.type)}`)
    out.push({ type: "text", text: String(part.text ?? "") })
  }
  return out
}

function nativeToolArguments(value) {
  let raw = value
  if (raw && typeof raw === "object") raw = JSON.stringify(raw)
  if (typeof raw !== "string" || !raw.trim()) throw invalid("tool arguments must be a JSON-object string or object")
  let parsed
  try { parsed = JSON.parse(raw) } catch { throw invalid("tool arguments are not complete JSON") }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid("tool arguments must be an object")
  return raw
}

function nativeToolResult(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) throw invalid("tool result content must be text or text blocks")
  if (content.every((p) => typeof p === "string")) return content.join("\n")
  if (content.every((p) => p && (p.type === "text" || p.type === "output_text") && typeof p.text === "string")) return content.map((p) => p.text).join("\n")
  throw invalid("tool result contains unsupported non-text blocks")
}

/**
 * Convert OpenAI chat history to CatPaw's native structured message records.
 * System/developer instructions are separated into systemPromptContext /
 * rulesMessage as the native client does. All messages receive native IDs from
 * the caller (the real integration must persist and reuse them).
 */
export function buildNativeHistory(messages, idFactory = () => crypto.randomUUID()) {
  if (!Array.isArray(messages) || !messages.length) throw invalid("messages must be a non-empty array")
  const system = []
  const rules = []
  const out = []
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") throw invalid("message must be an object")
    if (msg.role === "system" || msg.role === "developer") {
      const text = nativeContentBlocks(msg.content).map((b) => b.text).join("\n")
      if (!text.trim()) throw invalid("directive must contain text")
      ;(msg.role === "system" ? system : rules).push(text)
      continue
    }
    if (!["user", "assistant", "tool"].includes(msg.role)) throw invalid(`unsupported role: ${String(msg.role)}`)
    const messageId = typeof msg.id === "string" && msg.id ? msg.id : idFactory()
    const finished = msg.finished === undefined ? true : Boolean(msg.finished)
    if (msg.role === "tool") {
      const callId = msg.tool_call_id
      if (typeof callId !== "string" || !callId.trim()) throw invalid("tool message requires tool_call_id")
      const block = { type: "tool_result", toolCallId: callId, toolResult: nativeToolResult(msg.content) }
      if (typeof msg.name === "string" && msg.name.trim()) block.toolName = msg.name.trim()
      out.push({ type: "tool", messageId, content: [block], finished })
      continue
    }
    const content = nativeContentBlocks(msg.content)
    if (msg.role === "assistant") {
      if (typeof msg.reasoning_content === "string" && msg.reasoning_content) {
        if (content.length) content[0].reasoningContent = msg.reasoning_content
        else content.push({ type: "text", text: "", reasoningContent: msg.reasoning_content })
      }
      for (const call of msg.tool_calls || []) {
        const name = call?.function?.name
        const id = call?.id
        if (!validName(name)) throw invalid(`invalid native tool name: ${String(name)}`)
        if (typeof id !== "string" || !id.trim()) throw invalid("assistant tool_call missing id")
        content.push({ type: "tool_use", toolCallId: id, toolName: name, toolParams: nativeToolArguments(call.function.arguments) })
      }
    } else if (msg.role === "user" && content.length === 0) throw invalid("user message content cannot be empty")
    out.push({ type: msg.role, messageId, content, finished })
  }
  // The native protocol rejects adjacent `tool` messages ("tool 消息后面只能
  // 是 user 或 assistant"). OpenAI emits one tool message per result, so merge
  // a consecutive tool run into ONE native tool message carrying multiple
  // tool_result blocks. Also merge adjacent assistant messages when either
  // side has no tool_use, mirroring the proven native normalizer.
  const merged = []
  for (const msg of out) {
    const prev = merged[merged.length - 1]
    if (prev && prev.type === "tool" && msg.type === "tool") {
      prev.content.push(...msg.content)
      continue
    }
    const prevCalls = prev?.type === "assistant" ? prev.content.some((b) => b.type === "tool_use") : false
    const nextCalls = msg.type === "assistant" ? msg.content.some((b) => b.type === "tool_use") : false
    if (prev && prev.type === "assistant" && msg.type === "assistant" && (!prevCalls || !nextCalls)) {
      prev.content.push(...msg.content)
      continue
    }
    merged.push(msg)
  }
  return { messages: merged, system_prompt: system.length ? system.join("\n\n") : null, rules_message: rules.length ? rules.join("\n\n") : null }
}

/** Build the two native request bodies for a new native tool round. */
export function buildNativeRound({ conversationId, turnRequestId, messages, tools = [], toolChoice, modelType, systemPromptContext, rulesMessage }) {
  if (!conversationId || !turnRequestId || conversationId === turnRequestId) throw invalid("conversationId and distinct turnRequestId are required")
  const normalized = buildNativeHistory(messages, () => crypto.randomUUID())
  const toolState = prepareNativeTools({ tools, tool_choice: toolChoice })
  const last = normalized.messages[normalized.messages.length - 1]
  if (!last || !(last.type === "user" || last.type === "tool")) throw invalid("native round requires a user or tool-result tail")
  const identity = { source: "CatX", mode: "CATX_APP" }
  const common = { conversationId, source: identity.source, mode: identity.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2" }
  const directives = {}
  const sys = systemPromptContext ?? normalized.system_prompt
  const rules = rulesMessage ?? normalized.rules_message
  if (sys) directives.systemPromptContext = { systemPromptOverride: sys }
  if (rules) directives.rulesMessage = rules
  const round = { conversationId, source: identity.source, messages: normalized.messages, modelType, mode: identity.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2", ...directives }
  const turn = { conversationId, turnRequestId, source: identity.source, action: "turn", message: last, modelType, mode: identity.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2", toolConfigs: toolState.configs, availableTools: toolState.available, ...directives }
  if (Math.max(Buffer.byteLength(JSON.stringify(round)), Buffer.byteLength(JSON.stringify(turn))) > NATIVE_BODY_BUDGET)
    throw invalid("native request exceeds the upstream body budget")
  return { roundBody: round, turnBody: turn, requestContext: { system_prompt: sys || "", rules_message: rules || "" }, toolState, messages: normalized.messages }
}

/** Parse one cumulative native snapshot's message into text/reasoning/tool calls. */
export function parseNativeSnapshot(message) {
  if (!message || typeof message !== "object" || !Array.isArray(message.content)) throw invalid("native snapshot message requires content[]")
  const calls = []
  const seen = new Set()
  let text = ""
  let reasoning = ""
  for (const block of message.content) {
    if (!block || typeof block !== "object") throw invalid("native content block must be object")
    if (block.type === "text") {
      if (typeof block.text === "string") text += block.text
      if (typeof block.reasoningContent === "string") reasoning += block.reasoningContent
      continue
    }
    if (block.type === "tool_use") {
      if (typeof block.toolCallId !== "string" || !block.toolCallId) throw invalid("native tool_use missing toolCallId")
      if (seen.has(block.toolCallId)) throw invalid("native snapshot has duplicate toolCallId")
      seen.add(block.toolCallId)
      if (!validName(block.toolName)) throw invalid("native tool_use has invalid toolName")
      if (typeof block.toolParams !== "string") throw invalid("native toolParams must be JSON text")
      let args, partial = false
      try { args = JSON.parse(block.toolParams) } catch {
        if (message.finished) throw invalid("finished native message has incomplete toolParams JSON")
        partial = true
      }
      if (!partial && (!args || typeof args !== "object" || Array.isArray(args))) throw invalid("native toolParams must be a JSON object")
      calls.push({ id: block.toolCallId, type: "function", function: { name: block.toolName, arguments: block.toolParams }, partial })
      continue
    }
    throw invalid(`unsupported native block type: ${String(block.type)}`)
  }
  return { text, reasoning, calls, finished: Boolean(message.finished) }
}

function sameCallShape(a, b) {
  if (!a || !b || a.id !== b.id || a.function.name !== b.function.name) return false
  if (a.function.arguments === b.function.arguments) return true
  // A not-yet-finished snapshot may carry only a prefix of JSON arguments.
  // Once complete, earlier arguments are immutable.
  return Boolean(b.partial) && a.function.arguments.startsWith(b.function.arguments)
}

function validateResultText(text) {
  if (Buffer.byteLength(text, "utf8") > 1024 * 1024) throw invalid("native tool result exceeds 1 MiB")
  return text
}

/**
 * Transaction model for one native conversation. It deliberately has no
 * network code: the live adapter sends only request bodies produced here,
 * and only when the default-off `nativeTools` option is enabled. State:
 *   idle -> streaming -> awaiting_tools -> streaming(continuation) -> complete
 * A stream without native DONE/EOS stays unsettled and is never successful.
 */
export class NativeConversation {
  constructor({ idFactory = () => crypto.randomUUID() } = {}) {
    this.newId = idFactory
    this.phase = "idle"
    this.conversationId = null
    this.turnRequestId = null
    this.revision = 0
    this.history = []
    this.systemPromptContext = null
    this.rulesMessage = null
    this.tools = []
    this.toolChoice = "auto"
    this.modelType = 77
    this.lastSnapshot = null
    this.lastTurn = null
    this.pendingCalls = []
    this.error = null
  }

  _fail(message) {
    this.error = message
    return invalid(message)
  }

  /** Start a brand-new native round. Requires a user-tail conversation. */
  beginRound({ messages, tools = [], toolChoice = "auto", modelType = 77 }) {
    if (this.phase !== "idle" && this.phase !== "complete") throw this._fail(`cannot begin a round in phase ${this.phase}`)
    const conversationId = this.newId()
    const turnRequestId = this.newId()
    const built = buildNativeRound({ conversationId, turnRequestId, messages, tools, toolChoice, modelType })
    const last = built.messages[built.messages.length - 1]
    if (!last || !(last.type === "user" || last.type === "tool")) throw this._fail("native round requires the history to end with a user message or real tool results")
    this.phase = "streaming"
    this.conversationId = conversationId
    this.turnRequestId = turnRequestId
    this.revision = 0
    this.history = built.messages.slice()
    this.systemPromptContext = built.requestContext.system_prompt
    this.rulesMessage = built.requestContext.rules_message
    this.tools = tools
    this.toolChoice = toolChoice
    this.modelType = modelType
    this.lastSnapshot = null
    this.lastTurn = null
    this.error = null
    this._toolState = built.toolState
    return { mode: "new_round", conversationId, turnRequestId, roundBody: built.roundBody, turnBody: built.turnBody }
  }

  /** Feed one complete cumulative upstream message snapshot. */
  observeSnapshot(message) {
    if (this.phase !== "streaming") throw this._fail(`cannot observe a snapshot in phase ${this.phase}`)
    if (!message || typeof message !== "object") throw this._fail("native snapshot must be an object")
    const parsed = parseNativeSnapshot(message)
    if (message.id !== undefined && typeof message.id !== "string") throw this._fail("native message id must be a string")
    if (this.lastSnapshot) {
      if (message.id !== undefined && this.lastSnapshot.messageId !== undefined && message.id !== this.lastSnapshot.messageId) throw this._fail("native message identity changed within one turn")
      if (!message.finished && this.lastSnapshot.finished) throw this._fail("finished native message was reopened")
      if (parsed.calls.length < this.lastSnapshot.calls.length) throw this._fail("native tool call list regressed")
      for (let i = 0; i < this.lastSnapshot.calls.length; i++) {
        if (!sameCallShape(parsed.calls[i], this.lastSnapshot.calls[i])) throw this._fail("an earlier native tool call changed while streaming")
      }
    }
    this.lastSnapshot = { messageId: message.id, finished: parsed.finished, text: parsed.text, reasoning: parsed.reasoning, calls: parsed.calls }
    return { text: parsed.text, reasoning: parsed.reasoning, calls: parsed.calls, finished: parsed.finished }
  }

  /**
   * Settle after the HTTP stream has reached a real protocol terminator.
   * Missing DONE, unfinished message or mismatched terminal snapshot is an error.
   */
  settleTurn({ doneObserved = false, eofObserved = false } = {}) {
    if (this.phase !== "streaming") throw this._fail(`cannot settle in phase ${this.phase}`)
    if (!doneObserved) throw this._fail("native stream is missing the protocol DONE marker")
    if (!eofObserved) throw this._fail("native stream has not reached clean HTTP EOF")
    if (!this.lastSnapshot) throw this._fail("native stream produced no message snapshot")
    if (!this.lastSnapshot.finished) throw this._fail("native message is not finished; the turn remains unsettled")
    const calls = this.lastSnapshot.calls
    this.revision += 1
    this.lastTurn = { requestId: this.turnRequestId, text: this.lastSnapshot.text, reasoning: this.lastSnapshot.reasoning, calls }
    if (calls.some((c) => c.partial)) throw this._fail("native turn ended with incomplete tool parameters")
    if (calls.length) {
      this.pendingCalls = calls.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments }))
      this.phase = "awaiting_tools"
      return { status: "tool_calls", calls, text: this.lastSnapshot.text, reasoning: this.lastSnapshot.reasoning, revision: this.revision }
    }
    this.pendingCalls = []
    this.phase = "complete"
    return { status: "stop", text: this.lastSnapshot.text, reasoning: this.lastSnapshot.reasoning, revision: this.revision }
  }

  /**
   * Continue the SAME native conversation with real tool results. The caller
   * supplies only the results for the currently pending native calls; all
   * ids/names must match the assistant's native tool_use blocks exactly.
   */
  continueWithToolResults(results) {
    if (this.phase !== "awaiting_tools") throw this._fail(`cannot continue with tool results in phase ${this.phase}`)
    if (!Array.isArray(results) || results.length !== this.pendingCalls.length) throw this._fail("tool result count does not match pending native calls")
    const byId = new Map()
    for (const result of results) {
      if (!result || typeof result.toolCallId !== "string") throw this._fail("tool result missing toolCallId")
      if (byId.has(result.toolCallId)) throw this._fail("duplicate tool result for one native call")
      const pending = this.pendingCalls.find((c) => c.id === result.toolCallId)
      if (!pending) throw this._fail("tool result id does not belong to a pending native call")
      const text = nativeToolResult(result.content)
      validateResultText(text)
      byId.set(result.toolCallId, { pending, text })
    }
    if (byId.size !== this.pendingCalls.length) throw this._fail("not every pending native call has a real result")
    // Append ONE native tool message containing every real result block in
    // the order the pending calls appeared (adjacent native tool messages are
    // rejected upstream).
    const toolBlocks = []
    for (const pending of this.pendingCalls) {
      const result = byId.get(pending.id)
      toolBlocks.push({ type: "tool_result", toolCallId: pending.id, toolName: pending.name, toolResult: result.text })
    }
    const last = { type: "tool", messageId: this.newId(), finished: true, content: toolBlocks }
    this.history = [...this.history, last].slice(-4096)
    this.turnRequestId = this.newId()
    const system = this.systemPromptContext
    const directives = {}
    if (system) directives.systemPromptContext = { systemPromptOverride: system }
    if (this.rulesMessage) directives.rulesMessage = this.rulesMessage
    const turnBody = {
      conversationId: this.conversationId, turnRequestId: this.turnRequestId, source: "CatX", action: "turn", message: last,
      modelType: this.modelType, mode: "CATX_APP", permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: this._toolState.configs, availableTools: this._toolState.available, ...directives,
    }
    this.pendingCalls = []
    this.lastSnapshot = null
    this.phase = "streaming"
    return { mode: "tool_continuation", conversationId: this.conversationId, turnRequestId: this.turnRequestId, roundBody: null, turnBody }
  }

  /** Client cancellation: the native turn can no longer be resumed as if it completed. */
  cancel(reason = "client cancelled") {
    if (this.phase === "streaming" || this.phase === "awaiting_tools") {
      this.phase = "cancelled"
      this.error = reason
      this.pendingCalls = []
      this.lastSnapshot = null
      return true
    }
    return false
  }
}

// Native messages are cumulative: a legitimate long generation repeats the
// whole growing message in every frame, so total wire bytes can be orders of
// magnitude larger than the final answer (observed: >64 MiB for ~500 KiB of
// streamed reasoning/content/tool arguments over 2,061 events). Keep only
// generous sanity ceilings; never turn normal quadratic wire growth into a
// protocol failure. Per-event and per-chunk limits still bound transient
// memory. NativeTurnStream no longer retains past snapshots.
const MAX_EVENT_BYTES = 16 * 1024 * 1024
const MAX_WIRE_BYTES = 1024 * 1024 * 1024
const MAX_EVENTS = 1_000_000

/**
 * Bounded SSE framing for the native Windows/desktop CatPaw protocol. Feed it
 * decoded text chunks; it dispatches an event only on a blank line. Comments
 * (heartbeats) are ignored, unknown fields fail closed, and text left at EOF
 * is never promoted to a complete event.
 */
export class NativeSSEReader {
  constructor() {
    this.line = ""
    this.dataLines = []
    this.eventName = undefined
    this.hasData = false
    this.skipLF = false
    this.firstLine = true
    this.eventBytes = 0
    this.wireBytes = 0
    this.events = 0
  }

  _consumeLine(onEvent) {
    let line = this.line
    this.line = ""
    if (this.firstLine) {
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1)
      this.firstLine = false
    }
    if (line === "") { this._dispatch(true, onEvent); this.eventBytes = 0; return }
    if (line.startsWith(":")) return
    const sep = line.indexOf(":")
    const field = sep < 0 ? line : line.slice(0, sep)
    let value = sep < 0 ? "" : line.slice(sep + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    if (field === "data") {
      if (this.hasData) this.dataLines.push("\n")
      this.dataLines.push(value)
      this.hasData = true
    } else if (field === "event") {
      if (value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) throw invalid("native SSE event name is too long or contains control characters")
      if (this.eventName !== undefined && this.eventName !== value) throw invalid("native SSE event has conflicting names")
      this.eventName = value
    } else if (field === "id" || field === "retry") {
// Transport hints only; this adapter never reconnects or replays.
    } else {
      throw invalid("native SSE contains an unknown field or non-SSE data")
    }
  }

  _dispatch(complete, onEvent) {
    if (!this.hasData && this.eventName === undefined) return
    this.events += 1
    if (this.events > MAX_EVENTS) throw invalid("native SSE event count exceeds budget")
    const event = { name: this.eventName, data: this.dataLines.join(""), complete }
    this.eventName = undefined
    this.dataLines = []
    this.hasData = false
    onEvent(event)
  }

  /** Feed one already-decoded text fragment; returns event count processed. */
  push(text, onEvent) {
    if (typeof text !== "string") throw invalid("NativeSSEReader.push expects decoded text")
    this.wireBytes += Buffer.byteLength(text, "utf8")
    if (this.wireBytes > MAX_WIRE_BYTES) throw invalid("native upstream stream exceeds 1 GiB wire sanity limit")
    let count = 0
    let currentEventStart = this.events
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (this.skipLF) {
        this.skipLF = false
        if (ch === "\n") continue
      }
      this.eventBytes += Buffer.byteLength(ch, "utf8")
      if (this.eventBytes > MAX_EVENT_BYTES) throw invalid("native SSE event exceeds 16 MiB sanity limit")
      if (ch === "\r" || ch === "\n") {
        this._consumeLine(onEvent)
        this.skipLF = ch === "\r"
      } else {
        this.line += ch
      }
    }
    return this.events - currentEventStart
  }

  finish(onEvent) {
    if (this.line !== "") this._consumeLine(onEvent)
    this._dispatch(false, onEvent)
    if (this.eventBytes !== 0) throw invalid("native SSE EOF left an unterminated metadata block or comment")
  }
}

function nativeFrameError(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return depth > 4 ? "native error envelope too deep" : null
  if (value.error !== undefined && value.error !== null) return `native upstream error event: ${typeof value.error === "string" ? value.error : JSON.stringify(value.error).slice(0, 300)}`
  if (value.type === "error") return "native upstream returned type=error"
  if (Object.prototype.hasOwnProperty.call(value, "code")) {
    if (!Number.isInteger(value.code)) return "native upstream business code is not a known numeric success code"
    if (value.code !== 0 && value.code !== 200) {
      const said = value.msg || value.message || value.error?.message || ""
      return `native upstream business error code=${value.code}${said ? `: ${String(said).slice(0, 500)}` : ""}`
    }
  }
  for (const f of ["data", "result"]) if (value[f] && typeof value[f] === "object") {
    const nested = nativeFrameError(value[f], depth + 1)
    if (nested) return nested
  }
  return null
}

function nativeUsageCandidate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const pick = (...keys) => {
    let found
    for (const key of keys) {
      if (value[key] === undefined || value[key] === null) continue
      const n = value[key]
      if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw invalid(`native usage ${key} is not a valid non-negative integer`)
      if (found !== undefined && found !== n) throw invalid(`native usage fields ${keys.join("/")} conflict`)
      found = n
    }
    return found
  }
  const prompt = pick("prompt_tokens", "promptTokens")
  const completion = pick("completion_tokens", "completionTokens")
  const total = pick("total_tokens", "totalTokens")
  if (prompt === undefined && completion === undefined && total === undefined) return null
  if (prompt === undefined || completion === undefined || total === undefined) return null
  if (total < completion) throw invalid("native usage total is smaller than completion tokens")
  const promptTokens = Math.max(prompt, total - completion)
  return { prompt_tokens: promptTokens, completion_tokens: completion, total_tokens: promptTokens + completion }
}

function nativeUsageFromEvent(parsed, payload, message) {
  const found = []
  for (const holder of [parsed, payload, message]) {
    if (!holder || typeof holder !== "object") continue
    if (holder.usage !== undefined && holder.usage !== null) found.push(holder.usage)
    const nested = holder.contextInfo && typeof holder.contextInfo === "object" ? holder.contextInfo.usage : undefined
    if (nested !== undefined && nested !== null) found.push(nested)
  }
  if (!found.length) return null
  const normalized = found.map(nativeUsageCandidate).filter(Boolean)
  if (!normalized.length) return null
  for (const u of normalized) if (JSON.stringify(u) !== JSON.stringify(normalized[0])) throw invalid("native upstream usage sources conflict")
  return normalized[0]
}

/**
 * Reduces an entire native turn stream into user-visible cumulative snapshots
 * and settles the transaction only after a clean EOF carrying native DONE.
 */
export class NativeTurnStream {
  constructor(conversation, onSnapshot = null) {
    if (!(conversation instanceof NativeConversation)) throw invalid("NativeTurnStream needs a NativeConversation")
    if (onSnapshot !== null && onSnapshot !== undefined && typeof onSnapshot !== "function") throw invalid("native snapshot callback must be a function")
    this.conversation = conversation
    this.reader = new NativeSSEReader()
    this.done = false
    this.usage = null
    this.snapshotCount = 0
    this.onSnapshot = onSnapshot || null
  }

  _event(event) {
    if (typeof event.name === "string" && event.name.toLowerCase() === "error") throw invalid("native upstream sent a named error event")
    if (!event.complete) throw invalid("native SSE event is incomplete at EOF")
    if (event.name !== undefined && event.name !== "" && event.name !== "message") throw invalid(`unsupported native SSE event name: ${event.name}`)
    const raw = event.data.trim()
    if (raw === "[DONE]") {
      if (this.done) throw invalid("native DONE repeated")
      const snap = this.conversation.lastSnapshot
      if (!snap || !snap.finished) throw invalid("native DONE arrived before a finished message snapshot")
      this.done = true
      return
    }
    if (this.done) throw invalid("native stream carried data after DONE")
    if (!raw) throw invalid("native SSE event has no data")
    let parsed
    try { parsed = JSON.parse(raw) } catch { throw invalid("native SSE data is not complete JSON; refusing to skip it") }
    const err = nativeFrameError(parsed)
    if (err) throw invalid(err)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid("native event envelope must be an object")
    const payload = parsed.data !== undefined ? parsed.data : parsed
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalid("native event data envelope must be an object")
    const candidates = [payload.message, payload.data && typeof payload.data === "object" ? payload.data.message : undefined, payload.result && typeof payload.result === "object" ? payload.result.message : undefined].filter((m) => m !== undefined && m !== null)
    if (candidates.length > 1 && candidates.some((x) => JSON.stringify(x) !== JSON.stringify(candidates[0]))) throw invalid("native upstream message envelopes conflict")
    const usage = nativeUsageFromEvent(parsed, payload, payload.message)
    if (usage) this.usage = usage
    const message = candidates[0]
    if (message === undefined) return // usage/heartbeat only: advances no execution state
    const snapshot = this.conversation.observeSnapshot(message)
    this.snapshotCount += 1
    if (this.onSnapshot) this.onSnapshot(snapshot)
  }

  push(text) {
    return this.reader.push(text, (event) => this._event(event))
  }

  finish() {
    this.reader.finish((event) => this._event(event))
    return this.conversation.settleTurn({ doneObserved: this.done, eofObserved: true })
  }
}

/**
 * Transport adapter for the optional native path. It is injectable and
 * never chooses the upstream host by itself: credentials and headers come from
 * the already-authenticated official plugin. No retry or resend is performed —
 * failure after a turn may have been accepted is reported as unsettled rather
 * than risking duplicate tool execution.
 */
export class NativeHTTPTransport {
  constructor({ origin, headers, fetchImpl = fetch }) {
    if (typeof origin !== "string" || !/^https?:\/\//.test(origin)) throw invalid("native transport origin must be http(s)")
    if (typeof fetchImpl !== "function") throw invalid("native transport needs fetch")
    this.origin = origin
    this.headers = { ...headers }
    this.fetchImpl = fetchImpl
  }

  _headers(extra) {
    const out = {}
    for (const [k, v] of Object.entries(this.headers)) if (!["content-type", "accept"].includes(k.toLowerCase())) out[k] = v
    for (const [k, v] of Object.entries(extra)) out[k] = v
    return out
  }

  async _json(path, body, signal) {
    let res
    try {
      res = await this.fetchImpl(this.origin + path, {
        method: "POST",
        headers: this._headers({ "content-type": "application/json", accept: "application/json" }),
        body: JSON.stringify(body),
        signal,
      })
    } catch (e) {
      throw new Error(`native ${path} network failure: ${String(e?.message ?? e)}`)
    }
    const text = await res.text()
    if (res.status !== 200) throw new Error(`native ${path} HTTP ${res.status}: ${text.slice(0, 240)}`)
    let parsed
    try { parsed = JSON.parse(text) } catch { throw new Error(`native ${path} returned non-JSON`) }
    const err = nativeFrameError(parsed)
    if (err) throw new Error(`${path}: ${err}`)
    if (parsed && typeof parsed === "object" && parsed.code !== undefined && parsed.code !== 0 && parsed.code !== 200) {
      const said = parsed.msg || parsed.message || parsed.error?.message || ""
      throw new Error(`native ${path} rejected code=${parsed.code}${said ? `: ${String(said).slice(0, 300)}` : ""}`)
    }
    return parsed
  }

  async _readTurn(res, state, onSnapshot = null) {
    if (res.status !== 200) throw new Error(`native turn HTTP ${res.status}: ${String(await res.text()).slice(0, 240)}`)
    const ct = String(res.headers?.get?.("content-type") || "")
    if (ct && !ct.toLowerCase().includes("text/event-stream")) throw new Error(`native turn returned ${ct}, expected text/event-stream`)
    if (!res.body || typeof res.body.getReader !== "function") throw new Error("native turn response has no readable body")
    const reader = res.body.getReader()
    const decoder = new TextDecoder("utf-8", { fatal: true })
    const stream = new NativeTurnStream(state, onSnapshot)
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_WIRE_BYTES) throw new Error("native turn response exceeds 1 GiB wire sanity limit")
        const text = decoder.decode(value, { stream: true })
        if (text) stream.push(text)
      }
      const tail = decoder.decode()
      if (tail) stream.push(tail)
      const settled = stream.finish()
      return { ...settled, usage: stream.usage, bytes }
    } finally {
      try { reader.releaseLock?.() } catch {}
    }
  }

  /** Begin a real native round on this already-authenticated transport. */
  async beginRound(state, request, signal, onSnapshot = null) {
    const envelope = state.beginRound(request)
    // A new round must be accepted before opening its turn.
    await this._json("/api/agent/conversation/round", envelope.roundBody, signal)
    await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "running" } }, signal)
    let res
    try {
      res = await this.fetchImpl(this.origin + "/api/agent/conversation/turn", {
        method: "POST",
        headers: this._headers({ "content-type": "application/json", accept: "text/event-stream", enableheartbeat: "true" }),
        body: JSON.stringify(envelope.turnBody), signal,
      })
    } catch (e) {
      state.error = `native turn network failure after round accepted: ${String(e?.message ?? e)}`
      throw new Error(state.error)
    }
    return this._readTurn(res, state, onSnapshot)
  }

  /** Continue the same native conversation with real tool results. */
  async continueWithToolResults(state, results, signal, onSnapshot = null) {
    const envelope = state.continueWithToolResults(results)
    let res
    try {
      res = await this.fetchImpl(this.origin + "/api/agent/conversation/turn", {
        method: "POST",
        headers: this._headers({ "content-type": "application/json", accept: "text/event-stream", enableheartbeat: "true" }),
        body: JSON.stringify(envelope.turnBody), signal,
      })
    } catch (e) {
      state.error = `native continuation network failure: ${String(e?.message ?? e)}`
      throw new Error(state.error)
    }
    return this._readTurn(res, state, onSnapshot)
  }
}
