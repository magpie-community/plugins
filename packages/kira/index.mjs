// Kira AI（kiraai.vn）Magpie / OpenCode 订阅插件。
//
// 三种登录方式：
//   1. 邮箱 + 密码      —— 插件内直接向 Kira 换 JWT（功能最全：模型、用量、签到）
//   2. 浏览器登录        —— 打开 Kira 登录页，粘回登录令牌（同上，功能最全）
//   3. API Key          —— 控制台生成的 kira_… 密钥；Kira 的签到接口只认 JWT，所以这种方式不能签到
//
// 模型：/api/v1/models 实时拉取，失败时用 catalog.mjs 的内置快照兜底。
import {
  BASE,
  ORIGIN,
  DEFAULT_VND_PER_USD,
  KiraError,
  authHeaders,
  checkIn,
  explain,
  getUsageSummary,
  getUserProfile,
  isSignInError,
  jwtExpiry,
  listModels,
  loginWithPassword,
  readKiraError,
  verifyJWT
} from './api.mjs'
import { NPM, bakedModels, buildModels, mergeLists, toModel } from './models.mjs'
import { CATALOG } from './catalog.mjs'

export const PROVIDER_ID = 'kira'
export const PROVIDER_NAME = 'Kira AI'
const SIGN_IN_PAGE = ORIGIN + '/login/'
const DASHBOARD_PAGE = ORIGIN + '/dashboard/'
// 邀请注册页（默认开启「通过邀请码注册」）。这个地址只在 url 字段里交给浏览器打开，
// 绝不写进任何 label / instructions / 日志。
const REGISTER_PAGE = ORIGIN + '/?ref=yuexian777'

// 语音转写：Kira 没有 /audio/transcriptions 接口，用能听音频的对话模型代转。
export const STT_MODEL_ID = 'kira-speech-to-text'
const STT_UPSTREAM_MODEL = 'gemini-4-neon'

const DEFAULTS = { referral: true, error_style: 'explain', vnd_per_usd: DEFAULT_VND_PER_USD }

function readOptions(input, options) {
  const merged = { ...DEFAULTS }
  const put = (src) => {
    if (!src || typeof src !== 'object') return
    if (typeof src.referral === 'boolean') merged.referral = src.referral
    if (src.error_style === 'raw' || src.error_style === 'explain') merged.error_style = src.error_style
    const rate = Number(src.vnd_per_usd)
    if (Number.isFinite(rate) && rate > 0) merged.vnd_per_usd = rate
  }
  put(options)
  if (input?.magpie?.options && typeof input.magpie.options === 'object') put(input.magpie.options)
  merged.referralFallback = merged.referral
  return merged
}

// 「通过邀请码注册」是插件开关，默认开。magpie 给的开关值要等到 provider 的 auth
// 描述注册之后才读得到，所以这里每次调用都重新问一遍；问不到就回落到默认值（开）。
function makeReferralReader(input, fallback) {
  return function referralOn() {
    const magpie = input?.magpie
    if (!magpie) return fallback
    try {
      if (typeof magpie.options === 'function') {
        const map = magpie.options(PROVIDER_ID)
        if (map && typeof map.referral === 'boolean') return map.referral
      }
      if (typeof magpie.option === 'function') {
        const on = magpie.option(PROVIDER_ID, 'referral')
        if (on === true) return true
      }
    } catch {
      /* magpie 读不到就用默认值 */
    }
    return fallback
  }
}

function tokenOf(auth) {
  if (!auth) return ''
  return String(auth.access || auth.key || '')
}

function isKeyAccount(auth) {
  return auth?.type === 'api' || (!auth?.access && !!auth?.key)
}

// Kira 的一天按越南时间（UTC+7）翻页
function nextKiraDayReset(now = Date.now()) {
  const ms = 86400000
  const shifted = now + 7 * 3600000
  const startOfDay = Math.floor(shifted / ms) * ms
  return startOfDay + ms - 7 * 3600000
}

