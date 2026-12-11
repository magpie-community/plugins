// 书灵墨宝（MoBook）网页接口客户端：签名、登录态、墨滴积分、签到与活跃地图，
// 以及把 OpenAI 对话请求转成墨宝智能体的会话（/chat/chat_service + 消息轮询）。
//
// 签名算法取自官网前端（11231858-release-2f5b858 的 chunk-packages）：
//   sign = MD5(按 key 排序后的 key+value 拼接串 + secret).toUpperCase()
// 每个请求都带 appKey / sign / timestamp / version，身份是 Cookie 里的 _tk。
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const GATEWAY = 'https://api-gateway.shuwenda.com'
// 桌面客户端用的 OpenAI 兼容网关：API Key（dcg-…）走这里，支持原生流式与用量。
export const MODEL_GATEWAY = 'https://model-gateway.shuwenda.com/v1'
// 桌面客户端的图片/语音网关（v3）。图片不需要 model 字段，由网关按 Key 的配置决定。
export const MEDIA_GATEWAY_V3 = 'https://model-gateway.shuwenda.com/v3'
// 登录后对话时固定用网页端的旗舰应用身份（web appId 40、平台机构 1000）。
export const APP_KEY = '2A1C74D315CB4A01BF3DA8983695AFE2'
export const APP_SECRET = '34E9023008EA445AAE6CC075CC954F46'
export const VERSION = '1.0.0'
export const APP_ID = 40
export const ORG_ID = 1000
export const DOMAIN_ID = 1000
// 墨宝（AI_CLAW）智能体的固定 id；网页端所有默认对话都走它。
export const DEFAULT_AGENT_ID = 13

export function md5(text) {
  return createHash('md5').update(text, 'utf8').digest('hex').toUpperCase()
}

// signOf 与网页端完全一致：把 timestamp/path/version 和请求体放进同一张表，
// 按 key 排序后拼成 'key+value' 串，对象值用 JSON.stringify，最后接密钥取 MD5。
export function signOf(data, timestamp, path, { secret = APP_SECRET, version = VERSION } = {}) {
  const all = { timestamp, path, version, ...(data ?? {}) }
  const joined = Object.keys(all)
    .sort()
    .map((key) => {
      const value = all[key]
      if (value === undefined) return ''
      return key + (typeof value === 'object' ? JSON.stringify(value) : value)
    })
    .join('')
  return md5(joined + secret)
}

function metaOf(cred) {
  return {
    _orgId: Number(cred?.orgId) || ORG_ID,
    _domainId: DOMAIN_ID,
    _appId: Number(cred?.appId) || APP_ID,
    _userId: Number(cred?.uid) || 0,
  }
}

export class MoBookError extends Error {
  constructor(message, { code = null, path = '', expired = false, body = null } = {}) {
    super(message)
    this.name = 'MoBookError'
    this.code = code
    this.path = path
    this.body = body
    if (expired) this.signIn = 'expired'
  }
}

// MoBookCaptchaError：手机号登录被要求人机验证（阿里云验证码）时抛出。
// 插件是纯 Node 环境，弹不出阿里云滑块；调用方据此引导用户改用「粘贴整段 Cookie」登录
// （浏览器里登录并完成人机验证，再把 _tk/_uid 拿回来），那条路完全不需要验证码。
export class MoBookCaptchaError extends MoBookError {
  constructor(message, config = null) {
    super(message)
    this.name = 'MoBookCaptchaError'
    this.captcha = true
    this.config = config
  }
}

// failedSaid 把失败回复的正文说成一行：JSON 的 message / msg / error 等字段，
// 否则正文开头约 200 个字符（HTML 去标签、空白合并）。令牌样的串和本账号的
// _tk 掩掉；只给签到请求用，别处已经能用的错误文案保持原样（plugins#2342）。
const SAID_MAX = 200
function failedSaid(text, access) {
  let said = ''
  let j
  try {
    j = JSON.parse(text)
  } catch {}
  const add = (v) => {
    if (typeof v !== 'string' || !v.trim() || said) return
    said = v
  }
  if (j && typeof j === 'object') {
    add(j.message)
    add(j.msg)
    add(j.error_description)
    add(j.error_msg)
    const err = j.error
    add(typeof err === 'string' ? err : err?.message ?? err?.msg)
    add(j.base_resp?.status_msg)
    add(j.statusInfo?.message ?? j.statusInfo?.msg)
  }
  if (!said) {
    const head = String(text ?? '').trim().slice(0, 16384)
    said = (/^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ') : head).replace(/\s+/g, ' ').trim()
  } else {
    said = said.replace(/\s+/g, ' ').trim()
  }
  if (access && String(access).length >= 8) said = said.split(String(access)).join('…')
  said = said.replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, '…').replace(/\b(bearer)\s+[^\s"',;]+/gi, '$1 …')
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + '…' : said
}

// apiCall 发一个带签名的网页接口请求，返回 data。
// code !== 0 一律抛 MoBookError；401/未登录映射成 signIn: 'expired'。
export async function apiCall(cred, path, data = {}, { method = 'POST', fetchImpl = fetch, timeoutMs = 20000, signal, strictStatus = false } = {}) {
  const meta = metaOf(cred)
  const body = { ...meta, ...data }
  const timestamp = Date.now()
  const sign = signOf(body, timestamp, path)
  // GET 没有请求体：data 必须和 meta 一起进 query，否则参数丢失且与签名不一致。
  const querySource = method === 'GET' ? body : meta
  const query = new URLSearchParams(Object.entries(querySource).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)])).toString()
  const headers = {
    'content-type': 'application/json',
    ...(cred?.tk ? { authorization: String(cred.tk) } : {}),
    appkey: APP_KEY,
    sign,
    timestamp: String(timestamp),
    version: VERSION,
    locale: 'zh-CN',
    platform: String(cred?.platform || 'web'),
    source_system: 'dcg-agent-web',
    app_version: VERSION,
    user_id: String(meta._userId),
    org_id: String(meta._orgId),
  }
  const url = GATEWAY + path + '?' + query
  let res
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (signal?.aborted) throw new MoBookError('请求已取消', { path })
    throw new MoBookError('墨宝接口连不上（' + path + '）：' + (error?.message ?? error), { path })
  }
  const text = await res.text()
  // 有些删除/停止类接口成功时回 200 + 空正文：这不是失败，别把它当成「接口失败」。
  // 401 仍然要看状态码——空正文时没有 code 可判。
  if (!text.trim()) {
    if (res.status === 401) {
      throw new MoBookError('墨宝登录态已失效，请重新粘贴 _tk 登录', { path, expired: true })
    }
    if (!res.ok) throw new MoBookError('墨宝接口失败（' + path + '，HTTP ' + res.status + '）', { path })
    return null
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    const said = strictStatus ? failedSaid(text, cred?.tk) : ''
    throw new MoBookError('墨宝接口返回的不是 JSON（' + path + '，HTTP ' + res.status + '）' + (said ? '：' + said : ''), { path })
  }
  const code = payload?.code
  const message = payload?.message || payload?.error?.message || ''
  if (res.status === 401 || code === 401 || /Illegal authorization|未登录|登录已过期/i.test(String(message))) {
    throw new MoBookError('墨宝登录态已失效，请重新粘贴 _tk 登录', { path, code, expired: true, body: payload })
  }
  if (code !== 0 && payload?.success !== true) {
    throw new MoBookError(message || '墨宝接口失败（' + path + '）', { path, code, body: payload })
  }
  // 签到接口碰到 5xx 时，正文里的 code 可能是 0：状态码说明这次没成功，
  // 不能只按正文判成已签到（plugins#2342）。
  if (strictStatus && !res.ok) {
    const said = failedSaid(text, cred?.tk)
    throw new MoBookError('墨宝接口失败（' + path + '，HTTP ' + res.status + '）' + (said ? '：' + said : ''), { path, code, body: payload })
  }
  return payload?.data
}

