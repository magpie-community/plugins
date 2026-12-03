import { createHash } from 'node:crypto'

export const API_ORIGIN = 'https://api.infinall.ai'
export const APP_CHAT_BASE = 'https://app.infinall.ai/api/v1/chat'

export class InfinallAuthError extends Error {
  constructor(message, { kind = 'api', status } = {}) {
    super(message)
    this.name = 'InfinallAuthError'
    this.kind = kind
    this.status = status
  }
}

export function normalizeOrigin(value, fallback = API_ORIGIN) {
  const raw = String(value ?? '').trim()
  if (!raw) return fallback
  try {
    return new URL(raw).origin.replace(/\/+$/, '')
  } catch {
    return String(raw).replace(/\/+$/, '')
  }
}

export function parseCookieInput(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  const first = raw.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? ''
  const withoutPrefix = first.replace(/^cookie\s*:\s*/i, '').trim()
  if (withoutPrefix.includes('=')) return withoutPrefix
  return ''
}

export function cookieValue(cookieHeader, name) {
  for (const part of String(cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return ''
}

export function accountFingerprint(secret) {
  return createHash('sha256').update(String(secret ?? '')).digest('hex').slice(0, 12)
}

export function parseAuthSuccess(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  const candidates = [raw]
  const brace = raw.indexOf('{')
  if (brace >= 0) candidates.push(raw.slice(brace))
  for (const c of candidates) {
    try {
      const j = JSON.parse(c)
      const token = j?.accessToken ?? j?.access_token ?? j?.token ?? j?.data?.accessToken ?? j?.data?.access_token
      if (typeof token === 'string' && token.trim()) return token.trim()
    } catch {}
  }
  return null
}

export function unwrapData(body) {
  return body?.data ?? body ?? null
}

export function authResultTokenFromLogin(body) {
  const data = unwrapData(body)
  const token = data?.accessToken ?? data?.access_token ?? data?.token ?? data?.handoff ?? data?.sessionToken ?? data?.session_token ?? null
  return typeof token === 'string' && token.trim() ? token.trim() : ''
}

export function authResultRefreshFromLogin(body) {
  const data = unwrapData(body)
  const token = data?.refreshToken ?? data?.refresh_token ?? data?.session ?? data?.sessionToken ?? data?.session_token ?? null
  return typeof token === 'string' && token.trim() ? token.trim() : ''
}

export function parseGoogleCredential(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  const candidates = [raw]
  const brace = raw.indexOf('{')
  if (brace >= 0) candidates.push(raw.slice(brace))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      const token = parsed?.credential ?? parsed?.idToken ?? parsed?.id_token ?? parsed?.token
      if (typeof token === 'string' && token.trim()) return token.trim()
    } catch {}
  }
  const jwt = raw.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)
  return jwt?.[0] ?? ''
}

export function parseHandoffInput(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  const finish = (value) => {
    const token = String(value ?? '').trim().replace(/^bearer\s+/i, '')
    if (!token) return ''
    try {
      return decodeURIComponent(token).trim()
    } catch {
      return token
    }
  }

  try {
    const url = new URL(raw)
    for (const key of ['handoff', 'accessToken', 'access_token', 'token']) {
      const value = url.searchParams.get(key)
      if (value) return finish(value)
    }
  } catch {}

  const query = raw.startsWith('?') ? raw.slice(1) : raw
  if (query.includes('=') && !/\s/.test(query)) {
    try {
      const params = new URLSearchParams(query)
      for (const key of ['handoff', 'accessToken', 'access_token', 'token']) {
        const value = params.get(key)
        if (value) return finish(value)
      }
    } catch {}
  }

  const jsonToken = parseAuthSuccess(raw)
  if (jsonToken) return finish(jsonToken)

  const embedded = raw.match(/[?&#](?:handoff|accessToken|access_token|token)=([^&#\s]+)/i)
  if (embedded?.[1]) return finish(embedded[1])

  return finish(raw)
}

export async function loginWithGoogle(fetchImpl, apiOrigin, idToken, { signal } = {}) {
  const credential = parseGoogleCredential(idToken)
  if (!credential) throw new InfinallAuthError('请粘贴 Google 登录返回的 credential / idToken', { kind: 'auth', status: 400 })
  const { res, json, text } = await postJson(fetchImpl, `${apiOrigin}/api/v1/auth/google`, { idToken: credential }, { signal })
  if (!res.ok) {
    const code = json?.errorCode ?? ''
    const detail = code === 'GOOGLE_TOKEN_INVALID'
      ? 'Google 凭证无效或已过期，请重新复制'
      : code === 'GOOGLE_CLIENT_MISMATCH'
        ? 'Google Client 不匹配，请确认使用的是 Infinall 登录页弹出的 Google 登录'
        : code === 'GOOGLE_ACCOUNT_MISMATCH'
          ? '这个 Google 账号和 Infinall 邮箱绑定的不一致'
          : text
    throw new InfinallAuthError(`Google 登录校验失败：HTTP ${res.status}${detail ? ` · ${String(detail).slice(0, 180)}` : ''}`, { kind: res.status === 401 || res.status === 403 ? 'auth' : 'api', status: res.status })
  }
  const data = unwrapData(json)
  const token = authResultTokenFromLogin(json)
  const cookie = cookieFromHeaders(res.headers)
  const refreshToken = authResultRefreshFromLogin(json)
  if (!token && !cookie && !refreshToken) throw new InfinallAuthError('Google 登录成功但未返回 accessToken 或登录 Cookie', { kind: 'api', status: 502 })
  return { data, token, cookie, refreshToken }
}

export function cookieFromHeaders(headers) {
  const raw = typeof headers?.getSetCookie === 'function'
    ? headers.getSetCookie()
    : headers?.get?.('set-cookie')
      ? [headers.get('set-cookie')]
      : []
  const pairs = []
  for (const line of Array.isArray(raw) ? raw : []) {
    const first = String(line).split(';')[0]
    if (first.includes('=')) pairs.push(first.trim())
  }
  return pairs.join('; ')
}

export async function postJson(fetchImpl, url, body, { headers = {}, signal } = {}) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body ?? {}),
    signal,
  })
  const text = await res.text().catch(() => '')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { res, json, text }
}

