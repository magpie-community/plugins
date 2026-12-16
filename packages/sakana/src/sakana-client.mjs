import crypto from "node:crypto"
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODELS,
  DEFAULT_USER_AGENT,
  isThinkingModel,
  resolveModelId,
  toUpstreamModelId,
} from "./constants.mjs"
import { buildCookieHeader } from "./auth.mjs"
import { fetchWithCloudflareFallback, isCloudflareChallenge, redactSecrets } from "./http.mjs"
import { buildSakanaPrompt, estimateTokenCount } from "./prompt-builder.mjs"
import { SakanaStreamParser, ThinkTagParser } from "./stream-parser.mjs"
import { StreamingToolParser } from "./tool-parser.mjs"

export class SakanaApiError extends Error {
  constructor(message, status = 500, code = "upstream_error") {
    super(message)
    this.name = "SakanaApiError"
    this.status = status
    this.code = code
  }
}

function buildMultipartForm(boundary, fields) {
  const parts = []
  for (const field of fields) {
    parts.push(`--${boundary}\r\n`)
    parts.push(`Content-Disposition: form-data; name="${field.name}"\r\n\r\n`)
    parts.push(`${field.value}\r\n`)
  }
  parts.push(`--${boundary}--\r\n`)
  return parts.join("")
}

function mapHttpStatusError(status, bodyText, cookieValue) {
  const safeBody = redactSecrets(String(bodyText || "").slice(0, 300), [cookieValue])
  if (status === 401 || status === 403) {
    return new SakanaApiError(
      `Sakana authentication failed (${status}): ${safeBody || "invalid or expired sakana-chat cookie"}`,
      status,
      "authentication_error",
    )
  }
  if (status === 429) {
    return new SakanaApiError(
      `Sakana rate limit exceeded (429): ${safeBody || "too many requests"}`,
      429,
      "rate_limit_error",
    )
  }
  if (status === 503 || status === 502 || status === 504) {
    return new SakanaApiError(
      `Sakana upstream unavailable (${status}): ${safeBody || "service temporarily unavailable"}`,
      503,
      "service_unavailable",
    )
  }
  return new SakanaApiError(`Sakana API error (${status}): ${safeBody || "request failed"}`, status || 502, "upstream_error")
}

function mapStreamStatusError(evt, cookieValue) {
  const msg = redactSecrets(evt?.message || "Sakana upstream stream error", [cookieValue])
  const codeNum = Number(evt?.statusCode || 0)
  const lower = msg.toLowerCase()
  if (codeNum === 401 || codeNum === 403 || lower.includes("auth") || lower.includes("login")) {
    return new SakanaApiError(msg, codeNum || 401, "authentication_error")
  }
  if (codeNum === 429 || lower.includes("rate limit") || lower.includes("quota") || lower.includes("too many")) {
    return new SakanaApiError(msg, 429, "rate_limit_error")
  }
  if (codeNum === 503 || lower.includes("unavailable") || lower.includes("overloaded")) {
    return new SakanaApiError(msg, 503, "service_unavailable")
  }
  return new SakanaApiError(msg, codeNum >= 400 && codeNum < 600 ? codeNum : 502, "upstream_error")
}

export function openAiErrorResponse(err) {
  const status = Number(err?.status) || 500
  const type =
    status === 401 || status === 403
      ? "authentication_error"
      : status === 429
        ? "rate_limit_error"
        : status === 503
          ? "server_error"
          : "api_error"
  return new Response(
    JSON.stringify({
      error: {
        message: redactSecrets(err?.message || "Unknown Sakana error"),
        type,
        code: err?.code || type,
      },
    }),
    {
      status,
      headers: { "Content-Type": "application/json" },
    },
  )
}

