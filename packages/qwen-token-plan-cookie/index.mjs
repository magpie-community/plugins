// Qwen Token Plan: API-key models and console-Cookie usage for magpie.
//
// Only the optional fallback in the Cookie account's second password prompt
// points at the author's companion read-only usage service. No value is sent
// there until its owner deliberately pastes that service's own read-only
// token. The Cookie and model API Key never leave their official hosts.
//
// The provider id deliberately stays qwen-token-plan-cookie so installing
// this plugin cannot take over magpie's built-in qwen-token-plan provider.
// API-key and Cookie accounts are separate. Only an API-key account receives
// a model loader; a Cookie account never serves inference and its Cookie is
// never sent to the fallback usage service.
//
// The Cookie is user-authorized from the signed-in console. It is sent only
// to the two fixed hosts below, never to an input URL, and is stored by
// magpie's plugin-auth.json through client.auth.set. Raw Cookies, secToken
// values and upstream bodies are never logged or included in errors.

import { createHash } from "node:crypto"

const PROVIDER = "qwen-token-plan-cookie"
const MODEL_PROVIDER = "qwen-token-plan-api"
const PROVIDER_NAME = "Qwen Token Plan (Cookie)"
const MODEL_PROVIDER_NAME = "Qwen Token Plan (API)"
const CONSOLE = "https://platform.qianwenai.com/home/analytics/token-plan/individual"
const USER_INFO = "https://platform-home.qianwenai.com/tool/user/info.json"
const GATEWAY = "https://cs-data.qianwenai.com/data/api.json"
const API_PREFIX = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/"
const MAX_BODY = 1024 * 1024
const MAX_COOKIE = 64 * 1024
const TIMEOUT = 20_000
const USAGE_TTL = 60_000
const MODEL_BASE = "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1"
const ANTHROPIC_BASE = "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1"
const FALLBACK_USAGE = "https://status.jimmycloud.cc/api/v1/qwen/usage"
const MAX_TOKEN = 16 * 1024

// The official Token Plan overview, with this user's three preferred models
// first and the withdrawn qwen4-max-preview omitted. Discovery never enables
// a model by itself; in particular qwen3.7-plus is not a default selection.
const DOCUMENTED_MODELS = [
  "qwen4-max",
  "qwen3.8-max",
  "deepseek-v4.1-flash-1017",
  "auto",
  "qwen3.8-flash",
  "qwen3.7-max",
  "qwen3.7-plus",
  "qwen3.6-flash",
  "deepseek-v4.1-flash",
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "deepseek-v4-flash-0731",
  "glm-5.3",
  "glm-5.2",
]

const EFFORTS = {
  "qwen4-max": ["none", "low", "high", "xhigh"],
  "qwen3.8-max": ["low", "medium", "xhigh"],
  "qwen3.8-flash": ["low", "medium", "xhigh"],
  "deepseek-v4.1-flash": ["low", "high", "max"],
  "deepseek-v4.1-flash-1017": ["none", "low", "high", "max"],
  "deepseek-v4-pro": ["high", "max"],
  "deepseek-v4-pro-0813": ["low", "high", "max"],
  "deepseek-v4-flash-0731": ["low", "high", "max"],
  "glm-5.3": ["low", "high", "max"],
  "glm-5.2": ["high", "max"],
}

const TEXT_ONLY = new Set([
  "auto",
  "qwen3.7-max",
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "deepseek-v4-flash-0731",
  "glm-5.3",
  "glm-5.2",
])

const WINDOWS = [
  { field: "per1MonthPercentage", reset: "per1MonthResetTime", quota: "monthly", name: "每月" },
  { field: "per1WeekPercentage", reset: "per1WeekResetTime", quota: "weekly", name: "每周" },
  { field: "per5HourPercentage", reset: "per5HourResetTime", quota: "five_hour", name: "5 小时" },
]

class CookieProblem extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

class UpstreamProblem extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

function cleanCookie(raw) {
  let value = typeof raw === "string" ? raw.trim() : ""
  if (/^cookie\s*:/i.test(value)) value = value.replace(/^cookie\s*:/i, "").trim()
  if (!value) throw new CookieProblem("empty", "请粘贴已登录千问控制台的 Cookie 请求头")
  if (new TextEncoder().encode(value).byteLength > MAX_COOKIE) {
    throw new CookieProblem("oversized", "Cookie 内容过大")
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) {
      throw new CookieProblem("invalid", "Cookie 必须是单行可打印 ASCII，不能包含换行或控制字符")
    }
  }
  return value
}