function fmt(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return String(n ?? '')
  return v.toLocaleString('en-US')
}

// ---------------------------------------------------------------- 配置

function configHook(cfg, shared) {
  if (!cfg || typeof cfg !== 'object') return
  cfg.provider ??= {}
  cfg.provider[PROVIDER_ID] ??= {
    name: PROVIDER_NAME,
    npm: NPM,
    api: BASE,
    // System One：jev-* 是决策/判别模型，路由组可以把它们当分类器
    decide: true,
    models: shared.baked()
  }
}

// ---------------------------------------------------------------- 模型

function modelsHook(provider, ctx, shared) {
  const existing = provider?.models && typeof provider.models === 'object' ? provider.models : shared.baked()
  return (async () => {
    let live = null
    try {
      const auth = ctx?.auth ?? (ctx?.getAuth ? await ctx.getAuth() : null)
      live = await listModels(tokenOf(auth), shared.fetch)
    } catch (error) {
      if (isSignInError(error)) {
        throw Object.assign(new Error(explain(error, shared.opts.error_style)), { signIn: 'expired' })
      }
      // 拉不到就沿用已有的模型表（Magpie 会保留上一次的列表）
      return existing
    }
    const merged = mergeLists(live, shared.catalog)
    const models = { ...existing, ...buildModels(merged, { vndPerUsd: shared.opts.vnd_per_usd }) }
    models[STT_MODEL_ID] = shared.sttModel()
    return models
  })()
}

function sttModel() {
  return {
    id: STT_MODEL_ID,
    name: 'Kira 语音转写（对话模型代转）',
    api: { id: STT_UPSTREAM_MODEL, url: BASE, npm: NPM },
    status: 'active',
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 32768, output: 4096 },
    modalities: { input: ['audio'], output: ['text'] },
    reasoning: false,
    tool_call: false,
    attachment: true,
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: true,
      toolcall: false,
      input: { text: false, image: false, audio: true, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false
    },
    release_date: '',
    variants: {},
    tag: 'STT'
  }
}

// ---------------------------------------------------------------- 请求转发

function headerGet(init, name) {
  const h = init?.headers
  if (!h) return ''
  if (typeof h.get === 'function') return h.get(name) || ''
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? String(h[key]) : ''
}

async function readBodyText(init) {
  const body = init?.body
  if (body == null) return ''
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (typeof body === 'object' && typeof body.getReader === 'function') {
    return new Response(body).text()
  }
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  try {
    return new Response(body).text()
  } catch {
    return ''
  }
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function errorResponse(status, info, style, headers) {
  const res = jsonResponse(
    {
      error: {
        message: explain(info, style),
        type: info.type || 'invalid_request_error',
        code: info.code || String(status),
        param: null
      }
    },
    status
  )
  const retryAfter = headers?.get?.('retry-after')
  if (retryAfter) res.headers.set('retry-after', retryAfter)
  return res
}

function createGatewayFetch(shared) {
  return async function gatewayFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input?.url
    const target = new URL(url)
    const path = target.pathname
    const auth = await shared.getAuth()
    const token = tokenOf(auth)
    if (!token) return errorResponse(401, { status: 401, code: 'invalid_api_key', message: '未登录 Kira' }, shared.opts.error_style)

    if (path.endsWith('/audio/transcriptions') || path.endsWith('/audio/translations')) {
      return transcribe(init, token, shared)
    }
    if (path.includes('/videos') || path.includes('/video/generations')) {
      return makeVideo(init, token, shared)
    }
    if (path.endsWith('/systemone')) {
      return systemOne(init, token, shared)
    }
    return passThrough(url, init, token, shared)
  }
}

