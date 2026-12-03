import { randomUUID } from 'node:crypto'
import { InfinallAuthError } from './auth.mjs'
import { startRun, openEvents } from './client.mjs'
import { openAIToInfinall, iterSse, dataToEvent, usageFromContext, DEFAULT_CHAT_MODELS } from './protocol.mjs'

function errorResponse(status, message, type = 'api_error') {
  return new Response(JSON.stringify({ error: { message, type, code: status } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function httpStatus(err) {
  if (err instanceof InfinallAuthError) {
    if (err.kind === 'auth') return 401
    if (err.kind === 'quota') return 429
    if (err.status && err.status >= 400 && err.status < 600) return err.status
  }
  return err?.status && err.status >= 400 && err.status < 600 ? err.status : 502
}

function chunk(id, model, delta, finish = null, usage = undefined) {
  return {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  }
}

function sse(data) {
  return `data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

async function collectRun(session, runId, { signal, onText } = {}) {
  let after = 0
  let done = false
  let interrupted = false
  let routedModel = ''
  let context = null
  let error = null
  let text = ''
  let retries = 0
  const maxRetries = 12

  while (!done) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    let res
    try {
      res = await openEvents(session, runId, { after, signal })
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      if (++retries > maxRetries) throw e
      await new Promise((r) => setTimeout(r, Math.min(4000, 250 * retries)))
      continue
    }
    let progressed = false
    try {
      for await (const block of iterSse(res, { signal })) {
        progressed = true
        if (Number.isFinite(block.id) && block.id > after) after = block.id
        const evt = dataToEvent(block.data)
        if (!evt) continue
        if (evt.done) { done = true; break }
        if (evt.type === 'text' && evt.text) {
          text += evt.text
          onText?.(evt.text)
          continue
        }
        if (evt.type === 'model') { routedModel = evt.model; continue }
        if (evt.type === 'run_end') {
          interrupted = evt.status === 'interrupted'
          done = true
          continue
        }
        if (evt.type === 'error') { error = evt.message; done = true; continue }
        if (evt.type === 'meta' && evt.event?.type === 'context') context = evt.event
      }
    } catch (e) {
      if (e?.name === 'AbortError' || signal?.aborted) throw e
      // Infinall's event endpoint is long-poll SSE; retry the same cursor.
    }
    if (done) break
    if (!progressed) {
      if (++retries > maxRetries) throw new InfinallAuthError('Infinall 回复流断开且无法恢复', { kind: 'api', status: 502 })
      await new Promise((r) => setTimeout(r, Math.min(4000, 250 * retries)))
    } else retries = 0
  }

  if (error) throw new InfinallAuthError(String(error), { kind: 'api', status: 502 })
  if (!text.trim() && interrupted) text = '_Stopped._'
  if (!text.trim()) throw new InfinallAuthError('Infinall 未返回回复内容', { kind: 'api', status: 502 })
  return { text, routedModel, usage: usageFromContext(context), interrupted }
}

export async function handleChatCompletions({ body, session, sessionKey, effortHeader, options = {}, signal } = {}) {
  const requestedModel = String(body?.model || 'claude-fable-5-2')
  const form = openAIToInfinall(body, {
    sessionKey: sessionKey || options.sessionKey,
    effortHeader,
    timezone: options.timezone || 'America/Los_Angeles',
    webSearch: options.webSearch !== false,
  })
  const started = await startRun(session, form, { signal })
  const completionId = `chatcmpl-${started.run_id}`

  if (body?.stream === true) {
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      async start(controller) {
        let routed = requestedModel
        let usage = null
        try {
          controller.enqueue(encoder.encode(sse(chunk(completionId, requestedModel, { role: 'assistant' }))))
          const result = await collectRun(session, started.run_id, {
            signal,
            onText: (delta) => controller.enqueue(encoder.encode(sse(chunk(completionId, routed, { content: delta })))),
          })
          routed = result.routedModel || routed
          usage = result.usage
          controller.enqueue(encoder.encode(sse(chunk(completionId, routed, {}, 'stop'))))
          if (body?.stream_options?.include_usage) {
            controller.enqueue(encoder.encode(sse({ id: completionId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: routed, choices: [], usage })))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        } catch (e) {
          const status = httpStatus(e)
          controller.enqueue(encoder.encode(sse({ error: { message: String(e?.message ?? e), type: e?.kind === 'auth' ? 'authentication_error' : status === 429 ? 'rate_limit_error' : 'api_error', code: status } })))
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        } finally {
          controller.close()
        }
      },
      cancel(reason) {
        session?.abort?.(reason)
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
      },
    })
  }

  const result = await collectRun(session, started.run_id, { signal })
  const model = result.routedModel || requestedModel
  return new Response(JSON.stringify({
    id: completionId,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: result.text }, finish_reason: 'stop' }],
    usage: result.usage,
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

export function handleModels(models = DEFAULT_CHAT_MODELS) {
  return new Response(JSON.stringify({
    object: 'list',
    data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: m.provider || 'infinall', name: m.name || m.id })),
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}
