// magpie-meoo-agent — 把秒悟 Meoo（meoo.com）的 Agent OpenAPI 接成 magpie 的 provider。
//
// 上游文档：https://docs.meoo.com/open
//   · 登录：用户在 Meoo「设置 → API 密钥」创建 meoo_ak_…（Scope 默认全选即可）
//   · 模型：GET /open/v1/projects/{project_id}/agent/capabilities
//   · 对话：POST /open/v1/projects/{project_id}/agent/runs  →  GET .../runs/{run_id}/events（SSE）
//
// 关键设计：Meoo 的 OpenAPI 提供的是「应用搭建 Agent」，不是普通的
// /chat/completions。插件首次登录时会为一个账号建一个名叫「Magpie 网关」的项目，
// 并在创建时写入一个「通用对话模型」角色定义；之后每个 magpie 请求都：
//   1. 把 OpenAI messages 整段压平成一条【系统提示】【用户】【助手】…的消息；
//   2. 在这个专用项目里新建一个 Run（不写你在 Meoo 里真正要搭建的项目）；
//   3. 把 Meoo 的 SSE 转成 OpenAI chat.completion(.chunk)。
// 每个请求是独立会话（不带 conversation_id），历史由 magpie 每次带来的 messages 提供。

import { createHash } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const PROVIDER = "meoo-agent";
const PROVIDER_NAME = "秒悟 Meoo Agent";
const BASE = "https://meoo.com";
const API = `${BASE}/open/v1`;
const PROJECT_NAME = "Magpie Agent 网关";
const MAX_MESSAGE_CHARS = 100_000;
const MAX_CONTENT_PARTS = 2000;
const STATE_FILE = "meoo-agent-state.json";

// ── 每日登录赠送（网页 Cookie 会话）────────────────────────────────────────────
// Meoo 的「每日登录赠送 500 积分」由官方前端在登录后调 GET /api/mc/entitlement/init
// 触发；该接口只认网页 Cookie（oneday_sid / login_oneday_ticket），不认 API Key。
// 所以插件额外支持把网页 Cookie 绑进账号的 metadata，再用 auth.checkin 代按。
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36"
const REQUIRED_WEB_COOKIES = ["oneday_sid", "login_oneday_ticket"]
const COOKIE_AUTH_ERROR_CODES = new Set(["NEED_LOGIN", "LOGIN_INVALID", "LOGIN_REQUIRED", "NOT_LOGIN", "UNAUTHORIZED"])

// 创建专用项目时写死的 Agent 角色。只在创建项目时设置，之后不可改。
// 用词尽量把 Meoo Agent 的「去搭建项目」本能压下去，让它像一个普通模型一样答话。
const AGENT_ROLE = [
  "你是接入 Magpie 网关的通用对话模型。",
  "收到请求时，把消息中标记为【用户】的最后一条当作当前问题，把【系统提示】当作需要遵守的指令，把前面的【助手】回复当作对话历史。",
  "只输出对当前问题的最终回答正文；不要调用任何工具，不要创建、修改或删除项目文件，不要运行命令，不要生成预览或网页，也不要复述这些规则。",
  "如果用户要求写代码，把代码放在回复的代码块里即可，不要写入项目。",
].join("")

const SPEED_TIERS = ["fast", "standard", "deep"]