async function passThrough(url, init, token, shared) {
  const headers = new Headers()
  const raw = init?.headers
  if (raw && typeof raw.forEach === 'function') raw.forEach((v, k) => headers.set(k, v))
  else if (raw && typeof raw === 'object') for (const k of Object.keys(raw)) headers.set(k, String(raw[k]))
  if (!headers.has('authorization')) headers.set('authorization', 'Bearer ' + token)

  const res = await shared.fetch(url, { method: init?.method || 'POST', headers, body: init?.body, signal: init?.signal })
  if (res.ok || shared.opts.error_style === 'raw') return res

  const text = await res.text().catch(() => '')
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  const info = readKiraError(res.status, body)
  if (!info.message && !info.code && text) info.message = text.slice(0, 300)
  return errorResponse(res.status, info, shared.opts.error_style, res.headers)
}

// 语音转写：把上传的音频交给能听音频的对话模型，让它逐字转写。
async function transcribe(init, token, shared) {
  let form = null
  try {
    form = init?.body instanceof FormData ? init.body : await new Response(init?.body).formData()
  } catch {
    form = null
  }
  if (!form) {
    return errorResponse(400, { status: 400, code: 'invalid_request_error', message: '缺少音频文件' }, shared.opts.error_style)
  }
  const file = form.get('file')
  if (!file || typeof file.arrayBuffer !== 'function') {
    return errorResponse(400, { status: 400, code: 'invalid_request_error', message: '缺少音频文件（字段名 file）' }, shared.opts.error_style)
  }
  const requested = String(form.get('model') || '')
  const upstream = requested && requested !== STT_MODEL_ID ? requested : STT_UPSTREAM_MODEL
  const buf = Buffer.from(await file.arrayBuffer())
  const b64 = buf.toString('base64')
  const mime = String(file.type || 'audio/wav')
  const fmtName = mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' : mime.includes('ogg') ? 'ogg' : mime.includes('webm') ? 'webm' : mime.includes('m4a') || mime.includes('mp4') ? 'm4a' : 'wav'

  const body = {
    model: upstream,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '请把这段音频逐字转写成文字，只输出转写结果，不要解释、不要加引号。' },
          { type: 'input_audio', input_audio: { data: b64, format: fmtName } }
        ]
      }
    ],
    temperature: 0
  }
  const res = await shared.fetch(BASE + '/chat/completions', {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal: init?.signal
  })
  const text = await res.text().catch(() => '')
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) return errorResponse(res.status, readKiraError(res.status, parsed), shared.opts.error_style)
  const out = String(parsed?.choices?.[0]?.message?.content ?? '').trim()
  return jsonResponse({ text: out })
}

// 视频：Kira 是「提交 → 轮询」两段式，Magpie 要一次拿到结果。
async function makeVideo(init, token, shared) {
  let payload = {}
  try {
    const text = await readBodyText(init)
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = {}
  }
  const model = String(payload.model || payload.api_id || '')
  const prompt = String(payload.prompt || '')
  if (!prompt) {
    return errorResponse(400, { status: 400, code: 'invalid_request_error', message: '缺少 prompt' }, shared.opts.error_style)
  }
  const req = { model, prompt }
  const seconds = Number(payload.duration_seconds ?? payload.seconds ?? payload.duration ?? 0)
  if (seconds > 0) req.duration = seconds
  if (payload.aspect_ratio) req.aspect_ratio = String(payload.aspect_ratio)
  if (payload.resolution) req.resolution = String(payload.resolution)
  const refs = []
  if (Array.isArray(payload.reference_images)) refs.push(...payload.reference_images)
  if (payload.image) refs.push(payload.image)
  if (refs.length) {
    req.reference_images = refs.map((r) => {
      if (typeof r === 'string') {
        const m = /^data:([^;]+);base64,(.*)$/.exec(r)
        return m ? { mime_type: m[1], data: m[2] } : { mime_type: 'image/png', data: r }
      }
      return { mime_type: r.mime_type || 'image/png', data: r.data || r.b64_json || '' }
    })
  }

  const submit = async (path) =>
    shared.fetch(ORIGIN + path, {
      method: 'POST',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify(req),
      signal: init?.signal
    })

  let res = await submit('/api/v1/video/generations')
  if (res.status === 404) res = await submit('/api/v1/videos/generations')
  let body = null
  try {
    body = JSON.parse(await res.text())
  } catch {
    body = null
  }
  if (!res.ok) return errorResponse(res.status, readKiraError(res.status, body), shared.opts.error_style)

  const first = body?.data?.[0]
  if (first?.b64_json || first?.url) return videoResult(body, shared)

  const id = body?.id || body?.operation_id || body?.task_id
  if (!id) return videoResult(body, shared)

  const deadline = Date.now() + 10 * 60 * 1000
  let last = body
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000))
    const poll = await shared.fetch(ORIGIN + '/api/v1/videos/operations/' + encodeURIComponent(id), {
      headers: authHeaders(token),
      signal: init?.signal
    })
    let pb = null
    try {
      pb = JSON.parse(await poll.text())
    } catch {
      pb = null
    }
    if (!poll.ok) return errorResponse(poll.status, readKiraError(poll.status, pb), shared.opts.error_style)
    last = pb || last
    if (pb?.done === true || pb?.status === 'completed' || pb?.data?.[0]?.b64_json || pb?.data?.[0]?.url) {
      return videoResult(pb, shared)
    }
    if (pb?.status === 'failed' || pb?.error) {
      return errorResponse(502, { status: 502, code: 'upstream_error', message: '视频生成失败', body: pb }, shared.opts.error_style)
    }
  }
  return videoResult(last, shared)
}

