import { documentText, requireDocumentText, searchResultText, toolReferenceText, validateImageBlock } from "./media.mjs"
export { sanitizeInputSchema, normalizeToolCatalog, expandToolSchema, ensureGeminiArrayItems, toolChoiceDirective } from "./tool-schema.mjs"
import { randomUUID } from "node:crypto"

export class BridgeError extends Error {
  constructor(statusCode, message, code = undefined, { noRetry = false, retryAfter = undefined, headers = undefined } = {}) {
    super(message)
    this.statusCode = statusCode
    this.code = code
    this.noRetry = noRetry
    this.retryAfter = retryAfter
    this.headers = headers
  }
}

export function anthropicErrorType(status) {
  if (status === 400) return "invalid_request_error"
  if (status === 401) return "authentication_error"
  if (status === 403) return "permission_error"
  if (status === 404) return "not_found_error"
  if (status === 429) return "rate_limit_error"
  if (status === 503 || status === 529) return "overloaded_error"
  return "api_error"
}

export function jsonError(status, message, code = undefined, { headers = undefined, noRetry = false, retryAfter = undefined } = {}) {
  const errorType = anthropicErrorType(status)
  return new Response(
    JSON.stringify({
      type: "error",
      error: {
        type: errorType,
        ...(code ? { code } : {}),
        message: String(message || "unknown error"),
      },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
        ...(noRetry ? { "X-Magpie-No-Retry": "true" } : {}),
        ...(headers ?? {}),
      },
    },
  )
}

export function validateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new BridgeError(400, "request body must be a JSON object", "invalid_body", { noRetry: true })
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new BridgeError(400, "messages must be a non-empty array", "invalid_messages", { noRetry: true })
  }
  for (const message of body.messages) {
    if (message?.role !== "user") continue
    for (const block of contentBlocksOf(message.content)) {
      if (block.type === "image") validateImageBlock(block)
      if (block.type === "document") requireDocumentText(block)
    }
  }
}

export function contentBlocksOf(content) {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : []
  }
  if (!Array.isArray(content)) return []
  return content.filter(b => b && typeof b === "object")
}

export function extractInstructions(body) {
  if (typeof body?.system === "string") return body.system.trim()
  if (!Array.isArray(body?.system)) return ""
  return body.system
    .filter(b => b && b.type === "text" && typeof b.text === "string")
    .map(b => b.text)
    .join("\n\n")
    .trim()
}

