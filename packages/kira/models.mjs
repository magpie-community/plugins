// 把 Kira 的模型记录转成 Magpie / OpenCode 的 Model。
// 来源有两份：接口 /api/v1/models 的实时数据，和 catalog.mjs 里的内置快照（接口失败时兜底）。
import { BASE, DEFAULT_VND_PER_USD } from './api.mjs'
import { CATALOG } from './catalog.mjs'

export const NPM = '@ai-sdk/openai-compatible'

const INPUT_KEYS = ['text', 'image', 'pdf', 'audio', 'video']

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

// Kira 的 VND / 1M tokens → Magpie 的 US$ / 1M tokens
function usd(vnd, rate) {
  const v = num(vnd)
  if (!v) return 0
  const r = num(rate) > 0 ? num(rate) : DEFAULT_VND_PER_USD
  return Math.round((v / r) * 1e6) / 1e6
}

function isFreeRow(row) {
  return row?.is_free === true || row?.free === true
}

function tagFor(row, rate) {
  if (isFreeRow(row)) return '免费'
  if (row.type === 'video') {
    const cfg = row.video_config || {}
    const secs = cfg.max_seconds ? cfg.max_seconds + ' 秒' : ''
    return secs ? secs + '视频' : '视频'
  }
  if (row.type === 'image') return '图像'
  if (row.type === 'audio') return 'TTS'
  const ctx = num(row.input_limit ?? row.ctx)
  if (ctx >= 1000000) return '1M 上下文'
  if (ctx >= 200000) return Math.round(ctx / 1000) + 'K 上下文'
  return ''
}

function limitOf(row) {
  const unit = String(row.input_limit_unit ?? row.ctxUnit ?? 'tokens')
  const ctx = num(row.input_limit ?? row.ctx)
  const out = num(row.output_limit ?? row.out)
  // 视频、图片的 input_limit 是图片张数或秒数，不是 token，别塞进上下文
  if (unit !== 'tokens') return { context: 0, output: 0 }
  return { context: ctx, output: out }
}

function modalitiesOf(row) {
  const inputs = Array.isArray(row.input_types)
    ? row.input_types
    : Array.isArray(row.input)
      ? row.input
      : ['text']
  const input = inputs.map((x) => String(x)).filter((x) => INPUT_KEYS.includes(x))
  if (!input.length) input.push('text')
  return { input, output: ['text'] }
}

function capabilitiesOf(row, input) {
  const has = (k) => input.includes(k)
  return {
    temperature: true,
    reasoning: false,
    attachment: has('image') || has('pdf') || has('audio') || has('video'),
    toolcall: row.type === 'chat',
    input: {
      text: has('text') || true,
      image: has('image'),
      audio: has('audio'),
      video: has('video'),
      pdf: has('pdf')
    },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    interleaved: false
  }
}

// 一条模型 → Magpie Model
export function toModel(row, { vndPerUsd } = {}) {
  const type = String(row.type || 'chat')
  const input = modalitiesOf(row).input
  const modalities = modalitiesOf(row)
  const limit = limitOf(row)
  const base = {
    id: String(row.id),
    name: String(row.name || row.id),
    api: { id: String(row.id), url: BASE, npm: NPM },
    status: row.status === 'inactive' || row.status === 'disabled' ? 'deprecated' : 'active',
    headers: {},
    options: {},
    cost: {
      input: usd(row.price_input_vnd ?? row.pin, vndPerUsd),
      output: usd(row.price_output_vnd ?? row.pout, vndPerUsd),
      cache: {
        read: usd(row.price_cache_read_vnd ?? row.pcr, vndPerUsd),
        write: usd(row.price_cache_write_vnd ?? row.pcw, vndPerUsd)
      }
    },
    limit,
    modalities,
    reasoning: false,
    tool_call: type === 'chat',
    attachment: capabilitiesOf(row, input).attachment,
    capabilities: capabilitiesOf(row, input),
    release_date: row.created ? new Date(num(row.created) * 1000).toISOString().slice(0, 10) : '',
    variants: {},
    tag: tagFor(row, vndPerUsd)
  }
  if (isFreeRow(row)) base.free = true
  const disc = num(row.discount_percent ?? row.disc)
  if (disc > 0 && disc < 100) {
    base.rate = Math.round((100 - disc) * 10) / 1000
    base.rateWas = 1
  }

  if (type === 'image') {
    base.capabilities.output = { text: false, image: true, audio: false, video: false, pdf: false }
    base.capabilities.toolcall = false
    base.tool_call = false
    base.modalities = { input, output: ['image'] }
    base.provider = { npm: NPM }
    return base
  }
  if (type === 'video') {
    base.kind = 'video'
    base.capabilities.output = { text: false, image: false, audio: false, video: true, pdf: false }
    base.capabilities.toolcall = false
    base.tool_call = false
    base.modalities = { input, output: ['video'] }
    base.provider = { npm: NPM }
    const cfg = row.video_config || {}
    base.video = {
      durationSeconds: cfg.default_seconds ?? null,
      minSeconds: cfg.min_seconds ?? null,
      maxSeconds: cfg.max_seconds ?? null,
      aspectRatios: Array.isArray(cfg.aspect_ratios) ? cfg.aspect_ratios : [],
      resolutions: Array.isArray(cfg.resolutions) ? cfg.resolutions : [],
      supportsAudio: cfg.supports_audio === true,
      supportsRefImages: cfg.supports_ref_images === true,
      supportsRefVideos: cfg.supports_ref_videos === true
    }
    return base
  }
  if (type === 'audio') {
    base.capabilities.output = { text: false, image: false, audio: true, video: false, pdf: false }
    base.capabilities.toolcall = false
    base.tool_call = false
    base.modalities = { input: ['text'], output: ['audio'] }
    return base
  }
  // chat：jev-* 是决策/判别模型（System One），其余是对话模型
  if (String(row.id).startsWith('jev-')) {
    base.decides = true
    base.capabilities.toolcall = false
    base.tool_call = false
  }
  return base
}

// 一整份列表 → { [id]: Model }
export function buildModels(list, opts = {}) {
  const out = {}
  for (const row of list || []) {
    if (!row || !row.id) continue
    out[String(row.id)] = toModel(row, opts)
  }
  return out
}

// 内置快照（无网络时的兜底）
export function bakedModels(opts = {}) {
  return buildModels(CATALOG, opts)
}

// 把接口/快照两份合起来：以接口为准，快照里多出来的也保留（接口挂了也只少几个新模型）
export function mergeLists(live, fallback) {
  const map = new Map()
  for (const row of fallback || []) if (row && row.id) map.set(String(row.id), row)
  for (const row of live || []) if (row && row.id) map.set(String(row.id), row)
  return [...map.values()]
}