// ---- 登录态 ----

// parseSession 接受三种粘贴形态：裸 _tk、整段 Cookie（_tk=…; _uid=…）、JSON。
export function parseSession(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw new Error('请粘贴 _tk 或整段 Cookie')
  const out = {}
  if (text.startsWith('{')) {
    let obj
    try {
      obj = JSON.parse(text)
    } catch {
      throw new Error('粘贴的 JSON 解析失败')
    }
    out.tk = String(obj?._tk ?? obj?.tk ?? obj?.token ?? '').trim()
    out.uid = String(obj?._uid ?? obj?.uid ?? obj?.userId ?? '').trim()
  } else if (text.includes('=')) {
    for (const part of text.split(';')) {
      const at = part.indexOf('=')
      if (at < 0) continue
      const key = part.slice(0, at).trim()
      const value = part.slice(at + 1).trim().replace(/^"|"$/g, '')
      if (key === '_tk' || key === 'tk') out.tk = value
      if (key === '_uid' || key === 'uid' || key === 'userId') out.uid = value
    }
  } else {
    out.tk = text
  }
  if (!out.tk) throw new Error('没有找到 _tk：Cookie 里应有 _tk=…')
  return { tk: out.tk, uid: out.uid || '' }
}

// fetchUser 用 _tk 读账号资料；返回 { id, name, mobile }。
export async function fetchUser(cred, deps = {}) {
  const data = await apiCall(cred, '/user/getUserById', {}, deps)
  const id = Number(data?.id) || Number(cred?.uid) || 0
  if (!id) throw new MoBookError('墨宝没有返回账号 id，请补填 _uid')
  return { id, name: String(data?.name ?? '').trim(), mobile: String(data?.mobile ?? '').trim(), logo: String(data?.logo ?? '').trim() }
}

// ---- 墨滴与签到 ----

export async function fetchBalance(cred, deps = {}) {
  const data = await apiCall(cred, '/point/getUserPointAccount', { accountType: '10', userId: Number(cred.uid) }, deps)
  const amount = Number(data?.pointAmount)
  if (!Number.isFinite(amount)) throw new MoBookError('墨宝没有返回墨滴余额')
  return { amount, accountId: Number(data?.id) || 0, modifiedAt: String(data?.gmtModified ?? '') }
}

// checkinActivity 读本期签到活动；没有活动或活动已结束返回 null。
export async function checkinActivity(cred, deps = {}) {
  const data = await apiCall(cred, '/activity/getUserCheckinActivity', { userId: Number(cred.uid), appId: APP_ID, _appId: APP_ID }, deps)
  const activity = data?.activity
  if (!activity || activity.activityId == null) return null
  const stat = data?.checkinStat ?? {}
  const benefit = data?.activityRule?.benefit ?? data?.activityRule?.activityBenefit ?? {}
  const daily = Number(benefit?.point)
  return {
    activityId: Number(activity.activityId),
    name: String(activity.activityName ?? '').trim(),
    startTime: String(activity.startTime ?? ''),
    endTime: String(activity.endTime ?? ''),
    dailyAmount: Number.isFinite(daily) && daily > 0 ? daily : 0,
    expireDay: Number(benefit?.expireDay) || 0,
    claimedToday: Number(stat.checkinStatus) === 1,
    claimedDays: Number(stat.checkinDays) || 0,
    totalClaimed: Number(stat.totalPoints) || 0,
  }
}

export async function claimCheckin(cred, activityId, deps = {}) {
  return await apiCall(cred, '/activity/dailyCheckin', { userId: Number(cred.uid), activityId: Number(activityId) }, { ...deps, strictStatus: true })
}

// fetchActiveRecords 读活跃地图的活跃记录。
export async function fetchActiveRecords(cred, deps = {}) {
  const data = await apiCall(cred, '/activity/queryUserActiveList', { userId: Number(cred.uid), platform: 'web' }, deps)
  const rows = Array.isArray(data) ? data : (data?.list ?? [])
  return rows.map((row) => ({ activeTime: String(row?.activeTime ?? ''), makeup: row?.makeup === true, id: row?.userActiveRecordId }))
}

// wallClockMs 把服务端的北京墙钟字符串（'YYYY-MM-DD HH:mm:ss'）按 +08:00 解析，
// 不依赖本机时区；已带时区偏移/Z 的字符串按原样解析。
function wallClockMs(value) {
  const text = String(value ?? '').trim()
  if (!text) return NaN
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(text)) return Date.parse(text)
  return Date.parse(text.replace(' ', 'T') + '+08:00')
}

// activeDayOf 把活跃记录时间换成北京日期前缀（数值毫秒时间戳直接换算）。
function activeDayOf(value) {
  const ms = typeof value === 'number' ? value : wallClockMs(value)
  return Number.isFinite(ms) ? beijingDateOf(ms) : ''
}

// fetchActiveMap 活跃地图摘要：本月活跃天数、当前连续天数、补登卡张数。
export async function fetchActiveMap(cred, deps = {}) {
  const [stat, rows] = await Promise.all([
    apiCall(cred, '/activity/queryUserActiveStat', { userId: Number(cred.uid), platform: 'web' }, deps).catch(() => null),
    fetchActiveRecords(cred, deps).catch(() => []),
  ])
  const activeDays = Number(stat?.userActiveStat?.activeDays) || 0
  const makeupCards = Number(stat?.userActiveReward?.ext?.makeupCardCounts ?? stat?.userActiveStat?.makeupCardCounts) || 0
  const days = new Set(rows.map((row) => activeDayOf(row.activeTime)).filter(Boolean))
  const todayMs = Date.now() + 8 * 3600 * 1000
  let cursor = new Date(todayMs)
  if (!days.has(cursor.toISOString().slice(0, 10))) cursor = new Date(todayMs - 86400000)
  let streak = 0
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1
    cursor = new Date(cursor.getTime() - 86400000)
  }
  return { activeDays, streak, makeupCards, todayActive: days.has(new Date(todayMs).toISOString().slice(0, 10)) }
}

// ---- 协作通知心跳 ----

// sendHeartbeat 上报一次在线心跳（每次调用就是「一拍」；节奏由上层调度器决定——
// 本插件在打卡后每分钟一拍、共 10 拍，默认关闭）。
// 抓包契约里有两个坑：
//   1) 外层 userId 与 ext 里的 _userId / userId 都必须是**字符串**——换成数字 sign 就对不上抓包；
//   2) ext 本身是**字符串**（JSON.stringify 后再被 signOf 当普通字符串拼进签名），不是对象。
// bot_id 是数字，bot_token 是字符串。apiCall 会自动再补 _orgId/_domainId/_appId/_userId 四个数字 meta。
// 已知局限：apiCall 只在 code !== 0 且 success !== true 时抛错，所以 code === 0 且 success === false
// 的响应不会被判为失败（未改共享的 apiCall）。
export async function sendHeartbeat(cred, { botId, botToken } = {}, deps = {}) {
  const uid = String(cred?.uid ?? '').trim()
  if (!uid) throw new MoBookError('心跳需要账号 uid')
  // 没有 _tk 就不发：心跳靠 Cookie 里的 _tk 认身份，缺了会变成一次无授权上报。
  if (!String(cred?.tk ?? '').trim()) throw new MoBookError('心跳需要登录态（_tk）')
  const id = Number(botId)
  if (!Number.isFinite(id) || id <= 0) throw new MoBookError('心跳缺少 bot_id')
  const token = String(botToken ?? '').trim()
  if (!token) throw new MoBookError('心跳缺少 bot_token')
  const appId = Number(cred?.appId) || APP_ID
  const ext = {
    _orgId: Number(cred?.orgId) || ORG_ID,
    _domainId: DOMAIN_ID,
    _appId: appId,
    _userId: uid,
    userId: uid,
    bot_id: id,
    bot_token: token,
  }
  return await apiCall(cred, '/collab-notify/heartbeat', {
    userId: uid,
    appId,
    sceneId: 1,
    // 这个 JSON 字符串就是抓包里的 ext；字段顺序与网页端实际请求逐字节一致。
    ext: JSON.stringify(ext),
  }, deps)
}

