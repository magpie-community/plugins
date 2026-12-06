import { createHash, randomBytes } from "node:crypto"

// Local reference snapshots, not a claim of gateway acceptance. The IDE preset
// follows the AgentKernel path of CodeArts Agent 26.11.400 (not legacy chat).
// Optional CLI identity fields are absent when the CLI did not provide them.
const USER_AGENT = "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4"
export const CLIENT_PROFILES = Object.freeze({
  cli: Object.freeze({
    "x-ot-client-type": "CLI", "x-ot-client-version": "26.11.21", "x-ot-function": "agent-tui",
    "ide-name": null, "ide-version": null, "plugin-name": null, "plugin-version": null,
    "user-agent": USER_AGENT,
  }),
  ide: Object.freeze({
    "x-ot-client-type": "IDE", "x-ot-client-version": "26.11.400", "x-ot-function": "agent-general",
    "ide-name": "VSCode", "ide-version": "26.11.400",
    "plugin-name": "codemate_vscode", "plugin-version": "26.11.400", "user-agent": USER_AGENT,
  }),
})

// Validate both plugin options and per-provider overrides before a loader can
// read/refresh credentials. Inference uses these same resolved values.
export function clientOptions(options = {}) {
  const clientType = options.clientType ?? "cli"
  const language = options.language ?? "zh-cn"
  const clientIp = options.clientIp ?? "127.0.0.1"
  if (clientType !== "cli" && clientType !== "ide") throw new TypeError("clientType must be cli or ide")
  if (typeof language !== "string" || !language.trim() || typeof clientIp !== "string" || !clientIp.trim()) {
    throw new TypeError("language and clientIp must be nonempty strings")
  }
  // Also reject values Headers cannot transmit, before any credential work.
  new Headers({ "x-language": language, "client-ip": clientIp })
  return { clientType, language, clientIp }
}

const MASK48 = (1n << 48n) - 1n
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
let lastTime = 0
let counter = 0
export function createOpenCodeId(prefix, now = Date.now()) {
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

export function textOfUserContent(content) {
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
  for (const match of text.matchAll(/<\/?system-reminder\b[^>]*>/gi)) {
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

export function stripSystemReminders(text, replacement = "") {
  for (const [start, end] of reminderSpans(text).reverse()) text = text.slice(0, start) + replacement + text.slice(end)
  return text
}

function canonicalText(text) {
  for (const [start, end] of reminderSpans(text).reverse()) {
    let before = text.slice(0, start), after = text.slice(end)
    const left = /\s+$/.exec(before)?.[0] ?? "", right = /^\s+/.exec(after)?.[0] ?? ""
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

// Shared by billing preview and real-user boundary selection. A leading
// reminder followed by actual user text is cleaned, not discarded wholesale.
// undefined = real user; empty = unlabelled injection; otherwise billing label.
export function internalUserPrompt(content) {
  const raw = textOfUserContent(content).trim()
  const text = stripSystemReminders(raw).replace(/[\r\n\t]+/g, " ").trim()
  if (/^<background-result\b/i.test(text)) return "Background Shell Result"
  if (/^<(?:task-notification|system-reminder)\b/i.test(text) || (/^<system-reminder\b/i.test(raw) && !text)) return ""
  if (/Here is the first message of the conversation:/i.test(text) && /\bReply with only the title\.(?:\s|$)/i.test(text)) return "Title Generation"
  if ((/^Provide a detailed prompt for continuing our conversation above\./i.test(text) &&
      /\b(?:helpful for continuing the conversation|summary that you write will be used)\b/i.test(text)) ||
    (/^(?:Your task is to create a detailed summary of the conversation so far|Provide a detailed summary of our conversation so far), paying close attention to the user['’]s explicit requests and your previous actions\./i.test(text) &&
      /\bcontinuing development work without losing context\b/i.test(text)) ||
    (/^You are performing a CONTEXT CHECKPOINT COMPACTION\./i.test(text) &&
      /\bCreate a handoff summary for another LLM that will resume the task\./i.test(text))) return "Context Compaction"
}

export const isSyntheticUserContent = content => internalUserPrompt(content) !== undefined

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

// Only the hashing copy is normalized. Never rewrite inference messages or
// tool arguments; preserve array order, tool IDs, images and ordinary text.
export function canonicalMessages(messages, { keepSynthetic = false } = {}) {
  const normalized = messages.filter(message => message?.role !== "system" &&
    (keepSynthetic || message?.role !== "user" || realUserMessage(message)))
    .map(message => message?.role === "user" && Object.hasOwn(message, "content")
      ? { ...message, content: normalizedContent(message.content) } : message)
  return JSON.stringify(canonicalValue(normalized))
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
      const explicit = headers.get("x-ot-session-id") || headers.get("user-session-id") || ""
      if (explicit && !SESSION_ID.test(explicit)) throw new TypeError("Session header must be an OpenCode ses_ ID")
      const users = messages.flatMap((message, index) =>
        realUserMessage(message) && !toolImageContinuation(messages, index) ? [index] : [])
      const prefixKey = (index) => hash(`${namespace}\n${explicit}\n${canonicalMessages(messages.slice(0, index + 1))}`)
      // Standalone auxiliary requests still get content-specific state rather
      // than sharing an empty normalized prefix with every background task.
      const key = users.length ? prefixKey(users.at(-1)) : hash(`${namespace}\n${explicit}\nauxiliary\n${canonicalMessages(messages, { keepSynthetic: true })}`)
      const found = turns.get(key)
      if (found) { turns.delete(key); turns.set(key, { ...found, touched: at }); return found }
      let sessionId = explicit
      for (let i = users.length - 2; !sessionId && i >= 0; i--) sessionId = turns.get(prefixKey(users[i]))?.sessionId
      const turn = {
        sessionId: sessionId || createOpenCodeId("ses", at),
        messageId: createOpenCodeId("msg", at), traceId: randomBytes(16).toString("hex"), at, touched: at,
      }
      turns.set(key, turn)
      while (turns.size > max) turns.delete(turns.keys().next().value)
      return turn
    },
  }
}

export function inferenceHeaders(clientType, turn, body, catalog, { language = "zh-cn", clientIp = "127.0.0.1", identityHeaders } = {}) {
  clientOptions({ clientType, language, clientIp })
  const profile = CLIENT_PROFILES[clientType]
  const model = catalog.find((row) => row.id === body.model)
  const name = model?.name ?? body.model
  return Object.fromEntries(Object.entries({
    ...Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value ?? identityHeaders?.get(key)])),
    "x-ot-session-id": turn.sessionId, "user-session-id": turn.sessionId, "user-msg-id": turn.messageId,
    "x-ot-trace-id": turn.traceId, "x-snap-traceid": turn.traceId, "x-ot-span-id": randomBytes(8).toString("hex"),
    "created-time": new Date(turn.at).toISOString().replace(/\.\d+Z$/, "Z"),
    "model-id": body.model, "model-name": /%[0-9a-f]{2}/i.test(name) ? name : encodeURIComponent(name),
    "X-Language": language, "client-ip": clientIp,
  }).filter(([, value]) => value !== null && value !== undefined && value !== ""))
}