export async function createConversation(
  cookieValue,
  {
    modelId = "fugu-max",
    enableThinking = false,
    webSearchEnabled = false,
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    signal,
  } = {},
) {
  const cookieHeader = buildCookieHeader(cookieValue)
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  const upstreamModel = toUpstreamModelId(modelId)

  const headers = {
    Cookie: cookieHeader,
    "Content-Type": "application/json",
    Accept: "application/json",
    Origin: root,
    Referer: `${root}/`,
    "User-Agent": DEFAULT_USER_AGENT,
  }

  let response = await fetchWithCloudflareFallback(
    `${root}/api/conversation`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: upstreamModel,
        enableThinking: Boolean(enableThinking),
        webSearchEnabled: Boolean(webSearchEnabled),
        toneMode: "default",
      }),
      signal: signal || AbortSignal.timeout(60_000),
    },
    { fetchImpl },
  )

  if (response.status === 404 || response.status === 405) {
    await response.arrayBuffer().catch(() => undefined)
    response = await fetchWithCloudflareFallback(
      `${root}/conversation`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ model: upstreamModel }),
        signal: signal || AbortSignal.timeout(60_000),
      },
      { fetchImpl },
    )
  }

  const ct = response.headers.get("content-type") || ""
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    if (isCloudflareChallenge(response.status, ct, text)) {
      throw new SakanaApiError("Sakana returned a Cloudflare challenge (403).", 403, "authentication_error")
    }
    throw mapHttpStatusError(response.status, text, cookieValue)
  }

  const json = await response.json()
  if (!json?.conversationId || !json?.systemMessageId) {
    throw new SakanaApiError("Unexpected conversation response from Sakana", 502, "upstream_error")
  }
  return {
    conversationId: String(json.conversationId),
    systemMessageId: String(json.systemMessageId),
  }
}

export async function sendMessageStream(
  cookieValue,
  conversationId,
  {
    prompt,
    parentMessageId,
    modelId = "fugu-max",
    enableThinking = false,
    webSearchEnabled = false,
    timezone = "UTC",
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    signal,
  } = {},
) {
  const cookieHeader = buildCookieHeader(cookieValue)
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  const upstreamModel = toUpstreamModelId(modelId)
  const generationId = crypto.randomUUID()

  const payload = {
    inputs: prompt,
    id: parentMessageId,
    is_retry: false,
    is_continue: false,
    enableThinking: Boolean(enableThinking),
    toneMode: "default",
    webSearchEnabled: Boolean(webSearchEnabled),
    model: upstreamModel,
    generationId,
    selectedMcpServerNames: [],
    selectedMcpServers: [],
    timezone,
  }

  const boundary = `----sakanabridge${crypto.randomBytes(8).toString("hex")}`
  const formBody = buildMultipartForm(boundary, [{ name: "data", value: JSON.stringify(payload) }])

  const headers = {
    Cookie: cookieHeader,
    "Content-Type": `multipart/form-data; boundary=${boundary}`,
    Accept: "*/*",
    Origin: root,
    Referer: `${root}/`,
    "User-Agent": DEFAULT_USER_AGENT,
  }

  let response = await fetchWithCloudflareFallback(
    `${root}/api/conversation/${conversationId}`,
    {
      method: "POST",
      headers,
      body: formBody,
      signal,
    },
    { fetchImpl },
  )

  if (response.status === 404 || response.status === 405) {
    await response.arrayBuffer().catch(() => undefined)
    response = await fetchWithCloudflareFallback(
      `${root}/conversation/${conversationId}`,
      {
        method: "POST",
        headers,
        body: formBody,
        signal,
      },
      { fetchImpl },
    )
  }

  const ct = response.headers.get("content-type") || ""
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    if (isCloudflareChallenge(response.status, ct, text)) {
      throw new SakanaApiError("Sakana returned a Cloudflare challenge (403).", 403, "authentication_error")
    }
    throw mapHttpStatusError(response.status, text, cookieValue)
  }
  if (!response.body) {
    throw new SakanaApiError("Sakana returned an empty stream body", 502, "upstream_error")
  }

  return { stream: response.body, generationId }
}

export async function deleteConversation(
  cookieValue,
  conversationId,
  { baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch } = {},
) {
  const cookieHeader = buildCookieHeader(cookieValue)
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  const headers = {
    Cookie: cookieHeader,
    Accept: "*/*",
    Origin: root,
    Referer: `${root}/`,
    "User-Agent": DEFAULT_USER_AGENT,
  }
  try {
    let res = await fetchWithCloudflareFallback(
      `${root}/api/v2/conversations/${conversationId}`,
      { method: "DELETE", headers, signal: AbortSignal.timeout(15_000) },
      { fetchImpl },
    )
    if (res.status === 404 || res.status === 405) {
      await res.arrayBuffer().catch(() => undefined)
      res = await fetchWithCloudflareFallback(
        `${root}/conversation/${conversationId}`,
        { method: "DELETE", headers, signal: AbortSignal.timeout(15_000) },
        { fetchImpl },
      )
    }
    return res.ok
  } catch {
    return false
  }
}