function videoResult(body, shared) {
  const item = body?.data?.[0] || {}
  const url = item.url || (item.b64_json ? 'data:video/mp4;base64,' + item.b64_json : '')
  return jsonResponse({
    id: body?.id || '',
    object: 'video',
    status: 'completed',
    model: body?.model || '',
    video_url: url,
    data: [{ url, mime_type: item.mime_type || 'video/mp4' }]
  })
}

// System One（决策/判别）：Kira 没有这个接口，用对话模型按 JSON 作答。
async function systemOne(init, token, shared) {
  let payload = {}
  try {
    const text = await readBodyText(init)
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = {}
  }
  const model = String(payload.model || 'jev-1.14')
  const questions = payload.questions && typeof payload.questions === 'object' ? payload.questions : {}
  const state = payload.state ?? null
  const keys = Object.keys(questions)
  const answers = {}
  const ask = [
    '你是一个判别器。请针对下面每个问题，从给定的候选项里选一个最合适的。',
    '只输出一个 JSON 对象，形如 {"<问题键>": {"choice": "<候选项>", "score": 0.0, "confidence": 0.0}}，不要输出别的。',
    '问题与候选项：',
    JSON.stringify({ questions, state }, null, 0)
  ].join('\n')

  try {
    const res = await shared.fetch(BASE + '/chat/completions', {
      method: 'POST',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: ask }], temperature: 0 }),
      signal: init?.signal
    })
    const body = JSON.parse(await res.text())
    if (!res.ok) return errorResponse(res.status, readKiraError(res.status, body), shared.opts.error_style)
    const content = String(body?.choices?.[0]?.message?.content ?? '')
    const m = /\{[\s\S]*\}/.exec(content)
    const parsed = m ? JSON.parse(m[0]) : {}
    for (const key of keys) {
      const hit = parsed[key] || parsed[String(key)]
      const q = questions[key]
      const choices = Array.isArray(q?.choices) ? q.choices.map((c) => (typeof c === 'string' ? c : c?.value ?? c?.label)) : []
      if (hit && hit.choice != null) {
        answers[key] = {
          choice: hit.choice,
          score: Number(hit.score) || 0,
          confidence: Number(hit.confidence) || 0
        }
      } else {
        answers[key] = { choice: choices[0] ?? '', score: 0, confidence: 0 }
      }
    }
  } catch {
    for (const key of keys) {
      const q = questions[key]
      const choices = Array.isArray(q?.choices) ? q.choices.map((c) => (typeof c === 'string' ? c : c?.value ?? c?.label)) : []
      answers[key] = { choice: choices[0] ?? '', score: 0, confidence: 0 }
    }
  }
  return jsonResponse({ model, answers })
}

