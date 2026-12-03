import { InfinallAuthError } from './auth.mjs'

export async function startRun(session, formData, { signal } = {}) {
  const res = await session.chatRequest('/api/chat', { method: 'POST', body: formData, signal })
  const text = await res.text().catch(() => '')
  let body = null
  try { body = text ? JSON.parse(text) : null } catch {}
  if (!res.ok) {
    const msg = body?.message ?? body?.error ?? text
    throw new InfinallAuthError(`Infinall 发起回复失败：HTTP ${res.status}${msg ? ` · ${String(msg).slice(0, 240)}` : ''}`, { kind: res.status === 429 ? 'quota' : 'api', status: res.status })
  }
  if (!body?.run_id || typeof body.run_id !== 'string') {
    throw new InfinallAuthError('Infinall 发起回复未返回 run_id', { kind: 'api', status: 502 })
  }
  return body
}

export async function openEvents(session, runId, { after = 0, signal } = {}) {
  const res = await session.chatRequest(`/api/runs/${encodeURIComponent(runId)}/events?after=${encodeURIComponent(String(after))}`, {
    method: 'GET',
    headers: { Accept: 'text/event-stream' },
    signal,
  })
  if (res.status === 404) {
    throw new InfinallAuthError('Infinall 回复已不可用，请重试', { kind: 'api', status: 404 })
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new InfinallAuthError(`Infinall 读取回复流失败：HTTP ${res.status}${text ? ` · ${text.slice(0, 240)}` : ''}`, { kind: res.status === 429 ? 'quota' : 'api', status: res.status })
  }
  return res
}

export async function listModels(session, { signal } = {}) {
  const res = await session.chatRequest('/api/models', { method: 'GET', signal })
  if (!res.ok) return null
  const body = await res.json().catch(() => null)
  return body?.models ?? body?.data ?? body
}

export async function creditBalance(session, { signal } = {}) {
  const res = await session.request('/api/v1/credits/balance', { workspace: true, signal })
  return res?.data ?? res
}