export async function identifyEmail(fetchImpl, apiOrigin, email, { signal } = {}) {
  const { res, json, text } = await postJson(fetchImpl, `${apiOrigin}/api/v1/auth/identify`, { email }, { signal })
  if (!res.ok) throw new InfinallAuthError(`发送验证码失败：HTTP ${res.status}${text ? ` · ${text.slice(0, 180)}` : ''}`, { kind: res.status === 429 ? 'quota' : 'api', status: res.status })
  const data = unwrapData(json)
  if (!data?.sessionId) throw new InfinallAuthError('发送验证码接口未返回 sessionId', { kind: 'api', status: 502 })
  return data
}

export async function verifyEmailCode(fetchImpl, apiOrigin, { sessionId, code, referralCode }, { signal, headers = {} } = {}) {
  const payload = { sessionId, code, ...(referralCode ? { referralCode } : {}) }
  const { res, json, text } = await postJson(fetchImpl, `${apiOrigin}/api/v1/auth/verify`, payload, { signal, headers })
  if (!res.ok) throw new InfinallAuthError(`验证码校验失败：HTTP ${res.status}${text ? ` · ${text.slice(0, 180)}` : ''}`, { kind: res.status === 401 || res.status === 403 ? 'auth' : 'api', status: res.status })
  const data = unwrapData(json)
  const token = authResultTokenFromLogin(json)
  const cookie = cookieFromHeaders(res.headers)
  const refreshToken = authResultRefreshFromLogin(json)
  if (!token && !cookie && !refreshToken) throw new InfinallAuthError('验证码校验成功但未返回 accessToken 或登录 Cookie', { kind: 'api', status: 502 })
  return { data, token, cookie, refreshToken }
}

function jsonHeaders(headers) {
  const out = { Accept: 'application/json' }
  if (headers?.cookie) out.Cookie = headers.cookie
  if (headers?.origin) out.Origin = headers.origin
  if (headers?.referer) out.Referer = headers.referer
  return out
}

