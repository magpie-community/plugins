// Kira AI (kiraai.vn) 接口封装。
// 站点：https://kiraai.vn   文档：https://kiraai.vn/docs
// 两类凭据：
//   · API Key  kira_...   走 /api/v1/*（对话、图片、视频、语音、模型、profile）
//   · JWT                 走 /api/*（签到、用量看板、密钥管理、以及 /api/v1/* 也可用）
export const ORIGIN = 'https://kiraai.vn'
export const BASE = ORIGIN + '/api/v1'

// 站点计价单位是「VND / 1M tokens」，Magpie 的 cost 是「US$ / 1M tokens」。
// 汇率只用于展示，改这里即可；可用插件选项 vnd_per_usd 覆盖。
export const DEFAULT_VND_PER_USD = 26300

export class KiraError extends Error {
  constructor(message, { status = 0, code = '', type = '', body = null, signIn = '' } = {}) {
    super(message)
    this.name = 'KiraError'
    this.status = status
    this.code = code
    this.type = type
    this.body = body
    if (signIn) this.signIn = signIn
  }
}

// Kira 只给错误码时补一句人话。zh 给界面，en 给日志/英文界面。
const REASONS = {
  invalid_api_key: ['API Key 无效或已被删除，请到 Kira 控制台重新生成', 'Invalid API key. Create a new one on the Kira dashboard.'],
  invalid_or_expired_token: ['登录已过期或令牌无效，请重新登录', 'The sign-in has expired. Sign in again.'],
  jwt_required: ['该操作需要账号登录，API Key 不能使用；请改用「浏览器登录」', 'This needs an account sign-in; an API key cannot do it. Use browser sign-in.'],
  insufficient_quota: ['余额不足，请到 Kira 充值', 'Insufficient balance. Top up at kiraai.vn.'],
  vnd_balance_exhausted: ['VND 钱包余额为 0，请到 Kira 充值后重试', 'VND wallet is empty. Top up at kiraai.vn.'],
  token_balance_exhausted: ['Token 余额已用完，请到 Kira 续费或签到领取免费额度', 'Token balance is used up. Renew or check in for free allowance.'],
  unauthorized_video_api: ['当前账号还没有视频生成权限，需先在 Kira 充值开通', 'This account has no video permission yet. Top up on Kira to unlock it.'],
  model_not_found: ['模型不存在或已下线，请在模型列表里重新选择', 'No such model. Pick another from the list.'],
  model_not_available: ['该模型当前不可用，请换一个模型', 'That model is unavailable right now.'],
  rate_limit_exceeded: ['请求过于频繁，稍后重试', 'Rate limited. Retry shortly.'],
  context_length_exceeded: ['对话超出模型上下文上限', 'The conversation exceeds the model context window.'],
  content_filter: ['内容被安全策略拦截', 'Content was blocked by the safety filter.'],
  account_suspended: ['账号已被停用，请到 Kira 控制台查看', 'The account is suspended.'],
  daily_limit_reached: ['今日免费额度已用完，签到或充值可继续', 'The daily free allowance is used up. Check in or top up.'],
  email_not_verified: ['邮箱未验证，请先在 Kira 验证邮箱', 'Verify the email on Kira first.'],
  invalid_credentials: ['账号或密码不正确', 'Wrong account or password.'],
  already_checked_in: ['今天已经签到过了', 'Already checked in today.'],
  upstream_error: ['上游模型出错，稍后重试或换一个模型', 'The upstream model failed. Retry or pick another model.'],
  timeout: ['上游超时，稍后重试', 'The upstream timed out.'],
  insufficient_balance: ['余额不足，请到 Kira 充值', 'Insufficient balance.']
}

export function reasonFor(code, lang = 'zh') {
  const hit = REASONS[String(code || '')]
  return hit ? hit[lang === 'en' ? 1 : 0] : ''
}

// 把任意 Kira 响应体读成 {status, code, type, message, body}
export function readKiraError(status, body) {
  const b = body && typeof body === 'object' ? body : {}
  const inner = b.error && typeof b.error === 'object' ? b.error : {}
  const code = String(inner.code || b.code || '')
  const type = String(inner.type || b.type || '')
  let message = ''
  if (typeof b.error === 'string') message = b.error
  else if (inner.message) message = String(inner.message)
  else if (typeof b.message === 'string') message = String(b.message)
  else if (typeof b.detail === 'string') message = b.detail
  return { status, code, type, message, body: b }
}

