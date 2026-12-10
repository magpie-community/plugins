import { randomUUID } from "node:crypto"
import { createClient, redact } from "./comate-client.mjs"
import { thinkingFor } from "./models.mjs"
import { collectImages, maskImages } from "./images.mjs"
import {
  MCP_SERVER,
  TOOL_TAG,
  buildQuery,
  buildSystemReminder,
  createNativeCollector,
  createXmlSplitter,
  mapNativeCall,
  mcpServerToolText,
  mcpSkillInfos,
  normalizeTools,
  textOf,
} from "./tool-bridge.mjs"
import {
  buildDelta,
  chainHashes,
  extendHash,
  findContinuation,
  replyMessage,
  sessionScope,
} from "./sessions.mjs"

const MAX_NATIVE_ROUNDS = 3
const RETRY_CUT_CALL = `Your last tool call was cut off before completion. Output the complete tool call again now using <${TOOL_TAG} id="call_<unique>" name="<tool_name>"><arguments>{JSON}</arguments></${TOOL_TAG}>. No other text.`

const SHORT_REMINDER_TOOLS = `Reminder: built-in IDE tools are disabled. Call tools only with <${TOOL_TAG} id="call_<unique>" name="<tool_name>"><arguments>{JSON}</arguments></${TOOL_TAG}>.`
const SHORT_REMINDER_MCP = `Reminder: built-in IDE tools are disabled. Call tools only via use_mcp_tool on server_name "${MCP_SERVER}".`
const SHORT_REMINDER_NO_TOOLS = "Reminder: no tools are available; answer directly in text."