function cleanToken(raw, label) {
  const value = typeof raw === "string" ? raw.trim() : ""
  if (!value || value.length > MAX_TOKEN || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new CookieProblem("invalid", `${label}格式无效`)
  }
  return value
}

function fingerprint(cookie) {
  return createHash("sha256").update(cookie, "utf8").digest("hex").slice(0, 16)
}

function combineSignals(signal) {
  const timeout = AbortSignal.timeout(TIMEOUT)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function limitedText(response) {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {})
        throw new UpstreamProblem("invalid", "千问返回的响应过大")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function responseJson(response, label) {
  const text = await limitedText(response)
  if (!text.trim() || text.trimStart().startsWith("<")) {
    throw new UpstreamProblem("invalid", `${label}返回了无效数据`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new UpstreamProblem("invalid", `${label}返回了无效数据`)
  }
}

function setCookieHeaders(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie()
  const joined = headers.get("set-cookie") ?? ""
  if (!joined) return []
  return joined.split(/,(?=\s*[^;,\s]+=)/).map((value) => value.trim()).filter(Boolean)
}

function cookiePairs(header) {
  const pairs = new Map()
  for (const part of header.split(";")) {
    const text = part.trim()
    const at = text.indexOf("=")
    if (at <= 0) continue
    const name = text.slice(0, at).trim()
    const value = text.slice(at + 1).trim()
    if (!name || /[\u0000-\u001f\u007f]/.test(name + value)) continue
    pairs.set(name, value)
  }
  return pairs
}

function mergedCookie(header, replies, responseHost) {
  const pairs = cookiePairs(header)
  for (const reply of replies) {
    const first = reply.split(";", 1)[0]
    const at = first.indexOf("=")
    if (at <= 0) continue
    const name = first.slice(0, at).trim()
    const value = first.slice(at + 1).trim()
    if (!name || /[\u0000-\u001f\u007f]/.test(name + value)) continue

    const attrs = Object.fromEntries(
      reply
        .split(";")
        .slice(1)
        .map((part) => part.trim().split("=", 2))
        .filter(([key]) => key)
        .map(([key, attr = ""]) => [key.toLowerCase(), attr]),
    )
    const domain = (attrs.domain ?? "").replace(/^\./, "").toLowerCase()
    if (domain && responseHost !== domain && !responseHost.endsWith("." + domain)) continue
    const expired = attrs["max-age"] === "0" || (attrs.expires && Date.parse(attrs.expires) <= Date.now())
    if (expired) pairs.delete(name)
    else pairs.set(name, value)
  }
  const value = [...pairs].map(([name, item]) => `${name}=${item}`).join("; ")
  if (new TextEncoder().encode(value).byteLength > MAX_COOKIE) {
    throw new UpstreamProblem("invalid", "千问更新后的 Cookie 过大")
  }
  return value
}

async function requestJson(fetchImpl, url, { method = "GET", cookie, body, contentType, signal }) {
  const headers = {
    Cookie: cookie,
    Accept: "application/json, text/plain, */*",
    "Cache-Control": "no-cache, no-store, max-age=0",
    Referer: CONSOLE,
    Origin: "https://platform.qianwenai.com",
    ...(contentType ? { "Content-Type": contentType } : {}),
  }
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body,
      redirect: "error",
      signal: combineSignals(signal),
    })
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError" && !String(error?.message).includes("timeout")) throw error
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new UpstreamProblem("timeout", "千问控制台请求超时")
    }
    if (error instanceof UpstreamProblem) throw error
    throw new UpstreamProblem("network", "无法连接千问控制台")
  }

  const setCookies = setCookieHeaders(response.headers)
  const host = new URL(url).hostname
  const nextCookie = mergedCookie(cookie, setCookies, host)
  const text = await limitedText(response)

  if ([301, 302, 303, 307, 308].includes(response.status)) {
    throw new UpstreamProblem("redirect", "千问返回了重定向；为安全起见已阻止")
  }
  if (response.status === 401 || response.status === 403) {
    throw new UpstreamProblem("expired", "千问官网 Cookie 已失效，请重新登录并粘贴新的 Cookie", response.status)
  }
  if (response.status === 429) {
    throw new UpstreamProblem("rate", "千问暂时限制了额度查询请求", response.status)
  }
  if (!response.ok) {
    throw new UpstreamProblem("http", `千问控制台 HTTP ${response.status}`, response.status)
  }
  if (!text.trim() || text.trimStart().startsWith("<")) {
    throw new UpstreamProblem("expired", "千问返回了登录页或空响应，请重新登录并粘贴 Cookie", response.status)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new UpstreamProblem("invalid", "千问控制台返回了无效数据")
  }
  return { json, cookie: nextCookie }
}

