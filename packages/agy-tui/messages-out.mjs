import { Refusal } from "./refusal.mjs"

const JSON_HEADERS = { "Content-Type": "application/json" }
const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
}
const DEFAULT_PING_MS = 15_000
const ABORTED = Symbol("aborted")

// magpie reads a reply whose four usage counts are all zero as one that counted
// nothing and fails a thinking-only end_turn as an empty reply. The one-token
// output floor keeps the reply countable; magpie_cache_unknown keeps the zero
// cache fields from reading as a measured miss.
const UNAVAILABLE_USAGE = Object.freeze({
  input_tokens: 0,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  magpie_cache_unknown: true,
})

const tokenCount = (n) => {
  const value = Number(n)
  return Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(value))) : 0
}

function refusalOf(error) {
  if (error instanceof Refusal) return error
  const status = Number.isInteger(error?.status) ? error.status : 500
  const headers = error?.headers && typeof error.headers === "object" ? { ...error.headers } : {}
  return new Refusal(status, String(error?.message ?? error ?? "request failed"), { kind: error?.kind, headers })
}

function errorBody(refusal, { status = false } = {}) {
  const error = { type: refusal.kind, message: refusal.message }
  if (status) error.status = refusal.status
  return { type: "error", error }
}

export function errorResponse(refusal, { started = false } = {}) {
  if (started) {
    throw new Error("errorResponse({ started: true }) is not supported: errors after the stream begins are sent by encodeReply as SSE error frames")
  }
  const failed = refusalOf(refusal)
  return new Response(JSON.stringify(errorBody(failed)), {
    status: failed.status,
    headers: { ...JSON_HEADERS, ...failed.headers },
  })
}

function unavailableUsage() {
  return { ...UNAVAILABLE_USAGE }
}

function observedUsage(event) {
  const input = tokenCount(event.input)
  const cacheRead = tokenCount(event.cacheRead)
  const cacheWrite = tokenCount(event.cacheWrite)
  const output = tokenCount(event.output)
  if (input + cacheRead + cacheWrite + output === 0) return unavailableUsage()
  return {
    input_tokens: input,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
    output_tokens: output,
  }
}

function usageOf(event) {
  if (event?.state !== "observed") return unavailableUsage()
  return observedUsage(event)
}

function stepFailure(message) {
  return new Refusal(502, message)
}

function makeBuilder(send) {
  const content = []
  let open = null
  let index = 0
  let pendingText = ""
  let pendingThinking = ""

  const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff

  const flushPending = () => {
    if (!open) return
    if (open.type === "text" && pendingText) {
      const delta = pendingText
      pendingText = ""
      open.block.text += delta
      send("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: delta },
      })
    } else if (open.type === "thinking" && pendingThinking) {
      const delta = pendingThinking
      pendingThinking = ""
      open.block.thinking += delta
      send("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: delta },
      })
    }
  }

  const closeBlock = () => {
    if (!open) return
    flushPending()
    if (open.type === "thinking" && open.block.signature) {
      send("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: open.block.signature },
      })
    }
    send("content_block_stop", { type: "content_block_stop", index })
    content.push(open.block)
    index++
    open = null
  }

  const start = (block) => {
    send("content_block_start", { type: "content_block_start", index, content_block: block })
    open = { type: block.type, block }
  }

  const emitText = (delta) => {
    const combined = pendingText + delta
    if (isHighSurrogate(combined.charCodeAt(combined.length - 1))) {
      pendingText = combined.slice(-1)
      const whole = combined.slice(0, -1)
      if (!whole) return
      open.block.text += whole
      send("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: whole },
      })
      return
    }
    pendingText = ""
    open.block.text += combined
    send("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text: combined },
    })
  }

  const emitThinking = (delta) => {
    const combined = pendingThinking + delta
    if (isHighSurrogate(combined.charCodeAt(combined.length - 1))) {
      pendingThinking = combined.slice(-1)
      const whole = combined.slice(0, -1)
      if (!whole) return
      open.block.thinking += whole
      send("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: whole },
      })
      return
    }
    pendingThinking = ""
    open.block.thinking += combined
    send("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "thinking_delta", thinking: combined },
    })
  }

  return {
    text(delta) {
      if (typeof delta !== "string") throw stepFailure("text delta is not a string")
      if (!delta) return
      if (!open || open.type !== "text") {
        closeBlock()
        start({ type: "text", text: "" })
      }
      emitText(delta)
    },
    thinking(delta, signature) {
      if (typeof delta !== "string") throw stepFailure("thinking delta is not a string")
      const sig = typeof signature === "string" ? signature : ""
      if (!delta && !sig) return
      if (!open || open.type !== "thinking") {
        closeBlock()
        start({ type: "thinking", thinking: "", signature: "" })
      }
      if (delta) emitThinking(delta)
      if (sig) open.block.signature = (open.block.signature ?? "") + sig
    },
    tools(calls) {
      if (!Array.isArray(calls)) throw stepFailure("tool batch is not an array")
      for (const call of calls) {
        if (typeof call?.id !== "string" || !call.id || typeof call.name !== "string" || !call.name) {
          throw stepFailure("tool call has no id or name")
        }
        if (!call.input || typeof call.input !== "object" || Array.isArray(call.input)) {
          throw stepFailure(`tool call ${call.id} has no object input`)
        }
      }
      if (!calls.length) return
      closeBlock()
      for (const call of calls) {
        send("content_block_start", {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
        })
        send("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
        })
        send("content_block_stop", { type: "content_block_stop", index })
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input })
        index++
      }
    },
    close: closeBlock,
    content: () => content,
  }
}