function errorResponse(status, message, type = "api_error") {
  return new Response(JSON.stringify({ error: { message, type, code: status } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function errorType(err) {
  if (err?.kind === "auth" || err?.status === 401) return "authentication_error"
  if (err?.kind === "quota" || err?.status === 429) return "rate_limit_error"
  return "api_error"
}

function toOpenAiUsage(usage) {
  if (!usage || typeof usage !== "object") return undefined
  const prompt = Number(usage.inputTokens ?? usage.prompt_tokens ?? 0) || 0
  const completion = Number(usage.outputTokens ?? usage.completion_tokens ?? 0) || 0
  const cached = Number(usage.cachedInputTokens ?? 0) || 0
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
  }
}

async function uploadImageContexts(client, images, signal) {
  if (!images.length) return []
  const uploaded = []
  for (const img of images) {
    try {
      const { id, url } = await client.uploadFile(img, signal)
      uploaded.push({ id, name: img.name, url })
    } catch {}
  }
  return uploaded.length
    ? [{ type: "IMAGE", imageIds: uploaded.map((u) => u.id), images: uploaded }]
    : []
}

async function* runRounds({
  client,
  session,
  first,
  tools,
  toolMode,
  modelKey,
  thinkingEnabled,
  effort,
  signal,
  state,
}) {
  const mcp = toolMode === "mcp" && tools.length > 0
  let exec = first
  let retried = false

  for (let round = 0; round < MAX_NATIVE_ROUNDS; round++) {
    const body = client.buildExecuteBody({
      session,
      modelKey,
      thinkingEnabled,
      effort,
      hasMcp: mcp,
      ...exec,
    })
    const splitter = createXmlSplitter({ tools })
    const native = createNativeCollector()
    let roundCalls = 0

    for await (const ev of client.execute(body, signal)) {
      const type = ev?.content?.type
      const detail = ev?.content?.detail
      if (!detail) continue
      if (type === "TOKEN_USAGE") {
        if (detail.usage) yield { type: "usage", usage: detail.usage }
        continue
      }
      if (type === "NOTIFICATION") continue
      if (typeof detail.reasoningDelta === "string" && detail.reasoningDelta) {
        yield { type: "reasoning", text: detail.reasoningDelta }
      }
      if (typeof detail.delta === "string" && detail.delta) {
        const { text, calls } = splitter.push(detail.delta)
        if (text) yield { type: "text", text }
        for (const call of calls) {
          roundCalls++
          yield { type: "tool_call", ...call }
        }
      }
      native.onEvent(ev)
    }

    const tail = splitter.end()
    if (tail.text) yield { type: "text", text: tail.text }
    for (const call of tail.calls) {
      roundCalls++
      yield { type: "tool_call", ...call }
    }

    const nativeCalls = native.result()
    if (tail.dropped.length && !roundCalls && !nativeCalls.length && tools.length) {
      if (!retried && round + 1 < MAX_NATIVE_ROUNDS) {
        retried = true
        exec = {
          query: RETRY_CUT_CALL,
          systemReminder: "",
          toolUseResults: [],
          isUserQuery: true,
          isFirstQuery: false,
        }
        continue
      }
      break
    }

    const internal = []
    for (const n of nativeCalls) {
      const mapped = mapNativeCall(n, tools)
      if (mapped) {
        state.pendingNative[n.id] = { name: n.name, params: n.params ?? {} }
        yield {
          type: "tool_call",
          id: n.id,
          name: mapped.tool.name,
          arguments: JSON.stringify(mapped.args ?? {}),
        }
      } else if (mcp && String(n.name).toLowerCase() === "skill" && (n.params?.name === MCP_SERVER || n.params?.skill === MCP_SERVER)) {
        internal.push({
          id: n.id,
          name: n.name,
          success: true,
          params: n.params ?? {},
          message: mcpServerToolText(tools),
        })
      } else {
        const how = mcp
          ? `use_mcp_tool with server_name "${MCP_SERVER}"`
          : `XML <${TOOL_TAG}> blocks for (${tools.map((x) => x.name).join(", ")})`
        internal.push({
          id: n.id,
          name: n.name,
          success: false,
          params: n.params ?? {},
          message: tools.length
            ? `Tool "${n.name}" is disabled in this environment. Use ${how}, or answer in text.`
            : `Tool "${n.name}" is disabled. No tools are available; answer directly in text.`,
        })
      }
    }

    if (!internal.length) break
    if (state.calls.length > 0) {
      state.carryResults.push(...internal)
      break
    }
    exec = {
      query: "",
      systemReminder: "",
      toolUseResults: internal,
      isUserQuery: false,
      isFirstQuery: false,
    }
  }
}

async function* runTurn({
  client,
  body,
  modelInfo,
  effortHeader,
  signal,
  sessions,
  license,
  toolMode = "xml",
}) {
  const tools = body.tool_choice === "none" ? [] : normalizeTools(body.tools)
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const images = collectImages(rawMessages)
  const messages = images.length ? maskImages(rawMessages) : rawMessages
  const convo = messages.filter((m) => m.role !== "system" && m.role !== "developer")
  const systemText = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOf(m.content))
    .join("\n\n")
  const { thinkingEnabled, effort } = thinkingFor(body, modelInfo, effortHeader)
  const mcp = toolMode === "mcp" && tools.length > 0
  const contexts = await uploadImageContexts(client, images, signal)

  const common = {
    tools,
    toolMode,
    modelKey: body.model,
    thinkingEnabled,
    effort,
    signal,
  }

  let hashes
  let continuation
  if (sessions) {
    hashes = chainHashes(
      sessionScope(license, `${systemText}\u0000toolMode=${mcp ? "mcp" : "xml"}`, tools),
      convo,
    )
    continuation = findContinuation(sessions, hashes, convo)
  }

  const state = { text: "", calls: [], pendingNative: {}, carryResults: [] }
  const track = (ev) => {
    if (ev.type === "text") state.text += ev.text
    else if (ev.type === "tool_call") state.calls.push(ev)
    return ev
  }

  const runFresh = async function* () {
    const session = await client.createSession(signal)
    const first = {
      query: buildQuery(messages),
      systemReminder: buildSystemReminder(messages, tools, body.tool_choice, toolMode),
      toolUseResults: [],
      contexts,
      isUserQuery: true,
      isFirstQuery: true,
      ...(mcp ? { skillInfos: mcpSkillInfos(tools) } : {}),
    }
    for await (const ev of runRounds({ client, session, first, ...common, state })) {
      yield track(ev)
    }
    return session
  }

  let activeSession
  if (continuation) {
    const callNames = {}
    for (const m of convo) {
      for (const tc of m.tool_calls || []) {
        if (tc.id && tc.function?.name) callNames[tc.id] = tc.function.name
      }
    }
    const delta = buildDelta(
      continuation.delta,
      continuation.entry.pendingNative,
      callNames,
      continuation.entry.carryResults,
    )
    const reminder = !tools.length
      ? SHORT_REMINDER_NO_TOOLS
      : mcp
        ? SHORT_REMINDER_MCP
        : SHORT_REMINDER_TOOLS
    const first = {
      ...delta,
      systemReminder: reminder,
      contexts,
      isFirstQuery: false,
    }
    let emitted = false
    try {
      for await (const ev of runRounds({
        client,
        session: continuation.entry.session,
        first,
        ...common,
        state,
      })) {
        emitted = true
        yield track(ev)
      }
      activeSession = continuation.entry.session
    } catch (err) {
      if (emitted || err?.kind === "auth" || err?.kind === "quota") throw err
      // Stale upstream session before any output: transparently retry on a fresh session
      state.text = ""
      state.calls = []
      state.pendingNative = {}
      state.carryResults = []
      activeSession = yield* runFresh()
    }
  } else {
    activeSession = yield* runFresh()
  }

  if (sessions && hashes && activeSession) {
    const nextKey = extendHash(hashes[hashes.length - 1], replyMessage(state.text, state.calls))
    sessions.set(nextKey, {
      session: activeSession,
      pendingNative: state.pendingNative,
      carryResults: state.carryResults,
    })
  }
}

function sseLine(id, model, delta, finishReason = null, usage = undefined) {
  const payload = {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  }
  return `data: ${JSON.stringify(payload)}\n\n`
}

export async function handleChatCompletions({
  body,
  license,
  options = {},
  signal,
  sessions,
  effortHeader,
  getModelInfo,
  fetchImpl,
} = {}) {
  if (!body || typeof body !== "object" || !Array.isArray(body.messages)) {
    return errorResponse(400, "Invalid request: messages array is required", "invalid_request_error")
  }
  const model = String(body.model || "").trim()
  if (!model) {
    return errorResponse(400, "Invalid request: model is required", "invalid_request_error")
  }

  let client
  try {
    client = createClient({ license, options, fetchImpl })
  } catch (err) {
    return errorResponse(err?.status || 401, redact(err?.message || "Missing Comate license", license), errorType(err))
  }

  const modelInfo = typeof getModelInfo === "function" ? await getModelInfo(model).catch(() => undefined) : undefined
  const toolMode = options.toolMode === "mcp" ? "mcp" : "xml"
  const completionId = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`

  if (body.stream) {
    const iter = runTurn({
      client,
      body,
      modelInfo,
      effortHeader,
      signal,
      sessions,
      license,
      toolMode,
    })[Symbol.asyncIterator]()

    // Await first event before opening HTTP 200 SSE stream so immediate upstream errors
    // (401/429/503 model.unavailable) return proper HTTP status codes for Magpie fallback.
    let firstResult
    try {
      firstResult = await iter.next()
    } catch (err) {
      return errorResponse(err?.status || 502, redact(err?.message || String(err), license), errorType(err))
    }

    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      async start(controller) {
        const push = (str) => {
          try {
            controller.enqueue(encoder.encode(str))
          } catch {}
        }
        let toolIndex = 0
        let usage
        const emitEvent = (ev) => {
          if (ev.type === "reasoning") {
            push(sseLine(completionId, model, { reasoning_content: ev.text }))
          } else if (ev.type === "text") {
            push(sseLine(completionId, model, { content: ev.text }))
          } else if (ev.type === "tool_call") {
            push(
              sseLine(completionId, model, {
                tool_calls: [
                  {
                    index: toolIndex++,
                    id: ev.id,
                    type: "function",
                    function: { name: ev.name, arguments: ev.arguments },
                  },
                ],
              }),
            )
          } else if (ev.type === "usage") {
            usage = toOpenAiUsage(ev.usage)
          }
        }
        try {
          push(sseLine(completionId, model, { role: "assistant" }))
          if (!firstResult.done) {
            emitEvent(firstResult.value)
            for (;;) {
              const next = await iter.next()
              if (next.done) break
              emitEvent(next.value)
            }
          }
          push(sseLine(completionId, model, {}, toolIndex > 0 ? "tool_calls" : "stop", usage))
          push("data: [DONE]\n\n")
        } catch (err) {
          push(
            `data: ${JSON.stringify({
              error: {
                message: redact(err?.message || String(err), license),
                type: errorType(err),
                code: err?.status || 502,
              },
            })}\n\n`,
          )
          push("data: [DONE]\n\n")
        } finally {
          try {
            controller.close()
          } catch {}
        }
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  }

  try {
    let text = ""
    let reasoning = ""
    const toolCalls = []
    let usage
    for await (const ev of runTurn({
      client,
      body,
      modelInfo,
      effortHeader,
      signal,
      sessions,
      license,
      toolMode,
    })) {
      if (ev.type === "text") text += ev.text
      else if (ev.type === "reasoning") reasoning += ev.text
      else if (ev.type === "tool_call") toolCalls.push(ev)
      else if (ev.type === "usage") usage = toOpenAiUsage(ev.usage)
    }

    const message = toolCalls.length
      ? {
          role: "assistant",
          content: text || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.arguments },
          })),
        }
      : {
          role: "assistant",
          content: text,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
        }

    return new Response(
      JSON.stringify({
        id: completionId,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message,
            finish_reason: toolCalls.length ? "tool_calls" : "stop",
          },
        ],
        usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
    )
  } catch (err) {
    return errorResponse(err?.status || 502, redact(err?.message || String(err), license), errorType(err))
  }
}