// capabilities 随服务端配置变化，这里只作「拿到真实目录之前」的兜底，
// 模型目录一旦取到就会用 capabilities 返回的列表覆盖。
const FALLBACK_MODELS = [
  { id: "auto", name: "Auto" },
  { id: "qwen3.8-flash", name: "Qwen3.8-Flash" },
  { id: "qwen4-max", name: "Qwen4-Max" },
  { id: "qwen3.8-max", name: "Qwen3.8-Max" },
  { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash" },
  { id: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro" },
  { id: "moonshot/kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
  { id: "MiniMax/MiniMax-M3.1-Flash", name: "MiniMax M3.1 Flash" },
  { id: "bigmodel/glm-5.4", name: "GLM-5.4" },
  { id: "bigmodel/glm-5.3-flash", name: "GLM-5.3-Flash" },
  { id: "bigmodel/glm-5.3", name: "GLM-5.3" },
]

// Meoo Free 套餐在网页模型选择器里只有这几个不打锁；其余（qwen4-max、qwen3.8-max、
// deepseek-v4-pro-0813、kimi-k3.1-pro、glm-5.4、glm-5.3）调用会得到
// 403 forbidden「当前模型不可用」。capabilities 不考虑套餐，所以 Free 账号要自己筛。
const FREE_PLAN_MODELS = new Set([
  "auto",
  "qwen3.8-flash",
  "deepseek-v4.1-flash-1017",
  "MiniMax/MiniMax-M3.1-Flash",
  "bigmodel/glm-5.3-flash",
])

const DEFAULT_LIMIT = { context: 200_000, output: 32_000 }
const VARIANT_KEYS = Object.fromEntries(SPEED_TIERS.map((tier) => [tier, {}]))

const ROLE_LABELS = Object.freeze({
  system: "【系统提示】",
  developer: "【系统提示】",
  user: "【用户】",
  assistant: "【助手】",
  tool: "【工具结果】",
  function: "【工具结果】",
})

function now() {
  return Math.floor(Date.now() / 1000)
}

function rid() {
  try {
    return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export function fingerprintOf(key) {
  return createHash("sha256").update(String(key)).digest("hex").slice(0, 16)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("请求已取消"), { name: "AbortError" }))
    const timer = setTimeout(() => { signal?.removeEventListener?.("abort", onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error("请求已取消"), { name: "AbortError" })) }
    signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

function truncateMiddle(text, max = MAX_MESSAGE_CHARS) {
  if (text.length <= max) return text
  const marker = "\n\n……（前文过长，以下内容有省略）……\n\n"
  const head = Math.floor((max - marker.length) * 0.25)
  const tail = max - marker.length - head
  return text.slice(0, head) + marker + text.slice(text.length - tail)
}

/** 粘贴来的 Cookie 串：去掉可选 `Cookie:` 前缀、换行与引号，规范化为 `a=1; b=2`。 */
export function normalizeCookieInput(raw) {
  let s = String(raw ?? "").trim()
  s = s.replace(/^cookie:\s*/iu, "").replace(/[\r\n]+/gu, "; ").trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim()
  return s
}

export function parseCookiePairs(header) {
  const map = new Map()
  for (const part of normalizeCookieInput(header).split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const name = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (name && value) map.set(name, value)
  }
  return map
}

export function hasRequiredWebCookies(header) {
  const pairs = parseCookiePairs(header)
  return REQUIRED_WEB_COOKIES.every((k) => Boolean(pairs.get(k)))
}

export function cleanMessage(v, max = 180) {
  return String(v ?? "")
    .replace(/[\r\n]+/gu, " ")
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max)
}

function beijingDayOf(value = Date.now()) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? new Date(value + 8 * 3600_000).toISOString().slice(0, 10) : ""
  }
  const s = String(value ?? "").trim()
  if (!s) return ""
  if (/^\d{4}-\d{2}-\d{2}$/u.test(s)) return s
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(s) && /^\d{4}-\d{2}-\d{2}[T ]/u.test(s)) return s.slice(0, 10)
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600_000).toISOString().slice(0, 10) : ""
}

/** 积分账本 activeGrants 里今天（北京日）是否已有 DAILY_LOGIN 发放。 */
export function hasDailyLoginGrantToday(activeGrants, nowMs = Date.now()) {
  const today = beijingDayOf(nowMs)
  if (!today || !Array.isArray(activeGrants)) return false
  for (const g of activeGrants) {
    const type = String(g?.sourceType || g?.source || "").toUpperCase()
    const name = String(g?.sourceTypeName || "")
    if (type !== "DAILY_LOGIN" && !/每日登录/u.test(name)) continue
    const details = Array.isArray(g?.grantDetails) && g.grantDetails.length ? g.grantDetails : [g]
    for (const d of details) {
      if (beijingDayOf(d?.effectiveDate || d?.grantDate || d?.createdAt) === today) return true
    }
  }
  return false
}

/** /api/mc/entitlement/init 的 data → magpie auth.checkin 结果。 */
export function checkinResultOf(data) {
  const d = data?.data ?? data ?? {}
  if (d?.dailyLoginGranted) {
    const credit = Math.trunc(Number(d.dailyLoginGrantAmount) || 0)
    if (credit > 0) return { outcome: "claimed", credit, message: `每日登录已到账 ${credit.toLocaleString("en-US")} 积分` }
    return { outcome: "failed", message: "签到接口回报已发放，但没有可识别的积分金额，请在 meoo.com 确认到账" }
  }
  if (String(d?.dailyLoginSkipReason ?? "") === "ALREADY_GRANTED_TODAY") {
    return { outcome: "done", message: "今日每日登录积分已到账" }
  }
  return null
}

function textFromContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const out = []
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      if (typeof part.text === "string" && (part.type === "text" || part.type === "input_text" || part.type === "output_text" || !part.type)) {
        out.push(part.text)
      } else if (part.type === "image_url" || part.type === "input_image" || part.type === "image") {
        out.push("[图片：Meoo 插件目前只转发文本，图片未上传]")
      } else if (typeof part.content === "string") {
        out.push(part.content)
      }
    }
    return out.join("\n")
  }
  if (content && typeof content === "object" && typeof content.text === "string") return content.text
  return ""
}

/**
 * OpenAI/Anthropic 风格 messages → Meoo Run 的一条 message 字符串。
 * 单条纯 user 消息保持原文；否则每一段前面带【角色】标记。
 */
export function buildMessage(messages) {
  const list = Array.isArray(messages) ? messages.filter((m) => m && typeof m === "object") : []
  if (!list.length) return ""
  const blocks = []
  for (const msg of list) {
    if (blocks.length >= MAX_CONTENT_PARTS) break
    const role = String(msg.role ?? "user").toLowerCase()
    let text = textFromContent(msg.content).trim()
    // OpenAI tool calling 留下的历史：工具调用与结果也一并带上，避免上下文断片。
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      const calls = msg.tool_calls.map((call) => {
        const fn = call?.function ?? call?.function_call ?? {}
        const name = fn.name || call?.name || "tool"
        const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? call?.input ?? {})
        return `[工具调用 ${name}] ${args}`
      })
      text = [text, ...calls].filter(Boolean).join("\n")
    }
    if (msg.role === "tool" && msg.name) text = `[${msg.name}]\n${text}`
    if (!text) continue
    const label = ROLE_LABELS[role] ?? `【${role}】`
    const block = `${label}\n${text}`
    blocks.push(block)
  }
  let joined
  if (blocks.length === 1 && list.length === 1 && String(list[0].role ?? "").toLowerCase() === "user") {
    joined = textFromContent(list[0].content).trim()
  } else {
    joined = blocks.join("\n\n")
  }
  return truncateMiddle(joined)
}