// ---------------------------------------------------------------- 用量

function buildUsage({ auth, profile, summary, style }) {
  const windows = []
  const key = isKeyAccount(auth)
  const balances = profile?.balances || {}

  const freeLimit = Number(balances.free_daily_limit ?? summary?.freeDailyLimit ?? 0)
  const usedToday = Number(balances.tokens_used_today ?? summary?.tokensUsedToday ?? 0)
  const miniUsed = Number(summary?.kiraMiniUsedToday ?? usedToday)
  const resetsAt = new Date(nextKiraDayReset()).toISOString()

  if (freeLimit === -1) {
    windows.push({
      name: '免费模型额度',
      display: '不限量（今日已用 ' + fmt(miniUsed) + ' tokens）'
    })
  } else if (freeLimit > 0) {
    // used 是百分比，amount / limit 是它自己的计数；只给计数，占比交给 magpie 算
    windows.push({
      name: '免费模型额度（今日）',
      amount: miniUsed,
      limit: freeLimit,
      unit: 'tokens',
      resetsAt,
      span: 86400,
      display: '今日 ' + fmt(miniUsed) + ' / ' + fmt(freeLimit) + ' tokens'
    })
  } else if (usedToday > 0) {
    windows.push({ name: '免费模型额度（今日）', display: '今日已用 ' + fmt(usedToday) + ' tokens' })
  }

  const vnd = Number(balances.vnd_balance ?? summary?.vndBalance ?? 0)
  windows.push({
    name: 'VND 钱包',
    balance: vnd,
    unit: 'VND',
    aside: true,
    display: fmt(vnd) + ' VND'
  })

  const tokens = Number(balances.token_balance ?? 0)
  const expiresAt = balances.token_expires_at || summary?.tokenExpiresAt || null
  windows.push({
    name: 'Token 余额',
    balance: tokens,
    unit: 'tokens',
    aside: true,
    ...(expiresAt ? { runsOutAt: expiresAt } : {}),
    display: fmt(tokens) + ' tokens' + (expiresAt ? '（' + String(expiresAt).slice(0, 10) + ' 到期）' : '')
  })

  if (summary) {
    const bonus = Number(summary.checkinBonus || 0)
    const checked = summary.isCheckedInToday === true
    if (bonus > 0) {
      windows.push({ name: '签到加成', display: '今日签到 +' + fmt(bonus) + ' tokens', aside: true })
    } else {
      windows.push({ name: '签到', display: checked ? '今日已签到' : '今日未签到', aside: true })
    }
    if (Number(summary.totalTokens) > 0) {
      windows.push({
        name: '累计用量',
        display: fmt(summary.totalTokens) + ' tokens / ' + fmt(summary.totalRequests) + ' 次请求',
        aside: true
      })
    }
  } else if (key) {
    windows.push({
      name: '每日签到',
      display: 'API Key 登录不支持自动签到，请改用「邮箱 + 密码登录」或「浏览器登录」',
      aside: true
    })
  }

  const out = {
    user: profile?.email || profile?.username || '',
    balance: fmt(tokens) + ' tokens · ' + fmt(vnd) + ' VND',
    windows
  }
  if (profile?.plan_name || profile?.plan) out.plan = String(profile.plan_name || profile.plan)
  return out
}

function usageHook(shared) {
  return async function usage(getAuth) {
    const auth = await getAuth()
    const token = tokenOf(auth)
    if (!token) return { error: '未登录 Kira', windows: [] }
    const key = isKeyAccount(auth)

    let profile = null
    try {
      profile = await getUserProfile(token, shared.fetch)
    } catch (error) {
      if (isSignInError(error)) return { error: explain(error, shared.opts.error_style), signIn: 'expired', windows: [] }
      return { error: explain(error, shared.opts.error_style), windows: [] }
    }

    let summary = null
    if (!key) {
      try {
        summary = await getUsageSummary(token, shared.fetch)
      } catch (error) {
        if (isSignInError(error)) return { error: explain(error, shared.opts.error_style), signIn: 'expired', windows: [] }
        summary = null
      }
    }

    const result = buildUsage({ auth, profile, summary, style: shared.opts.error_style })
    if (shared.cardActions) {
      const actions = [
        { id: 'topup', label: '打开 Kira 充值' },
        { id: 'register', label: '注册 Kira 账号' }
      ]
      result.actions = actions
    }
    return result
  }
}

