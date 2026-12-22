// CatPaw-native tool transport, loaded lazily only when the user enables the
// default-off `nativeTools` plugin option. It maps OpenAI tool history to the
// native round/turn payloads and turns cumulative native snapshots into the
// OpenAI chunks the gateway expects. The hardened text-tool path remains the
// default and the fallback for every request this transport does not accept.

import fs from "node:fs"

const NATIVE_IDENTITY = Object.freeze({ source: "CatX", mode: "CATX_APP" })

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/
const MAX_DESCRIPTION_CHARS = 8000
// Keep the actual native round/turn JSON below our safe budget under the
// measured ~1 MiB ingress limit. Older images are the lowest-priority history.
const NATIVE_BODY_BUDGET = 1_000_000
// Incremental continuations must stay well under the measured gateway
// timeout threshold too; an oversized queued/tool delta fails preflight and
// falls back to a fresh byte-budgeted round instead of timing out upstream.
const NATIVE_CONTINUATION_BUDGET = 500_000
const NATIVE_IMAGE_OMITTED = "[Earlier image omitted to keep the context window within limits; transcript text remains.]"
// Real production history (281 native messages) built to ~605 KB still hit
// the upstream OpenResty round timeout twice at ~97 s. Keeping the steady-state
// target at 450 KB makes the whole-group pruner drop enough old groups; the
// the exact same failed long-session request then completed upstream in 47.9 s at ~395 KB.
// The hard serializer budget above remains the final guard.
const rawHistoryBudget = Number(process.env.CATPAW_NATIVE_HISTORY_BUDGET)
const NATIVE_HISTORY_TARGET_BYTES = Math.min(Number.isFinite(rawHistoryBudget) && rawHistoryBudget > 0 ? rawHistoryBudget : 450_000, NATIVE_BODY_BUDGET)
const NATIVE_HISTORY_OMITTED = "[Earlier conversation history omitted to keep this native request within upstream limits; retained messages follow.]"

/** A request-shape rejection raised before any native round is sent. */
export class NativeValidationError extends TypeError {}

// Official desktop sends the selected context tier as a declarative model
// parameter. Only add the field when explicitly configured so the historical
// default (omit -> server's smallest tier) stays unchanged.
function nativeContextDirective(contextLength) {
  if (contextLength === null || contextLength === undefined) return {}
  if (typeof contextLength !== "string" || !/^[1-9][0-9]*$/.test(contextLength)) throw invalid("native context length must be a positive integer string or null")
  return { requestContext: { modelParams: { declarativeParams: { context: contextLength } } } }
}

function invalid(message) {
  return new NativeValidationError(message)
}

/** An upstream refusal carrying enough structure for the gateway to classify it. */
export class NativeHTTPError extends Error {
  constructor(message, { step = null, status = null, headers = null, body = null, code = null, said = null } = {}) {
    super(message)
    this.name = "NativeHTTPError"
    this.step = step
    this.status = status
    this.upstreamHeaders = headers
    this.body = body
    this.code = code
    this.said = said
  }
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

// Pre-compression source bound. The surrounding native eligibility check still
// caps the whole messages JSON at 32 MiB; Bun.Image turns large source PNGs
// into a much smaller inline JPEG before the 1 MB native request is built.
const MAX_IMAGE_URL_BYTES = 32 * 1024 * 1024
const IMAGE_DATA_PREFIXES = new Set(["data:image/png;base64", "data:image/jpeg;base64", "data:image/jpg;base64", "data:image/webp;base64"])

function validNativeImageUrl(url) {
  if (typeof url !== "string" || !url || Buffer.byteLength(url, "utf8") > MAX_IMAGE_URL_BYTES) return false
  if (/[\x00-\x1f\x7f]/.test(url)) return false
  const comma = url.indexOf(",")
  if (comma >= 0) {
    const prefix = url.slice(0, comma), body = url.slice(comma + 1)
    return IMAGE_DATA_PREFIXES.has(prefix) && body.length > 0 && /^[A-Za-z0-9+/=]+$/.test(body)
  }
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" && (parsed.port === "" || parsed.port === "443") && !parsed.username && !parsed.password && !parsed.hash
  } catch { return false }
}

/**
 * OpenAI image_url → native user-image block:
 * { type: "image_url", imageUrl: { url, detail } }. Only user messages and
 * inline PNG/JPEG/WebP or public HTTPS URLs are accepted; nothing is dropped.
 */
export function nativeImageBlock(part) {
  if (!part || typeof part !== "object" || part.type !== "image_url") throw invalid("native image block must have type=image_url")
  const hasSnake = Object.prototype.hasOwnProperty.call(part, "image_url")
  const hasCamel = Object.prototype.hasOwnProperty.call(part, "imageUrl")
  if (hasSnake && hasCamel) throw invalid("native image block must not provide both image_url and imageUrl")
  const source = hasSnake ? part.image_url : hasCamel ? part.imageUrl : undefined
  if (source === undefined || source === null) throw invalid("native image block needs image_url")
  let url, detail = "auto"
  if (typeof source === "string") url = source
  else if (source && typeof source === "object" && !Array.isArray(source)) {
    url = source.url
    if (source.detail !== undefined) {
      if (!["auto", "low", "high"].includes(source.detail)) throw invalid("native image detail must be auto, low or high")
      detail = source.detail
    }
  } else throw invalid("native image_url must be a string or {url, detail} object")
  if (!validNativeImageUrl(url)) throw invalid("native image needs inline PNG/JPEG/WebP data or a public HTTPS URL")
  return { type: "image_url", imageUrl: { url, detail } }
}

/** Convert OpenAI content to native blocks; valid user images are kept, never dropped. */
export function nativeContentBlocks(content, role = "user") {
  if (content === undefined || content === null) return []
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content) || content.length > 256) throw invalid("content must be text or <=256 blocks")
  const out = []
  for (const part of content) {
    if (typeof part === "string") { out.push({ type: "text", text: part }); continue }
    if (!part || typeof part !== "object") throw invalid("content block must be an object or string")
    if (part.type === "image_url") {
      if (role !== "user") throw invalid("native images are accepted only in user messages")
      out.push(nativeImageBlock(part))
      continue
    }
    if (["input_image", "image"].includes(part.type)) throw invalid("native images support the OpenAI image_url block shape only")
    if (part.type !== "text" && part.type !== "output_text") throw invalid(`unsupported content block type: ${String(part.type)}`)
    out.push({ type: "text", text: String(part.text ?? "") })
  }
  return out
}