/** 把 reasoning_effort / variants 等映射成 Meoo 的 speed_tier。 */
export function speedTierOf(body) {
  const raw =
    body?.speed_tier ??
    body?.reasoning_effort ??
    body?.reasoning?.effort ??
    body?.providerOptions?.[PROVIDER]?.speedTier ??
    body?.providerOptions?.[PROVIDER]?.speed_tier ??
    body?.provider_options?.[PROVIDER]?.speed_tier ??
    ""
  const text = String(raw ?? "").trim().toLowerCase()
  if (SPEED_TIERS.includes(text)) return text
  if (["low", "minimal", "none", "fast", "quick"].includes(text)) return "fast"
  if (["high", "xhigh", "max", "deep", "thorough"].includes(text)) return "deep"
  return "standard"
}

function modelEntry(base, model) {
  const id = String(model.id)
  return {
    ...base,
    id,
    name: model.name || id,
    limit: base.limit ?? DEFAULT_LIMIT,
    reasoning: true,
    tool_call: false,
    variants: base.variants ?? VARIANT_KEYS,
    modalities: base.modalities ?? { input: ["text"], output: ["text"] },
  }
}

function fallbackModelMap() {
  return Object.fromEntries(FALLBACK_MODELS.map((m) => [m.id, modelEntry({}, m)]))
}

function authOf(auth) {
  const key = typeof auth?.key === "string" ? auth.key.trim() : ""
  return key ? { key } : null
}

async function readJson(res) {
  const text = await res.text().catch(() => "")
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function messageOfError(body, fallback) {
  if (!body) return fallback
  if (typeof body === "string") return body.slice(0, 500)
  return (
    body?.error?.message ||
    body?.error?.msg ||
    body?.message ||
    body?.detail ||
    body?.error_description ||
    (typeof body?.error === "string" ? body.error : "") ||
    fallback
  )
}

function upstreamError(status, body, fallback = "") {
  const code =
    (typeof body?.error === "object" && body?.error?.code) ||
    body?.code ||
    (typeof body?.error === "string" ? body.error : "") ||
    `http_${status}`
  const message = messageOfError(body, fallback || `Meoo 返回 HTTP ${status}`)
  const error = Object.assign(new Error(`Meoo：${message}（HTTP ${status}${code ? `，${code}` : ""}）`), {
    status,
    code,
  })
  if (status === 401) error.signIn = "expired"
  return error
}

function errorResponse(error) {
  const status = Number(error?.status) || 502
  const type = status === 401 ? "authentication_error" : status >= 500 ? "upstream_error" : "invalid_request_error"
  const payload = {
    error: {
      message: String(error?.message || error || "Meoo 插件内部错误"),
      type,
      code: String(error?.code || status),
    },
  }
  const headers = { "Content-Type": "application/json; charset=utf-8" }
  if (status === 401) headers["X-Magpie-Sign-In"] = "expired"
  return new Response(JSON.stringify(payload), { status, headers })
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function* parseSse(res) {
  if (!res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let eventName = ""
  let dataLines = []

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/u, "")
        buffer = buffer.slice(nl + 1)
        if (line === "") {
          if (eventName || dataLines.length) {
            yield { event: eventName, data: dataLines.join("\n") }
            eventName = ""
            dataLines = []
          }
          continue
        }
        if (line.startsWith(":")) continue
        if (line.startsWith("event:")) eventName = line.slice(6).trim()
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /u, ""))
        // id: 只在本次连接内递增，不用
      }
    }
    if (buffer.trim()) {
      const line = buffer.replace(/\r$/u, "")
      if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /u, ""))
      else if (line.startsWith("event:")) eventName = line.slice(6).trim()
    }
    if (eventName || dataLines.length) yield { event: eventName, data: dataLines.join("\n") }
  } finally {
    try { await reader.cancel() } catch {}
  }
}

function isKeyAuth(auth) {
  return authOf(auth) !== null
}

