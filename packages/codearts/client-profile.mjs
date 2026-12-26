import { createHash, randomBytes } from "node:crypto"
import { isIP } from "node:net"
import os from "node:os"

function localClientIp() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address
    }
  }
  return "127.0.0.1"
}

// Invalid configuration must not disable the provider or enter HTTP headers.
export function clientOptions(options = {}, warn = console.warn) {
  const defaults = { clientType: "cli", language: "zh-cn", clientIp: localClientIp() }
  const resolved = { ...defaults }
  for (const key of Object.keys(defaults)) {
    const value = options?.[key]
    if (value === undefined) continue
    try {
      // Headers can trim leading CR/LF; reject controls before normalization.
      if (typeof value !== "string" || !value.trim() || !/^[\x20-\x7e]+$/.test(value) ||
        (key === "clientType" && value !== "cli") || (key === "clientIp" && !isIP(value))) throw new TypeError()
      resolved[key] = new Headers({ value }).get("value")
    } catch {
      warn(`codearts: invalid ${key}; using default`)
    }
  }
  return resolved
}

const MASK48 = (1n << 48n) - 1n
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
let lastTime = 0
let counter = 0
function createOpenCodeId(prefix, now = Date.now()) {
  if (prefix !== "ses" && prefix !== "msg") throw new TypeError("Expected ses or msg")
  const time = Math.max(lastTime, Math.trunc(now))
  if (!Number.isSafeInteger(time) || time < 0) throw new TypeError("Invalid ID timestamp")
  if (time !== lastTime) { lastTime = time; counter = 0 }
  // Keep IDs ordered even after a clock rollback or 4095 IDs in one ms.
  if (++counter > 0xfff) { lastTime += 1; counter = 1 }
  const ordered = ((BigInt(lastTime) << 12n) + BigInt(counter)) & MASK48
  const hex = (prefix === "ses" ? ordered ^ MASK48 : ordered).toString(16).padStart(12, "0")
  let suffix = ""
  while (suffix.length < 14) {
    for (const byte of randomBytes(20)) {
      if (byte < 248 && suffix.length < 14) suffix += BASE62[byte % 62]
    }
  }
  return `${prefix}_${hex}${suffix}`
}

function textOfUserContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((part) => {
    if (typeof part === "string") return part
    if (!part || typeof part !== "object") return ""
    if (typeof part.text === "string") return part.text
    if (typeof part.content === "string" && ["text", "input_text", "output_text"].includes(part.type)) return part.content
    return ""
  }).join(" ")
}

// Balanced spans also remove nested reminders without leaking an outer tail.
function reminderSpans(text) {
  const spans = []
  let depth = 0, start = 0
  for (const match of text.matchAll(/<\/?system-reminder\b[^<>]*>/gi)) {
    const closing = /^<\//.test(match[0])
    if (!closing) {
      if (depth === 0) start = match.index
      depth++
    }
    if ((closing && depth > 0) || /\/\s*>$/.test(match[0])) {
      if (--depth === 0) spans.push([start, match.index + match[0].length])
    }
  }
  return spans
}

function stripSystemReminders(text, replacement = "") {
  for (const [start, end] of reminderSpans(text).reverse()) text = text.slice(0, start) + replacement + text.slice(end)
  return text
}

function canonicalText(text) {
  for (const [start, end] of reminderSpans(text).reverse()) {
    let before = text.slice(0, start), after = text.slice(end)
    const left = before.slice(before.trimEnd().length), right = /^\s+/.exec(after)?.[0] ?? ""
    // Only normalize the seam created by removing an injection. Ordinary code
    // indentation and whitespace elsewhere in the user's text stay significant.
    if (left && right) {
      const lines = value => (value.match(/\n/g) ?? []).length
      const separator = lines(right) >= lines(left) ? right : left
      before = before.slice(0, -left.length)
      after = after.slice(right.length)
      text = before + separator + after
    } else text = before + after
  }
  return text.trim()
}