export function createInfinallSession({ auth, options = {} } = {}) {
  const meta = auth?.metadata && typeof auth.metadata === 'object' ? auth.metadata : {}
  const apiOrigin = normalizeOrigin(options.apiOrigin || meta.apiOrigin, API_ORIGIN)
  const appOrigin = normalizeOrigin(options.appOrigin || meta.appOrigin, 'https://app.infinall.ai')
  const cookie = String(meta.cookie ?? '').trim()
  const directToken = cookie
    ? ''
    : auth?.type === 'api'
      ? String(meta.token ?? auth.key ?? '').trim()
      : auth?.type === 'oauth'
        ? String(auth.access ?? meta.token ?? '').trim()
        : ''
  const userAgent = options.userAgent || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
  const workspaceId = String(options.workspaceId || meta.workspaceId || '').trim()
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const state = {
    accessToken: directToken || '',
    accessTokenAt: directToken ? Date.now() : 0,
    workspaceId,
    user: undefined,
    refreshing: null,
    workspacePromise: null,
  }

  function requestHeaders({ token = state.accessToken, workspace = true, extra = {} } = {}) {
    const headers = {
      Accept: 'application/json, text/event-stream',
      'User-Agent': userAgent,
      ...extra,
    }
    if (token) headers.Authorization = `Bearer ${token}`
    if (cookie) headers.Cookie = cookie
    const wid = workspace ? state.workspaceId : ''
    if (wid) headers['X-Workspace-Id'] = wid
    return headers
  }

  async function refresh({ force = false, signal } = {}) {
    if (!cookie) {
      if (state.accessToken) return state
      throw new InfinallAuthError('缺少 Infinall 会话 Cookie，无法刷新登录态', { kind: 'auth', status: 401 })
    }
    if (!force && state.refreshing) return state.refreshing
    const p = (async () => {
      const res = await fetchImpl(`${apiOrigin}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: jsonHeaders({ cookie, origin: appOrigin, referer: `${appOrigin}/` }),
        signal,
      })
      const text = await res.text().catch(() => '')
      let body = null
      try { body = text ? JSON.parse(text) : null } catch {}
      if (res.status === 401 || res.status === 403) {
        throw new InfinallAuthError('Infinall 登录态已失效，请重新粘贴 Cookie 或 accessToken', { kind: 'auth', status: res.status })
      }
      if (!res.ok) {
        throw new InfinallAuthError(`Infinall 刷新登录态失败：HTTP ${res.status}${body?.message ? ` · ${body.message}` : ''}`, { kind: 'api', status: res.status })
      }
      const token = body?.accessToken ?? body?.access_token ?? body?.token ?? body?.data?.accessToken ?? body?.data?.access_token
      if (typeof token !== 'string' || !token.trim()) {
        throw new InfinallAuthError('Infinall 刷新接口未返回 accessToken', { kind: 'api', status: 502 })
      }
      state.accessToken = token.trim()
      state.accessTokenAt = Date.now()
      return state
    })()
    state.refreshing = p
    try { return await p } finally { state.refreshing = null }
  }

  async function token({ signal } = {}) {
    if (state.accessToken) return state.accessToken
    return (await refresh({ signal })).accessToken
  }

  async function ensureWorkspace({ signal } = {}) {
    if (state.workspaceId) return state.workspaceId
    if (state.workspacePromise) return state.workspacePromise
    state.workspacePromise = (async () => {
      const res = await request('/api/v1/workspaces', { workspace: false, ensureWorkspaceFirst: false, signal })
      const data = res?.data ?? res
      const rows = Array.isArray(data) ? data : []
      const preferred = rows.find((w) => w?.is_default) ?? rows[0]
      const id = String(preferred?.id ?? '').trim()
      if (id) state.workspaceId = id
      return id
    })().finally(() => { state.workspacePromise = null })
    return state.workspacePromise
  }

  async function request(path, { method = 'GET', body, tokenOverride, workspace = true, retry = true, ensureWorkspaceFirst = true, headers = {}, signal } = {}) {
    if (ensureWorkspaceFirst) await ensureWorkspace({ signal }).catch(() => '')
    const send = async () => fetchImpl(path.startsWith('http') ? path : `${apiOrigin}${path}`, {
      method,
      headers: requestHeaders({ token: tokenOverride ?? state.accessToken, workspace, extra: headers }),
      body,
      signal,
    })
    let res = await send()
    if (res.status === 401 && retry && cookie && !tokenOverride) {
      await refresh({ force: true, signal })
      res = await send()
    }
    if (res.status === 401 || res.status === 403) {
      throw new InfinallAuthError('Infinall 登录态已失效，请重新粘贴 Cookie 或 accessToken', { kind: 'auth', status: res.status })
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let msg = text
      try { msg = JSON.parse(text)?.message ?? JSON.parse(text)?.error ?? text } catch {}
      throw new InfinallAuthError(`Infinall API 请求失败：HTTP ${res.status}${msg ? ` · ${String(msg).slice(0, 240)}` : ''}`, { kind: res.status === 429 ? 'quota' : 'api', status: res.status })
    }
    const type = res.headers?.get?.('content-type') ?? ''
    if (type.includes('json')) return res.json().catch(() => null)
    return res
  }

  async function chatRequest(path, init = {}) {
    const base = options.chatOrigin
      ? String(options.chatOrigin).replace(/\/+$/, '')
      : `${appOrigin}/api/v1/chat`
    await ensureWorkspace({ signal: init.signal }).catch(() => '')
    const send = async () => fetchImpl(`${base}${path}`, {
      ...init,
      headers: requestHeaders({ workspace: true, extra: init.headers || {} }),
    })
    let res = await send()
    if (res.status === 401 && cookie) {
      await refresh({ force: true, signal: init.signal })
      res = await send()
    }
    if (res.status === 401 || res.status === 403) {
      throw new InfinallAuthError('Infinall 登录态已失效，请重新粘贴 Cookie 或 accessToken', { kind: 'auth', status: res.status })
    }
    return res
  }

  async function loadUser({ signal } = {}) {
    if (state.user !== undefined) return state.user
    try {
      const res = await request('/api/v1/users/me', { workspace: false, signal })
      state.user = res?.data ?? res ?? null
    } catch {
      state.user = null
    }
    return state.user
  }

  return {
    apiOrigin,
    appOrigin,
    cookie,
    directToken,
    state,
    requestHeaders,
    refresh,
    token,
    ensureWorkspace,
    request,
    chatRequest,
    loadUser,
  }
}