function resolveEnableThinking(body, resolvedModel) {
  if (typeof body?.enable_thinking === "boolean") return body.enable_thinking
  if (typeof body?.reasoning_effort === "string") {
    return body.reasoning_effort.toLowerCase() !== "none"
  }
  return isThinkingModel(resolvedModel)
}

/**
 * Wait for the first meaningful upstream NDJSON event before returning HTTP 200 SSE.
 * If the first event is an immediate upstream error, throw SakanaApiError so callers
 * return a real HTTP error status instead of 200 OK.
 */
async function primeUpstreamStream(reader, parser, decoder, cookieValue) {
  const bufferedEvents = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      bufferedEvents.push(...parser.flush())
      break
    }
    const events = parser.parse(decoder.decode(value, { stream: true }))
    for (const evt of events) {
      if (evt.kind === "status" && evt.status === "error") {
        throw mapStreamStatusError(evt, cookieValue)
      }
      bufferedEvents.push(evt)
    }
    const hasMeaningful = bufferedEvents.some(
      (e) =>
        e.kind === "token" ||
        e.kind === "reasoningToken" ||
        e.kind === "final" ||
        (e.kind === "status" && e.status === "started"),
    )
    if (hasMeaningful) break
  }
  for (const evt of bufferedEvents) {
    if (evt.kind === "status" && evt.status === "error") {
      throw mapStreamStatusError(evt, cookieValue)
    }
  }
  return bufferedEvents
}