// ---- 模型目录 ----

// fetchGatewayModelIds 用客户端 API Key 读 model-gateway 的 OpenAI 模型目录。
export async function fetchGatewayModelIds(cred, deps = {}) {
  const apiKey = String(cred?.apiKey ?? '')
  if (!apiKey) throw new MoBookError('没有 API Key')
  const res = await (deps.fetchImpl ?? fetch)(MODEL_GATEWAY + '/models', {
    headers: { authorization: 'Bearer ' + apiKey, accept: 'application/json' },
    signal: AbortSignal.timeout(deps.timeoutMs ?? 20000),
  })
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new MoBookError('墨宝网关拒绝了这份 API Key（HTTP ' + res.status + '）'), { signIn: 'expired' })
  }
  if (!res.ok) throw new MoBookError('模型目录读取失败（HTTP ' + res.status + '）')
  const payload = await res.json().catch(() => null)
  const list = Array.isArray(payload?.data) ? payload.data : []
  return list.map((m) => String(m?.id ?? '')).filter(Boolean)
}
// ---- 语音：TTS / ASR ----

// speak 走客户端同款 TTS 网关 POST /v3/tts/create：
// body 是 {model, text_prompt, references?, audio_config}，回 {audio(base64)|url, duration}。
// 回来的字节按请求的 format 标 MIME：原来不论 wav/mp3 都写 audio/mpeg，wav 会被客户端当 mp3 解。
const AUDIO_MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/L16', opus: 'audio/ogg', ogg: 'audio/ogg' }
export async function speak(cred, { text, voice, speed, format = 'mp3', sampleRate } = {}, deps = {}) {
  const apiKey = String(cred?.apiKey ?? '')
  if (!apiKey) throw new MoBookError('语音合成需要客户端 API Key（dcg-…）')
  const prompt = String(text ?? '').trim()
  if (!prompt) throw new MoBookError('朗读文本为空')
  if (prompt.length > 3000) throw new MoBookError('朗读文本不能超过 3000 字')
  const rate = Number(speed)
  const mime = AUDIO_MIME[String(format).toLowerCase()] ?? 'audio/mpeg'
  const body = {
    model: 'seed-audio-1.0',
    text_prompt: prompt,
    ...(voice ? { references: [{ speaker: String(voice) }] } : {}),
    audio_config: {
      format: String(format),
      sample_rate: Number(sampleRate) || 48000,
      pitch_rate: 0,
      speech_rate: Number.isFinite(rate) && rate > 0 ? Math.round((rate - 1) * 50) : 0,
      loudness_rate: 0,
    },
  }
  const res = await (deps.fetchImpl ?? fetch)(MEDIA_GATEWAY_V3 + '/tts/create', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(deps.timeoutMs ?? 180000),
  })
  const text2 = await res.text()
  let payload = null
  try {
    payload = JSON.parse(text2)
  } catch {
    throw new MoBookError('语音网关返回的不是 JSON（HTTP ' + res.status + '）')
  }
  if (!res.ok) throw new MoBookError(payload?.error?.message ?? payload?.message ?? '语音合成失败（HTTP ' + res.status + '）')
  if (typeof payload?.audio === 'string' && payload.audio) {
    return { bytes: Buffer.from(payload.audio, 'base64'), contentType: mime, duration: Number(payload.duration) || 0 }
  }
  if (typeof payload?.url === 'string' && payload.url) {
    const audio = await (deps.fetchImpl ?? fetch)(payload.url, { signal: AbortSignal.timeout(deps.timeoutMs ?? 60000) })
    if (!audio.ok) throw new MoBookError('语音文件下载失败（HTTP ' + audio.status + '）')
    return { bytes: Buffer.from(await audio.arrayBuffer()), contentType: mime, duration: Number(payload.duration) || 0 }
  }
  throw new MoBookError('语音网关没有返回音频')
}
// fetchRecordingQuota 读录音时长配置（网页“60 分钟免费，超出计费”那块）。
// 返回 freeDurationSeconds/remainingFreeSeconds/usedDurationSeconds、
// exchangePoints + exchangeSeconds（超出后每 N 秒扣多少积分）。
export async function fetchRecordingQuota(cred, deps = {}) {
  const data = await apiCall(cred, '/resource/getRecordingDurationConfig', {}, deps)
  return {
    freeDurationSeconds: Number(data?.freeDurationSeconds) || 0,
    remainingFreeSeconds: Number(data?.remainingFreeSeconds) || 0,
    usedDurationSeconds: Number(data?.usedDurationSeconds) || 0,
    totalDurationSeconds: Number(data?.totalDurationSeconds) || 0,
    remainingTotalSeconds: Number(data?.remainingTotalSeconds) || 0,
    exchangePoints: Number(data?.exchangePoints) || 0,
    exchangeSeconds: Number(data?.exchangeSeconds) || 0,
    billingEnabled: data?.billingEnabled === true,
    continueOnInsufficientPoints: data?.continueOnInsufficientPoints === true,
    description: String(data?.description ?? ''),
  }
}
// fetchRecordingUsage 录音时长的“记录”：网页没有单独接口，记录在积分流水里
// （desc 录音时长消耗、bizId recording:<contentId>:<session>:to<seconds>），5 积分 = 1 分钟。
export async function fetchRecordingUsage(cred, deps = {}) {
  const balance = await fetchBalance(cred, deps)
  const page = await fetchFlowPages(cred, { flowQueryType: 2, pageSize: 1000, accountId: balance.accountId }, deps)
  const rows = (page.records ?? []).filter((row) => String(row.desc ?? '').includes('录音时长消耗'))
  const points = rows.reduce((n, row) => n + Number(row.pointAmount || 0), 0)
  return {
    records: rows.length,
    points,
    truncated: page.truncated === true,
    items: rows.map((row) => ({
      time: row.gmtCreated,
      points: Number(row.pointAmount || 0),
      bizId: String(row.bizId ?? ''),
    })),
  }
}

// ---- 语音识别（实时转写） ----

// startRealtimeAsr 向墨宝申请一条实时转写会话。provider 选 tencent 时返回
// wss://asr.cloud-rtc.com/... 的签名地址（tingwu 那条被平台禁用）。
export async function startRealtimeAsr(cred, { provider = 'tencent', contentId = 1, ...rest } = {}, deps = {}) {
  const data = await apiCall(cred, '/media/startRealtimeTranscription', { contentId, provider, ...rest }, deps)
  const streamUrl = String(data?.streamUrl ?? '').trim()
  if (!streamUrl) throw new MoBookError('墨宝没有返回实时转写地址')
  return { ...data, streamUrl }
}