function messageOf({ id, model, content, stop, sequence, usage }) {
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stop,
    stop_sequence: sequence,
    usage,
  }
}

function frame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function isAbort(error) {
  return error === ABORTED
}

function returnIterator(iterator) {
  try {
    Promise.resolve(iterator.return?.()).catch(() => {})
  } catch {}
}

function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(ABORTED)
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort)
    const abort = () => {
      cleanup()
      reject(ABORTED)
    }
    signal.addEventListener("abort", abort, { once: true })
    Promise.resolve(promise).then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error) => {
        cleanup()
        reject(error)
      },
    )
  })
}

async function nextEvent(iterator, signal) {
  const next = await raceAbort(iterator.next(), signal)
  return next.done ? null : next.value
}

function validateStop(stop) {
  if (stop !== "end_turn" && stop !== "tool_use" && stop !== "max_tokens") {
    throw stepFailure("stepSource ended without a valid stop reason")
  }
  return stop
}

function validateStopContent(stop, content) {
  const hasToolUse = content.some((block) => block.type === "tool_use")
  if (stop === "end_turn" && hasToolUse) {
    throw stepFailure("stepSource ended with end_turn after emitting tool_use")
  }
  if (stop === "tool_use" && !hasToolUse) {
    throw stepFailure("stepSource ended with tool_use without emitting a tool_use block")
  }
}

function stoppedText(output, sequences, onStopSequence) {
  let tail = ""
  const hold = Math.max(0, ...sequences.map((sequence) => sequence.length - 1))
  return (event) => {
    if (event.kind === "usage") return null
    const boundary = event.kind !== "text"
    if (!boundary && typeof event.delta !== "string") throw stepFailure("text delta is not a string")
    const text = boundary ? tail : tail + event.delta
    let at = text.length, match = null
    for (const sequence of sequences) {
      const pos = text.indexOf(sequence)
      if (pos >= 0 && pos < at) { at = pos; match = sequence }
    }
    const safe = Math.max(0, text.length - hold)
    // A partial earlier sequence can still win (e.g. "abc" vs "b" after "ab").
    if (match && !boundary) {
      for (let pos = safe; pos <= at; pos++) {
        const pending = text.slice(pos)
        const earlier = pos === at ? sequences.slice(0, sequences.indexOf(match)) : sequences
        if (earlier.some((sequence) => sequence.startsWith(pending))) { match = null; break }
      }
    }
    const cut = match ? at : boundary ? text.length : safe
    output.text(text.slice(0, cut))
    tail = match ? "" : text.slice(cut)
    if (match) onStopSequence?.(match)
    return match
  }
}

async function bufferedReply(context, first, iterator, signal, release) {
  const builder = makeBuilder(() => {})
  const scan = stoppedText(builder, context.sequences, context.onStopSequence)
  let usage = unavailableUsage()
  let stop = null
  let sequence = null
  let event = first
  try {
    while (event) {
      sequence = scan(event)
      if (sequence !== null) {
        stop = "stop_sequence"
        break
      }
      if (event.kind === "thinking") {
        builder.thinking(event.delta, event.signature)
      } else if (event.kind === "tools") {
        builder.tools(event.calls)
      } else if (event.kind === "usage") {
        usage = usageOf(event)
      } else if (event.kind === "end") {
        stop = validateStop(event.stop)
        break
      } else if (event.kind === "error") {
        return errorResponse(event.refusal)
      } else if (event.kind !== "text") {
        return errorResponse(stepFailure("unknown stepSource event"))
      }
      event = await nextEvent(iterator, signal)
      if (!event) return errorResponse(stepFailure("stepSource ended without a stop reason"))
    }
    builder.close()
    validateStopContent(stop, builder.content())
  } catch (error) {
    if (isAbort(error)) return errorResponse(new Refusal(499, "request aborted"))
    return errorResponse(error)
  } finally {
    release()
  }
  return new Response(JSON.stringify(messageOf({ ...context, content: builder.content(), stop, sequence, usage })), {
    status: 200,
    headers: JSON_HEADERS,
  })
}