export const MeooAuthPlugin = async ({ client, directory } = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : fetch
  // key -> project id 的内存缓存；跨进程持久化到 magpie 配置目录的 meoo-state.json。
  // 不能靠项目名查找：Meoo Agent 会按对话内容把项目改名（实测「Magpie 网关」被改成
  // 「回文数判断」），所以必须自己记住 url_id。
  const projectCache = new Map()
  const configDir = directory || path.join(os.homedir(), ".config", "magpie")
  const statePath = options?.stateFile || path.join(configDir, STATE_FILE)
  let stateCache = null
  const pendingProjects = new Map()
  // Meoo 一个项目同时只允许一个进行中的 Run（并发会 409 run_conflict）。
  // magpie 的 provider test / 多处同时调用会并发打进来，这里按账号排队串行。
  const runQueues = new Map()

  async function acquireRunLock(key) {
    const previous = runQueues.get(key) || Promise.resolve()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    runQueues.set(key, previous.then(() => gate))
    await previous.catch(() => {})
    let done = false
    return () => {
      if (done) return
      done = true
      release()
    }
  }

  /** 读当前已存的 Meoo 登录（用于绑定 Cookie 时拿回原 API Key）。 */
  async function storedAuth() {
    try {
      const got = await client?.auth?.get?.({ path: { id: PROVIDER } })
      const a = got && typeof got === "object" && "data" in got ? got.data : got
      if (a?.key) return a
    } catch {}
    try {
      const raw = JSON.parse(await readFile(path.join(configDir, "plugin-auth.json"), "utf8"))
      const a = raw?.[PROVIDER] ?? Object.entries(raw ?? {}).find(([k]) => k === PROVIDER || k.startsWith(`${PROVIDER}#`))?.[1]
      if (a?.key) return a
    } catch {}
    return null
  }

  async function loadState() {
    if (stateCache) return stateCache
    try {
      const parsed = JSON.parse(await readFile(statePath, "utf8"))
      stateCache = parsed && typeof parsed === "object" && parsed.accounts && typeof parsed.accounts === "object"
        ? parsed
        : { version: 1, accounts: {} }
    } catch {
      stateCache = { version: 1, accounts: {} }
    }
    return stateCache
  }

  async function saveState() {
    if (!stateCache) return
    try {
      await mkdir(path.dirname(statePath), { recursive: true })
      const tmp = `${statePath}.${process.pid}.tmp`
      await writeFile(tmp, JSON.stringify(stateCache, null, 2), "utf8")
      await rename(tmp, statePath)
    } catch {
      // 状态文件写不了不影响本次请求；只是下次可能重新建项目
    }
  }

  async function api(auth, urlPath, { method = "GET", body, signal, headers } = {}) {
    const h = { Authorization: `Bearer ${auth.key}`, Accept: "application/json" }
    if (body !== undefined) h["Content-Type"] = "application/json"
    if (headers) Object.assign(h, headers)
    return fetchImpl(`${API}${urlPath}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  }

  async function capabilitiesOf(auth, projectId, signal) {
    const res = await api(auth, `/projects/${encodeURIComponent(projectId)}/agent/capabilities`, { signal })
    if (!res.ok) throw upstreamError(res.status, await readJson(res), "读取模型目录失败")
    return res.json()
  }

  /** 找一个可用项目：内存缓存 → 状态文件 → 新建专用项目。 */
  async function ensureProject(auth, { signal } = {}) {
    const fingerprint = fingerprintOf(auth.key)
    const state = await loadState()
    let projectId = projectCache.get(auth.key) || String(state.accounts[fingerprint]?.projectId || "")
    if (projectId) {
      try {
        const capabilities = await capabilitiesOf(auth, projectId, signal)
        projectCache.set(auth.key, projectId)
        return { projectId, capabilities }
      } catch (error) {
        if (error.status !== 404) throw error
        projectCache.delete(auth.key)
        if (state.accounts[fingerprint]?.projectId === projectId) {
          delete state.accounts[fingerprint]
          await saveState()
        }
        projectId = ""
      }
    }

    // 同一 host 内并发（如 provider test 同时拉目录和发 chat）只建一次。
    const pending = pendingProjects.get(fingerprint)
    if (pending) return pending
    const task = (async () => {
      const res = await api(auth, "/projects", {
        method: "POST",
        body: { name: PROJECT_NAME, type: "web", agent_definition: AGENT_ROLE },
        signal,
      })
      if (!res.ok) throw upstreamError(res.status, await readJson(res), "创建 Magpie 专用项目失败")
      const created = await res.json().catch(() => ({}))
      const newId = String(created?.url_id || "")
      if (!newId) throw Object.assign(new Error("Meoo 创建项目没有返回 url_id（响应格式变了）"), { status: 502 })
      const capabilities = await capabilitiesOf(auth, newId, signal)
      const current = await loadState()
      current.accounts[fingerprint] = { projectId: newId, createdAt: Date.now() }
      await saveState()
      projectCache.set(auth.key, newId)
      return { projectId: newId, capabilities }
    })()
    pendingProjects.set(fingerprint, task)
    try {
      return await task
    } finally {
      pendingProjects.delete(fingerprint)
    }
  }

  async function startRun(auth, projectId, payload, signal) {
    const res = await api(auth, `/projects/${encodeURIComponent(projectId)}/agent/runs`, {
      method: "POST",
      body: payload,
      signal,
      headers: {
        "Idempotency-Key": `magpie-${rid()}`,
        Accept: "application/json",
      },
    })
    if (!res.ok) throw upstreamError(res.status, await readJson(res), "启动对话失败")
    const data = await res.json().catch(() => null)
    if (!data?.run_id) throw Object.assign(new Error("Meoo 启动 Run 没有返回 run_id（响应格式变了）"), { status: 502 })
    return data
  }

  async function startRunWithRetry(auth, projectId, payload, signal) {
    // 409 run_conflict：上一个 Run 还没结束（或其他客户端刚启动）。等一会儿重试同样的请求。
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await startRun(auth, projectId, payload, signal)
      } catch (error) {
        const conflict = Number(error?.status) === 409 && /run_conflict|Run 状态已变更/iu.test(String(error?.code || "") + " " + String(error?.message || ""))
        if (!conflict || attempt >= 4 || signal?.aborted) throw error
        await sleep(700 * attempt, signal)
      }
    }
  }

  async function eventsResponse(auth, projectId, runId, signal) {
    const res = await api(auth, `/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/events`, {
      signal,
      headers: { Accept: "text/event-stream" },
    })
    if (!res.ok) throw upstreamError(res.status, await readJson(res), "订阅运行事件失败")
    return res
  }

  async function cancelRun(auth, projectId, runId) {
    try {
      await api(auth, `/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/cancellations`, {
        method: "POST",
        body: {},
        headers: { Accept: "application/json" },
      })
    } catch {}
  }

  async function verifyWebCookie(cookie) {
    try {
      const res = await fetchImpl(`${BASE}/api/v1/user/me`, {
        headers: { accept: "application/json", cookie, referer: `${BASE}/`, "user-agent": WEB_UA },
        signal: AbortSignal.timeout(15_000),
      })
      const text = await res.text().catch(() => "")
      let json = null
      try { json = text ? JSON.parse(text) : null } catch {}
      const code = String(json?.errCode ?? json?.error?.code ?? "")
      if (res.status === 401 || res.status === 403 || COOKIE_AUTH_ERROR_CODES.has(code) || json?.data?.need_login === true) {
        return { ok: false, code: code || `HTTP ${res.status}` }
      }
      if (!res.ok || json?.success === false) return { ok: false, code: code || `HTTP ${res.status}` }
      const d = json?.data
      // 伪造或过期的 Cookie 会得到 HTTP 200 + {success:true,data:null,redirectUrl:...}，必须要求 data/user_id。
      if (!d || typeof d !== "object") return { ok: false, code: "NEED_LOGIN" }
      const userId = String(d?.user_id ?? d?.userId ?? d?.open_id ?? d?.id ?? "").trim()
      if (!userId) return { ok: false, code: "NO_USER_ID" }
      return { ok: true, userId }
    } catch (error) {
      return { ok: false, code: cleanMessage(error?.message ?? error) }
    }
  }

  /** 绑定网页 Cookie：只往现有 API Key 账号的 metadata 里补 webCookie，不碰 key。 */
  function cookieBindSession(rawCookie) {
    return {
      url: "",
      instructions: "正在验证并绑定网页 Cookie…",
      method: "auto",
      async callback() {
        const cookie = normalizeCookieInput(rawCookie)
        if (!hasRequiredWebCookies(cookie)) {
          return { type: "failed", error: "Cookie 缺少必要字段：需同时包含 oneday_sid 与 login_oneday_ticket。请在 meoo.com 按 F12 → Network → 刷新 → 复制发往 meoo.com 请求的整个 Cookie 请求头" }
        }
        const existing = await storedAuth()
        if (!existing?.key) {
          return { type: "failed", error: "还没有 Meoo API 密钥账号：请先用「Meoo API 密钥」方式登录，再回来绑定网页 Cookie" }
        }
        const ident = await verifyWebCookie(cookie)
        if (!ident.ok) {
          return { type: "failed", error: `Cookie 无效或已过期（${ident.code || "NEED_LOGIN"}）：请在浏览器重新登录 meoo.com 并复制最新 Cookie` }
        }
        return {
          type: "success",
          key: existing.key,
          metadata: {
            ...(existing.metadata ?? {}),
            webCookie: cookie,
            ...(ident.userId ? { webUserId: ident.userId } : {}),
          },
        }
      },
    }
  }

  /** 每日签到：用绑定的网页 Cookie 调官方 /api/mc/entitlement/init。 */
  async function checkinAccount(auth) {
    if (!auth) return { outcome: "failed", message: "还没有连接 Meoo" }
    const cookie = normalizeCookieInput(auth.webCookie || auth.metadata?.webCookie || "")
    if (!cookie) {
      return { outcome: "ineligible", message: "未绑定网页 Cookie，无法领取每日登录赠送：请到 meoo.com 登录后按 F12 → Network 复制 Cookie，再运行 magpie plugin login meoo 选择「绑定网页 Cookie（每日签到）」（或在 Magpie 的 Meoo 供应商卡片里重新登录并选它）" }
    }
    if (!hasRequiredWebCookies(cookie)) {
      return { outcome: "failed", message: "网页 Cookie 缺少 oneday_sid 或 login_oneday_ticket，请重新复制完整的 Cookie 行" }
    }
    try {
      const res = await fetchImpl(`${BASE}/api/mc/entitlement/init`, {
        headers: { accept: "application/json", cookie, referer: `${BASE}/`, "user-agent": WEB_UA },
        signal: AbortSignal.timeout(20_000),
      })
      const text = await res.text().catch(() => "")
      let json = null
      try { json = text ? JSON.parse(text) : null } catch {}
      const code = String(json?.errCode ?? json?.error?.code ?? "")
      if (res.status === 401 || res.status === 403 || COOKIE_AUTH_ERROR_CODES.has(code) || json?.data?.need_login === true) {
        return { outcome: "failed", message: "网页 Cookie 已失效（NEED_LOGIN），请在浏览器重新登录 meoo.com 后重新绑定 Cookie" }
      }
      if (!res.ok || json?.success === false) {
        return { outcome: "failed", message: `签到失败：${cleanMessage(json?.message ?? json?.error?.message ?? `HTTP ${res.status}`)}` }
      }
      return checkinResultOf(json) ?? { outcome: "failed", message: "今日未确认到账，请打开 meoo.com 确认" }
    } catch (error) {
      return { outcome: "failed", message: `签到请求失败：${cleanMessage(error?.message ?? error)}` }
    }
  }

  /** 余额卡：积分钱包 + 各赠送批次 + 每日登录额度（只读）。 */
  async function usageOf(auth) {
    const [pointsRes, entRes] = await Promise.all([
      api(auth, "/cli-compat/account/points"),
      api(auth, "/cli-compat/account/entitlement").catch(() => null),
    ])
    if (!pointsRes.ok) throw upstreamError(pointsRes.status, await readJson(pointsRes), "读取积分余额失败")
    const pj = await pointsRes.json().catch(() => null)
    const data = pj?.data ?? pj ?? {}
    let ent = null
    if (entRes && entRes.ok) {
      const ej = await entRes.json().catch(() => null)
      ent = ej?.data ?? ej ?? null
    }
    const fmt = (n) => new Intl.NumberFormat("en-US").format(n)
    const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
    const acc = data.account ?? {}
    const left = num(acc.availableBalance)
    const used = num(acc.totalConsumed)
    const frozen = num(acc.frozenBalance)
    const windows = []
    const grants = Array.isArray(data.activeGrants) ? data.activeGrants : []
    for (const g of grants) {
      const initial = num(g?.totalInitialAmount)
      if (initial <= 0) continue
      const remain = Math.max(0, Math.min(num(g?.totalRemainingAmount), initial))
      const spent = initial - remain
      const row = {
        name: String(g?.sourceTypeName || g?.sourceType || "赠送积分"),
        used: Math.max(0, Math.min(100, (spent / initial) * 100)),
        amount: spent,
        limit: initial,
        unit: "积分",
        display: `剩 ${fmt(remain)} / ${fmt(initial)} 积分`,
      }
      const details = Array.isArray(g?.grantDetails) ? g.grantDetails : []
      let earliest = null
      let earliestRemain = 0
      for (const d of details) {
        const rem = num(d?.remainingAmount)
        if (rem <= 0) continue
        const t = Date.parse(d?.expiresDate || d?.effectiveDate || "")
        if (!Number.isFinite(t)) continue
        if (earliest === null || t < earliest) { earliest = t; earliestRemain = rem }
        else if (t === earliest) earliestRemain += rem
      }
      if (earliest !== null) { row.runsOutAt = new Date(earliest).toISOString(); row.runsOut = earliestRemain }
      windows.push(row)
    }
    if (windows.length === 0) {
      const total = left + used + frozen
      if (total > 0) {
        windows.push({
          name: "积分用量",
          used: Math.max(0, Math.min(100, (used / total) * 100)),
          amount: used,
          limit: total,
          unit: "积分",
          display: `${fmt(used)} / ${fmt(total)} 积分`,
        })
      }
    }
    if (frozen > 0) windows.push({ name: "冻结", display: `${fmt(frozen)} 积分`, aside: true })
    const benefits = Array.isArray(ent?.benefits) ? ent.benefits : []
    const daily = benefits.find((b) => b?.typeCode === "daily_login" || /每日登录/u.test(String(b?.typeName ?? "")))
    if (daily) {
      const quota = num(daily.quota)
      const granted = hasDailyLoginGrantToday(grants) ? " · 今日已到账" : ""
      const amount = quota > 0 ? `${fmt(quota)} 积分/日${granted}` : quota === -1 ? "不限" : "每日登录赠送"
      windows.push({ name: "每日登录", display: amount, aside: true })
    }
    return {
      ...(typeof ent?.planName === "string" && ent.planName ? { plan: ent.planName } : {}),
      balance: `${fmt(left)} 积分`,
      windows,
    }
  }

  function chatChunk(model, id, created, delta, finishReason = null, extra = {}) {
    return `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })}\n\n`
  }

  function estimateTokens(text) {
    return Math.max(1, Math.ceil(String(text ?? "").length / 4))
  }

  function terminalError(event, data) {
    const detail = messageOfError(data, "")
    const why = event === "run.failed" ? "运行失败" : event === "run.canceled" ? "运行被取消" : event === "run.interrupted" ? "运行被中断" : event === "run.superseded" ? "运行被新的运行取代" : event
    return Object.assign(new Error(`Meoo ${why}${detail ? `：${detail}` : ""}`), { status: 502, code: event })
  }

  async function chat(auth, projectId, body, modelId, speedTier, message, stream, signal) {
    // 一个账号的专属项目同一时间只允许一个进行中的 Run；并发请求按 FIFO 排队。
    const release = await acquireRunLock(fingerprintOf(auth.key))
    let start
    try {
      start = await startRunWithRetry(auth, projectId, {
        message,
        model: modelId,
        speed_tier: speedTier,
        disable_cloud: true,
        yolo: true,
      }, signal)
    } catch (error) {
      release()
      throw error
    }

    const created = now()
    const cmplId = `chatcmpl-meoo-${start.run_id || rid()}`

    if (!stream) {
      try {
        const evRes = await eventsResponse(auth, projectId, start.run_id, signal)
        let content = ""
        let terminal = ""
        let failed = null
        const seen = new Set()
        for await (const ev of parseSse(evRes)) {
          const data = safeJson(ev.data) || {}
          if (ev.event === "message.delta") content += String(data.delta ?? "")
          else if (ev.event === "message.snapshot") content = String(data.content ?? content)
          else if (ev.event === "run.usage") {
            const uid = String(data.usage_id ?? "")
            if (uid && !seen.has(uid)) seen.add(uid)
          } else if (ev.event === "run.input_required") {
            failed = Object.assign(new Error("Meoo 运行需要人工确认或补充输入，无法在 Magpie 网关内自动完成；请改用 Meoo 网页处理。"), { status: 502, code: "input_required" })
            break
          } else if (["run.completed", "run.failed", "run.canceled", "run.interrupted", "run.superseded"].includes(ev.event)) {
            terminal = ev.event
            if (ev.event === "run.completed") break
            failed = terminalError(ev.event, data)
            break
          }
        }
        if (failed) {
          void cancelRun(auth, projectId, start.run_id)
          throw failed
        }
        if (!terminal) throw Object.assign(new Error("Meoo 事件流在终态之前结束（连接中断）"), { status: 502, code: "stream_ended" })
        return new Response(JSON.stringify({
          id: cmplId,
          object: "chat.completion",
          created,
          model: modelId,
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: estimateTokens(message),
            completion_tokens: estimateTokens(content),
            total_tokens: estimateTokens(message) + estimateTokens(content),
          },
        }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } })
      } finally {
        release()
      }
    }

    // ── 流式 ──
    let activeController = signal
    let activeRunId = start.run_id
    const encoder = new TextEncoder()

    const readable = new ReadableStream({
      async start(controller) {
        let closed = false
        const write = (text) => {
          if (closed) return
          try { controller.enqueue(encoder.encode(text)) } catch { closed = true }
        }
        const send = (delta, finishReason = null, extra = {}) => write(chatChunk(modelId, cmplId, created, delta, finishReason, extra))
        let emitted = ""
        let terminal = ""
        let failed = null
        const ctrl = new AbortController()
        activeController = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
        const cancelUpstream = () => { try { ctrl.abort(new Error("客户端已取消")) } catch {} }
        if (signal) signal.addEventListener("abort", cancelUpstream, { once: true })
        const cancelOnAbort = () => { void cancelRun(auth, projectId, activeRunId) }
        if (signal) signal.addEventListener("abort", cancelOnAbort, { once: true })
        try {
          send({ role: "assistant", content: "" })
          const res = await eventsResponse(auth, projectId, activeRunId, activeController)
          for await (const ev of parseSse(res)) {
            if (closed) break
            const data = safeJson(ev.data) || {}
            if (ev.event === "message.delta") {
              const text = String(data.delta ?? "")
              if (text) {
                emitted += text
                send({ content: text })
              }
            } else if (ev.event === "message.snapshot") {
              const full = String(data.content ?? "")
              if (full) {
                if (!emitted) {
                  emitted = full
                  send({ content: full })
                } else if (full.startsWith(emitted) && full.length > emitted.length) {
                  const rest = full.slice(emitted.length)
                  emitted = full
                  send({ content: rest })
                } else if (full.length > emitted.length) {
                  // 无法对齐：不重发，只记录最终文本（后续终态若仍不一致也没办法撤回）
                }
              }
            } else if (ev.event === "run.input_required") {
              failed = Object.assign(new Error("Meoo 运行需要人工确认或补充输入，无法在 Magpie 网关内自动完成；请改用 Meoo 网页处理。"), { status: 502, code: "input_required" })
              break
            } else if (["run.completed", "run.failed", "run.canceled", "run.interrupted", "run.superseded"].includes(ev.event)) {
              terminal = ev.event
              if (ev.event === "run.completed") break
              failed = terminalError(ev.event, data)
              break
            }
          }
          if (!failed && !terminal) {
            failed = Object.assign(new Error("Meoo 事件流在终态之前结束（连接中断）"), { status: 502, code: "stream_ended" })
          }
          if (failed) {
            write(`data: ${JSON.stringify({ error: { message: failed.message, type: "upstream_error", code: failed.code || "meoo_error" } })}\n\n`)
            void cancelRun(auth, projectId, activeRunId)
          } else {
            send({}, "stop", {
              usage: {
                prompt_tokens: estimateTokens(message),
                completion_tokens: estimateTokens(emitted),
                total_tokens: estimateTokens(message) + estimateTokens(emitted),
              },
            })
            write("data: [DONE]\n\n")
          }
        } catch (error) {
          if (!activeController?.aborted && !signal?.aborted) {
            write(`data: ${JSON.stringify({ error: { message: String(error?.message || error), type: "upstream_error", code: String(error?.code || "meoo_error") } })}\n\n`)
          }
        } finally {
          closed = true
          try { controller.close() } catch {}
          release()
        }
      },
      cancel() {
        try { activeController?.abort?.(new Error("客户端已取消")) } catch {}
        void cancelRun(auth, projectId, activeRunId)
        release()
      },
    })

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    })
  }

  const plugin = {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: API,
        models: fallbackModelMap(),
      }
    },

    auth: {
      provider: PROVIDER,
      methods: [
        {
          type: "api",
          label: "Meoo API 密钥（meoo.com → 设置 → API 密钥）",
          placeholder: "meoo_ak_…",
        },
        {
          type: "oauth",
          label: "绑定网页 Cookie（每日签到）",
          prompts: [
            {
              type: "password",
              key: "webCookie",
              message: "在浏览器打开 meoo.com → F12 → Network → 刷新页面 → 点任意 meoo.com 请求 → 复制 Request Headers 里的整行 Cookie（需含 oneday_sid 与 login_oneday_ticket）",
              placeholder: "oneday_sid=…; login_oneday_ticket=…",
            },
          ],
          authorize: async (inputs) => {
            const raw = inputs && typeof inputs === "object" ? inputs.webCookie : inputs
            return cookieBindSession(raw)
          },
        },
      ],

      async usage(getAuth) {
        const auth = await getAuth()
        if (!auth) return { windows: [] }
        try {
          return await usageOf(auth)
        } catch (error) {
          if (error?.signIn === "expired" || Number(error?.status) === 401) throw error
          return { error: cleanMessage(error?.message ?? error, 300), windows: [] }
        }
      },

      async checkin(getAuth) {
        return await checkinAccount(await getAuth())
      },

      async loader(getAuth) {
        const auth = authOf(await getAuth())
        if (!auth) return {}
        return {
          baseURL: API,
          apiKey: auth.key,
          async fetch(input, init) {
            try {
              const url = typeof input === "string" ? input : input?.url || String(input)
              if (!/\/chat\/completions(?:$|\?)/u.test(url)) {
                return new Response(JSON.stringify({ error: { message: `Meoo 插件不支持这个接口：${url}` } }), {
                  status: 404,
                  headers: { "Content-Type": "application/json" },
                })
              }
              let body = {}
              const raw = init?.body
              if (typeof raw === "string") body = JSON.parse(raw)
              else if (raw instanceof Uint8Array) body = JSON.parse(new TextDecoder().decode(raw))
              else if (raw && typeof raw.getReader === "function") body = JSON.parse(await new Response(raw).text())
              else if (raw && typeof raw === "object") body = raw

              const messages = Array.isArray(body.messages) ? body.messages : []
              const message = buildMessage(messages)
              if (!message.trim()) {
                return new Response(JSON.stringify({ error: { message: "messages 为空或没有可转发的文本内容" } }), {
                  status: 400,
                  headers: { "Content-Type": "application/json" },
                })
              }
              const modelId = String(body.model || "auto")
              const speedTier = speedTierOf(body)
              const stream = body.stream === true
              const signal = init?.signal

              // 每次请求都用会话级 AbortController；客户端断开时一起取消上游 Run。
              const turn = new AbortController()
              const combined = signal ? AbortSignal.any([signal, turn.signal]) : turn.signal
              const onAbort = () => { try { turn.abort(new Error("客户端已取消")) } catch {} }
              signal?.addEventListener("abort", onAbort, { once: true })

              const { projectId } = await ensureProject(auth, { signal: combined })
              return await chat(auth, projectId, body, modelId, speedTier, message, stream, combined)
            } catch (error) {
              return errorResponse(error)
            }
          },
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const have = provider?.models ?? fallbackModelMap()
        const creds = authOf(auth)
        if (!creds) return have
        try {
          const { capabilities } = await ensureProject(creds)
          const list = Array.isArray(capabilities?.models) ? capabilities.models : []
          if (!list.length) return have
          // capabilities 把付费模型也列出来，但 Free 账号调它们只会得到 403「当前模型不可用」。
          // 用 cli-compat 的权益接口拿到套餐，Free 只留网页选择器里没打锁的那几个。
          let plan = ""
          try {
            const entRes = await api(creds, "/cli-compat/account/entitlement")
            if (entRes.ok) {
              const entJson = await entRes.json().catch(() => null)
              plan = String(entJson?.data?.planCode ?? entJson?.planCode ?? "").toLowerCase()
            }
          } catch {}
          const visible = plan === "free" ? list.filter((m) => FREE_PLAN_MODELS.has(String(m?.id ?? ""))) : list
          return Object.fromEntries(
            visible.map((m) => {
              const id = String(m?.id ?? "")
              if (!id) return null
              const base = have[id] ?? {}
              return [id, modelEntry(base, { id, name: m?.name || id })]
            }).filter(Boolean),
          )
        } catch (error) {
          // 让 magpie 把原因显示在账号的模型列表下面；目录取不到时保留已有目录。
          throw error
        }
      },
    },

  }

  return plugin
}

export const _internal = {
  PROVIDER,
  PROJECT_NAME,
  AGENT_ROLE,
  FALLBACK_MODELS,
  FREE_PLAN_MODELS,
  buildMessage,
  speedTierOf,
  truncateMiddle,
  parseSse,
  fingerprintOf,
  normalizeCookieInput,
  parseCookiePairs,
  hasRequiredWebCookies,
  hasDailyLoginGrantToday,
  checkinResultOf,
  cleanMessage,
  modelEntry,
  fallbackModelMap,
  estimateTokens: (text) => Math.max(1, Math.ceil(String(text ?? "").length / 4)),
  upstreamError,
  errorResponse,
  messageOfError,
}

export default { id: "magpie-meoo", server: MeooAuthPlugin }
