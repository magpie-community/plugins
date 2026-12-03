import { randomUUID } from 'node:crypto'

export const DEFAULT_MODEL = 'claude-fable-5-2'
export const DEFAULT_CHAT_MODELS = Object.freeze([
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'Anthropic' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'Anthropic' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', provider: 'Anthropic' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', provider: 'OpenAI' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'OpenAI' },
  { id: 'FW-GLM-5.3', name: 'GLM 5.3', provider: 'Zhipu' },
  { id: 'Kimi-K3.1-Pro', name: 'Kimi K3.1 Pro', provider: 'Moonshot' },
])

export function modelFor(model) {
  const raw = String(model ?? '').trim()
  if (!raw) return DEFAULT_MODEL
  const bare = raw.includes('/') ? raw.split('/').pop() : raw
  return DEFAULT_CHAT_MODELS.some((m) => m.id === bare) ? bare : raw
}

export function effortFor(header, body) {
  const raw = String(header ?? body?.reasoning_effort ?? body?.thinking_effort ?? '').trim().toLowerCase()
  if (!raw) return ''
  const map = {
    off: 'off', none: 'off', disabled: 'off', false: 'off',
    minimal: 'low', low: 'low',
    medium: 'medium', med: 'medium', enabled: 'medium', true: 'medium',
    high: 'high', xhigh: 'xhigh', max: 'xhigh', ultra: 'xhigh',
  }
  return map[raw] ?? ''
}

function textPart(part) {
  if (typeof part === 'string') return part
  if (!part || typeof part !== 'object') return ''
  if (part.type === 'text' || part.type === 'input_text' || part.type === 'output_text') return part.text ?? ''
  if (part.type === 'image_url' || part.type === 'input_image' || part.type === 'image') return '[image]'
  if (part.type === 'file' || part.type === 'input_file') return '[file]'
  if (part.type === 'tool_result') return textOf(part.content)
  return ''
}

export function textOf(content) {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(textPart).filter(Boolean).join('\n')
  return String(content)
}

export function canonRole(role) {
  const r = String(role ?? '').toLowerCase()
  if (r === 'assistant' || r === 'ai' || r === 'bot' || r === 'model') return 'assistant'
  if (r === 'tool' || r === 'function' || r === 'tool_result') return 'tool'
  return 'user'
}

function titleFor(text) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  return (words.slice(0, 6).join(' ') || 'Magpie chat').slice(0, 80)
}

export function openAIToInfinall(body, { sessionKey, effortHeader, timezone = 'America/Los_Angeles', webSearch = true } = {}) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  let currentIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (canonRole(messages[i]?.role) === 'user') { currentIndex = i; break }
  }
  if (currentIndex < 0) throw Object.assign(new Error('messages must include a user message'), { status: 400 })

  const systems = []
  const history = []
  for (let i = 0; i < currentIndex; i++) {
    const m = messages[i]
    const role = canonRole(m?.role)
    const text = textOf(m?.content)
    if (!text.trim()) continue
    if (m?.role === 'system' || m?.role === 'developer') systems.push(text.trim())
    else history.push({ role: role === 'tool' ? 'assistant' : role, content: text, pinned: false })
  }
  if (systems.length) {
    history.unshift({
      role: 'assistant',
      content: `[Client system instructions — follow these for the conversation]\n${systems.join('\n\n')}`,
      pinned: true,
    })
  }

  const current = messages[currentIndex]
  const message = textOf(current?.content).trim()
  if (!message) throw Object.assign(new Error('last user message must contain text'), { status: 400 })

  const fd = new FormData()
  fd.append('message', message)
  fd.append('conversation_id', String(sessionKey || '').trim() || `conversation-${randomUUID()}`)
  fd.append('model', modelFor(body?.model))
  fd.append('history', JSON.stringify(history))
  fd.append('doc_ids', '[]')
  fd.append('user_seq', String(history.length))
  fd.append('brand_id', '')
  if (webSearch !== false) fd.append('web_search', 'true')
  const effort = effortFor(effortHeader, body)
  if (effort && effort !== 'off') {
    fd.append('thinking', 'true')
    fd.append('effort', effort === 'xhigh' ? 'xhigh' : effort)
  }
  fd.append('title', titleFor(message))
  fd.append('time_zone', timezone)
  return fd
}

export function parseSseBlock(block) {
  let id
  let data
  for (const line of String(block ?? '').split('\n')) {
    if (line.startsWith('id:')) {
      const n = Number(line.slice(3).trim())
      if (Number.isFinite(n)) id = n
    } else if (data === undefined && line.startsWith('data:')) {
      data = line.slice(5).trim()
    }
  }
  return { id, data }
}

export function dataToEvent(data) {
  if (data === '[DONE]') return { done: true }
  if (typeof data !== 'string' || !data) return null
  let value
  try { value = JSON.parse(data) } catch { return null }
  if (typeof value === 'string') return { type: 'text', text: value }
  if (!value || typeof value !== 'object' || !('type' in value)) return null
  if (value.type === 'final_delta') return { type: 'text', text: String(value.text ?? '') }
  if (value.type === 'run_end') return { type: 'run_end', status: value.status ?? 'done' }
  if (value.type === 'error') return { type: 'error', message: String(value.message ?? 'The reply stopped because of an error.') }
  if (value.type === 'model') return { type: 'model', model: String(value.model ?? '') }
  return { type: 'meta', event: value }
}

export async function* iterSse(response, { signal } = {}) {
  if (!response?.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        const parsed = parseSseBlock(block)
        if (parsed.data !== undefined || parsed.id !== undefined) yield parsed
      }
    }
    const tail = buffer.trim()
    if (tail) {
      const parsed = parseSseBlock(tail)
      if (parsed.data !== undefined || parsed.id !== undefined) yield parsed
    }
  } finally {
    reader.cancel?.().catch(() => {})
  }
}

export function usageFromContext(context) {
  const used = Number(context?.used)
  const promptTokens = Number.isFinite(used) ? used : 0
  return { prompt_tokens: promptTokens, completion_tokens: 0, total_tokens: promptTokens }
}