// transcribePcm16k 把 16k/单声道/16bit 的 PCM 推给腾讯实时转写，收到 final 结束。
// 协议：每帧 1280 字节（40ms）二进制；结束发 JSON 指令 {type:'end'}；文本在 sentences.text / result.voice_text_str。
// 超时按音频长度缩放（发送间隔 20ms ≈ 2 倍实时）；超时、或连接关闭时还没收到 final（哪怕帧已全部发完）一律显式报错，不静默返回半截文本。
// 无论成功失败都必须 stop 服务端会话，否则它一直按分钟计费。
export async function transcribePcm16k(cred, pcm, { deps = {}, timeoutMs, frameBytes = 1280, paceMs = 20 } = {}) {
  const session = await startRealtimeAsr(cred, {}, deps)
  const frames = Math.ceil(pcm.length / frameBytes)
  const budgetMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Math.max(120000, frames * paceMs + 60000)
  let stopped = false
  const stopServer = () => {
    if (stopped) return
    stopped = true
    try {
      apiCall(cred, '/media/stopRealtimeTranscription', {
        contentId: Number(session.contentId) || 1,
        sessionId: String(session.sessionId ?? ''),
      }, deps).catch(() => {})
    } catch {}
  }
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(session.streamUrl)
    const texts = []
    let settled = false
    let gotFinal = false
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws.close() } catch {}
      stopServer()
      fn(value)
    }
    const finish = () => settle(resolve, { text: texts.join(''), session })
    const fail = (message) => settle(reject, new MoBookError(message))
    const timer = setTimeout(() => fail('实时转写超时（' + Math.round(budgetMs / 1000) + 's）：已收 ' + texts.length + ' 句，音频约 ' + Math.round(pcm.length / 32000) + ' 秒，未完整转写'), budgetMs)
    ws.onerror = () => fail('实时转写连接失败')
    ws.onclose = () => {
      // 帧发完也可能只是服务端提前断开：没收到 final 就算转写未完成，显式报错。
      if (gotFinal) finish()
      else fail('实时转写连接提前关闭，转写未完成')
    }
    ws.onmessage = (message) => {
      let data = null
      try {
        data = JSON.parse(typeof message.data === 'string' ? message.data : Buffer.from(message.data).toString('utf8'))
      } catch {
        return
      }
      if (data?.code && Number(data.code) !== 0) {
        fail('腾讯实时转写失败（code ' + data.code + '）')
        return
      }
      const isFinalSentence =
        Number(data?.sentences?.sentence_type) === 1 || Number(data?.result?.slice_type) === 2
      const piece = String(data?.sentences?.text ?? data?.result?.voice_text_str ?? '').trim()
      if (piece && isFinalSentence && texts[texts.length - 1] !== piece) texts.push(piece)
      if (Number(data?.final) === 1) { gotFinal = true; finish() }
    }
    ws.onopen = async () => {
      try {
        for (let offset = 0; offset < pcm.length; offset += frameBytes) {
          ws.send(pcm.subarray(offset, Math.min(offset + frameBytes, pcm.length)))
          if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs))
        }
        ws.send(JSON.stringify({ type: 'end' }))
      } catch {
        fail('实时转写音频发送失败')
      }
    }
  })
}

// ---- 音频解码：WAV 自己解，其它交给 ffmpeg ----

// parseMultipartAudio 从 OpenAI multipart 请求里取出音频文件与文件名。
export function parseMultipartAudio(contentType, body) {
  const match = String(contentType ?? '').match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  const boundary = match ? (match[1] || match[2]) : ''
  if (!boundary) throw new MoBookError('转写请求不是 multipart')
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
  const marker = Buffer.from('--' + boundary)
  let start = buffer.indexOf(marker)
  while (start >= 0) {
    const headerStart = start + marker.length + 2
    const headerEnd = buffer.indexOf('\r\n\r\n', headerStart)
    if (headerEnd < 0) break
    const headers = buffer.subarray(headerStart, headerEnd).toString('utf8')
    const dataStart = headerEnd + 4
    const next = buffer.indexOf(marker, dataStart)
    const dataEnd = next >= 0 ? next - 2 : buffer.length
    const filename = (headers.match(/filename="([^"]*)"/i) ?? [])[1] ?? ''
    const partType = (headers.match(/content-type:\s*([^\r\n]+)/i) ?? [])[1]?.trim() ?? ''
    if (filename || /^audio\//i.test(partType)) {
      return { bytes: buffer.subarray(dataStart, Math.max(dataStart, dataEnd)), filename, contentType: partType }
    }
    start = next
  }
  throw new MoBookError('转写请求里没有音频文件')
}

// parseWavToPcm16k 解 WAV（PCM16）并重采样到 16k 单声道。
export function parseWavToPcm16k(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null
  }
  let offset = 12
  let format = null
  let data = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = buffer.subarray(offset + 8, Math.min(offset + 8 + size, buffer.length))
    if (id === 'fmt ') {
      if (body.length < 16) return null
      format = {
        audioFormat: body.readUInt16LE(0),
        channels: body.readUInt16LE(2),
        sampleRate: body.readUInt32LE(4),
        bitsPerSample: body.readUInt16LE(14),
      }
    } else if (id === 'data') {
      data = body
    }
    offset += 8 + size + (size % 2)
  }
  if (!format || !data || format.audioFormat !== 1 || format.bitsPerSample !== 16) return null
  const channels = Math.max(1, format.channels)
  const frames = Math.floor(data.length / (2 * channels))
  const mono = new Int16Array(frames)
  for (let i = 0; i < frames; i += 1) {
    let sum = 0
    for (let c = 0; c < channels; c += 1) sum += data.readInt16LE((i * channels + c) * 2)
    mono[i] = Math.round(sum / channels)
  }
  const rate = format.sampleRate
  if (rate === 16000) return Buffer.from(mono.buffer, mono.byteOffset, mono.byteLength)
  const ratio = rate / 16000
  const outFrames = Math.max(1, Math.floor(frames / ratio))
  const out = new Int16Array(outFrames)
  for (let i = 0; i < outFrames; i += 1) {
    const src = i * ratio
    const lo = Math.floor(src)
    const hi = Math.min(frames - 1, lo + 1)
    const frac = src - lo
    out[i] = Math.round(mono[lo] * (1 - frac) + mono[hi] * frac)
  }
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength)
}
// ---- 本机墨宝客户端（桌面端）登录态 ----

// 墨宝桌面端是 DSH（Cordis）壳：数据目录默认 ~/.mobook-harness，
// mobook.json 存账号（botToken/userId/appId/domainId）与environment，
// .credentials.yaml 的 refs.MOBOOK_API_KEY 是网关 API Key（dcg-…）。
// 有了它就能直接走 model-gateway 的 OpenAI 兼容接口，不必再自己登录。
export function clientHome(env = process.env) {
  if (env.MOBOOK_HARNESS_HOME) return String(env.MOBOOK_HARNESS_HOME)
  return join(homedir(), '.mobook-harness')
}

function parseApiKeyFromYaml(text) {
  const match = String(text ?? '').match(/^\s*MOBOOK_API_KEY:\s*(\S+)\s*$/m)
  return match ? match[1] : ''
}

