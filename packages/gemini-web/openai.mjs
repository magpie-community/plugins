import { brokenCallError, heldFrom, parse, stripEmptyFences } from "./tool-calls.mjs"

const enc = new TextEncoder()
// Gemini web reports no token counts; approximate at 3 characters per token.
const usage = (promptTokens, text, reasoning = "") => {
  const completion = Math.ceil(((text ?? "").length + (reasoning ?? "").length) / 3)
  return { prompt_tokens: promptTokens, completion_tokens: completion, total_tokens: promptTokens + completion }
}
const sseEvent = (data) => enc.encode(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`)

export async function sse({ id, model, ask, signal, promptTokens = () => 0, newId, tools, toolChoice }) {
  const abort = new AbortController(), both = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal, buf = []
  let ctl = null, ended = false, failure = null, begun = false, text = "", shown = 0, reasoning = "", onFirst
  const first = new Promise((r) => (onFirst = r))
  const push = (b) => (ctl ? ctl.enqueue(b) : buf.push(b))
  const send = (delta, finish = null, extra = {}) =>
    push(sseEvent({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra }))
  const emit = ({ text: next = "", reasoning: nextR = "" }) => {
    let sent = false
    if (nextR.startsWith(reasoning) && nextR.length > reasoning.length) { send({ reasoning_content: nextR.slice(reasoning.length) }); reasoning = nextR; sent = true }
    if (next.startsWith(text.slice(0, shown))) {
      text = next
      const upto = heldFrom(next)
      if (upto > shown) { send({ content: next.slice(shown, upto) }); shown = upto; sent = true }
    }
    return sent
  }
  send({ role: "assistant", content: "" })
  ;(async () => {
    try {
      const final = await ask((r) => {
        const sent = emit(r)
        // While a leading tool-call payload is still held (nothing emitted yet),
        // defer stream opening so a retry or contract error surfaces as HTTP 502.
        if (sent || (!tools && (r.text || r.reasoning))) { begun = true; onFirst() }
      }, both)
      const p = parse(final?.text ?? text, newId, { tools, toolChoice })
      // An answer that ran out of its time (final.partial) ends as "length", with what stands before a call it was cut in.
      const cut = Boolean(final?.partial && tools && !p.calls.length && p.broken)
      if (tools && !p.calls.length && p.broken && !cut) throw brokenCallError(p.broken, "Gemini 网页版")
      begun = true
      onFirst()
      emit(final)
      const prefix = text.slice(0, shown)
      let tail = !cut && p.raw.startsWith(prefix) ? p.raw.slice(prefix.length) : ""
      if (p.calls.length) tail = stripEmptyFences(tail).trim() ? stripEmptyFences(tail).trimEnd() : ""
      if (tail) send({ content: tail })
      if (p.calls.length) send({ tool_calls: p.calls.map((x, index) => ({ index, id: x.id, type: "function", function: x.function })) })
      send({}, p.calls.length ? "tool_calls" : final?.partial ? "length" : "stop")
      send({}, null, { choices: [], usage: usage(promptTokens(final), final.text, final.reasoning) })
      push(sseEvent("[DONE]"))
    } catch (e) {
      failure = e
      if (begun && !both.aborted) push(sseEvent({ error: { message: String(e?.message ?? e), type: e?.code ?? "gemini_error" } }))
    } finally {
      ended = true; onFirst()
      if (ctl) try { ctl.close() } catch {}
    }
  })()
  // Defer response creation until first frame so pre-stream failures surface as HTTP errors.
  await first
  if (failure && !begun) throw failure
  return new Response(
    new ReadableStream({ start(c) { ctl = c; for (const b of buf.splice(0)) c.enqueue(b); if (ended) c.close() }, cancel() { abort.abort() } }),
    { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } },
  )
}

export function completion({ id, model, final, promptTokens, newId, tools, toolChoice }) {
  let { text, calls, broken } = parse(final.text ?? "", newId, { tools, toolChoice })
  if (tools && !calls.length && broken) {
    if (!final.partial) throw brokenCallError(broken, "Gemini 网页版")
    text = final.text.slice(0, heldFrom(final.text)).trimEnd()
  }
  const message = { role: "assistant", content: text || (calls.length ? null : ""), ...(final.reasoning ? { reasoning_content: final.reasoning } : {}), ...(calls.length ? { tool_calls: calls } : {}) }
  return { id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : final.partial ? "length" : "stop" }], usage: usage(promptTokens, final.text, final.reasoning) }
}