export function estimateInputTokens(body) {
  let chars = extractInstructions(body).length
  if (Array.isArray(body?.tools)) {
    try { chars += JSON.stringify(body.tools).length } catch {}
  }
  let imageCount = 0
  for (const msg of body?.messages ?? []) {
    for (const block of contentBlocksOf(msg?.content)) {
      if (block.type === "text") chars += String(block.text || "").length
      else if (block.type === "thinking") chars += String(block.thinking || "").length
      else if (block.type === "image") imageCount++
      else if (block.type === "document") chars += (documentText(block) ?? "").length
      else if (block.type === "search_result") chars += searchResultText(block).length
      else if (block.type === "tool_reference") chars += toolReferenceText(block).length
      else if (block.type === "tool_result") {
        chars += toolResultText(block).length
        if (Array.isArray(block.content)) {
          for (const part of block.content) {
            if (part?.type === "image") imageCount++
          }
        }
      } else {
        try { chars += JSON.stringify(block).length } catch {}
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 4) + imageCount * 1024)
}

const EFFORT_RANK = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

export function closestEffort(supported, wanted) {
  const list = Array.isArray(supported) ? supported.filter(Boolean) : []
  if (!list.length) return null
  const target = String(wanted || "").toLowerCase()
  if (!target) return null
  if (list.includes(target)) return target
  const targetIdx = EFFORT_RANK.indexOf(target)
  if (targetIdx < 0) return null
  let best = list[0]
  let bestDist = Infinity
  for (const cand of list) {
    const idx = EFFORT_RANK.indexOf(cand)
    const dist = idx < 0 ? 99 : Math.abs(idx - targetIdx)
    if (dist < bestDist) {
      bestDist = dist
      best = cand
    }
  }
  return best
}

export function requestedEffort(body, effortHeader = "", modelSuffixEffort = "") {
  const forced = process.env.OPENCODE_ACP_EFFORT?.trim().toLowerCase()
  if (forced === "off" || forced === "none") return { thinkingEnabled: false, effort: null }
  if (EFFORT_RANK.includes(forced)) return { thinkingEnabled: true, effort: forced }
  if (body?.thinking?.type === "disabled" || body?.thinking?.budget_tokens === 0) {
    return { thinkingEnabled: false, effort: null }
  }
  const raw =
    modelSuffixEffort ||
    effortHeader ||
    body?.output_config?.effort ||
    body?.reasoning?.effort ||
    body?.reasoning_effort ||
    body?.reasoningEffort ||
    body?.generationConfig?.thinkingConfig?.thinkingLevel ||
    ""
  if (raw) {
    const norm = String(raw).trim().toLowerCase()
    if (norm === "none" || norm === "off" || norm === "disabled") {
      return { thinkingEnabled: false, effort: null }
    }
    return { thinkingEnabled: true, effort: norm === "max" ? "xhigh" : norm }
  }
  const budget = Number(body?.thinking?.budget_tokens)
  if (Number.isFinite(budget) && budget > 0) {
    if (budget <= 1024) return { thinkingEnabled: true, effort: "minimal" }
    if (budget <= 4096) return { thinkingEnabled: true, effort: "low" }
    if (budget <= 12288) return { thinkingEnabled: true, effort: "medium" }
    if (budget <= 24576) return { thinkingEnabled: true, effort: "high" }
    return { thinkingEnabled: true, effort: "xhigh" }
  }
  if (body?.thinking?.type === "enabled" || body?.thinking?.type === "adaptive") {
    return { thinkingEnabled: true, effort: "high" }
  }
  return { thinkingEnabled: true, effort: null }
}

export function toolResultText(block) {
  if (typeof block?.content === "string") return block.content
  if (Array.isArray(block?.content)) {
    return block.content
      .map(part => {
        if (typeof part === "string") return part
        if (part?.type === "text") return part.text || ""
        if (part?.type === "image") return `[Image: ${part.source?.media_type || "image/png"}]`
        if (part?.type === "document") return documentText(part, { inToolResult: true }) ?? "[Document attachment]"
        if (part?.type === "search_result") return searchResultText(part)
        if (part?.type === "tool_reference") return toolReferenceText(part)
        try { return JSON.stringify(part) } catch { return "" }
      })
      .filter(Boolean)
      .join("\n")
  }
  if (block?.content != null) {
    try { return JSON.stringify(block.content) } catch {}
  }
  return ""
}

export const extractDocumentText = documentText

function mediaPart(block, inToolResult) {
  if (block?.type === "image") return validateImageBlock(block, { inToolResult }).part
  let text
  if (block?.type === "document") {
    text = inToolResult ? (documentText(block, { inToolResult }) ?? "[Document attachment unavailable]") : requireDocumentText(block)
  } else if (block?.type === "search_result") {
    text = searchResultText(block)
  } else if (block?.type === "tool_reference") {
    text = toolReferenceText(block)
  }
  return typeof text === "string" ? { type: "text", text } : null
}

export function toolResultToMcpContent(block, extraUserBlocks = []) {
  const out = []
  const parts = Array.isArray(block?.content) ? block.content : [block?.content]
  for (const part of parts) {
    if (typeof part === "string") out.push({ type: "text", text: part })
    else if (part?.type === "text" && typeof part.text === "string") out.push({ type: "text", text: part.text })
    else if (part != null) {
      const media = mediaPart(part, true)
      if (media) out.push(media)
      else {
        try { out.push({ type: "text", text: JSON.stringify(part) }) } catch {}
      }
    }
  }
  out.push(...blockToAcpParts(extraUserBlocks))
  return out.length ? out : [{ type: "text", text: "" }]
}

export { messageDigest } from "./history.mjs"

export function trailingMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const last = list[list.length - 1]
  const isUserLast = last?.role === "user"
  const lastBlocks = isUserLast ? contentBlocksOf(last.content) : []
  const toolResults = lastBlocks.filter(b => b.type === "tool_result")
  const nonToolBlocks = lastBlocks.filter(b => b.type !== "tool_result")
  return {
    history: list.slice(0, -1),
    last,
    isUserLast,
    lastBlocks,
    toolResults,
    nonToolBlocks,
  }
}