function businessPayload(root) {
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new UpstreamProblem("invalid", "千问返回了无法识别的额度数据")
  }
  if (root.code !== undefined && String(root.code) !== "200") {
    throw new UpstreamProblem("invalid", "千问返回了失败状态")
  }
  const outer = root.data
  const dataV2 = outer?.DataV2
  const ret = dataV2?.ret
  const result = dataV2?.data
  if (!dataV2 || !Array.isArray(ret) || typeof ret[0] !== "string" || !ret[0].startsWith("SUCCESS::")) {
    throw new UpstreamProblem("invalid", "千问返回了无法识别的额度信封")
  }
  if (!result || typeof result !== "object") {
    throw new UpstreamProblem("invalid", "千问返回了无法识别的额度信封")
  }
  if (result.success === false) throw new UpstreamProblem("invalid", "千问额度查询没有成功")
  if (result.code !== undefined && result.code !== "SUCCESS") {
    throw new UpstreamProblem("invalid", "千问额度查询没有成功")
  }
  if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
    throw new UpstreamProblem("invalid", "千问没有返回额度内容")
  }
  return result.data
}

function secToken(root) {
  const token = root?.data?.secToken
  if (typeof token !== "string" || !token.trim() || token.length > 8192) {
    throw new UpstreamProblem("invalid", "千问没有返回可用的短期查询令牌")
  }
  return token.trim()
}

function numberOr(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function resetAt(value) {
  if (value === undefined || value === null || value === "") return undefined
  const milliseconds = numberOr(value)
  if (milliseconds === null || milliseconds < 0 || milliseconds > 8_640_000_000_000_000) {
    throw new UpstreamProblem("invalid", "千问返回了无效的额度重置时间")
  }
  return new Date(milliseconds).toISOString()
}

function planTitle(spec) {
  return {
    lite: "Lite",
    essential: "Essential",
    standard: "Standard",
    pro: "Pro",
  }[String(spec).toLowerCase()] ?? (String(spec || "Token Plan"))
}

function quotaLimit(root, spec, key) {
  if (!root || typeof root !== "object" || !spec) return undefined
  const selected = root[spec] ?? root[String(spec).toLowerCase()]
  const value = numberOr(selected?.[key])
  return value !== null && value > 0 ? value : undefined
}

function count(value) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value)
}

function planFrom(usage, subscription, quota) {
  const spec = typeof subscription?.specCode === "string" ? subscription.specCode.trim() : ""
  const status = typeof subscription?.status === "string" ? subscription.status.trim() : ""
  const windows = []

  for (const def of WINDOWS) {
    if (!(def.field in usage)) continue
    const ratio = numberOr(usage[def.field])
    if (ratio === null || ratio < 0 || ratio > 1) {
      throw new UpstreamProblem("invalid", "千问返回了无效的用量比例")
    }
    const limit = quotaLimit(quota, spec, def.quota)
    const window = {
      name: def.name,
      used: ratio * 100,
      unit: "Credits",
    }
    const at = resetAt(usage[def.reset])
    if (at) window.resetsAt = at
    if (limit !== undefined) {
      const remaining = Math.max(0, (1 - ratio) * limit)
      window.display = `约剩 ${count(remaining)} / ${count(limit)} Credits`
    }
    windows.push(window)
  }

  if (!windows.length) throw new UpstreamProblem("invalid", "千问没有返回可用的 Token Plan 额度窗口")

  const untilNumber = numberOr(subscription?.endTime)
  const until = untilNumber !== null && untilNumber >= 0 && untilNumber <= 8_640_000_000_000_000
    ? new Date(untilNumber).toISOString()
    : undefined
  return {
    plan: planTitle(spec),
    status,
    ...(until ? { until } : {}),
    windows,
  }
}

async function gateway(fetchImpl, action, cookie, token, extra, signal, now) {
  const api = API_PREFIX + action
  const url = new URL(GATEWAY)
  url.search = new URLSearchParams({
    product: "sfm_bailian",
    action: "BroadScopeAspnGateway",
    api,
    _t: String(now()),
  }).toString()
  const data = {
    cornerstoneParam: {
      domain: "platform.qianwenai.com",
      consoleSite: "QIANWENAI",
      console: "ONE_CONSOLE",
      xsp_lang: "zh-CN",
      protocol: "V2",
      productCode: "p_efm",
    },
    ...extra,
  }
  const form = new URLSearchParams({
    product: "sfm_bailian",
    action: "BroadScopeAspnGateway",
    sec_token: token,
    region: "cn-beijing",
    params: JSON.stringify({ Api: api, Data: data, V: "1.0" }),
    api,
  })
  const response = await requestJson(fetchImpl, url, {
    method: "POST",
    cookie,
    body: form,
    contentType: "application/x-www-form-urlencoded",
    signal,
  })
  return { payload: businessPayload(response.json), cookie: response.cookie }
}