// Host-generated prompts do not start a user turn; reminder blocks are removed
// before checking whether useful user text surrounds them.
function isSyntheticUserContent(content) {
  const raw = textOfUserContent(content).trim()
  const text = stripSystemReminders(raw).replace(/[\r\n\t]+/g, " ").trim()
  return /^<background-result\b/i.test(text) ||
    /^<(?:task-notification|system-reminder)\b/i.test(text) ||
    (/^<system-reminder\b/i.test(raw) && !text) ||
    (/Here is the first message of the conversation:/i.test(text) && /\bReply with only the title\.(?:\s|$)/i.test(text)) ||
    ((/^Provide a detailed prompt for continuing our conversation above\./i.test(text) &&
      /\b(?:helpful for continuing the conversation|summary that you write will be used)\b/i.test(text)) ||
    (/^(?:Your task is to create a detailed summary of the conversation so far|Provide a detailed summary of our conversation so far), paying close attention to the user['’]s explicit requests and your previous actions\./i.test(text) &&
      /\bcontinuing development work without losing context\b/i.test(text)) ||
    (/^You are performing a CONTEXT CHECKPOINT COMPACTION\./i.test(text) &&
      /\bCreate a handoff summary for another LLM that will resume the task\./i.test(text)))
}

const textBlock = part => typeof part === "string" || (part && typeof part === "object" &&
  (["text", "input_text", "output_text"].includes(part.type) || (!part.type && typeof part.text === "string")))

const VOLATILE_FIELDS = new Set(["cache_control", "cacheControl", "providerOptions", "provider_options"])
function canonicalValue(value, stripMetadata = true) {
  if (Array.isArray(value)) return value.map(item => canonicalValue(item, stripMetadata))
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.keys(value).sort()
    .filter(key => !stripMetadata || !VOLATILE_FIELDS.has(key))
    // Tool inputs are semantic data, even when they contain names resembling
    // transport metadata. Their strings and structured arguments stay intact.
    .map(key => [key, canonicalValue(value[key], stripMetadata && key !== "arguments" && key !== "input")]))
}

function normalizedContent(content) {
  if (typeof content === "string") content = [content]
  if (!Array.isArray(content)) return content
  const result = []
  let pending = ""
  const flush = () => {
    const text = canonicalText(pending)
    if (text) result.push({ type: "text", text })
    pending = ""
  }
  for (const part of content) {
    if (textBlock(part)) {
      pending += typeof part === "string" ? part : typeof part.text === "string" ? part.text : part.content ?? ""
    } else { flush(); result.push(part) } // Images/tool data remain significant.
  }
  flush()
  return result
}

function realUserMessage(message) {
  if (message?.role !== "user" || isSyntheticUserContent(message.content)) return false
  const content = normalizedContent(message.content)
  return !!textOfUserContent(content).trim() ||
    (Array.isArray(content) && content.some(part => part && !textBlock(part)))
}

// OpenCode can serialize a read tool's image attachment as a separate user
// message, immediately after its textual success result. It is evidence for
// the current tool call, not a new user turn. Require the exact result marker
// and a matching call in the adjacent tool batch; do not ignore images merely
// because tools appear somewhere earlier in the conversation.
function toolImageContinuation(messages, index) {
  const message = messages[index]
  if (message?.role !== "user") return false
  const content = normalizedContent(message.content)
  if (!Array.isArray(content) || !content.length || !content.every(part => part?.type === "image_url")) return false
  const result = messages[index - 1]
  if (result?.role !== "tool" || !result.tool_call_id || textOfUserContent(result.content).trim() !== "Image read successfully") return false
  let sourceIndex = index - 2
  while (messages[sourceIndex]?.role === "tool") sourceIndex--
  const source = messages[sourceIndex]
  return source?.role === "assistant" && Array.isArray(source.tool_calls) && source.tool_calls.some(call =>
    call.id === result.tool_call_id && ["read", "read_file"].includes(call.function?.name))
}

function canonicalList(messages, { keepSynthetic = false } = {}) {
  const normalized = messages.filter(message => message?.role !== "system" &&
    (keepSynthetic || message?.role !== "user" || realUserMessage(message)))
    .map(message => message?.role === "user" && Object.hasOwn(message, "content")
      ? { ...message, content: normalizedContent(message.content) } : message)
  return canonicalValue(normalized)
}

// Walk the history once and remember where each real user turn lands: the
// cold-miss path below needs those positions to reuse one hash state (#2198).
function canonicalHistory(messages) {
  const list = []
  const users = new Map()
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (message?.role === "system" || (message?.role === "user" && !realUserMessage(message))) continue
    if (message?.role === "user" && !toolImageContinuation(messages, index)) users.set(index, list.length)
    list.push(message?.role === "user" && Object.hasOwn(message, "content")
      ? { ...message, content: normalizedContent(message.content) } : message)
  }
  return { list: canonicalValue(list), users }
}
const hash = (value) => createHash("sha256").update(value).digest("hex")
const SESSION_ID = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/

