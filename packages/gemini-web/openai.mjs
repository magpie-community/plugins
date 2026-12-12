import { heldFrom, parse, stripEmptyFences } from "./prompt.mjs"

const enc = new TextEncoder()

// Gemini web reports no token counts; approximate at 3 characters per token.
const usage = (promptTokens, text, reasoning = "") => {
  const completion = Math.ceil(((text ?? "").length + (reasoning ?? "").length) / 3)
  return { prompt_tokens: promptTokens, completion_tokens: completion, total_tokens: promptTokens + completion }
}

const sseEvent = (data) => enc.encode(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`)
const chunk = (id, model, delta, finish = null, extra = {}) =>
  sseEvent({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })

export async function sse({ id, model, ask, signal, promptTokens = () => 0, newId }) {
  const abort = new AbortController()
  const both = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal
  const buf = []
  let ctl = null, ended = false, failure = null, begun = false, text = "", shown = 0, reasoning = ""
  let onFirst
  const first = new Promise((r) => (onFirst = r))
  const push = (b) => (ctl ? ctl.enqueue(b) : buf.push(b))
  const emit = ({ text: next = "", reasoning: nextR = "" }) => {
    if (nextR.startsWith(reasoning) && nextR.length > reasoning.length) {
      push(chunk(id, model, { reasoning_content: nextR.slice(reasoning.length) }))
      reasoning = nextR
    }
    if (next.startsWith(text.slice(0, shown))) {
      text = next
      const upto = heldFrom(next)
      if (upto > shown) {
        push(chunk(id, model, { content: next.slice(shown, upto) }))
        shown = upto
      }
    }
  }
  push(chunk(id, model, { role: "assistant", content: "" }))
  ;(async () => {
    try {
      const final = await ask((r) => { begun = true; onFirst(); emit(r) }, both)
      begun = true
      emit(final)
      const p = parse(final?.text ?? text, newId)
      const prefix = text.slice(0, shown)
      let tail = p.raw.startsWith(prefix) ? p.raw.slice(prefix.length) : ""
      if (p.calls.length) tail = stripEmptyFences(tail).trim() ? stripEmptyFences(tail).trimEnd() : ""
      if (tail) push(chunk(id, model, { content: tail }))
      if (p.calls.length) push(chunk(id, model, { tool_calls: p.calls.map((x, index) => ({ index, id: x.id, type: "function", function: x.function })) }))
      push(chunk(id, model, {}, p.calls.length ? "tool_calls" : "stop"))
      push(chunk(id, model, {}, null, { choices: [], usage: usage(promptTokens(final), final.text, final.reasoning) }))
      push(sseEvent("[DONE]"))
    } catch (e) {
      failure = e
      if (begun && !both.aborted) push(sseEvent({ error: { message: String(e?.message ?? e), type: e?.code ?? "gemini_error" } }))
    } finally {
      ended = true
      onFirst()
      if (ctl) try { ctl.close() } catch {}
    }
  })()
  // Defer response creation until first frame so pre-stream failures surface as HTTP errors.
  await first
  if (failure && !begun) throw failure
  return new Response(
    new ReadableStream({
      start(c) { ctl = c; for (const b of buf.splice(0)) c.enqueue(b); if (ended) c.close() },
      cancel() { abort.abort() },
    }),
    { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } },
  )
}

export function completion({ id, model, final, promptTokens, newId }) {
  const { text, calls } = parse(final.text ?? "", newId)
  const message = { role: "assistant", content: text || (calls.length ? null : "") }
  if (final.reasoning) message.reasoning_content = final.reasoning
  if (calls.length) message.tool_calls = calls
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop" }],
    usage: usage(promptTokens, final.text, final.reasoning),
  }
}