async function optionalGateway(fetchImpl, action, cookie, token, extra, signal, now) {
  try {
    return await gateway(fetchImpl, action, cookie, token, extra, signal, now)
  } catch (error) {
    if (error?.code === "expired") throw error
    return null
  }
}

async function readPlan(fetchImpl, rawCookie, signal, now) {
  let cookie = cleanCookie(rawCookie)
  const info = await requestJson(fetchImpl, USER_INFO, { cookie, signal })
  cookie = info.cookie
  const token = secToken(info.json)

  const usage = await gateway(fetchImpl, "usage", cookie, token, {}, signal, now)
  cookie = usage.cookie
  const subscription = await optionalGateway(
    fetchImpl,
    "subscription",
    cookie,
    token,
    { commodityCode: "sfm_tokenplansolo_public_cn" },
    signal,
    now,
  )
  if (subscription) cookie = subscription.cookie
  const quota = await optionalGateway(fetchImpl, "quota-config", cookie, token, {}, signal, now)
  if (quota) cookie = quota.cookie

  return {
    ...planFrom(usage.payload, subscription?.payload, quota?.payload),
    cookie,
  }
}

function apiAccount(auth) {
  return auth?.type === "api" && typeof auth.key === "string" && auth.key.trim() &&
    auth.metadata?.source !== "console-cookie" && !auth.metadata?.cookie
}

function fallbackToken(auth) {
  const value = auth?.metadata?.fallbackToken
  return typeof value === "string" && value.trim() ? value.trim() : ""
}

function modelName(id) {
  return id.replace(/(^|[-_.])([a-z0-9])/gi, (_match, separator, letter) => `${separator ? " " : ""}${letter.toUpperCase()}`)
}

// models.dev's Alibaba Token Plan catalog at verification time. These limits
// supplement /models, whose rows carry only ids. No live-account data here.
const MODEL_INFO = {
  "qwen4-max": { name: "Qwen4 Max", output: 262144, inputs: ["text", "image", "video", "pdf"] },
  "qwen3.8-max": { name: "Qwen3.8 Max", output: 131072, inputs: ["text", "image", "video", "pdf"] },
  "qwen3.8-flash": { name: "Qwen3.8 Flash", output: 131072, inputs: ["text", "image", "video"] },
  "qwen3.7-max": { name: "Qwen3.7 Max", output: 131072, inputs: ["text"] },
  "qwen3.7-plus": { name: "Qwen3.7 Plus", output: 65536, inputs: ["text", "image", "video"] },
  "qwen3.6-flash": { name: "Qwen3.6 Flash", output: 65536, inputs: ["text", "image", "video"] },
  "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash", output: 384000, inputs: ["text", "image"] },
  "deepseek-v4.1-flash-1017": { name: "DeepSeek V4.1 Flash 1017", output: 384000, inputs: ["text", "image"] },
  "deepseek-v4-pro": { name: "DeepSeek V4 Pro", output: 384000, inputs: ["text"] },
  "deepseek-v4-pro-0813": { name: "DeepSeek V4 Pro 0813", output: 384000, inputs: ["text"] },
  "deepseek-v4-flash-0731": { name: "DeepSeek V4 Flash 0731", output: 384000, inputs: ["text"] },
  "glm-5.3": { name: "GLM-5.3", output: 131072, inputs: ["text"] },
  "glm-5.2": { name: "GLM-5.2", output: 131072, inputs: ["text"] },
}