export function createSakanaFetch({
  fetchImpl = globalThis.fetch,
  resolveCookie,
  resolveBaseUrl = () => DEFAULT_BASE_URL,
  getToolBridge = () => true,
  getWebSearch = () => false,
  getAutoCleanup = () => true,
} = {}) {
  return async function sakanaFetch(url, init = {}) {
    const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : String(url?.url || "")
    const method = String(init?.method || url?.method || "GET").toUpperCase()
    const pathname = (() => {
      try {
        return new URL(urlStr).pathname
      } catch {
        return urlStr
      }
    })()

    if (method === "GET" && /\/models\/?$/.test(pathname)) {
      const now = Math.floor(Date.now() / 1000)
      return new Response(
        JSON.stringify({
          object: "list",
          data: DEFAULT_MODELS.map((m) => ({
            id: m.id,
            object: "model",
            created: now,
            owned_by: "sakana",
          })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (method !== "POST" || !/\/chat\/completions\/?$/.test(pathname)) {
      return new Response(JSON.stringify({ error: { message: `Unsupported route: ${method} ${pathname}`, type: "invalid_request_error" } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      })
    }

    let body
    try {
      const rawBody = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "{}"
      body = JSON.parse(rawBody)
    } catch {
      return openAiErrorResponse(new SakanaApiError("Invalid JSON request body", 400, "invalid_request_error"))
    }

    let cookieValue
    try {
      cookieValue = await resolveCookie()
    } catch (err) {
      return openAiErrorResponse(err)
    }
    if (!cookieValue) {
      return openAiErrorResponse(
        new SakanaApiError("Not signed in to Sakana AI. Please configure your sakana-chat cookie.", 401, "authentication_error"),
      )
    }

    const baseUrl = resolveBaseUrl()
    const toolBridgeEnabled = Boolean(getToolBridge())
    const webSearchEnabled = Boolean(getWebSearch())
    const autoCleanup = Boolean(getAutoCleanup())

    const requestedModel = body.model || "fugu-max"
    const resolvedModel = resolveModelId(requestedModel)
    const enableThinking = resolveEnableThinking(body, resolvedModel)
    const { prompt, promptTokens, hasBridgedTools, normalizedTools } = buildSakanaPrompt(body, {
      toolBridgeEnabled,
      modelId: resolvedModel,
    })

    let conversationId = ""
    try {
      const conv = await createConversation(cookieValue, {
        modelId: resolvedModel,
        enableThinking,
        webSearchEnabled,
        baseUrl,
        fetchImpl,
        signal: init?.signal,
      })
      conversationId = conv.conversationId

      const { stream: upstreamStream } = await sendMessageStream(cookieValue, conversationId, {
        prompt,
        parentMessageId: conv.systemMessageId,
        modelId: resolvedModel,
        enableThinking,
        webSearchEnabled,
        baseUrl,
        fetchImpl,
        signal: init?.signal,
      })

      const parser = new SakanaStreamParser()
      const thinkParser = new ThinkTagParser()
      const toolParser = hasBridgedTools ? new StreamingToolParser(normalizedTools) : null
      const decoder = new TextDecoder()
      const reader = upstreamStream.getReader()

      const initialEvents = await primeUpstreamStream(reader, parser, decoder, cookieValue)
      const completionId = `chatcmpl-${crypto.randomBytes(12).toString("hex")}`
      const created = Math.floor(Date.now() / 1000)

      const cleanup = () => {
        if (autoCleanup && conversationId) {
          deleteConversation(cookieValue, conversationId, { baseUrl, fetchImpl }).catch(() => {})
        }
      }

      if (!body.stream) {
        let content = ""
        let reasoning = ""
        let streamedAnyToken = false
        let finalFallbackText = ""
        const toolCalls = []

        const processEvent = (evt) => {
          if (evt.kind === "status" && evt.status === "error") {
            throw mapStreamStatusError(evt, cookieValue)
          }
          if (evt.kind === "reasoningToken" && evt.token) {
            reasoning += evt.token
          } else if (evt.kind === "token" && evt.token) {
            streamedAnyToken = true
            const split = thinkParser.feed(evt.token)
            if (split.reasoning) reasoning += split.reasoning
            if (split.content) {
              if (toolParser) {
                const parsed = toolParser.feed(split.content)
                if (parsed.text) content += parsed.text
                if (parsed.toolCalls.length) toolCalls.push(...parsed.toolCalls)
              } else {
                content += split.content
              }
            }
          } else if (evt.kind === "final" && evt.text) {
            finalFallbackText = evt.text
          }
        }

        try {
          for (const evt of initialEvents) processEvent(evt)
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            for (const evt of parser.parse(decoder.decode(value, { stream: true }))) {
              processEvent(evt)
            }
          }
          for (const evt of parser.flush()) processEvent(evt)

          if (!streamedAnyToken && finalFallbackText) {
            const split = thinkParser.feed(finalFallbackText)
            if (split.reasoning) reasoning += split.reasoning
            if (split.content) {
              if (toolParser) {
                const parsed = toolParser.feed(split.content)
                if (parsed.text) content += parsed.text
                if (parsed.toolCalls.length) toolCalls.push(...parsed.toolCalls)
              } else {
                content += split.content
              }
            }
          }

          const flushedThink = thinkParser.flush()
          if (flushedThink.reasoning) reasoning += flushedThink.reasoning
          if (flushedThink.content) {
            if (toolParser) {
              const parsed = toolParser.feed(flushedThink.content)
              if (parsed.text) content += parsed.text
              if (parsed.toolCalls.length) toolCalls.push(...parsed.toolCalls)
            } else {
              content += flushedThink.content
            }
          }
          if (toolParser) {
            const flushedTools = toolParser.flush()
            if (flushedTools.text) content += flushedTools.text
            if (flushedTools.toolCalls.length) toolCalls.push(...flushedTools.toolCalls)
          }
        } finally {
          cleanup()
        }

        const completionTokens = estimateTokenCount(content + reasoning)
        const hasCalls = toolCalls.length > 0
        const message = {
          role: "assistant",
          content: content || (hasCalls ? null : ""),
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(hasCalls
            ? {
                tool_calls: toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function",
                  function: {
                    name: tc.name,
                    arguments: JSON.stringify(tc.arguments),
                  },
                })),
              }
            : {}),
        }

        return new Response(
          JSON.stringify({
            id: completionId,
            object: "chat.completion",
            created,
            model: requestedModel,
            choices: [
              {
                index: 0,
                message,
                logprobs: null,
                finish_reason: hasCalls ? "tool_calls" : "stop",
              },
            ],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }

      // --- Streaming SSE ---
      const encoder = new TextEncoder()
      const includeUsage = Boolean(body?.stream_options?.include_usage)

      const sseStream = new ReadableStream({
        async start(controller) {
          let completionTokens = 0
          let toolIndex = 0
          let emittedToolCall = false
          let streamedAnyToken = false
          let finalFallbackText = ""

          const writeSse = (obj) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`))
          }
          const emitChunk = (delta, finishReason = null, extra = {}) => {
            writeSse({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [
                {
                  index: 0,
                  delta,
                  logprobs: null,
                  finish_reason: finishReason,
                },
              ],
              ...extra,
            })
          }
          const emitToolCalls = (calls) => {
            for (const tc of calls) {
              emittedToolCall = true
              emitChunk({
                tool_calls: [
                  {
                    index: toolIndex++,
                    id: tc.id,
                    type: "function",
                    function: {
                      name: tc.name,
                      arguments: JSON.stringify(tc.arguments),
                    },
                  },
                ],
              })
            }
          }
          const handleText = (text) => {
            if (!text) return
            completionTokens += estimateTokenCount(text)
            if (toolParser) {
              const parsed = toolParser.feed(text)
              if (parsed.text) emitChunk({ content: parsed.text })
              if (parsed.toolCalls.length) emitToolCalls(parsed.toolCalls)
            } else {
              emitChunk({ content: text })
            }
          }

          const processEvent = (evt) => {
            if (evt.kind === "status" && evt.status === "error") {
              emitChunk({ content: `\n\n[error: ${redactSecrets(evt.message || "upstream error", [cookieValue])}]` })
              return "stop"
            }
            if (evt.kind === "reasoningToken" && evt.token) {
              completionTokens += estimateTokenCount(evt.token)
              emitChunk({ reasoning_content: evt.token })
            } else if (evt.kind === "token" && evt.token) {
              streamedAnyToken = true
              const split = thinkParser.feed(evt.token)
              if (split.reasoning) {
                completionTokens += estimateTokenCount(split.reasoning)
                emitChunk({ reasoning_content: split.reasoning })
              }
              if (split.content) handleText(split.content)
            } else if (evt.kind === "final" && evt.text) {
              finalFallbackText = evt.text
            }
            return null
          }

          try {
            emitChunk({ role: "assistant", content: "" })

            let earlyStop = false
            for (const evt of initialEvents) {
              if (processEvent(evt) === "stop") {
                earlyStop = true
                break
              }
            }

            if (!earlyStop) {
              while (true) {
                const { done, value } = await reader.read()
                if (done) break
                for (const evt of parser.parse(decoder.decode(value, { stream: true }))) {
                  if (processEvent(evt) === "stop") {
                    earlyStop = true
                    break
                  }
                }
                if (earlyStop) break
              }
            }

            if (!earlyStop) {
              for (const evt of parser.flush()) {
                if (processEvent(evt) === "stop") break
              }
              if (!streamedAnyToken && finalFallbackText) {
                const split = thinkParser.feed(finalFallbackText)
                if (split.reasoning) emitChunk({ reasoning_content: split.reasoning })
                if (split.content) handleText(split.content)
              }
            }

            const flushedThink = thinkParser.flush()
            if (flushedThink.reasoning) emitChunk({ reasoning_content: flushedThink.reasoning })
            if (flushedThink.content) handleText(flushedThink.content)
            if (toolParser) {
              const flushedTools = toolParser.flush()
              if (flushedTools.text) emitChunk({ content: flushedTools.text })
              if (flushedTools.toolCalls.length) emitToolCalls(flushedTools.toolCalls)
            }

            const usage = {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            }

            emitChunk({}, emittedToolCall ? "tool_calls" : "stop", includeUsage ? {} : { usage })
            if (includeUsage) {
              writeSse({
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model: requestedModel,
                choices: [],
                usage,
              })
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            controller.close()
          } catch (err) {
            try {
              emitChunk({ content: `\n\n[stream error: ${redactSecrets(err?.message || "unknown", [cookieValue])}]` })
              emitChunk({}, "stop")
              controller.enqueue(encoder.encode("data: [DONE]\n\n"))
              controller.close()
            } catch {
              // ignore
            }
          } finally {
            cleanup()
          }
        },
        cancel() {
          reader.cancel().catch(() => {})
          cleanup()
        },
      })

      return new Response(sseStream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      })
    } catch (err) {
      if (autoCleanup && conversationId) {
        deleteConversation(cookieValue, conversationId, { baseUrl, fetchImpl }).catch(() => {})
      }
      return openAiErrorResponse(err)
    }
  }
}