// readClientState 读本机客户端的账号与 API Key；读不到 mobook.json 就报“先登录客户端”。
export async function readClientState({ home, readFileImpl = readFile, env = process.env } = {}) {
  // 显式给了目录就只认它；否则依次试 MOBOOK_HARNESS_HOME → ~/.mobook-harness → DSH_HOME。
  const candidates = home
    ? [String(home)]
    : [clientHome(env), env.DSH_HOME ? String(env.DSH_HOME) : ''].filter(Boolean)
  let base = candidates[0]
  let meta = null
  let lastPath = join(base, 'mobook.json')
  for (const candidate of candidates) {
    const metaPath = join(candidate, 'mobook.json')
    try {
      meta = JSON.parse(await readFileImpl(metaPath, 'utf8'))
      base = candidate
      lastPath = metaPath
      break
    } catch {
      lastPath = metaPath
    }
  }
  if (!meta) {
    throw new MoBookError('本机没有找到墨宝客户端数据（' + lastPath + '）。请先打开并登录书灵墨宝桌面端')
  }
  let apiKey = ''
  try {
    apiKey = parseApiKeyFromYaml(await readFileImpl(join(base, '.credentials.yaml'), 'utf8'))
  } catch {}
  const account = meta?.account ?? {}
  // hardware 是桌面端自己算的设备身份（hardware-v1），复用态下插件原样沿用，不自己造。
  const rawHardware = meta?.hardware
  const hardware = rawHardware && typeof rawHardware.fingerprint === 'string' && rawHardware.fingerprint.trim()
    ? {
        fingerprint: rawHardware.fingerprint.trim(),
        ...(typeof rawHardware.fingerprintVersion === 'string' ? { fingerprintVersion: rawHardware.fingerprintVersion } : {}),
        ...(typeof rawHardware.uuid === 'string' ? { uuid: rawHardware.uuid } : {}),
        ...(typeof rawHardware.sn === 'string' ? { sn: rawHardware.sn } : {}),
      }
    : null
  return {
    home: base,
    apiKey,
    botToken: String(account.botToken ?? '').trim(),
    uid: String(account.userId ?? '').trim(),
    appId: Number(account.appId) || 0,
    domainId: Number(account.domainId) || DOMAIN_ID,
    wsUrl: String(account.wsUrl ?? ''),
    environment: String(meta?.environment ?? ''),
    apiGatewayBaseUrl: String(meta?.servers?.apiGatewayBaseUrl ?? ''),
    appVersion: String(meta?.appVersion ?? ''),
    hardware,
  }
}

// appIdForApi 把桌面 appId 映射成接口用的 _appId（客户端 README 的约定）：
// 100 → 40；110 → Windows 200 / macOS 210；其它原样。
export function appIdForApi(appId, platform = process.platform) {
  const n = Number(appId)
  if (n === 100) return 40
  if (n === 110) return platform === 'darwin' ? 210 : 200
  return n
}

// exchangeUserToken 用客户端的 botToken 换一个用户令牌（14 天，等同网页 _tk）。
export async function exchangeUserToken(state, deps = {}) {
  if (!state?.botToken) throw new MoBookError('客户端登录态里没有 botToken')
  const cred = { tk: '', uid: state.uid, orgId: ORG_ID, appId: appIdForApi(state.appId), platform: 'desktop' }
  const data = await apiCall(cred, '/organization/queryUserTokenByBotTokenV2', { botToken: state.botToken }, deps)
  const token = String(data?.token ?? '').trim()
  if (!token) throw new MoBookError('墨宝没有返回用户令牌')
  return {
    token,
    expiresAt: data?.expirationDate ? Number(data.expirationDate) * 1000 : 0,
    expirationSeconds: Number(data?.expirationSeconds) || 0,
  }
}

// 桌面客户端作用域：API Key 是按 _appId 分作用域的。
// 网页端 40 下，新账号取不到 key（status -1）；同一账号在桌面端 200（Windows）/210（macOS）下就有。
// 桌面客户端自己存的是 110，接口侧要用映射后的 200/210。
export const DESKTOP_CLIENT_APP_ID = 110
export function desktopScope(cred) {
  return { ...cred, appId: appIdForApi(DESKTOP_CLIENT_APP_ID), platform: 'desktop' }
}

// fetchApiKeyConfig 读账号的模型 / API Key 配置（网页桌面壳里调的就是 getApiKeyConfigDetail）。
// 不带 deviceId 时返回账号级配置；带一个服务端不认识的 deviceId 会被拒（code 2022「请先申请api key」），
// 所以插件只在这里取账号级 key，绝不为了拿 key 去伪造/新建设备。
// 先按网页作用域取；新账号在 40 下没有 key，就换桌面作用域（200/210）再取一次。
// 返回 { apiKey, baseUrl, api, defaultModel, models, userId, status }。
export async function fetchApiKeyConfig(cred, deps = {}, device = null) {
  const deviceBody = device?.deviceId ? { deviceId: String(device.deviceId), ...(device.botName ? { botName: String(device.botName) } : {}) } : {}
  let data = null
  try {
    data = await apiCall(cred, '/organization/getApiKeyConfigDetail', deviceBody, deps)
  } catch (error) {
    if (String(error?.code) !== '2022') throw error
  }
  let apiKey = String(data?.openClawProviders?.apiKey ?? '').trim()
  if (!apiKey) {
    data = await apiCall(desktopScope(cred), '/organization/getApiKeyConfigDetail', deviceBody, deps)
    apiKey = String(data?.openClawProviders?.apiKey ?? '').trim()
  }
  const provider = data?.openClawProviders ?? {}
  if (!apiKey) throw new MoBookError('墨宝没有返回 API Key（该账号可能还没开通）')
  return {
    apiKey,
    baseUrl: String(provider.baseUrl ?? '').trim(),
    api: String(provider.api ?? '').trim(),
    defaultModel: String(data?.defaultModel ?? '').trim(),
    models: Array.isArray(provider.models) ? provider.models : [],
    userId: Number(data?.userId) || 0,
    status: Number(data?.status) || 0,
  }
}

// generateImage 走客户端同款图片网关 POST /v3/images/generations。
// 注意：请求体没有 model 字段，网关按 API Key 的配置挑模型；
// size 是 1K / 1.5K / 2K 这类档位，image 可以给参考图（URL/Base64，最多 10 张）。
export async function generateImage(cred, { model, prompt, size, image, responseFormat = 'url' } = {}, deps = {}) {
  const apiKey = String(cred?.apiKey ?? '')
  if (!apiKey) throw new MoBookError('图片生成需要客户端 API Key（dcg-…）')
  const body = { prompt: String(prompt ?? '').trim(), response_format: responseFormat }
  if (model) body.model = String(model)
  if (size) body.size = String(size)
  if (image) body.image = image
  if (!body.prompt) throw new MoBookError('图片提示词不能为空')
  const res = await (deps.fetchImpl ?? fetch)(MEDIA_GATEWAY_V3 + '/images/generations', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(deps.timeoutMs ?? 180000),
  })
  const text = await res.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    throw new MoBookError('图片网关返回的不是 JSON（HTTP ' + res.status + '）')
  }
  if (!res.ok) throw new MoBookError(payload?.error?.message ?? '图片生成失败（HTTP ' + res.status + '）')
  return { model: String(payload?.model ?? ''), images: Array.isArray(payload?.data) ? payload.data : [] }
}
// ---- 手机号 + 短信验证码登录 ----

// fetchVerifyConfig 读登录风控配置。captchaEnable 为 true 时，网页登录页会先弹
// 阿里云验证码（滑块），拿到 captchaVerifyParam 再调 /user/verifyIntelligentCaptcha，
// 通过后才调 /user/generateCode 发短信。插件是纯 Node 环境，无法渲染这个滑块。
// 与网页端一致：在网页作用域（_appId 40）下读配置，不做作用域切换。
export async function fetchVerifyConfig(deps = {}, { appId = APP_ID } = {}) {
  const data = await apiCall({ tk: '', uid: '', appId }, '/user/verifyConfig', {}, deps)
  return {
    captchaEnable: data?.captchaEnable === true,
    prefix: String(data?.prefix ?? ''),
    sceneId: String(data?.sceneId ?? ''),
    region: String(data?.region ?? ''),
  }
}