function streamReply(context, first, iterator, signal, pingMs, release) {
  const encoder = new TextEncoder()
  let stopStream = () => {}
  return new Response(new ReadableStream({
    async start(controller) {
      let closed = false
      let finished = false
      let halted = false
      let pingTimer = null
      let lastActivity = Date.now()
      const closeStream = () => {
        if (closed) return
        closed = true
        if (pingTimer) clearInterval(pingTimer)
        pingTimer = null
        try { controller.close() } catch {}
      }
      const done = () => {
        finished = true
        signal?.removeEventListener("abort", abort)
        if (pingTimer) clearInterval(pingTimer)
        pingTimer = null
        closeStream()
        release()
      }
      stopStream = () => {
        if (finished) return
        halted = true
        done()
      }
      const abort = () => stopStream()
      if (signal?.aborted) {
        abort()
        return
      }
      signal?.addEventListener("abort", abort, { once: true })

      const send = (event, data) => {
        lastActivity = Date.now()
        if (closed || halted) return
        try {
          controller.enqueue(encoder.encode(frame(event, data)))
        } catch {
          stopStream()
        }
      }
      const output = makeBuilder(send)
      const scan = stoppedText(output, context.sequences, context.onStopSequence)
      send("message_start", {
        type: "message_start",
        message: {
          id: context.id,
          type: "message",
          role: "assistant",
          model: context.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      })
      if (finished || halted || closed) return
      if (pingMs > 0) {
        pingTimer = setInterval(() => {
          if (finished || halted || closed) {
            clearInterval(pingTimer)
            pingTimer = null
            return
          }
          if (Date.now() - lastActivity < pingMs) return
          if (finished || halted || closed) return
          try {
            controller.enqueue(encoder.encode(frame("ping", { type: "ping" })))
          } catch {
            stopStream()
          }
        }, pingMs)
        pingTimer.unref?.()
      }

      let usage = unavailableUsage()
      let event = first
      try {
        while (event) {
          if (halted || closed) return
          const sequence = scan(event)
          if (sequence !== null || event.kind === "end") {
            const stop = sequence !== null ? "stop_sequence" : validateStop(event.stop)
            output.close()
            validateStopContent(stop, output.content())
            send("message_delta", {
              type: "message_delta",
              delta: { stop_reason: stop, stop_sequence: sequence },
              usage,
            })
            send("message_stop", { type: "message_stop" })
            done()
            return
          }
          if (event.kind === "text") {
            lastActivity = Date.now()
          } else if (event.kind === "thinking") {
            output.thinking(event.delta, event.signature)
            lastActivity = Date.now()
          } else if (event.kind === "tools") {
            output.tools(event.calls)
            lastActivity = Date.now()
          } else if (event.kind === "usage") {
            usage = usageOf(event)
            lastActivity = Date.now()
          } else if (event.kind === "error") {
            const failed = refusalOf(event.refusal)
            output.close()
            send("error", errorBody(failed, { status: true }))
            done()
            return
          } else {
            throw stepFailure("unknown stepSource event")
          }
          event = await nextEvent(iterator, signal)
          if (!event) throw stepFailure("stepSource ended without a stop reason")
        }
      } catch (error) {
        if (isAbort(error)) {
          if (!finished) abort()
          return
        }
        if (halted || closed) return
        try {
          scan({ kind: "error" })
          output.close()
        } catch {}
        send("error", errorBody(refusalOf(error), { status: true }))
        done()
      }
    },
    cancel() {
      stopStream()
    },
  }), {
    status: 200,
    headers: SSE_HEADERS,
  })
}

export async function encodeReply({ id, model, stream, signal }, stepSource, { pingIntervalMs = DEFAULT_PING_MS, stopSequences = [], onStopSequence } = {}) {
  const context = { id, model, sequences: stopSequences, onStopSequence }
  const iterator = stepSource?.[Symbol.asyncIterator]?.() ?? stepSource
  if (!iterator || typeof iterator.next !== "function") {
    return errorResponse(new Refusal(500, "stepSource is not an async iterator"))
  }
  let released = false
  const release = () => {
    if (released) return
    released = true
    returnIterator(iterator)
  }

  if (signal?.aborted) {
    release()
    return errorResponse(new Refusal(499, "request aborted"))
  }

  let first
  try {
    first = await nextEvent(iterator, signal)
  } catch (error) {
    release()
    if (isAbort(error)) {
      return errorResponse(new Refusal(499, "request aborted"))
    }
    return errorResponse(error)
  }
  if (!first) {
    release()
    return errorResponse(stepFailure("stepSource ended without a stop reason"))
  }
  if (signal?.aborted) {
    release()
    return errorResponse(new Refusal(499, "request aborted"))
  }
  if (first.kind === "error") {
    release()
    return errorResponse(first.refusal)
  }

  if (stream !== true) return bufferedReply(context, first, iterator, signal, release)
  return streamReply(context, first, iterator, signal, pingIntervalMs, release)
}