function modelRow(id, { internal = false } = {}) {
  const efforts = EFFORTS[id] ?? []
  const image = !TEXT_ONLY.has(id)
  const npm = "@ai-sdk/openai-compatible"
  const known = MODEL_INFO[id] ?? {}
  const inputs = known.inputs ?? (image ? ["text", "image"] : ["text"])
  const reasoning = known.inputs ? true : efforts.length > 0
  const base = {
    id,
    name: known.name ?? modelName(id),
    reasoning,
    tool_call: true,
    attachment: image,
    limit: { context: known.context ?? 1_000_000, output: known.output ?? 0 },
    modalities: { input: inputs, output: ["text"] },
    ...(efforts.length ? { variants: Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }])) } : {}),
    api: { id, url: MODEL_BASE, npm },
    // The current account accepts `auto` on Chat but its Messages request
    // returned Workspace access denied. Don't advertise that failed route.
    ...(id === "auto" ? {} : { also: ["@ai-sdk/anthropic"] }),
  }
  if (!internal) return base
  return {
    ...base,
    api: { id, url: MODEL_BASE, npm },
    status: "active",
    headers: {},
    options: {},
    capabilities: {
      temperature: true,
      reasoning,
      attachment: inputs.length > 1,
      toolcall: true,
      input: { text: true, image: inputs.includes("image"), audio: false, video: inputs.includes("video"), pdf: inputs.includes("pdf") },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: reasoning,
    },
  }
}

function modelRows(ids, options) {
  return Object.fromEntries(ids.map((id) => [id, modelRow(id, options)]))
}

async function listModels(fetchImpl, auth, signal) {
  if (!apiAccount(auth)) return null
  let response
  try {
    response = await fetchImpl(`${MODEL_BASE}/models`, {
      headers: { Authorization: `Bearer ${auth.key.trim()}`, Accept: "application/json" },
      redirect: "error",
      signal: combineSignals(signal),
    })
  } catch {
    return null
  }
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error(`千问拒绝了这枚 API Key（HTTP ${response.status}），请重新登录`), { signIn: "expired" })
  }
  if (!response.ok) return null
  let body
  try {
    body = await responseJson(response, "千问模型列表")
  } catch {
    throw new Error("千问没有返回有效的模型列表")
  }
  if (!Array.isArray(body?.data) || body.data.some((model) => typeof model?.id !== "string" || !model.id.trim())) {
    throw new Error("千问没有返回有效的模型列表")
  }
  // /models also names image, audio and video models. This provider declares
  // only chat models; it never sends a media model through a chat endpoint.
  const ids = body.data.map((model) => model.id.trim())
  return modelRows(DOCUMENTED_MODELS.filter((id) => ids.includes(id)), { internal: true })
}

function finite(value, label, { positive = false } = {}) {
  const number = numberOr(value)
  if (number === null || number < 0 || positive && number <= 0) {
    throw new UpstreamProblem("invalid", `后备接口的${label}无效`)
  }
  return number
}

function isoTime(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new UpstreamProblem("invalid", `后备接口没有${label}`)
  const time = Date.parse(value)
  if (!Number.isFinite(time)) throw new UpstreamProblem("invalid", `后备接口的${label}无效`)
  return new Date(time).toISOString()
}