// sendSmsCode 给手机号发验证码。这一步不需要登录态：只有签名和 appKey。
export async function sendSmsCode(mobileNo, deps = {}) {
  const phone = String(mobileNo ?? '').replace(/\D/g, '')
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new MoBookError('手机号格式不对：要 11 位大陆手机号')
  // 发码走网页端同一条路线（_appId 40），不换作用域、不绕开站点的人机验证。
  const appId = APP_ID
  const verify = await fetchVerifyConfig(deps).catch(() => null)
  if (verify?.captchaEnable) {
    // 站点要求人机验证：插件渲染不了阿里云滑块，明确引导用 Cookie 登录。
    throw new MoBookCaptchaError(
      '墨宝对本次手机号登录要求人机验证（阿里云滑块验证码），插件里无法弹出滑块。' +
        '请改用「粘贴整段 Cookie」方式：浏览器打开 https://mobook.me 用手机号登录（在那里完成人机验证），' +
        '再按 F12 → Application/存储 → Cookies → https://mobook.me，把 _tk 与 _uid 复制成 `_tk=…; _uid=…` 粘回来。',
      verify,
    )
  }
  const data = await apiCall({ tk: '', uid: '', appId }, '/user/generateCode', { mobileNo: phone }, deps)
  return { mobileNo: phone, data }
}

// newUserFlag 找“这是新注册账号”的标记：墨宝在不同层用过几种字段名。
export function newUserFlag(data) {
  const hit = [data?.isNewUser, data?.is_new_user, data?.newUser, data?.new_user, data?.registerUser, data?.isRegister]
    .find((value) => value !== undefined && value !== null)
  if (hit === undefined) return false
  return hit === true || hit === 1 || hit === '1' || String(hit).toLowerCase() === 'true'
}

// loginBySms 用验证码换登录态，返回 { token, uid, isNewUser }。
// 不提交 channel：插件不带任何邀请码/渠道归属。
// 与桌面端一致：带 deviceToken 时服务端登记设备会话，不替换网页会话；
// 不带 deviceToken 才会替换同账号的网页会话（网页端同时只有一个）。
export async function loginBySms(mobileNo, verificationCode, options = {}) {
  const { deviceToken = '', ...deps } = options ?? {}
  const phone = String(mobileNo ?? '').replace(/\D/g, '')
  const code = String(verificationCode ?? '').replace(/\s/g, '')
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new MoBookError('手机号格式不对：要 11 位大陆手机号')
  if (!/^\d{4,8}$/.test(code)) throw new MoBookError('验证码格式不对：一般是 4-6 位数字')
  const body = {
    mobileNo: phone,
    verificationCode: code,
    // 客户端登录会带 deviceToken：服务端按设备登记会话，不再顶掉网页端。
    ...(deviceToken ? { deviceToken: String(deviceToken) } : {}),
  }
  // 与桌面端完全一致：appId=100→接口 40 + deviceToken。deviceToken 使服务端登记设备会话，不顶网页端。
  const data = await apiCall({ tk: '', uid: '' }, '/user/login', body, deps)
  const token = String(data?.token ?? '').trim()
  const uid = String(data?.userId ?? '').trim()
  if (!token) throw new MoBookError('登录成功但墨宝没有返回 token')
  return { token, uid, isNewUser: newUserFlag(data) }
}

// ---- 计费倍率（墨滴/Token） ----

// fetchModelShow 读网页端模型选择器用的那份列表：每个模型的显示名与计费倍率。
// multiplier 就是“每个 Token 扣多少墨滴”。
export async function fetchModelShow(cred, { agentId, deps = {} } = {}) {
  const query = agentId != null ? { agentId: Number(agentId) } : {}
  const data = await apiCall(cred, '/modelgw/v1/model-show', query, { ...deps, method: 'GET' })
  const list = Array.isArray(data) ? data : []
  const out = new Map()
  for (const m of list) {
    const id = String(m?.modelCode ?? '').trim()
    if (!id) continue
    const rawMultiplier = m?.multiplier
    const multiplier = Number(rawMultiplier)
    out.set(id, {
      id,
      name: String(m?.name ?? '').trim(),
      multiplier:
        rawMultiplier != null && String(rawMultiplier).trim() !== '' && Number.isFinite(multiplier) && multiplier >= 0
          ? multiplier
          : null,
      description: String(m?.description ?? '').trim(),
      sortNo: Number(m?.sortNo) || 0,
      isDefault: m?.isDefault === true,
    })
  }
  return out
}

// ---- 墨滴消耗（流水） ----

const FLOW_QUERY = { spend: 2, income: 1 }

function flowRecords(data) {
  const list = Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : []
  return list
}

// flowAmount 取一条流水的墨滴数：pointAmount 是正数，方向由 flowQueryType 表示。
function flowAmount(record) {
  const raw = record?.pointAmount ?? record?.point ?? record?.amount ?? record?.points ?? record?.changeAmount
  const value = Number(raw)
  return Number.isFinite(value) ? value : 0
}

// flowTimeMs 把流水时间换成毫秒：gmtCreated 是秒级时间戳，也可能直接是 ISO 字符串。
function flowTimeMs(record) {
  const raw = record?.gmtCreated ?? record?.createTime ?? record?.createdAt ?? record?.create_time
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000
  const text = String(raw ?? '').trim()
  if (!text) return 0
  if (/^\d+$/.test(text)) {
    const n = Number(text)
    return n > 1e12 ? n : n * 1000
  }
  const parsed = wallClockMs(text)
  return Number.isFinite(parsed) ? parsed : 0
}

// fetchFlowPages 逐页读墨滴流水。flowQueryType：0 = 全部，1 = 获得，2 = 消耗。
// accountId 是墨滴账户自己的 id（/point/getUserPointAccount 的 data.id），不是用户 id。
// 每页取 1000 条（接口实测支持）：重度账号的消耗流水会超过旧的 200×12=2400 条上限，
// 录音时长等仍要读消耗流水的调用不能停在 2400 条。
export async function fetchFlowPages(cred, { flowQueryType = 0, accountId = 0, pageSize = 1000, maxPages = 30 } = {}, deps = {}) {
  const id = Number(accountId) || Number(cred?.accountId) || 0
  const records = []
  let totalCount = 0
  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const data = await apiCall(
      cred,
      '/point/getUserPointFlowInfo',
      { pageSize, pageNo, flowQueryType, accountId: id },
      deps,
    )
    const rows = flowRecords(data)
    totalCount = Number(data?.totalCount) || totalCount
    records.push(...rows)
    // 服务端的 hasNext 不可靠（明明还有页也返回 false），只按行数判断。
    if (!rows.length || (totalCount > 0 && records.length >= totalCount)) break
  }
  // 触顶时显式标记截断：调用方（用量卡）不能把近似数字当精确值。
  const truncated = totalCount > records.length || (totalCount === 0 && records.length >= maxPages * pageSize)
  return { records, totalCount: totalCount || records.length, truncated }
}