// In-memory per-account TTL/LRU; stores hashes and IDs, never messages or keys.
// Reserve synchronously before the first await so parallel tool continuations
// and retries see the same turn, including after a failed HTTP response.
// Without an explicit ses, identical initial histories are indistinguishable.
// Truncation/compaction, eviction or another process can start a new inferred
// session; an explicit ses preserves the session, but not an evicted msg.
export function createTurnState(namespace, { now = Date.now, ttl = 6 * 60 * 60 * 1000, max = 2048 } = {}) {
  const turns = new Map()
  return {
    resolve(messages, headers = new Headers()) {
      const at = now()
      for (const [key, turn] of turns) if (at - turn.touched >= ttl) turns.delete(key)
      const explicit = [headers.get("x-ot-session-id"), headers.get("user-session-id")]
        .find(value => value && SESSION_ID.test(value)) ?? ""
      const { list: canonical, users: userPositions } = canonicalHistory(messages)
      const users = [...userPositions.keys()]
      const base = `${namespace}\n${explicit}\n`
      // Standalone auxiliary requests still get content-specific state rather
      // than sharing an empty normalized prefix with every background task.
      const key = users.length ? hash(`${base}${JSON.stringify(canonical.slice(0, userPositions.get(users.at(-1)) + 1))}`) : hash(`${base}auxiliary\n${JSON.stringify(canonicalList(messages, { keepSynthetic: true }))}`)
      const found = turns.get(key)
      if (found) { turns.delete(key); turns.set(key, { ...found, touched: at }); return found }
      let sessionId = explicit
      if (!sessionId && users.length > 1) {
        // Rehash prefixes with copies of one rolling state, not a fresh hash of
        // every earlier slice: a cold miss stays linear in the history size.
        const keyByPosition = new Map([...userPositions].map(([original, position]) => [position, original]))
        const prefixKeys = new Map()
        const rolling = createHash("sha256").update(`${base}[`)
        for (let position = 0; position < canonical.length; position++) {
          if (position) rolling.update(",")
          rolling.update(JSON.stringify(canonical[position]))
          if (keyByPosition.has(position)) prefixKeys.set(keyByPosition.get(position), rolling.copy().update("]").digest("hex"))
        }
        for (let i = users.length - 2; !sessionId && i >= 0; i--) sessionId = turns.get(prefixKeys.get(users[i]))?.sessionId
      }
      const turn = {
        sessionId: sessionId || createOpenCodeId("ses", at),
        messageId: createOpenCodeId("msg", at), traceId: randomBytes(16).toString("hex"), at, touched: at,
      }
      turns.set(key, turn)
      while (turns.size > max) turns.delete(turns.keys().next().value)
      return turn
    },
    // A turn CodeArts' content review refused: the same history sent again
    // starts a new turn, judged again, never one its ids let through.
    forget(turn) {
      // by its id: a turn found again is stored as a fresh copy
      for (const [key, held] of turns) if (held.messageId === turn?.messageId) turns.delete(key)
    },
  }
}

export function inferenceHeaders(turn, body, catalog, { language = "zh-cn", clientIp = localClientIp(), identityHeaders } = {}) {
  const model = catalog.find((row) => row.id === body.model)
  const name = model?.name ?? body.model
  const identity = Object.fromEntries(["ide-name", "ide-version", "plugin-name", "plugin-version"]
    .flatMap(key => identityHeaders?.get(key)?.trim() ? [[key, identityHeaders.get(key)]] : []))
  return Object.fromEntries(new Headers({
    ...identity,
    "x-ot-client-type": "CLI", "x-ot-client-version": "26.11.21", "x-ot-function": "agent-tui",
    "x-ot-session-id": turn.sessionId, "user-session-id": turn.sessionId, "user-msg-id": turn.messageId,
    "x-ot-parent-session-id": "",
    "x-ot-trace-id": turn.traceId, "x-snap-traceid": randomBytes(16).toString("hex"), "x-ot-span-id": randomBytes(8).toString("hex"),
    "created-time": new Date().toISOString(),
    "model-id": body.model, "model-name": /%[0-9a-f]{2}/i.test(name) ? name : encodeURIComponent(name),
    "X-Language": language, "client-ip": clientIp,
  }))
}