export function blockToAcpParts(blocks) {
  const parts = []
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
      parts.push({ type: "text", text: block.text })
    } else if (block.type === "tool_result") {
      parts.push({
        type: "text",
        text: `[Tool result for ${block.tool_use_id || "unknown"}${block.is_error ? " (error)" : ""}]:`,
      }, ...toolResultToMcpContent(block))
    } else {
      const media = mediaPart(block, false)
      if (media) parts.push(media)
    }
  }
  return parts
}

export function formatConversationReplay(messages) {
  const list = Array.isArray(messages) ? messages : []
  if (list.length === 0) return [{ type: "text", text: "" }]
  if (list.length === 1 && list[0]?.role === "user") {
    const parts = blockToAcpParts(contentBlocksOf(list[0].content))
    return parts.length ? parts : [{ type: "text", text: "" }]
  }

  const last = list[list.length - 1]
  const isAssistantPrefill = last?.role === "assistant"
  const history = list.slice(0, -1)
  const lines = []
  if (history.length > 0) {
    lines.push("[Conversation History]")
    for (const msg of history) {
      const role = msg?.role === "assistant" ? "Assistant" : msg?.role === "system" ? "System" : "User"
      const blocks = contentBlocksOf(msg?.content)
      const chunks = []
      for (const b of blocks) {
        if (b.type === "text" && b.text) chunks.push(b.text)
        else if (b.type === "image") chunks.push("[Image attachment]")
        else if (b.type === "document") chunks.push(extractDocumentText(b) || `[Document: ${b.title || "attachment"}]`)
        else if (b.type === "search_result") chunks.push(searchResultText(b))
        else if (b.type === "tool_reference") chunks.push(toolReferenceText(b))
        else if (b.type === "tool_use") chunks.push(`[Called tool ${b.name} (${b.id}): ${JSON.stringify(b.input ?? {})}]`)
        else if (b.type === "tool_result") chunks.push(`[Tool result (${b.tool_use_id}${b.is_error ? ", error" : ""}): ${toolResultText(b)}]`)
      }
      if (chunks.length > 0) {
        lines.push(`${role}:\n${chunks.join("\n")}`)
      }
    }
    lines.push("[Current Turn]")
  }

  const parts = []
  if (lines.length > 0) {
    parts.push({ type: "text", text: lines.join("\n\n") })
  }

  if (isAssistantPrefill) {
    const prefillText = contentBlocksOf(last.content)
      .filter(b => b.type === "text" && b.text)
      .map(b => b.text)
      .join("")
    parts.push({
      type: "text",
      text: `[Continue the assistant response directly from this exact prefix without repeating the prefix]:\n${prefillText}`,
    })
  } else {
    const lastParts = last ? blockToAcpParts(contentBlocksOf(last.content)) : []
    for (const p of lastParts) parts.push(p)
  }

  if (parts.length === 0) parts.push({ type: "text", text: "" })
  return parts
}

const encoder = new TextEncoder()

export function sseEvent(event, data) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function errorStatusForType(type, fallback = 502) {
  return type === "authentication_error" ? 401
    : type === "permission_error" ? 403
    : type === "not_found_error" ? 404
    : type === "invalid_request_error" ? 400
    : type === "rate_limit_error" ? 429
    : type === "overloaded_error" ? 503
    : fallback
}