// fetchLedgerTotals 汇总「还有效的发放批次」：发放总额、到期时间、还有剩余的批次数。
// 账户剩余墨滴只看 /point/getUserPointAccount 的余额，不再读消耗流水倒推每个批次剩多少：
// 重度账号的消耗流水可到几千条，读不全就会把剩余算高，而余额接口本身就是权威值。
// 获得流水只用来拿到期时间；余额按到期时间从晚到早回填，判断哪些批次还有剩余
// （决定「充值/礼包（N 笔）」、本池剩余和最近到期）。平台先扣最先到期的批次：
// 2026-12-11 用一个真实账号的全部消耗流水（7939 行，按秒聚成 7636 个事件）逐笔推演，
// 「先到期先扣」全部吻合、无一例外，按余额回填出的各批次剩余之和也与余额相等。
// 归属不上批次（没有 batchId）且未过期的获得行单独计数（unattributed）：有这种行时
// 发放总额与余额构成都无从得知，调用方据此不出行，不拿 0 或少算的数字冒充。
export async function fetchLedgerTotals(cred, { accountId = 0, pageSize = 1000, balance = 0 } = {}, deps = {}) {
  const income = await fetchFlowPages(cred, { flowQueryType: FLOW_QUERY.income, accountId, pageSize }, deps)
  // 收入按批次记账：每条收入有自己的到期时间。没有 batchId 的收入无法归属到某一笔：
  // 未过期的这类行单独计数（unattributed），批次表里不收。
  const nowMs = Date.now()
  const recordExpired = (record) => {
    const status = Number(record?.batchPointStatus)
    const expiresAt = record?.batchPointExpiryDate ? Number(record.batchPointExpiryDate) * 1000 : 0
    return status === -1 || (expiresAt > 0 && expiresAt <= nowMs)
  }
  const batches = new Map()
  let unattributed = 0
  for (const record of income.records) {
    const batchId = Number(record?.batchId) || 0
    if (!batchId) {
      if (!recordExpired(record)) unattributed++
      continue
    }
    batches.set(batchId, {
      batchId,
      amount: Math.abs(flowAmount(record)),
      desc: String(record?.desc ?? record?.remark ?? '').trim() || '墨滴',
      status: Number(record?.batchPointStatus),
      createdAt: flowTimeMs(record) || 0,
      expiresAt: record?.batchPointExpiryDate ? Number(record.batchPointExpiryDate) * 1000 : 0,
    })
  }
  const isExpired = (batch) => batch.status === -1 || (batch.expiresAt > 0 && batch.expiresAt <= nowMs)
  const activeBatches = [...batches.values()].filter((batch) => !isExpired(batch))
  const incomeTotal = activeBatches.reduce((n, batch) => n + batch.amount, 0)
  // 平台先扣最先到期的批次，剩余优先落在最晚到期的批次上。用余额按到期时间
  // 从晚到早回填（无到期时间视为最晚）；各批次 estimatedRemaining 之和等于余额，
  // 用量卡把它作为「充值/礼包」的本池剩余展示出来。
  let left = Math.max(0, Number(balance) || 0)
  const expiryOf = (batch) => (batch.expiresAt > 0 ? batch.expiresAt : Infinity)
  const batchesWithLeft = [...activeBatches]
    .sort((a, b) => (expiryOf(b) - expiryOf(a)) || (b.createdAt - a.createdAt))
    .map((batch) => {
      const covered = Math.min(batch.amount, left)
      left -= covered
      return { ...batch, estimatedRemaining: covered }
    })
    .filter((batch) => batch.estimatedRemaining > 0)
  // 有效期只有一天左右的是短效批次：墨宝加油站的“今日积分”不算进充值/礼包池；
  // 每日签到赠送同样是短效批次，但计入本池（插件作者要求算进充值）。真实流水里
  // 加油站 desc 就是「墨宝加油站」（24 小时有效），其余批次有效期 30–31 天。
  const isDaily = (batch) =>
    batch.createdAt > 0 && batch.expiresAt > batch.createdAt &&
    batch.expiresAt - batch.createdAt <= 36 * 3600 * 1000
  const inPool = (batch) => !isDaily(batch) || !/加油站/.test(batch.desc || '')
  const pools = batchesWithLeft
    .filter(inPool)
    .sort((a, b) => (a.expiresAt || Infinity) - (b.expiresAt || Infinity))
  // 池子那部分的发放总额（不含加油站今日积分）：判断「暂无」时拿它和余额比，
  // 不用含今日积分的 income——今日积分一多，就会把余额里可能来自池子的情形误判成「暂无」。
  const poolIncome = activeBatches.filter(inPool).reduce((n, batch) => n + batch.amount, 0)
  // 最近一次「真的会有墨滴作废」的到期：只在估算还有剩余量的未过期批次里取最早的一个。
  const nearestExpiry = batchesWithLeft
    .filter((batch) => Number.isFinite(batch.expiresAt) && batch.expiresAt > nowMs)
    .sort((a, b) => a.expiresAt - b.expiresAt)[0]?.expiresAt || 0
  const earliestCreated = activeBatches
    .map((batch) => batch.createdAt)
    .filter((ms) => Number.isFinite(ms) && ms > 0)
    .sort((x, y) => x - y)[0] || 0
  return {
    income: incomeTotal,
    nearestExpiry,
    earliestCreated,
    expiredCount: [...batches.values()].filter(isExpired).length,
    pools,
    poolIncome,
    unattributed,
    truncated: income.truncated,
  }
}

// beijingToday 取北京日期前缀。
export function beijingToday(nowMs = Date.now()) {
  const date = new Date(nowMs + 8 * 3600 * 1000)
  return date.toISOString().slice(0, 10)
}