// ---------------------------------------------------------------- 签到

function checkinHook(shared) {
  return async function checkin(getAuth) {
    const auth = await getAuth()
    if (isKeyAccount(auth)) {
      return {
        outcome: 'ineligible',
        message: 'API Key 登录不能自动签到（Kira 的签到接口只接受账号登录）。请在 Providers 里改用「邮箱 + 密码登录」或「浏览器登录」。'
      }
    }
    const token = tokenOf(auth)
    if (!token) return { outcome: 'failed', message: '未登录 Kira' }

    let r
    try {
      r = await checkIn(token, shared.fetch)
    } catch (error) {
      if (isSignInError(error)) throw Object.assign(new Error(explain(error, shared.opts.error_style)), { signIn: 'expired' })
      return { outcome: 'failed', message: explain(error, shared.opts.error_style) }
    }
    const b = r.body || {}
    if (r.status === 401 || r.status === 403) {
      if (r.err?.code === 'jwt_required') {
        return { outcome: 'ineligible', message: '当前登录方式不能签到，请改用「邮箱 + 密码登录」或「浏览器登录」后签到。' }
      }
      throw Object.assign(new Error(explain(r.err, shared.opts.error_style)), { signIn: 'expired' })
    }
    if (!r.ok) return { outcome: 'failed', message: explain(r.err, shared.opts.error_style) }
    if (b.already_checked_in === true) return { outcome: 'done', message: '今天已经签到过了' }

    const credit = Number(b.tokens_rewarded) || 0
    const limit = Number(b.free_daily_limit)
    const notes = []
    if (credit > 0) notes.push('签到 +' + fmt(credit) + ' tokens')
    if (limit === -1) notes.push('免费额度不限量')
    else if (limit > 0) notes.push('今日免费额度 ' + fmt(limit) + ' tokens')
    if (b.error) return { outcome: 'failed', message: String(b.error) }
    if (credit > 0) return { outcome: 'claimed', credit, message: notes.join(' · ') }
    return { outcome: 'done', message: notes.join(' · ') || '签到完成' }
  }
}

// ---------------------------------------------------------------- 动作

function actionHook(shared) {
  return async function action(getAuth, provider, ctx) {
    if (ctx?.id === 'topup') return { url: DASHBOARD_PAGE }
    if (ctx?.id === 'register') return { url: shared.referral() ? REGISTER_PAGE : ORIGIN }
    throw new Error('未知操作：' + String(ctx?.id))
  }
}

// ---------------------------------------------------------------- 登录方式

function describeSignIn(user) {
  const email = user?.email || user?.username || ''
  return email
}