/**
 * Preflight native multimodal history: validate every user image block and
 * pass inline data URLs through the official-style resize/JPEG ladder. Remote
 * HTTPS URLs are left untouched (no body bloat, no fetching user URLs here).
 * Original chat objects are never mutated; a compressed screenshot is reused
 * from an in-process cache on following turns.
 */
export async function prepareNativeImages(messages, options = {}) {
  if (!Array.isArray(messages)) throw invalid("messages must be an array")
  let codec = null
  const result = []
  const stats = { images: 0, compressed: 0, originalBytes: 0, finalBytes: 0 }
  const perMessage = []
  for (const msg of messages) {
    if (!msg || typeof msg !== "object" || msg.role !== "user" || !Array.isArray(msg.content)) {
      result.push(msg)
      perMessage.push({ images: 0, compressed: 0, originalBytes: 0, finalBytes: 0 })
      continue
    }
    const before = { ...stats }
    const content = []
    let changed = false
    for (const part of msg.content) {
      if (part?.type !== "image_url") { content.push(part); continue }
      const block = nativeImageBlock(part)
      const url = block.imageUrl.url
      stats.images += 1
      if (/^data:/i.test(url)) {
        codec ??= await import("./native_image_codec.mjs")
        let compressed
        try {
          compressed = await codec.compressNativeImageDataUrl(url, {
            targetBytes: codec.INLINE_IMAGE_TARGET_BYTES,
            hardMaxBytes: codec.INLINE_IMAGE_TARGET_BYTES,
            ...options,
          })
        } catch (e) { throw invalid(String(e?.message ?? e)) }
        if (compressed.originalBytes !== null && compressed.originalBytes !== undefined) {
          stats.originalBytes += compressed.originalBytes
          stats.finalBytes += compressed.bytes
        }
        if (compressed.compressed) {
          block.imageUrl.url = compressed.url
          stats.compressed += 1
          changed = true
        }
        content.push(block)
        continue
      }
      content.push(block)
      changed = true
    }
    result.push(changed ? { ...msg, content } : msg)
    perMessage.push({ images: stats.images - before.images, compressed: stats.compressed - before.compressed, originalBytes: stats.originalBytes - before.originalBytes, finalBytes: stats.finalBytes - before.finalBytes })
  }
  return { messages: result, stats, perMessage }
}

/**
 * Compress inline images for a fresh native round and dry-build the complete
 * request body. A fixed 640 KiB decoded target is usually enough, but large
 * tool definitions/system text or an image at the quality-25 floor can leave
 * too little room for base64 expansion. In that case retry the documented
 * lower ladder targets until the actual serialized body fits; never send a
 * request known to exceed the hard budget.
 */
export async function prepareNativeRoundInput(messages, tools, modelType, options = {}) {
  const targets = [undefined, 512 * 1024, 384 * 1024, 256 * 1024, 128 * 1024, 64 * 1024]
  let lastBudgetError = null
  // Only the newest image survives a hard image-budget overflow. We first
  // prepare all images at the normal target, then lower only the newest
  // image-bearing message. An older image with a higher size floor must not
  // abort retries: it will be omitted by buildNativeRound anyway.
  let newestImageMessage = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.role === "user" && Array.isArray(msg.content) && msg.content.some((part) => part?.type === "image_url")) { newestImageMessage = i; break }
  }
  let basePrepared = null
  for (const target of targets) {
    let prepared
    if (target === undefined) {
      prepared = await prepareNativeImages(messages, options)
      basePrepared = prepared
    } else {
      if (newestImageMessage < 0 || !basePrepared) break
      let newest
      try { newest = await prepareNativeImages([messages[newestImageMessage]], { ...options, targetBytes: target, hardMaxBytes: target }) }
      catch (e) { if (e instanceof NativeValidationError) continue; throw e }
      if (!newest.stats.compressed && newest.stats.images === 0) continue
      const merged = basePrepared.messages.slice()
      merged[newestImageMessage] = newest.messages[0]
      const old = basePrepared.perMessage[newestImageMessage]
      const stats = { ...basePrepared.stats }
      stats.compressed = stats.compressed - old.compressed + newest.stats.compressed
      stats.originalBytes = stats.originalBytes - old.originalBytes + newest.stats.originalBytes
      stats.finalBytes = stats.finalBytes - old.finalBytes + newest.stats.finalBytes
      const perMessage = basePrepared.perMessage.slice()
      perMessage[newestImageMessage] = newest.stats
      prepared = { messages: merged, stats, perMessage }
    }
    try {
      buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages: prepared.messages, tools, toolChoice: "auto", modelType, contextLength: options?.contextLength ?? null, historyTargetBytes: options?.historyTargetBytes ?? null, bodyBudget: options?.bodyBudget ?? null })
      return prepared
    } catch (e) {
      if (e instanceof NativeValidationError && String(e.message).includes("exceeds budget even with only its newest image")) { lastBudgetError = e; continue }
      throw e
    }
  }
  throw lastBudgetError || invalid("native image could not fit the upstream body budget")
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

function validateResultText(text) {
  if (Buffer.byteLength(text, "utf8") > 1024 * 1024) throw invalid("native tool result exceeds 1 MiB")
  return text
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
      const text = nativeContentBlocks(msg.content, "system").map((b) => b.text).join("\n")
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
    const content = nativeContentBlocks(msg.content, msg.role)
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
    } else if (msg.role === "user" && (content.length === 0 || content.every((b) => b.type === "text" && !String(b.text ?? "").trim())))
      throw invalid("user message content cannot be empty")
    const record = { type: msg.role, messageId, content, finished }
    // Internal-only marker: the next user message is a continuation nudge for
    // this unresolved tool group, not a new user task. WeakSet keeps it out of
    // every serialized native body.
    if (msg._nativeContinuation === true) nativeContinuationMessages.add(record)
    out.push(record)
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

// One native "turn group" is a user task and everything the assistant/tool
// exchange did for it, up to the next user task. A user continuation appended
// after tool results belongs to the preceding group. Groups are atomic so
// pruning can never leave a tool_result without its tool_use (or vice versa).
const nativeContinuationMessages = new WeakSet()

function nativeHistoryGroups(messages) {
  const groups = []
  for (const message of messages) {
    const prev = groups[groups.length - 1]
    if (!prev || (message.type === "user" && !nativeContinuationMessages.has(message))) groups.push([message])
    else prev.push(message)
  }
  return groups
}

function nativeHistoryOmissionMarker(messages) {
  const note = { type: "text", text: NATIVE_HISTORY_OMITTED }
  const first = messages[0]
  if (first?.type === "user" && Array.isArray(first.content)) {
    first.content = [note, ...first.content]
    return messages
  }
  return [{ type: "user", messageId: crypto.randomUUID(), content: [note], finished: true }, ...messages]
}