export function makeAnthropicSseController({ model, inputTokens = 0, onCancel = null, onFirstEvent = null, mode = "sse" }) {
  const msgId = "msg_" + randomUUID().replace(/-/g, "").slice(0, 24)
  const jsonMode = mode === "json"
  let controller = null
  let closed = false
  let started = false
  let firstFired = false
  let blockIndex = 0
  let openBlockType = null // "thinking" | "text" | null
  let openBlockIndex = -1
  let openBlock = null
  let hasToolCalls = false
  let outputChars = 0

  // Direct in-memory accumulator for stream:false (skips SSE TextEncoder + ReadableStream + JSON re-parsing)
  const blocks = jsonMode ? [] : null
  let finalStopReason = "end_turn"
  let finalUsage = {
    input_tokens: inputTokens,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  }
  let streamError = null
  let resolveDone = null
  const donePromise = jsonMode ? new Promise(resolve => { resolveDone = resolve }) : null

  const notifyFirst = () => {
    if (firstFired) return
    firstFired = true
    if (typeof onFirstEvent === "function") onFirstEvent()
  }

  const enqueue = (event, data) => {
    if (jsonMode || closed || !controller) return
    try {
      controller.enqueue(sseEvent(event, data))
    } catch {
      closed = true
    }
  }

  const ensureStart = () => {
    if (started) return
    started = true
    notifyFirst()
    if (jsonMode) return
    enqueue("message_start", {
      type: "message_start",
      message: {
        id: msgId,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: inputTokens,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    })
  }

  const closeOpenBlock = () => {
    if (openBlockType === null) return
    if (openBlockType === "thinking") {
      const signature = "oc_" + randomUUID().replace(/-/g, "")
      if (jsonMode) {
        if (openBlock) openBlock.signature = signature
      } else {
        enqueue("content_block_delta", {
          type: "content_block_delta",
          index: openBlockIndex,
          delta: {
            type: "signature_delta",
            signature,
          },
        })
      }
    }
    if (!jsonMode) {
      enqueue("content_block_stop", {
        type: "content_block_stop",
        index: openBlockIndex,
      })
    }
    openBlockType = null
    openBlockIndex = -1
    openBlock = null
  }

  const pushThinking = text => {
    if (closed || !text) return
    ensureStart()
    if (openBlockType !== "thinking") {
      closeOpenBlock()
      openBlockType = "thinking"
      openBlockIndex = blockIndex++
      if (jsonMode) {
        openBlock = { type: "thinking", thinking: "" }
        blocks.push(openBlock)
      } else {
        enqueue("content_block_start", {
          type: "content_block_start",
          index: openBlockIndex,
          content_block: { type: "thinking", thinking: "" },
        })
      }
    }
    outputChars += text.length
    if (jsonMode) {
      openBlock.thinking += text
    } else {
      enqueue("content_block_delta", {
        type: "content_block_delta",
        index: openBlockIndex,
        delta: { type: "thinking_delta", thinking: text },
      })
    }
  }

  const pushText = text => {
    if (closed || !text) return
    ensureStart()
    if (openBlockType !== "text") {
      closeOpenBlock()
      openBlockType = "text"
      openBlockIndex = blockIndex++
      if (jsonMode) {
        openBlock = { type: "text", text: "" }
        blocks.push(openBlock)
      } else {
        enqueue("content_block_start", {
          type: "content_block_start",
          index: openBlockIndex,
          content_block: { type: "text", text: "" },
        })
      }
    }
    outputChars += text.length
    if (jsonMode) {
      openBlock.text += text
    } else {
      enqueue("content_block_delta", {
        type: "content_block_delta",
        index: openBlockIndex,
        delta: { type: "text_delta", text },
      })
    }
  }

  const pushToolUse = ({ id, name, input }) => {
    if (closed) return
    ensureStart()
    closeOpenBlock()
    hasToolCalls = true
    const idx = blockIndex++
    const normalizedInput = input ?? {}
    const serialized = JSON.stringify(normalizedInput)
    outputChars += name.length + serialized.length
    if (jsonMode) {
      blocks.push({ type: "tool_use", id, name, input: normalizedInput })
      return
    }
    enqueue("content_block_start", {
      type: "content_block_start",
      index: idx,
      content_block: { type: "tool_use", id, name, input: {} },
    })
    enqueue("content_block_delta", {
      type: "content_block_delta",
      index: idx,
      delta: { type: "input_json_delta", partial_json: serialized },
    })
    enqueue("content_block_stop", {
      type: "content_block_stop",
      index: idx,
    })
  }

  const finish = ({ stopReason = null, usage = null } = {}) => {
    if (closed) return
    ensureStart()
    closeOpenBlock()
    const resolvedStop = stopReason || (hasToolCalls ? "tool_use" : "end_turn")
    const outTokens = usage?.outputTokens ?? (outputChars > 0 ? Math.max(1, Math.ceil(outputChars / 4)) : 0)
    const inTokens = usage?.inputTokens ?? inputTokens
    const deltaUsage = {
      input_tokens: inTokens,
      output_tokens: outTokens,
      ...(typeof usage?.cachedReadTokens === "number" ? { cache_read_input_tokens: usage.cachedReadTokens } : {}),
      ...(typeof usage?.cachedWriteTokens === "number" ? { cache_creation_input_tokens: usage.cachedWriteTokens } : {}),
    }
    if (jsonMode) {
      finalStopReason = resolvedStop
      finalUsage = { ...finalUsage, ...deltaUsage }
      closed = true
      resolveDone?.()
      return
    }
    enqueue("message_delta", {
      type: "message_delta",
      delta: { stop_reason: resolvedStop, stop_sequence: null },
      usage: deltaUsage,
    })
    enqueue("message_stop", { type: "message_stop" })
    closed = true
    try { controller?.close() } catch {}
  }

  const fail = (message, errorType = "api_error", { retryAfter, statusCode, code, noRetry, headers } = {}) => {
    if (closed) return
    notifyFirst()
    if (started) closeOpenBlock()
    if (jsonMode) {
      streamError = { type: errorType, message: String(message || "stream error"), retryAfter, statusCode, code, noRetry, headers }
      closed = true
      resolveDone?.()
      return
    }
    enqueue("error", {
      type: "error",
      error: { type: errorType, ...(code ? { code } : {}), message: String(message || "stream error") },
    })
    closed = true
    try { controller?.close() } catch {}
  }

  const stream = jsonMode
    ? null
    : new ReadableStream({
        start(ctrl) {
          controller = ctrl
        },
        cancel() {
          closed = true
          notifyFirst()
          if (typeof onCancel === "function") onCancel()
        },
      })

  const toJsonResponse = jsonMode
    ? async (fallbackModel = "", statusHint = 502) => {
        await donePromise
        if (streamError) {
          const status = streamError.statusCode ?? errorStatusForType(streamError.type, statusHint)
          return jsonError(status, streamError.message, streamError.code, streamError)
        }
        return new Response(JSON.stringify({
          id: msgId,
          type: "message",
          role: "assistant",
          model: model || fallbackModel,
          content: blocks,
          stop_reason: finalStopReason,
          stop_sequence: null,
          usage: finalUsage,
        }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
    : null

  return {
    stream,
    toJsonResponse,
    msgId,
    isClosed: () => closed,
    isStarted: () => started,
    pushThinking,
    pushText,
    pushToolUse,
    finish,
    fail,
  }
}

export async function jsonResponseFromStream(streamResponse, fallbackModel = "", statusHint = 502) {
  const text = await streamResponse.text()
  let msg = {
    id: "msg_" + randomUUID().replace(/-/g, "").slice(0, 24),
    type: "message",
    role: "assistant",
    model: fallbackModel,
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  }
  const blocks = []
  let streamError = null

  for (const frame of text.split(/\r?\n\r?\n/)) {
    if (!frame.trim()) continue
    let eventName = ""
    const dataLines = []
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim()
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
    }
    if (!dataLines.length) continue
    let payload
    try {
      payload = JSON.parse(dataLines.join("\n"))
    } catch {
      continue
    }

    if (eventName === "error" || payload?.type === "error") {
      streamError = payload?.error || { type: "api_error", message: "stream failed" }
      break
    }
    if (eventName === "message_start" && payload.message) {
      msg = { ...msg, ...payload.message, content: [] }
    } else if (eventName === "content_block_start" && payload.content_block) {
      const b = { ...payload.content_block }
      if (b.type === "tool_use") b._json = ""
      blocks[payload.index] = b
    } else if (eventName === "content_block_delta" && payload.delta) {
      const b = blocks[payload.index]
      if (!b) continue
      if (payload.delta.type === "text_delta") {
        b.text = (b.text || "") + (payload.delta.text || "")
      } else if (payload.delta.type === "thinking_delta") {
        b.thinking = (b.thinking || "") + (payload.delta.thinking || "")
      } else if (payload.delta.type === "signature_delta") {
        b.signature = (b.signature || "") + (payload.delta.signature || "")
      } else if (payload.delta.type === "input_json_delta") {
        b._json = (b._json || "") + (payload.delta.partial_json || "")
      }
    } else if (eventName === "content_block_stop") {
      const b = blocks[payload.index]
      if (b && b.type === "tool_use") {
        try {
          b.input = b._json ? JSON.parse(b._json) : (b.input ?? {})
        } catch {
          b.input = {}
        }
        delete b._json
      }
    } else if (eventName === "message_delta") {
      if (payload.delta?.stop_reason !== undefined) msg.stop_reason = payload.delta.stop_reason
      if (payload.delta?.stop_sequence !== undefined) msg.stop_sequence = payload.delta.stop_sequence
      if (payload.usage) msg.usage = { ...msg.usage, ...payload.usage }
    }
  }

  if (streamError) {
    const status = errorStatusForType(streamError.type, statusHint)
    return jsonError(status, streamError.message || "stream error", streamError.code)
  }

  msg.content = blocks.filter(Boolean)
  return new Response(JSON.stringify(msg), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}