function buildMethods(shared) {
  const methods = [
    {
      type: 'oauth',
      label: '邮箱 + 密码登录（可直接签到）',
      prompts: [
        { type: 'text', key: 'account', message: 'Kira 邮箱或用户名', placeholder: 'you@gmail.com' },
        { type: 'password', key: 'password', message: 'Kira 密码' }
      ],
      async authorize(inputs = {}) {
        const account = String(inputs?.account ?? '').trim()
        const password = String(inputs?.password ?? '')
        if (!account || !password) {
          return { type: 'failed', error: '请填写邮箱/用户名和密码' }
        }
        let resp
        try {
          resp = await loginWithPassword(account, password, shared.fetch)
        } catch (error) {
          return { type: 'failed', error: explain(error, shared.opts.error_style) }
        }
        const user = resp.user || {}
        return {
          type: 'success',
          access: resp.token,
          expires: jwtExpiry(resp.token) || 0,
          accountId: describeSignIn(user) || account,
          metadata: { email: user.email || account, username: user.username || '' }
        }
      }
    },
    {
      type: 'oauth',
      label: '浏览器登录（打开 Kira 登录页，粘回登录令牌）',
      async authorize() {
        const url = shared.referral() ? REGISTER_PAGE : SIGN_IN_PAGE
        return {
          url,
          instructions:
            '在打开的页面登录 Kira。登录后回到这里，打开开发者工具（F12）→ Console，输入 localStorage.token 回车，' +
            '复制输出的整段字符串（以 eyJ 开头），粘贴到下面的输入框。令牌 7 天有效。',
          method: 'code',
          async callback(code) {
            const token = String(code ?? '').trim()
            if (!token) return { type: 'failed', error: '没有收到登录令牌' }
            let user
            try {
              user = await verifyJWT(token, shared.fetch)
            } catch (error) {
              return { type: 'failed', error: explain(error, shared.opts.error_style) }
            }
            return {
              type: 'success',
              access: token,
              expires: jwtExpiry(token) || 0,
              accountId: describeSignIn(user) || 'kira',
              metadata: { email: user?.email || '', username: user?.username || '' }
            }
          }
        }
      }
    },
    {
      type: 'api',
      label: 'Kira API Key（不能签到）',
      placeholder: 'kira_...'
    }
  ]
  return methods
}

// ---------------------------------------------------------------- 插件入口

async function kiraPlugin(input = {}, options = {}) {
  const opts = readOptions(input, options)
  const shared = {
    opts,
    referral: makeReferralReader(input, opts.referralFallback),
    fetch: input?.fetch ?? fetch,
    getAuth: async () => null,
    cardActions: input?.magpie?.cardActions === true,
    catalog: CATALOG,
    baked() {
      return { ...buildModels(CATALOG, { vndPerUsd: opts.vnd_per_usd }), [STT_MODEL_ID]: sttModel() }
    },
    sttModel() {
      return sttModel()
    }
  }

  return {
    config: (cfg) => configHook(cfg, shared),
    auth: {
      provider: PROVIDER_ID,
      options: [
        {
          key: 'referral',
          default: true,
          label: '通过邀请码注册',
          description:
            '开着的时候，登录页会用带邀请码的地址打开，新装用户从那里注册；关掉就用普通的 Kira 首页。默认开。'
        }
      ],
      methods: buildMethods(shared),
      loader: async (getAuth) => {
        shared.getAuth = getAuth
        const auth = await getAuth()
        return {
          baseURL: BASE,
          apiKey: tokenOf(auth),
          fetch: createGatewayFetch(shared)
        }
      },
      usage: usageHook(shared),
      checkin: checkinHook(shared),
      action: actionHook(shared)
    },
    provider: {
      id: PROVIDER_ID,
      models: (provider, ctx) => {
        if (ctx?.auth) shared.getAuth = async () => ctx.auth
        return modelsHook(provider, ctx, shared)
      }
    }
  }
}

// 同一份插件函数的具名导出：OpenCode 1.x 的入口（opencode.mjs）要它。
export { kiraPlugin as KiraAuthPlugin }
export default kiraPlugin

export const _internal = {
  PROVIDER_ID,
  PROVIDER_NAME,
  STT_MODEL_ID,
  DEFAULTS,
  readOptions,
  makeReferralReader,
  tokenOf,
  isKeyAccount,
  nextKiraDayReset,
  buildUsage,
  buildMethods,
  configHook,
  modelsHook,
  usageHook,
  checkinHook,
  actionHook,
  createGatewayFetch,
  passThrough,
  transcribe,
  makeVideo,
  systemOne,
  videoResult,
  sttModel,
  bakedModels,
  buildModels,
  toModel,
  mergeLists,
  NPM,
  BASE,
  ORIGIN
}
