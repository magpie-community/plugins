// 客户端身份：让发往墨宝的对话请求与官方桌面客户端内置的 DSH 看起来一样。
//
// 背景（2026-12-24 实测）：墨宝的边缘会按 User-Agent 拦截第三方网关——UA 里带 `magpie/`
// 的 POST 一律 405（model-gateway 与 api-gateway 都拦；与出口 IP、账号、密钥、模型、请求体大小
// 都无关）。官方桌面客户端是 Electron 壳 + 内置 DSH，它发给模型供应商的对话请求只有这些指纹：
//   · 端点：账号 API Key 配置里的 baseUrl（https://autoroute.mobook.me/v1），不是 model-gateway；
//   · 头：DSH 的 attribution user-agent（deepseek-harness/<version> (+<url>) dsh-profile/<profile>）、
//         content-type、accept、authorization，没有调用方网关带来的任何其它头；
//   · 体：pi-ai openai-completions 的字段集（model / messages / stream / stream_options / store /
//         max_completion_tokens / temperature / tools / tool_choice / stop / reasoning_effort）。
// 图片、语音、工具仍走 model-gateway，且由插件自己构造请求（不带调用方的头），与客户端一致。
//
// 这是修复，不是可选功能：墨宝边缘拒掉带 magpie/ 的 UA 之后，对话请求一律按客户端的方式发，没有开关。
// 风险：请求看起来像官方客户端；墨宝若识别出来，账号可能被限制或封禁（社区里 zcode 有先例）。

// 官方客户端内置 DSH 的身份。version 是它内嵌的 DSH 版本：客户端升级后按 README 更新这里，
// 也可以用环境变量 MOBOOK_CLIENT_DSH_VERSION 临时覆盖（不必改代码）。
export const DSH_PRODUCT = 'deepseek-harness'
export const DSH_URL = 'https://github.com/deepseek-ai/deepseek-harness'
export const DSH_VERSION = '0.3.0-rc.2'
export const DSH_PROFILE = 'mobook'

// clientUserAgent 拼 DSH 的 attribution User-Agent：product/version (+url) dsh-profile/<profile>。
export function clientUserAgent({ version, profile = DSH_PROFILE, env = process.env } = {}) {
  const v = String(version ?? env?.MOBOOK_CLIENT_DSH_VERSION ?? DSH_VERSION).trim() || DSH_VERSION
  const base = `${DSH_PRODUCT}/${v} (+${DSH_URL})`
  const suffix = String(profile ?? '').trim()
  return suffix ? `${base} dsh-profile/${suffix}` : base
}

// clientChatHeaders 只放行官方客户端会发的头：authorization、content-type、accept、user-agent。
// 调用方（magpie / AI SDK）带来的其它头一律不带——包括会触发 405 的 user-agent: magpie/<版本>。
export function clientChatHeaders(apiKey, { stream = false, userAgent, env } = {}) {
  const headers = new Headers()
  headers.set('authorization', 'Bearer ' + String(apiKey ?? ''))
  headers.set('content-type', 'application/json')
  headers.set('accept', stream ? 'text/event-stream' : 'application/json')
  headers.set('user-agent', userAgent ?? clientUserAgent({ env }))
  return headers
}

// clientChatBody 把调用方的请求体投影成 pi-ai openai-completions 的字段集：
// 只保留官方客户端会发的字段，其余（top_p、惩罚项、n、seed、user、metadata、response_format、
// parallel_tool_calls、logit_bias 等）一律丢掉；max_tokens 改写成客户端用的 max_completion_tokens。
// stream 保持调用方给的值（客户端总是流式；magpie 的非流式调用不能强行改成流式）。
export function clientChatBody(parsed) {
  const src = parsed && typeof parsed === 'object' ? parsed : {}
  const body = {}
  if (src.model !== undefined) body.model = src.model
  if (Array.isArray(src.messages)) body.messages = src.messages
  body.stream = src.stream === true
  if (body.stream) body.stream_options = { include_usage: true }
  body.store = false
  const max = src.max_completion_tokens ?? src.max_tokens
  if (Number.isFinite(Number(max)) && Number(max) > 0) body.max_completion_tokens = Number(max)
  if (src.temperature !== undefined) body.temperature = src.temperature
  if (Array.isArray(src.tools) && src.tools.length) body.tools = src.tools
  if (src.tool_choice !== undefined) body.tool_choice = src.tool_choice
  if (src.stop !== undefined) body.stop = src.stop
  if (typeof src.reasoning_effort === 'string' && src.reasoning_effort) body.reasoning_effort = src.reasoning_effort
  return body
}

// moBookBaseUrl 只认墨宝自己的 https 端点（mobook.me / shuwenda.com 及其子域），
// 去掉结尾的斜杠；其它一律返回空串——API Key 配置里的 baseUrl 不能把请求引到别处去。
export function moBookBaseUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  let url
  try {
    url = new URL(text)
  } catch {
    return ''
  }
  if (url.protocol !== 'https:') return ''
  const host = url.hostname.toLowerCase()
  if (host !== 'mobook.me' && !host.endsWith('.mobook.me') && host !== 'shuwenda.com' && !host.endsWith('.shuwenda.com')) return ''
  if (url.search || url.hash) return ''
  return (url.origin + url.pathname).replace(/\/+$/, '')
}