// beijingTimeLabel 把时间戳写成北京时间标签：同年 "12-23 09:37"，跨年带年份。
export function beijingTimeLabel(ms, nowMs = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const value = new Date(ms + 8 * 3600 * 1000)
  const now = new Date(nowMs + 8 * 3600 * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  const year = value.getUTCFullYear() === now.getUTCFullYear() ? '' : value.getUTCFullYear() + '-'
  return year + pad(value.getUTCMonth() + 1) + '-' + pad(value.getUTCDate()) + ' ' + pad(value.getUTCHours()) + ':' + pad(value.getUTCMinutes())
}

// beijingDateOf 把一个毫秒时间戳换成北京日期前缀。
export function beijingDateOf(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

// ---- 智能体会话（对话） ----

// promptFromMessages 把 OpenAI 的 messages 压成一段给墨宝智能体的文本：
// 智能体只有“一问一答”的会话入口，没有 tools/多令牌/多模态通道。
export function promptFromMessages(messages) {
  const parts = []
  for (const m of Array.isArray(messages) ? messages : []) {
    const role = String(m?.role ?? 'user')
    const content = typeof m?.content === 'string' ? m.content : textOfParts(m?.content)
    if (!content.trim()) continue
    if (role === 'system') parts.push('（系统设定）' + content.trim())
    else if (role === 'assistant') parts.push('（助手先说过的）' + content.trim())
    else if (role === 'tool') continue
    else parts.push(content.trim())
  }
  if (parts.length === 1) return parts[0]
  return parts.join('\n\n')
}

function textOfParts(content) {
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
}

// botRowsOf 统一解析 getBotListV3：服务端两种形状都出现过（裸数组 / 包一层 {data:[…]}），
// 三个调用点（listBots / ensureDeviceBot / ensureBot）必须认同一种，否则一个活一个死。
export function botRowsOf(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : []
  return list
    .filter((row) => row?.id)
    .map((row) => ({
      id: Number(row.id),
      token: String(row.token ?? ''),
      name: String(row.name ?? ''),
      appId: Number(row.appId) || 0,
      clawType: String(row.clawType ?? ''),
    }))
}

// listBots 只读账号已有的客户端列表（不带 deviceId，不会新建任何设备）。
export async function listBots(cred, deps = {}) {
  const data = await apiCall(cred, '/organization/getBotListV3', { userId: Number(cred.uid) }, deps)
  return botRowsOf(data)
}

// ensureDeviceBot 用 {deviceId, botName} 调 getBotListV3：设备未登记时服务端会为这台客户端建 bot，
// 返回 botToken。只给“手机号登录到客户端”用；其它登录方式仍然不传 deviceId、不建 bot。
export async function ensureDeviceBot(cred, { deviceId, botName } = {}, deps = {}) {
  const body = { userId: Number(cred.uid) }
  if (deviceId) body.deviceId = String(deviceId)
  if (botName) body.botName = String(botName)
  const data = await apiCall(cred, '/organization/getBotListV3', body, deps)
  const bot = botRowsOf(data)[0] ?? null
  // 登记设备可能建出新的 bot，缓存要作废（否则 60 秒内还拿到旧的）。
  clearBotCache(cred?.uid)
  if (!bot) return null
  return { id: bot.id, token: bot.token, name: bot.name }
}

export async function ensureBot(cred, deps = {}) {
  // 客户端列表的第一次元素就是本作用域的 bot（web 40 下是 harness bot，桌面 200 下是设备 bot）。
  // 一次对话要用它两次（建会话前 + 删会话时），外加若干辅助调用——每次都问一遍服务端是白花的往返。
  // 故按 (uid, appId, platform) 缓存一小会儿：作用域不同就是不同的 bot，键里必须带上。
  // 失效与变更：bot 列表只在登录/登记设备时才会变（见 ensureDeviceBot），
  // 缓存 60 秒足够覆盖一次对话，又不至于让「刚登记的客户端」迟迟用不上。
  const key = botCacheKey(cred)
  const hit = botCache.get(key)
  if (hit && Date.now() - hit.at < BOT_CACHE_TTL) return hit.bot
  const data = await apiCall(cred, '/organization/getBotListV3', { userId: Number(cred.uid) }, deps)
  const bot = botRowsOf(data)[0] ?? null
  if (!bot) {
    // 没有 bot 时不缓存：服务端可能刚建好，下一次就该拿得到。
    botCache.delete(key)
    return null
  }
  const value = { id: bot.id, token: bot.token, name: bot.name }
  botCache.set(key, { bot: value, at: Date.now() })
  return value
}

// botCache 是进程内的 bot 缓存：键是 (uid, appId, platform)，值是 {bot, at}。
const botCache = new Map()
const BOT_CACHE_TTL = 60 * 1000

function botCacheKey(cred) {
  return [String(cred?.uid ?? ''), Number(cred?.appId) || 0, String(cred?.platform ?? 'web')].join('|')
}

// clearBotCache 在登录/登记设备后清掉缓存：那时 bot 列表可能变了。
export function clearBotCache(uid = null) {
  if (!uid) {
    botCache.clear()
    return
  }
  const id = String(uid)
  for (const key of [...botCache.keys()]) {
    if (key.startsWith(id + '|')) botCache.delete(key)
  }
}

export async function createSession(cred, { model, agentId, bot }, deps = {}) {
  const body = { agent_id: agentId, model, ...(bot?.id ? { bot_id: bot.id } : {}) }
  const data = await apiCall(cred, '/chat/new_session', body, deps)
  const sessionId = Number(data?.session_id)
  if (!Number.isFinite(sessionId) || sessionId <= 0) throw new MoBookError('墨宝没有创建出会话')
  return sessionId
}

export async function sendChatMessage(cred, { sessionId, model, agentId, bot, text }, deps = {}) {
  const message = { text, human_input_text: text, files: [], review_revision_scope: [], corpus: [] }
  const body = {
    session_id: sessionId,
    options: { thinking: 0, networking: 1 },
    message,
    attachments: [],
    model,
    agent_id: agentId,
    agent_clone_code: '',
    agent_code: 'AI_CLAW',
    ...(bot?.id ? { bot_id: bot.id } : {}),
    ...(bot?.token ? { bot_token: bot.token } : {}),
  }
  return await apiCall(cred, '/chat/chat_service', body, deps)
}

export async function listMessages(cred, { sessionId, agentId, bot, limit = 20 }, deps = {}) {
  const body = { session_id: sessionId, last_message_id: 0, limit, agent_id: agentId, ...(bot?.id ? { bot_id: bot.id } : {}) }
  const data = await apiCall(cred, '/chat/message_list_by_session_id', body, deps)
  return Array.isArray(data) ? data : []
}

// assistantText 读一条回复的正文与收尾标记。
// 墨宝把一次回答拆成多段回复（retry_index 递增，message_id 递增）：
// 有正文的那段 message_content.text 是内容，所有段都标 is_finish: 1；
// 真正的收尾是额外多出的一条 state='final'、正文为空的行。
// 所以正文取“最后一条有字的段”，收尾看 final 行。
export function assistantText(rows) {
  const replies = (Array.isArray(rows) ? rows : [])
    .filter((m) => Number(m?.message_type) === 2)
    .sort((a, b) => (Number(a?.message_id) || 0) - (Number(b?.message_id) || 0))
  if (!replies.length) return { text: '', final: false }
  let text = ''
  for (const row of replies) {
    let parsed = null
    try {
      parsed = JSON.parse(String(row?.message_content ?? '{}'))
    } catch {
      parsed = null
    }
    const piece = String(parsed?.text ?? '')
    if (piece.trim()) text = piece
  }
  const final = replies.some((row) => String(row?.state ?? '') === 'final')
  return { text, final }
}

export async function deleteSession(cred, sessionId, deps = {}) {
  try {
    const bot = await ensureBot(cred, deps).catch(() => null)
    await apiCall(cred, '/chat/delete', { session_id: sessionId, ...(bot?.token ? { bot_token: bot.token } : {}) }, { ...deps, timeoutMs: 8000 })
    return true
  } catch {
    return false
  }
}

// ask 走完整链路：建会话 -> 发消息 -> 轮询回复 -> 删会话。
// onDelta 在每次文本变长时收到“新增的这一段”，方便转成 SSE。
export async function ask(cred, { model, prompt, agentId = DEFAULT_AGENT_ID, signal, pollMs = 700, timeoutMs = 180000, onDelta = null }, deps = {}) {
  // 把取消信号传进各次接口请求；删会话（finally）不带信号，确保取消后仍清理。
  const d = signal ? { ...deps, signal } : deps
  const bot = await ensureBot(cred, d).catch(() => null)
  const sessionId = await createSession(cred, { model, agentId, bot }, d)
  const startedAt = Date.now()
  let emitted = ''
  let finalAt = 0
  try {
    await sendChatMessage(cred, { sessionId, model, agentId, bot, text: prompt }, d)
    for (;;) {
      if (signal?.aborted) throw new MoBookError('对话已取消')
      if (Date.now() - startedAt > timeoutMs) throw new MoBookError('墨宝这次回答超时了（' + Math.round(timeoutMs / 1000) + 's）')
      await new Promise((r) => setTimeout(r, pollMs))
      const rows = await listMessages(cred, { sessionId, agentId, bot }, d)
      const { text, final } = assistantText(rows)
      if (text.length > emitted.length && onDelta) {
        onDelta(text.slice(emitted.length), text)
      }
      if (text.length > emitted.length) emitted = text
      if (final && !finalAt) finalAt = Date.now()
      // final 行先到、正文还没落库时等一小会儿，避免把空回答当成结果。
      if (finalAt && (emitted.length > 0 || Date.now() - finalAt > 20000)) {
        return { text: emitted, sessionId, elapsedMs: Date.now() - startedAt }
      }
    }
  } finally {
    await deleteSession(cred, sessionId, deps)
  }
}