/** Build the two native request bodies for a new native tool round. */
export function buildNativeRound({ conversationId, turnRequestId, messages, tools = [], toolChoice, modelType, systemPromptContext, rulesMessage, contextLength = null, historyTargetBytes = null, bodyBudget = NATIVE_BODY_BUDGET }) {
  if (!conversationId || !turnRequestId || conversationId === turnRequestId) throw invalid("conversationId and distinct turnRequestId are required")
  const contextDirective = nativeContextDirective(contextLength)
  const normalized = buildNativeHistory(messages, () => crypto.randomUUID())
  const toolState = prepareNativeTools({ tools, tool_choice: toolChoice })
  const last = normalized.messages[normalized.messages.length - 1]
  if (!last || !(last.type === "user" || last.type === "tool")) throw invalid("native round requires a user or tool-result tail")
  const common = { conversationId, source: NATIVE_IDENTITY.source, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2" }
  const directives = {}
  const sys = systemPromptContext ?? normalized.system_prompt
  const rules = rulesMessage ?? normalized.rules_message
  if (sys) directives.systemPromptContext = { systemPromptOverride: sys }
  if (rules) directives.rulesMessage = rules
  const round = { conversationId, source: NATIVE_IDENTITY.source, messages: normalized.messages, modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2", ...directives, ...contextDirective }
  const turn = { conversationId, turnRequestId, source: NATIVE_IDENTITY.source, action: "turn", message: last, modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2", toolConfigs: toolState.configs, availableTools: toolState.available, ...directives, ...contextDirective }
  const maxBytes = () => Math.max(Buffer.byteLength(JSON.stringify(round)), Buffer.byteLength(JSON.stringify(turn)))
  let omittedImages = 0
  let omittedGroups = 0
  const totalImages = () => round.messages.reduce((n, m) => n + (m.content || []).filter((b) => b.type === "image_url").length, 0)
  // Mixed/vision history keeps the proven 1 MB hard budget so up to three
  // screenshots survive; text-only long sessions prune to the steadier timeout
  // margin. (Observed image rounds near 900 KB succeeded; pure-text rounds at
  // ~785 KB hit OpenResty 504.)
  // Never trade the latency budget for image room: an oversized round at
  // ~1 MiB reliably outruns the gateway timeout. Keep the same steady-state
  // target with or without images; the newest image is still preserved until
  // the pruner has to drop older groups.
  const requestedTarget = Number(historyTargetBytes)
  const effectiveBudget = Number.isFinite(bodyBudget) && bodyBudget > 0 ? Math.min(bodyBudget, NATIVE_BODY_BUDGET) : NATIVE_BODY_BUDGET
  const targetBytes = Number.isFinite(requestedTarget) && requestedTarget > 0 ? Math.min(requestedTarget, effectiveBudget) : NATIVE_HISTORY_TARGET_BYTES
  while (maxBytes() > targetBytes && totalImages() > 1) {
    let removed = false
    for (const m of round.messages) {
      if (m.type !== "user" || !Array.isArray(m.content)) continue
      const i = m.content.findIndex((b) => b.type === "image_url")
      if (i < 0) continue
      // Oldest image first; retain the newest and every text/tool exchange.
      m.content.splice(i, 1, { type: "text", text: NATIVE_IMAGE_OMITTED })
      omittedImages += 1
      removed = true
      break
    }
    if (!removed) throw invalid("native request exceeds budget with no removable image")
  }
  // Native-first for long text sessions: drop the oldest complete task groups,
  // never partial tool pairs. Latest task(s) stay full; the marker makes the
  // omission visible to the model.
  if (maxBytes() > targetBytes) {
    const groups = nativeHistoryGroups(round.messages)
    if (groups.length > 1) {
      // Dropping complete old groups is monotonic in serialized size. Binary
      // search the smallest prefix to omit instead of re-stringifying nearly
      // the whole history once per group (O(n²) for many small user tasks).
      let lo = 0, hi = groups.length - 1
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        round.messages = groups.slice(mid).flat()
        turn.message = round.messages[round.messages.length - 1]
        if (maxBytes() > targetBytes) lo = mid + 1
        else hi = mid
      }
      omittedGroups = lo
    }
    if (omittedGroups > 0) {
      round.messages = nativeHistoryOmissionMarker(groups.slice(omittedGroups).flat())
      turn.message = round.messages[round.messages.length - 1]
    }
    // The omission marker itself can push a boundary vision round over the
    // hard body budget; dropping one more complete group is still cheaper than
    // refusing (and matches what the binary search would have chosen).
  while (maxBytes() > effectiveBudget && omittedGroups < groups.length - 1) {
      omittedGroups += 1
      round.messages = nativeHistoryOmissionMarker(groups.slice(omittedGroups).flat())
      turn.message = round.messages[round.messages.length - 1]
    }
  }
  if (maxBytes() > effectiveBudget) {
    if (totalImages() === 0) throw invalid("native request exceeds the upstream body budget")
    throw invalid("native request exceeds budget even with only its newest image")
  }
  return { roundBody: round, turnBody: turn, requestContext: { system_prompt: sys || "", rules_message: rules || "" }, toolState, messages: round.messages, omittedImages, omittedGroups }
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

/**
 * Transaction model for one native conversation. It deliberately has no
 * network code: the live adapter sends only request bodies produced here,
 * and only when the default-off `nativeTools` option is enabled. One object
 * covers one HTTP request: idle -> streaming -> awaiting_tools (client must
 * send results in a fresh round) or complete. There is no in-object resume.
 * A stream without native DONE/EOS stays unsettled and is never successful.
 */
export class NativeConversation {
  constructor({ idFactory = () => crypto.randomUUID(), contextLength = null, historyTargetBytes = null, bodyBudget = null } = {}) {
    this.newId = idFactory
    this.phase = "idle"
    this.conversationId = null
    this.turnRequestId = null
    this.revision = 0
    this.lastSnapshot = null
    this.lastTurn = null
    this.error = null
    // Retained only for an in-process stateful continuation on the official
    // same-conversation protocol. None of this is serialized twice.
    this.pendingCalls = []
    this.modelType = 77
    this.contextLength = contextLength
    // A full-history fallback round must be built with the latency-safe
    // budgets the caller measured from the inbound request. Keeping them on
    // the state (and using them in beginRound) is what actually bounds the
    // round body sent upstream — a dry-run in prepareNativeRoundInput alone
    // never reached the real builder.
    this.historyTargetBytes = Number.isFinite(Number(historyTargetBytes)) && Number(historyTargetBytes) > 0 ? Number(historyTargetBytes) : null
    this.bodyBudget = Number.isFinite(Number(bodyBudget)) && Number(bodyBudget) > 0 ? Number(bodyBudget) : null
    this.systemPromptContext = ""
    this.rulesMessage = ""
    this.toolConfigs = []
    this.availableTools = []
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
    const built = buildNativeRound({ conversationId, turnRequestId, messages, tools, toolChoice, modelType, contextLength: this.contextLength, historyTargetBytes: this.historyTargetBytes, bodyBudget: this.bodyBudget ?? NATIVE_BODY_BUDGET })
    const last = built.messages[built.messages.length - 1]
    if (!last || !(last.type === "user" || last.type === "tool")) throw this._fail("native round requires the history to end with a user message or real tool results")
    this.phase = "streaming"
    this.conversationId = conversationId
    this.turnRequestId = turnRequestId
    this.revision = 0
    this.lastSnapshot = null
    this.lastTurn = null
    this.error = null
    this.pendingCalls = []
    this.modelType = modelType
    this.systemPromptContext = built.requestContext.system_prompt
    this.rulesMessage = built.requestContext.rules_message
    this.toolConfigs = built.toolState.configs
    this.availableTools = built.toolState.available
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
      if (parsed.text.length < this.lastSnapshot.text.length || !parsed.text.startsWith(this.lastSnapshot.text)) throw this._fail("native assistant text regressed or changed while streaming")
      if (parsed.reasoning.length < this.lastSnapshot.reasoning.length || !parsed.reasoning.startsWith(this.lastSnapshot.reasoning)) throw this._fail("native reasoning regressed or changed while streaming")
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
   * Official same-conversation tool continuation: add one native tool message
   * carrying every result for the pending calls and issue only `/turn`, with
   * no second `/round`. Results are reordered into the assistant's native
   * tool_use order regardless of the client's completion order.
   */
  continueWithToolResults(results) {
    if (this.phase !== "awaiting_tools") throw this._fail(`cannot continue with tool results in phase ${this.phase}`)
    if (!Array.isArray(results) || results.length !== this.pendingCalls.length) throw this._fail("tool result count does not match pending native calls")
    const byId = new Map()
    for (const result of results) {
      if (!result || typeof result.toolCallId !== "string" || !result.toolCallId) throw this._fail("tool result missing toolCallId")
      if (byId.has(result.toolCallId)) throw this._fail("duplicate tool result for one native call")
      const pending = this.pendingCalls.find((c) => c.id === result.toolCallId)
      if (!pending) throw this._fail("tool result id does not belong to a pending native call")
      const text = validateResultText(nativeToolResult(result.content))
      byId.set(result.toolCallId, { pending, text })
    }
    if (byId.size !== this.pendingCalls.length) throw this._fail("not every pending native call has a real result")
    const blocks = []
    for (const pending of this.pendingCalls) {
      const got = byId.get(pending.id)
      blocks.push({ type: "tool_result", toolCallId: pending.id, toolName: pending.name, toolResult: got.text })
    }
    const last = { type: "tool", messageId: this.newId(), finished: true, content: blocks }
    const directives = {}
    if (this.systemPromptContext) directives.systemPromptContext = { systemPromptOverride: this.systemPromptContext }
    if (this.rulesMessage) directives.rulesMessage = this.rulesMessage
    const turnBody = {
      conversationId: this.conversationId, turnRequestId: this.newId(), source: NATIVE_IDENTITY.source, action: "turn", message: last,
      modelType: this.modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: this.toolConfigs, availableTools: this.availableTools, ...directives, ...nativeContextDirective(this.contextLength),
    }
    if (Buffer.byteLength(JSON.stringify(turnBody)) > NATIVE_CONTINUATION_BUDGET) throw invalid("native tool continuation exceeds the upstream body budget")
    this.pendingCalls = []
    this.lastSnapshot = null
    this.lastTurn = null
    this.turnRequestId = turnBody.turnRequestId
    this.phase = "streaming"
    return { mode: "tool_continuation", conversationId: this.conversationId, turnRequestId: this.turnRequestId, roundBody: null, turnBody }
  }

  /**
   * Official queued-message resume: pending tool results are immediately
   * followed by one or more queued user messages. The official CLI puts
   * `[toolResultMessage, ...userMessages]` into `pendingRoundMessages` and
   * prechecks them with a new round on the SAME conversationId. Only this
   * delta is sent, never a fresh full-history conversation.
   */
  queuedContinuation({ results, userMessages }) {
    if (this.phase !== "awaiting_tools") throw this._fail(`cannot continue queued messages in phase ${this.phase}`)
    if (!Array.isArray(results) || results.length !== this.pendingCalls.length) throw this._fail("tool result count does not match pending native calls")
    if (!Array.isArray(userMessages) || !userMessages.length) throw this._fail("queued continuation needs at least one user message")
    const byId = new Map()
    for (const result of results) {
      if (!result || typeof result.toolCallId !== "string" || !result.toolCallId) throw this._fail("queued continuation tool result missing toolCallId")
      if (byId.has(result.toolCallId)) throw this._fail("duplicate queued continuation tool result")
      const pending = this.pendingCalls.find((c) => c.id === result.toolCallId)
      if (!pending) throw this._fail("queued continuation result id does not belong to a pending native call")
      const text = validateResultText(nativeToolResult(result.content))
      byId.set(result.toolCallId, { pending, text })
    }
    if (byId.size !== this.pendingCalls.length) throw this._fail("queued continuation requires one result per pending call")
    const resultBlocks = []
    for (const pending of this.pendingCalls) {
      const got = byId.get(pending.id)
      resultBlocks.push({ type: "tool_result", toolCallId: pending.id, toolName: pending.name, toolResult: got.text })
    }
    const queued = userMessages.map((message) => {
      if (!message || typeof message !== "object" || message.role !== "user") throw invalid("queued continuation entries must be user messages")
      const content = nativeContentBlocks(message.content, "user")
      if (!content.length || content.every((b) => b.type === "text" && !String(b.text ?? "").trim())) throw invalid("queued continuation user message cannot be empty")
      return { type: "user", messageId: this.newId(), content, finished: true }
    })
    const toolMessage = { type: "tool", messageId: this.newId(), finished: true, content: resultBlocks }
    const directives = {}
    if (this.systemPromptContext) directives.systemPromptContext = { systemPromptOverride: this.systemPromptContext }
    if (this.rulesMessage) directives.rulesMessage = this.rulesMessage
    const context = nativeContextDirective(this.contextLength)
    const roundBody = {
      conversationId: this.conversationId,
      source: NATIVE_IDENTITY.source, messages: [toolMessage, ...queued], modelType: this.modelType,
      mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      ...directives, ...context,
    }
    const turnRequestId = this.newId()
    const turnBody = {
      conversationId: this.conversationId, turnRequestId, source: NATIVE_IDENTITY.source, action: "turn", message: queued.at(-1),
      modelType: this.modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: this.toolConfigs, availableTools: this.availableTools, ...directives, ...context,
    }
    if (Math.max(Buffer.byteLength(JSON.stringify(roundBody)), Buffer.byteLength(JSON.stringify(turnBody))) > NATIVE_CONTINUATION_BUDGET) throw invalid("native queued continuation exceeds the upstream body budget")
    this.turnRequestId = turnRequestId
    this.pendingCalls = []
    this.lastSnapshot = null
    this.lastTurn = null
    this.phase = "streaming"
    return { mode: "queued_continuation", conversationId: this.conversationId, turnRequestId, roundBody, turnBody }
  }

  /**
   * Official long-lived conversation: after a clean final answer, the next
   * real user task is sent as a further `/turn` on the same conversationId.
   * No history is replayed; the server already owns prior turns.
   */
  continueWithUserMessage(message) {
    if (this.phase !== "complete") throw this._fail(`cannot continue with a user message in phase ${this.phase}`)
    if (!message || typeof message !== "object" || message.role !== "user") throw this._fail("a continued user turn needs a user message")
    const content = nativeContentBlocks(message.content, "user")
    if (!content.length || content.every((b) => b.type === "text" && !String(b.text ?? "").trim())) throw this._fail("user message content cannot be empty")
    const last = { type: "user", messageId: this.newId(), content, finished: true }
    const directives = {}
    if (this.systemPromptContext) directives.systemPromptContext = { systemPromptOverride: this.systemPromptContext }
    if (this.rulesMessage) directives.rulesMessage = this.rulesMessage
    const turnBody = {
      conversationId: this.conversationId, turnRequestId: this.newId(), source: NATIVE_IDENTITY.source, action: "turn", message: last,
      modelType: this.modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: this.toolConfigs, availableTools: this.availableTools, ...directives, ...nativeContextDirective(this.contextLength),
    }
    if (Buffer.byteLength(JSON.stringify(turnBody)) > NATIVE_CONTINUATION_BUDGET) throw invalid("native user continuation exceeds the upstream body budget")
    this.pendingCalls = []
    this.lastSnapshot = null
    this.lastTurn = null
    this.turnRequestId = turnBody.turnRequestId
    this.phase = "streaming"
    return { mode: "user_continuation", conversationId: this.conversationId, turnRequestId: this.turnRequestId, roundBody: null, turnBody }
  }

  /**
   * Official queued-message semantics for a completed conversation: a client
   * can append several user-role messages after one assistant answer (the
   * real prompt plus injected goal/reminder notes). They are one queued batch
   * on the same conversation — a delta `/round` carrying those user messages,
   * then `/turn` with the last one. No history is replayed.
   */
  continueWithQueuedUsers(userMessages) {
    if (this.phase !== "complete") throw this._fail(`cannot continue with queued user messages in phase ${this.phase}`)
    if (!Array.isArray(userMessages) || !userMessages.length) throw this._fail("queued user continuation needs at least one user message")
    const queued = userMessages.map((message) => {
      if (!message || typeof message !== "object" || message.role !== "user") throw invalid("queued user continuation entries must be user messages")
      const content = nativeContentBlocks(message.content, "user")
      if (!content.length || content.every((b) => b.type === "text" && !String(b.text ?? "").trim())) throw invalid("queued user message cannot be empty")
      return { type: "user", messageId: this.newId(), content, finished: true }
    })
    const directives = {}
    if (this.systemPromptContext) directives.systemPromptContext = { systemPromptOverride: this.systemPromptContext }
    if (this.rulesMessage) directives.rulesMessage = this.rulesMessage
    const context = nativeContextDirective(this.contextLength)
    const roundBody = {
      conversationId: this.conversationId,
      source: NATIVE_IDENTITY.source, messages: queued, modelType: this.modelType,
      mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      ...directives, ...context,
    }
    const turnRequestId = this.newId()
    const turnBody = {
      conversationId: this.conversationId, turnRequestId, source: NATIVE_IDENTITY.source, action: "turn", message: queued.at(-1),
      modelType: this.modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: this.toolConfigs, availableTools: this.availableTools, ...directives, ...context,
    }
    if (Math.max(Buffer.byteLength(JSON.stringify(roundBody)), Buffer.byteLength(JSON.stringify(turnBody))) > NATIVE_CONTINUATION_BUDGET) throw invalid("native queued user continuation exceeds the upstream body budget")
    this.turnRequestId = turnRequestId
    this.pendingCalls = []
    this.lastSnapshot = null
    this.lastTurn = null
    this.phase = "streaming"
    return { mode: "queued_users_continuation", conversationId: this.conversationId, turnRequestId, roundBody, turnBody }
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

function nativeContextInfoCandidate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const out = {}
  let found = false
  for (const key of ["contextWindowTokens", "maxOutputTokens", "maxTokens", "compactThresholdTokens", "totalUsageTokens"]) {
    if (value[key] === undefined || value[key] === null) continue
    if (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > Number.MAX_SAFE_INTEGER) throw invalid(`native contextInfo ${key} is not a valid non-negative integer`)
    out[key] = value[key]
    found = true
  }
  if (value.compactRatio !== undefined && value.compactRatio !== null) {
    if (typeof value.compactRatio !== "number" || !Number.isFinite(value.compactRatio) || value.compactRatio < 0) throw invalid("native contextInfo compactRatio is not a valid non-negative number")
    out.compactRatio = value.compactRatio
    found = true
  }
  return found ? out : null
}

function nativeContextInfoFromEvent(parsed, payload, message) {
  const found = []
  for (const holder of [parsed, payload, message]) {
    if (!holder || typeof holder !== "object") continue
    const candidate = nativeContextInfoCandidate(holder.contextInfo)
    if (candidate) found.push(candidate)
  }
  if (!found.length) return null
  for (const info of found) if (JSON.stringify(info) !== JSON.stringify(found[0])) throw invalid("native upstream contextInfo sources conflict")
  return found[0]
}

/**
 * Official CLI threshold formula (falling back to the server's explicit
 * compactThresholdTokens when that is the only value present). A tight result
 * means the plugin must not extend the same server conversation; it renews a
 * fresh native round so the byte-budgeted history is trimmed server-side.
 */
export function nativeContextBudget(contextInfo) {
  if (!contextInfo || typeof contextInfo !== "object") return { tight: false, used: null, threshold: null }
  const used = Number.isInteger(contextInfo.totalUsageTokens) ? contextInfo.totalUsageTokens : null
  let threshold = null
  if (Number.isInteger(contextInfo.contextWindowTokens) && contextInfo.contextWindowTokens > 0 && Number.isInteger(contextInfo.maxOutputTokens) && contextInfo.maxOutputTokens > 0) {
    threshold = contextInfo.contextWindowTokens - Math.min(contextInfo.maxOutputTokens, 20000) - 13000
  } else if (Number.isInteger(contextInfo.maxTokens) && contextInfo.maxTokens > 0) {
    threshold = contextInfo.maxTokens - 13000
  } else if (Number.isInteger(contextInfo.compactThresholdTokens) && contextInfo.compactThresholdTokens > 0) {
    threshold = contextInfo.compactThresholdTokens
  }
  if (threshold !== null && threshold <= 0) threshold = null
  return { tight: used !== null && threshold !== null && used >= threshold, used, threshold }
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
    this.contextInfo = null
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
    if (err) {
      const code = Number.isInteger(parsed?.code) ? parsed.code : Number.isInteger(parsed?.data?.code) ? parsed.data.code : null
      const said = String(parsed?.msg ?? parsed?.message ?? parsed?.error?.message ?? parsed?.data?.msg ?? "")
      throw new NativeHTTPError(err, { step: "turn", code, said: said || err })
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid("native event envelope must be an object")
    const payload = parsed.data !== undefined ? parsed.data : parsed
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalid("native event data envelope must be an object")
    const candidates = [payload.message, payload.data && typeof payload.data === "object" ? payload.data.message : undefined, payload.result && typeof payload.result === "object" ? payload.result.message : undefined].filter((m) => m !== undefined && m !== null)
    if (candidates.length > 1 && candidates.some((x) => JSON.stringify(x) !== JSON.stringify(candidates[0]))) throw invalid("native upstream message envelopes conflict")
    const usage = nativeUsageFromEvent(parsed, payload, payload.message)
    if (usage) this.usage = usage
    const contextInfo = nativeContextInfoFromEvent(parsed, payload, payload.message)
    if (contextInfo) this.contextInfo = contextInfo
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
 * Official `summary_stream` uses the same SSE transport but emits cumulative
 * `type:"user"` snapshots, a final user summary message and optionally
 * retainedMessageIds. It is a protocol transaction of its own and never feeds
 * the main conversation snapshot state machine.
 */
export class NativeSummaryStream {
  constructor() {
    this.reader = new NativeSSEReader()
    this.done = false
    this.contextInfo = null
    this.summaryMessage = null
    this.retainedMessageIds = []
    this.retainedSeen = false
    this.lastText = ""
    this.lastReasoning = ""
  }

  _event(event) {
    if (typeof event.name === "string" && event.name.toLowerCase() === "error") throw invalid("native summary sent a named error event")
    if (!event.complete) throw invalid("native summary SSE event is incomplete at EOF")
    if (event.name !== undefined && event.name !== "" && event.name !== "message") throw invalid(`unsupported native summary SSE event name: ${event.name}`)
    const raw = event.data.trim()
    if (raw === "[DONE]") {
      if (this.done) throw invalid("native summary DONE repeated")
      if (!this.summaryMessage) throw invalid("native summary DONE arrived before the finished summary message")
      this.done = true
      return
    }
    if (this.done) throw invalid("native summary carried data after DONE")
    if (!raw) throw invalid("native summary SSE event has no data")
    let parsed
    try { parsed = JSON.parse(raw) } catch { throw invalid("native summary SSE data is not complete JSON") }
    const err = nativeFrameError(parsed)
    if (err) {
      const code = Number.isInteger(parsed?.code) ? parsed.code : Number.isInteger(parsed?.data?.code) ? parsed.data.code : null
      const said = String(parsed?.msg ?? parsed?.message ?? parsed?.error?.message ?? parsed?.data?.msg ?? "")
      throw new NativeHTTPError(err, { step: "summary", code, said: said || err })
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid("native summary event envelope must be an object")
    const payload = parsed.data !== undefined ? parsed.data : parsed
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalid("native summary event data must be an object")
    const contextInfo = nativeContextInfoFromEvent(parsed, payload, payload.message)
    if (contextInfo) this.contextInfo = contextInfo
    const retained = parsed.retainedMessageIds ?? payload.retainedMessageIds
    if (retained !== undefined) {
      // Official schema is array(string|nullish) followed by filtering. Real
      // summary_stream while a tool call is pending includes null holes.
      if (!Array.isArray(retained) || retained.length > 100000 || retained.some((id) => id !== null && id !== undefined && typeof id !== "string")) throw invalid("native summary retainedMessageIds must be an array of strings or nullish holes")
      this.retainedMessageIds = retained.filter((id) => typeof id === "string" && id.length > 0)
      this.retainedSeen = true
    }
    const candidates = [payload.message, payload.data && typeof payload.data === "object" ? payload.data.message : undefined, payload.result && typeof payload.result === "object" ? payload.result.message : undefined].filter((m) => m !== undefined && m !== null)
    if (candidates.length > 1 && candidates.some((x) => JSON.stringify(x) !== JSON.stringify(candidates[0]))) throw invalid("native summary message envelopes conflict")
    const message = candidates[0]
    if (message === undefined) return
    if (typeof message !== "object" || Array.isArray(message) || message.type !== "user") throw invalid("native summary expected a user summary message snapshot")
    if (typeof message.finished !== "boolean") throw invalid("native summary message needs boolean finished")
    let text = "", reasoning = ""
    if (message.content !== undefined) {
      if (!Array.isArray(message.content)) throw invalid("native summary snapshot content must be blocks")
      for (const block of message.content) {
        if (!block || typeof block !== "object" || typeof block.text !== "string") throw invalid("native summary snapshot contains an unsupported content block")
        text += block.text
        if (block.reasoningContent !== undefined && block.reasoningContent !== null) {
          if (typeof block.reasoningContent !== "string") throw invalid("native summary reasoningContent must be a string")
          reasoning += block.reasoningContent
        }
      }
    }
    if (message.finished) {
      if (!Array.isArray(message.content)) throw invalid("native summary final message needs content blocks")
      for (const block of message.content) {
        if (!block || block.type !== "text" || typeof block.text !== "string") throw invalid("native summary final message contains unsupported content")
      }
      if (message.id !== undefined && typeof message.id !== "string") throw invalid("native summary message id must be a string")
      if (this.summaryMessage && message.id !== undefined && this.summaryMessage.id !== undefined && message.id !== this.summaryMessage.id) throw invalid("native summary message identity changed after finished")
      // Real summary_stream sends two finished snapshots with the same message
      // id: first the raw analysis/summary, then the post-processed continuation
      // summary carrying retainedMessageIds. Official CLI overwrites its
      // summaryMessage on every finished user snapshot, so the last finished
      // snapshot is authoritative and may legitimately differ from earlier raw
      // text. Unfinished snapshots after it are still rejected below.
      this.summaryMessage = message
    } else {
      // Real summary_stream can repeat the final cumulative snapshot (for
      // example once with retainedMessageIds), but an unfinished snapshot
      // after a finished one is still a protocol regression.
      if (this.summaryMessage) throw invalid("native summary emitted an unfinished snapshot after the finished summary")
      if (text.length < this.lastText.length || !text.startsWith(this.lastText)) throw invalid("native summary text regressed or changed while streaming")
      if (reasoning.length < this.lastReasoning.length || !reasoning.startsWith(this.lastReasoning)) throw invalid("native summary reasoning regressed or changed while streaming")
      this.lastText = text
      this.lastReasoning = reasoning
    }
  }

  push(text) { return this.reader.push(text, (event) => this._event(event)) }

  finish() {
    this.reader.finish((event) => this._event(event))
    if (!this.done) throw invalid("native summary stream is missing DONE")
    if (!this.summaryMessage) throw invalid("native summary stream has no finished user summary")
    if (!this.contextInfo) throw invalid("native summary finished without final contextInfo")
    if (!this.retainedSeen) throw invalid("native summary finished without retainedMessageIds")
    return { summaryMessage: this.summaryMessage, retainedMessageIds: [...this.retainedMessageIds], contextInfo: this.contextInfo }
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
  constructor({ origin, headers, fetchImpl = fetch, auditPath = null }) {
    if (typeof origin !== "string" || !/^https?:\/\//.test(origin)) throw invalid("native transport origin must be http(s)")
    if (typeof fetchImpl !== "function") throw invalid("native transport needs fetch")
    this.origin = origin
    this.headers = { ...headers }
    this.fetchImpl = fetchImpl
    this.auditPath = typeof auditPath === "string" && auditPath ? auditPath : null
  }

  // Rare, large native upstream bodies are the ones that can outrun the
  // gateway timeout. Keep a bounded one-line record so a failure can be
  // attributed to an actual serialized round/turn size instead of guessed.
  _audit(step, body) {
    if (!this.auditPath) return
    let bytes = 0
    try { bytes = Buffer.byteLength(JSON.stringify(body), "utf8") } catch { return }
    if (bytes < 300_000) return
    try {
      fs.appendFileSync(this.auditPath, JSON.stringify({ t: new Date().toISOString(), step, bytes }) + "\n")
    } catch {}
  }

  _headers(extra) {
    const out = {}
    for (const [k, v] of Object.entries(this.headers)) if (!["content-type", "accept"].includes(k.toLowerCase())) out[k] = v
    for (const [k, v] of Object.entries(extra)) out[k] = v
    return out
  }

  async _json(path, body, signal) {
    const step = path.endsWith("/round") ? "round" : "event"
    this._audit(step, body)
    let res
    try {
      res = await this.fetchImpl(this.origin + path, {
        method: "POST",
        headers: this._headers({
          "content-type": "application/json", accept: "application/json",
          "m-spanid": step === "round" ? "0.2" : "0.3",
          "m-spanname": step === "round" ? "conversation.round" : "conversation.event",
        }),
        body: JSON.stringify(body),
        signal,
      })
    } catch (e) {
      throw new NativeHTTPError(`native ${path} network failure: ${String(e?.message ?? e)}`, { step })
    }
    let text
    try { text = await res.text() } catch (e) { throw new NativeHTTPError(`native ${path} response read failure: ${String(e?.message ?? e)}`, { step }) }
    if (res.status !== 200) throw new NativeHTTPError(`native ${path} HTTP ${res.status}: ${text.slice(0, 240)}`, { step, status: res.status, headers: res.headers, body: text })
    let parsed
    try { parsed = JSON.parse(text) } catch { throw new NativeHTTPError(`native ${path} returned non-JSON`, { step }) }
    const err = nativeFrameError(parsed)
    if (err) {
      const code = Number.isInteger(parsed?.code) ? parsed.code : Number.isInteger(parsed?.data?.code) ? parsed.data.code : null
      const said = String(parsed?.msg ?? parsed?.message ?? parsed?.error?.message ?? parsed?.data?.msg ?? "")
      throw new NativeHTTPError(`${path}: ${err}`, { step, code, said: said || err })
    }
    return parsed
  }

  /**
   * Send round, event and turn and wait until the upstream accepts the turn
   * (HTTP status, content type and readable body). Only then may a streaming
   * caller commit to an HTTP 200 SSE response. The turn body itself is read
   * later by readTurn so a long generation can still stream incrementally.
   */
  async openRound(state, request, signal) {
    const envelope = state.beginRound(request)
    try {
      // A new round must be accepted before opening its turn.
      await this._json("/api/agent/conversation/round", envelope.roundBody, signal)
      await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "running" } }, signal)
    } catch (e) {
      state.error = String(e?.message ?? e)
      throw e
    }
    return this._openTurnResponse(state, envelope.turnBody, signal)
  }

  /** Official queued-message resume: delta round on the same conversation. */
  async openQueuedRound(state, request, signal) {
    const envelope = state.queuedContinuation(request)
    try {
      // Official CLI marks the interrupted tool turn completed before starting
      // the queued-message round. Without this status event the backend still
      // considers the conversation executing and rejects /round with business
      // code 400 ("会话正在执行中，无法创建新轮次").
      await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "completed" } }, signal)
      await this._json("/api/agent/conversation/round", envelope.roundBody, signal)
      await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "running" } }, signal)
    } catch (e) {
      state.error = String(e?.message ?? e)
      throw e
    }
    return this._openTurnResponse(state, envelope.turnBody, signal)
  }

  async _openTurnResponse(state, turnBody, signal) {
    this._audit("turn", turnBody)
    let res
    try {
      res = await this.fetchImpl(this.origin + "/api/agent/conversation/turn", {
        method: "POST",
        headers: this._headers({
          "content-type": "application/json", accept: "text/event-stream", enableheartbeat: "true",
          "m-spanid": "0.4.1", "m-spanname": "conversation.turn",
        }),
        body: JSON.stringify(turnBody), signal,
      })
    } catch (e) {
      state.error = `native turn network failure: ${String(e?.message ?? e)}`
      throw new NativeHTTPError(state.error, { step: "turn" })
    }
    if (res.status !== 200) {
      let text = ""
      try { text = await res.text() } catch {}
      state.error = `native turn HTTP ${res.status}: ${text.slice(0, 240)}`
      throw new NativeHTTPError(state.error, { step: "turn", status: res.status, headers: res.headers, body: text })
    }
    const ct = String(res.headers?.get?.("content-type") || "")
    if (ct && !ct.toLowerCase().includes("text/event-stream")) {
      let text = ""
      try { text = await res.text() } catch {}
      try {
        const parsed = JSON.parse(text)
        const err = nativeFrameError(parsed)
        if (err) {
          const code = Number.isInteger(parsed?.code) ? parsed.code : Number.isInteger(parsed?.data?.code) ? parsed.data.code : null
          const said = String(parsed?.msg ?? parsed?.message ?? parsed?.error?.message ?? parsed?.data?.msg ?? "")
          state.error = `/api/agent/conversation/turn: ${err}`
          throw new NativeHTTPError(state.error, { step: "turn", code, said: said || err })
        }
      } catch (e) {
        if (e instanceof NativeHTTPError) throw e
      }
      throw new Error(`native turn returned ${ct}, expected text/event-stream`)
    }
    if (!res.body || typeof res.body.getReader !== "function") throw new Error("native turn response has no readable body")
    return res
  }

  /**
   * Continue an existing native conversation with real tool results: no new
   * round/event, only the official `/turn` on the same conversationId. Header
   * and status validation are shared with a fresh round, so errors retain the
   * gateway classifications and streaming commits only after acceptance.
   */
  async continueWithToolResults(state, results, signal) {
    const envelope = state.continueWithToolResults(results)
    return this._openTurnResponse(state, envelope.turnBody, signal)
  }

  async continueWithUserMessage(state, message, signal) {
    const envelope = state.continueWithUserMessage(message)
    return this._openTurnResponse(state, envelope.turnBody, signal)
  }

  /** Several queued user messages on a completed conversation: delta round + turn. */
  async continueWithQueuedUsers(state, userMessages, signal) {
    const envelope = state.continueWithQueuedUsers(userMessages)
    try {
      // Same order the official CLI uses for queued messages: close the prior
      // round, send only the delta round, mark running, then the final turn.
      await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "completed" } }, signal)
      await this._json("/api/agent/conversation/round", envelope.roundBody, signal)
      await this._json("/api/agent/conversation/event", { conversationId: envelope.conversationId, eventType: "conversation", data: { status: "running" } }, signal)
    } catch (e) {
      state.error = String(e?.message ?? e)
      throw e
    }
    return this._openTurnResponse(state, envelope.turnBody, signal)
  }

  /**
   * Ask the official backend to summarize/compact this live conversation.
   * Tested protocol: the conversation already owns its messages, so no
   * transcriptPath/message is needed; a summary request uses the same source,
   * modelType, tool version/configs and permission mode as the round. The
   * response must carry a finished type=user summary and native DONE.
   */
  async summaryStream(state, signal) {
    if (!state.conversationId) throw invalid("cannot summarize before a native conversation exists")
    const directives = {}
    if (state.systemPromptContext) directives.systemPromptContext = { systemPromptOverride: state.systemPromptContext }
    if (state.rulesMessage) directives.rulesMessage = state.rulesMessage
    const body = {
      conversationId: state.conversationId, turnRequestId: crypto.randomUUID(), source: NATIVE_IDENTITY.source, action: "summary_stream",
      modelType: state.modelType, mode: NATIVE_IDENTITY.mode, permissionMode: "unsafeBypassPermissions", toolVersion: "2.0.2",
      toolConfigs: state.toolConfigs, availableTools: state.availableTools, ...directives, ...nativeContextDirective(state.contextLength),
    }
    if (Buffer.byteLength(JSON.stringify(body)) > NATIVE_BODY_BUDGET) throw invalid("native summary request exceeds the upstream body budget")
    let res
    try {
      res = await this.fetchImpl(this.origin + "/api/agent/conversation/turn", {
        method: "POST", headers: this._headers({ "content-type": "application/json", accept: "text/event-stream", enableheartbeat: "true", "m-spanid": "0.4.1", "m-spanname": "conversation.turn" }),
        body: JSON.stringify(body), signal,
      })
    } catch (e) { throw new NativeHTTPError(`native summary network failure: ${String(e?.message ?? e)}`, { step: "summary" }) }
    if (res.status !== 200) {
      let text = ""
      try { text = await res.text() } catch {}
      throw new NativeHTTPError(`native summary HTTP ${res.status}: ${text.slice(0, 240)}`, { step: "summary", status: res.status, headers: res.headers, body: text })
    }
    const ct = String(res.headers?.get?.("content-type") || "")
    if (!ct.toLowerCase().includes("text/event-stream")) {
      let text = ""
      try { text = await res.text() } catch {}
      throw new NativeHTTPError(`native summary returned ${ct || "no content-type"}, expected text/event-stream: ${text.slice(0, 240)}`, { step: "summary", body: text })
    }
    const reader = res.body?.getReader?.()
    if (!reader) throw invalid("native summary response has no readable body")
    const stream = new NativeSummaryStream(), decoder = new TextDecoder()
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_WIRE_BYTES) throw new Error("native summary response exceeds 1 GiB wire sanity limit")
        const text = decoder.decode(value, { stream: true })
        if (text) stream.push(text)
      }
      const tail = decoder.decode()
      if (tail) stream.push(tail)
      return stream.finish()
    } finally { try { reader.releaseLock?.() } catch {} }
  }

  /** Consume a turn already accepted by openRound, settling only on clean EOF + DONE. */
  async readTurn(res, state, onSnapshot = null) {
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
      return { ...settled, usage: stream.usage, contextInfo: stream.contextInfo, bytes }
    } finally {
      try { reader.releaseLock?.() } catch {}
    }
  }

  /** Begin a native round and consume the whole turn (non-streaming callers). */
  async beginRound(state, request, signal, onSnapshot = null) {
    const res = await this.openRound(state, request, signal)
    return this.readTurn(res, state, onSnapshot)
  }
}