async function readFallback(fetchImpl, rawToken, signal, now) {
  let token
  try {
    token = cleanToken(rawToken, "后备只读令牌")
  } catch {
    return null
  }
  let response
  try {
    response = await fetchImpl(FALLBACK_USAGE, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: combineSignals(signal),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new UpstreamProblem("fallback", "官网 Cookie 和后备接口暂时都不可用")
  }
  if (response.status === 401 || response.status === 403) {
    throw new UpstreamProblem("fallback", "官网 Cookie 已失效，后备只读令牌也被拒绝，请更新授权")
  }
  if (!response.ok) throw new UpstreamProblem("fallback", `官网 Cookie 已失效，后备接口返回 HTTP ${response.status}`)
  const body = await responseJson(response, "后备接口")
  const usage = body?.data ?? body
  if (!usage || typeof usage !== "object" || Array.isArray(usage) || usage.sync_status !== "ok" || usage.stale !== false) {
    throw new UpstreamProblem("fallback", "后备接口的数据已过期或同步异常，未作为实时额度显示")
  }
  const total = finite(usage.monthly_limit, "月总额度", { positive: true })
  const used = finite(usage.used_credits, "已用 Credits")
  const remaining = finite(usage.remaining_credits, "剩余 Credits")
  const percent = finite(usage.remaining_percent, "剩余百分比")
  if (used > total || remaining > total || percent > 100 || Math.abs(used + remaining - total) > Math.max(0.01, total * 0.000001)) {
    throw new UpstreamProblem("fallback", "后备接口的 Credits 数值互相不一致")
  }
  if (Math.abs(remaining / total * 100 - percent) > 0.01) {
    throw new UpstreamProblem("fallback", "后备接口的剩余百分比与 Credits 不一致")
  }
  const observed = Date.parse(isoTime(usage.observed_at, "观测时间"))
  if (observed > now() + 5 * 60_000 || now() - observed > 35 * 60_000) {
    throw new UpstreamProblem("fallback", "后备接口的数据不是近期观测值，未作为实时额度显示")
  }
  const plan = typeof usage.plan === "string" && usage.plan.trim() ? usage.plan.trim() : "Token Plan"
  const window = {
    name: "每月",
    used: 100 - percent,
    unit: "Credits",
    display: `剩 ${count(remaining)} / ${count(total)} Credits`,
    resetsAt: isoTime(usage.reset_at, "重置时间"),
  }
  const windows = [window]
  for (const item of Array.isArray(usage.token_usage?.days) ? usage.token_usage.days : []) {
    if (!item || typeof item !== "object" || item.date !== new Date(now()).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" })) continue
    const tokens = finite(item.total_tokens, "今日 Tokens")
    windows.push({ name: "今日 Tokens", display: `${count(tokens)} Tokens`, aside: true })
  }
  return {
    plan,
    windows,
    source: "后备只读接口",
    ...(typeof usage.expires_at === "string" && usage.expires_at ? { until: isoTime(usage.expires_at, "套餐到期时间") } : {}),
  }
}

function failure(error) {
  const known = {
    empty: "请粘贴已登录千问控制台的 Cookie 请求头",
    invalid: error?.message || "千问返回了无法识别的数据",
    oversized: "Cookie 或千问响应内容过大",
    expired: "千问官网 Cookie 已失效，请重新登录并粘贴新的 Cookie",
    rate: "千问暂时限制了额度查询请求，稍后再试",
    network: "无法连接千问控制台",
    timeout: "千问控制台请求超时",
    redirect: "千问返回了重定向；为安全起见已阻止",
    http: error?.message || "千问控制台请求失败",
    fallback: error?.message || "官网 Cookie 和后备接口暂时都不可用",
  }
  if (error?.code === "invalid" && error.message === "千问没有返回可用的短期查询令牌") {
    known.invalid = "千问官网会话未被接受，请重新登录控制台并粘贴新的 Cookie"
  }
  return {
    error: known[error?.code] ?? "千问额度读取失败",
    fallback: error?.code === "fallback",
    ...(error?.code === "expired" || error?.code === "invalid" && known.invalid === "千问官网会话未被接受，请重新登录控制台并粘贴新的 Cookie" ? { signIn: "expired" } : { signIn: "kept" }),
  }
}

function cacheKey(cookie) {
  return fingerprint(cookie)
}

function actions() {
  return [{ id: "open-console", label: "打开千问控制台" }]
}

export async function QwenTokenPlanCookiePlugin({ client } = {}, options = {}) {
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : (...args) => globalThis.fetch(...args)
  const now = typeof options.now === "function" ? options.now : () => Date.now()
  const usageCache = new Map()
  const log = (message) => {
    try {
      client?.app?.log?.({ body: { service: PROVIDER, level: "info", message } })
    } catch {}
  }

  async function authorize(inputs, { signal } = {}) {
    try {
      const result = await readPlan(fetchImpl, inputs?.cookie, signal, now)
      const key = `qwen-token-plan-cookie-${fingerprint(result.cookie)}`
      usageCache.set(cacheKey(result.cookie), { at: now(), value: result })
      const token = inputs?.fallbackToken?.trim()
      if (token) {
        cleanToken(token, "后备只读令牌")
        await readFallback(fetchImpl, token, signal, now)
      }
      log(`Token Plan usage verified: ${result.plan}, ${result.windows.length} window(s)`)
      return {
        type: "success",
        key,
        accountId: `千问 Token Plan · ${result.plan}`,
        username: `千问 Token Plan · ${result.plan}`,
        metadata: {
          cookie: result.cookie,
          email: `千问 Token Plan · ${result.plan}`,
          source: "console-cookie",
          plan: result.plan,
          updatedAt: new Date(now()).toISOString(),
          ...(token ? { fallbackToken: token } : {}),
        },
      }
    } catch (error) {
      return { type: "failed", error: failure(error).error }
    }
  }

  const auth = {
    provider: PROVIDER,
    // This account is usage-only. Models have a separate auth hook below:
    // magpie lists the first account's models provider-wide, so mixing a
    // Cookie account first and a model key second would list 0 models.
    single: false,
    async loader(getAuth) {
      return {}
    },
    methods: [
      {
        type: "api",
        label: "千问官网 Cookie（额度主查询，可选后备接口）",
        keyless: true,
        placeholder: "Cookie: …",
        prompts: [
          {
            type: "password",
            key: "cookie",
            message: "Safari/Chrome 打开千问 Token Plan 用量页，开发者工具 Network → 刷新 → 任一同域请求 → Request Headers → 复制 Cookie 整行",
            placeholder: "a=…; b=…",
            validate(value) {
              try {
                cleanCookie(value)
                return undefined
              } catch (error) {
                return error?.message || "Cookie 无效"
              }
            },
          },
          {
            type: "password",
            key: "fallbackToken",
            message: "可选：插件作者的配套只读额度服务（status.jimmycloud.cc，约 30 分钟更新）；请粘贴该服务单独提供的只读令牌，仅在官网 Cookie 查询失败时使用。不是千问 Cookie；后者绝不会发送到这里",
            placeholder: "留空则不启用后备",
            required: false,
            validate(value) {
              if (!value?.trim()) return undefined
              try {
                cleanToken(value, "后备只读令牌")
                return undefined
              } catch (error) {
                return error?.message || "后备只读令牌无效"
              }
            },
          },
        ],
        authorize,
      },
    ],
    async usage(getAuth) {
      const current = await getAuth()
      if (apiAccount(current)) {
        try {
          const models = await listModels(fetchImpl, current)
          return {
            plan: "Token Plan · API Key",
            user: "模型 Key（额度请添加 Cookie 账号）",
            windows: [{ name: "可用模型", display: models ? `${Object.keys(models).length} 个文本模型` : "目录暂未刷新", aside: true }],
            signIn: "renewed",
            actions: actions(),
          }
        } catch (error) {
          return { error: error?.message || "千问 API Key 校验失败", signIn: error?.signIn === "expired" ? "expired" : "kept", windows: [], actions: actions() }
        }
      }
      const raw = current?.metadata?.cookie
      if (current?.type !== "api" || !raw) {
        return { error: "还没有粘贴千问官网 Cookie", signIn: "expired", actions: actions() }
      }
      let cookie
      try {
        cookie = cleanCookie(raw)
      } catch (error) {
        return { ...failure(error), actions: actions() }
      }
      const hit = usageCache.get(cacheKey(cookie))
      if (hit && now() - hit.at < USAGE_TTL) {
        const value = hit.value
        return {
          plan: value.plan,
          ...(value.until ? { until: value.until } : {}),
          windows: value.windows,
          user: "官网 Cookie",
          signIn: "renewed",
          actions: actions(),
        }
      }

      try {
        const result = await readPlan(fetchImpl, cookie, undefined, now)
        usageCache.set(cacheKey(result.cookie), { at: now(), value: result })
        if (result.cookie !== cookie && client?.auth?.set) {
          const latest = await getAuth()
          if (latest?.metadata?.cookie === raw) {
            await client.auth.set({
              path: { id: PROVIDER },
              body: {
                ...latest,
                metadata: {
                  ...latest.metadata,
                  cookie: result.cookie,
                  email: `千问 Token Plan · ${result.plan}`,
                  source: "console-cookie",
                  plan: result.plan,
                  updatedAt: new Date(now()).toISOString(),
                  ...(fallbackToken(current) ? { fallbackToken: fallbackToken(current) } : {}),
                },
              },
            }).catch(() => {})
          }
        }
        log(`Token Plan usage read: ${result.plan}, ${result.windows.length} window(s)`)
        return {
          plan: result.plan,
          ...(result.until ? { until: result.until } : {}),
          windows: result.windows,
          user: "官网 Cookie",
          signIn: "renewed",
          actions: actions(),
        }
      } catch (error) {
        if (fallbackToken(current)) {
          try {
            const result = await readFallback(fetchImpl, fallbackToken(current), undefined, now)
            log("Token Plan usage read from the read-only fallback after the console Cookie failed")
            return {
              ...result,
              error: `${failure(error).error}；当前显示后备只读接口的近期数据`,
              user: result.source,
              signIn: "expired",
              actions: actions(),
            }
          } catch (fallbackError) {
            log("Token Plan usage failed on both the console Cookie and the read-only fallback")
            return { error: fallbackError?.message || "官网 Cookie 和后备接口暂时都不可用", signIn: "expired", actions: actions() }
          }
        }
        log(`Token Plan usage failed: ${error?.code || "unknown"}`)
        return { ...failure(error), actions: actions() }
      }
    },
    async action(_getAuth, _provider, { id } = {}) {
      if (id === "open-console") return { url: CONSOLE }
      return { message: "未知操作" }
    },
  }

  return {
    async config(config) {
      config.provider ??= {}
      // Remove the old experimental combined-entry declaration if present.
      // A model npm/api here would turn a read-only Cookie into a routable
      // credential when magpie merges the package's provider configs.
      const existing = { ...(config.provider[PROVIDER] ?? {}) }
      delete existing.npm
      delete existing.api
      delete existing.models
      config.provider[PROVIDER] = {
        ...existing,
        name: PROVIDER_NAME,
        models: {},
      }
    },
    auth,
  }
}

// A separate model entry within the same package, not another installation.
// It owns no Cookie or fallback token, and cannot read the usage account.
export async function QwenTokenPlanAPIPlugin({ client } = {}, options = {}) {
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : (...args) => globalThis.fetch(...args)
  return {
    async config(config) {
      config.provider ??= {}
      config.provider[MODEL_PROVIDER] = {
        ...(config.provider[MODEL_PROVIDER] ?? {}),
        name: MODEL_PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: MODEL_BASE,
        // models.dev has this catalog under alibaba-token-plan-cn, but
        // magpie's plugin host doesn't map a provider's `catalog` field.
        // Carry the verified public metadata explicitly for both hosts.
        models: modelRows(DOCUMENTED_MODELS),
      }
    },
    auth: {
      provider: MODEL_PROVIDER,
      single: false,
      methods: [{
        type: "api",
        label: "千问 Token Plan API Key（模型请求）",
        placeholder: "sk-sp-…",
        prompts: [{
          type: "password",
          key: "apiKey",
          message: "千问 Token Plan 的专属 API Key（sk-sp-…），只发送到千问官方 API",
          placeholder: "sk-sp-…",
          validate(value) {
            try {
              cleanToken(value, "千问 Token Plan API Key")
              return undefined
            } catch (error) {
              return error?.message || "API Key 无效"
            }
          },
        }],
        async authorize(inputs, { signal } = {}) {
          let key
          try {
            key = cleanToken(inputs?.apiKey, "千问 Token Plan API Key")
            const models = await listModels(fetchImpl, { type: "api", key }, signal)
            if (!models || !Object.keys(models).length) {
              return { type: "failed", error: "千问模型列表暂时不可用，API Key 未保存，请稍后重试" }
            }
            return {
              type: "success",
              key,
              accountId: "千问 Token Plan · API Key",
              username: "千问 Token Plan · API Key",
              metadata: { source: "token-plan-api-key" },
            }
          } catch (error) {
            return { type: "failed", error: error?.message || "千问 API Key 校验失败" }
          }
        },
      }],
      async loader(getAuth) {
        const account = await getAuth()
        if (!apiAccount(account)) return {}
        return {
          baseURL: MODEL_BASE,
          apiKey: account.key.trim(),
          async fetch(input, init) {
            const request = new Request(input, init)
            const url = new URL(request.url)
            // magpie applies the loader's base to both protocols. Only its
            // official Messages paths move; everything else, including an
            // off-host URL, goes to the normal fetch unchanged. The host
            // never adds this key to a different origin. redirect:error
            // prevents an upstream redirect from forwarding it either.
            if (url.origin === new URL(MODEL_BASE).origin &&
                (url.pathname === "/compatible-mode/v1/messages" || url.pathname === "/compatible-mode/v1/messages/count_tokens")) {
              url.href = ANTHROPIC_BASE + url.pathname.slice("/compatible-mode/v1".length) + url.search
            }
            const forwarded = new Request(url, request)
            return fetchImpl(forwarded, { redirect: "error", signal: forwarded.signal })
          },
        }
      },
      async usage(getAuth) {
        const account = await getAuth()
        if (!apiAccount(account)) return { error: "请添加千问 Token Plan API Key", signIn: "expired", windows: [] }
        try {
          const models = await listModels(fetchImpl, account)
          return {
            plan: "Token Plan · API Key",
            user: "模型 Key（额度在 Qwen Token Plan (Cookie)）",
            windows: [{ name: "可用模型", display: models ? `${Object.keys(models).length} 个文本模型` : "目录暂未刷新", aside: true }],
            signIn: "renewed",
            actions: actions(),
          }
        } catch (error) {
          return { error: error?.message || "千问 API Key 校验失败", signIn: error?.signIn === "expired" ? "expired" : "kept", windows: [], actions: actions() }
        }
      },
      async action(_getAuth, _provider, { id } = {}) {
        if (id === "open-console") return { url: CONSOLE }
        return { message: "未知操作" }
      },
    },
    provider: {
      id: MODEL_PROVIDER,
      async models(provider, { auth: account, signal } = {}) {
        if (!account) return modelRows(DOCUMENTED_MODELS, { internal: true })
        const live = await listModels(fetchImpl, account, signal)
        if (live) return live
        return provider?.models ?? modelRows(DOCUMENTED_MODELS, { internal: true })
      },
    },
  }
}