// 拼一句用户看的话：Kira 原话 +（缺话时的中文原因）
export function explain(err, style = 'explain') {
  const { status, code, message } = err
  const reason = reasonFor(code)
  const raw = (message || '').trim()
  if (style === 'raw') return raw || ('Kira 返回 HTTP ' + status)
  if (reason) {
    if (!raw) return reason + '（' + (code || 'HTTP ' + status) + '）'
    return raw + '（' + reason + '；' + code + '）'
  }
  if (raw) return raw + (code ? '（' + code + '）' : '')
  return 'Kira 请求失败：HTTP ' + status + (code ? '（' + code + '）' : '')
}

export function isSignInError(err) {
  return (
    err?.status === 401 ||
    err?.code === 'invalid_api_key' ||
    err?.code === 'invalid_or_expired_token' ||
    err?.code === 'jwt_required' ||
    err?.code === 'token_expired' ||
    err?.code === 'session_expired'
  )
}

// 统一的请求函数。返回 Response（原样），失败抛 KiraError。
export async function kiraFetch(url, init = {}, fetchImpl = fetch) {
  let res
  try {
    res = await fetchImpl(url, init)
  } catch (error) {
    throw new KiraError('无法连接 Kira：' + (error?.message ?? error), { code: 'network_error' })
  }
  return res
}

export async function asJSON(res) {
  const text = await res.text().catch(() => '')
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { __raw: text }
  }
}

export function authHeaders(token, extra = {}) {
  const h = { ...extra }
  if (token) h.Authorization = 'Bearer ' + token
  return h
}

// ---- 模型目录 ----
export async function listModels(token, fetchImpl = fetch) {
  const res = await kiraFetch(BASE + '/models', { headers: authHeaders(token) }, fetchImpl)
  const body = await asJSON(res)
  if (!res.ok) throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
  return list
}

// ---- 账号资料（API Key 与 JWT 都可用）----
export async function getUserProfile(token, fetchImpl = fetch) {
  const res = await kiraFetch(BASE + '/user/profile', { headers: authHeaders(token) }, fetchImpl)
  const body = await asJSON(res)
  if (!res.ok) throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  return body?.user ?? body ?? null
}

export async function getUsageSummary(token, fetchImpl = fetch) {
  const res = await kiraFetch(ORIGIN + '/api/user/usage', { headers: authHeaders(token) }, fetchImpl)
  const body = await asJSON(res)
  if (!res.ok) throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  return body ?? null
}

export async function getRecentLogs(token, limit = 5, fetchImpl = fetch) {
  const res = await kiraFetch(
    BASE + '/user/usage/logs?page=1&limit=' + encodeURIComponent(limit),
    { headers: authHeaders(token) },
    fetchImpl
  )
  const body = await asJSON(res)
  if (!res.ok) throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  return body?.logs ?? []
}

// ---- 签到（仅 JWT）----
export async function checkIn(token, fetchImpl = fetch) {
  const res = await kiraFetch(
    ORIGIN + '/api/user/checkin',
    { method: 'POST', headers: authHeaders(token, { 'content-type': 'application/json' }), body: '{}' },
    fetchImpl
  )
  const body = await asJSON(res)
  return { ok: res.ok, status: res.status, body: body ?? {}, err: readKiraError(res.status, body) }
}

// ---- 登录（拿到 JWT）----
export async function loginWithPassword(usernameOrEmail, password, fetchImpl = fetch) {
  const res = await kiraFetch(
    ORIGIN + '/api/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ usernameOrEmail, password })
    },
    fetchImpl
  )
  const body = await asJSON(res)
  if (!res.ok || !body?.token) {
    throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  }
  return body
}

export async function verifyJWT(token, fetchImpl = fetch) {
  const res = await kiraFetch(ORIGIN + '/api/auth/me', { headers: authHeaders(token) }, fetchImpl)
  const body = await asJSON(res)
  if (!res.ok) throw new KiraError(explain(readKiraError(res.status, body)), readKiraError(res.status, body))
  return body?.user ?? null
}

// JWT 里只取 exp（不校验签名，仅用来算过期时间）
export function jwtExpiry(token) {
  try {
    const part = String(token).split('.')[1]
    if (!part) return 0
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const payload = JSON.parse(json)
    return Number(payload.exp) ? Number(payload.exp) * 1000 : 0
  } catch {
    return 0
  }
}
