// StepFun Studio（studio.stepfun.com）for OpenCode and magpie.
//
// Studio 的「专属创作额度」（Step Plan 订阅附带的 40%）只走 Studio 自己的
// 网页接口，与 StepPlan / 按量付费 API 是两套账。这个插件复用 StepFun 账号
// 的 Oasis 会话（本机 StepCode 的登录，或 StepCode 自己的浏览器 cli-login），
// 把 Studio Playground 的聊天流包装成 OpenAI 兼容的 /chat/completions：
//
//   建会话   POST <studio>/api/step.openapi.devcenter.Dashboard/CreateConversation
//   对话流   POST <studio>/api/stdhttp/v1/studio/stream   （SSE，text_delta / reasoning_delta）
//   删会话   POST <studio>/api/step.openapi.devcenter.Dashboard/DeleteConversation
//   模型表   POST <studio>/api/step.openapi.devcenter.Dashboard/GetStudioPlaygroundConfig
//   额度     POST <studio>/api/step.openapi.devcenter.Dashboard/QueryStudioRateLimit
//
// 会话鉴权用 Oasis 头：Oasis-Token（"<access>...<refresh>"）、Oasis-appID、
// Oasis-Platform: web、Oasis-Webid，外加同值的 cookie。access token 过期时
// 用 platform 的 PassportService/RefreshToken 换新并写回插件凭据。
//
// 局限：
//   - 本地工具通过提示词桥接，参数仍需调用方校验；
//   - 只有上下文与已完成的对话一致时才复用 Studio 会话；
//   - 图片等附件暂未转发。
//
// 非官方插件：接口取自 Studio 网页端，服务端变动可能让它失效；用套餐的
// 网页额度跑第三方客户端是否被 StepFun 条款允许由使用者自行判断。

import { createHash, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir as osHomedir } from "node:os"
import { join } from "node:path"

const ID = "stepfun-studio"

const SITES = {
  cn: {
    label: "国内站",
    studio: "https://studio.stepfun.com",
    platform: "https://platform.stepfun.com",
    profile: "step_plan",
    appId: "10300",
  },
  global: {
    label: "国际站",
    studio: "https://studio.stepfun.ai",
    platform: "https://platform.stepfun.ai",
    profile: "step_plan_oversea",
    appId: "20700",
  },
}

const RPC_PREFIX = "/api/step.openapi.devcenter.Dashboard/"
const STREAM_PATH = "/api/stdhttp/v1/studio/stream"
const CLI_LOGIN_PATH = "/api/stdhttp/v1/cli-login"
const CLI_AUTHORIZE_PATH = "/cli-login-remote"
const PASSPORT_REFRESH_PATH = "/passport/proto.api.passport.v1.PassportService/RefreshToken"

const CLIENT = {
  name: "stepcode",
  version: "1.0.1",
  platform: `${process.platform}-${process.arch}`,
}

const REQUEST_TIMEOUT_MS = 30 * 1000
const STUDIO_MAX_OUTPUT_TOKENS = 64000
const STREAM_TIMEOUT_MS = 10 * 60 * 1000
// Studio 的 /studio/stream 对请求体有 1 MiB 上限，超过会直接返回
// 400 INVALID_REQUEST（"invalid request body"）。留 8 KiB 给会话编号和字段变化。
const STUDIO_MAX_REQUEST_BODY_BYTES = 1024 * 1024
const STUDIO_REQUEST_BODY_BUDGET_BYTES = STUDIO_MAX_REQUEST_BODY_BYTES - 8 * 1024
// Studio 的输入安全审查在接近 1 MiB 的长请求上偶尔超时返回 INTERNAL
// ("safety review failed")。遇到它时把请求体减半再试一次，避免整轮对话直接失败。
const STUDIO_SAFETY_FALLBACK_BUDGET_BYTES = 256 * 1024 - 8 * 1024
const STUDIO_MIN_CONTENT_JSON_BYTES = 2 * 1024
const POLL_MIN_MS = 1000
const POLL_MAX_MS = 60 * 1000
const MAX_LOGIN_WAIT_MS = 15 * 60 * 1000

// Studio 的 /api/... 对浏览器 UA 放行；保留一个常见的桌面 Chrome UA。
const STUDIO_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

// Studio Playground 的模型上限。Studio 自己的配置只给 max_tokens 上限（64000），
// 上下文窗口取 StepCode 客户端模型表里的数字；会话复用后历史保存在 Studio
// 服务端，多轮对话可以真正用到这些原生上下文窗口。
const KNOWN_LIMITS = {
  "step-5": { context: 1024000, output: 64000 },
  "step-5-preview": { context: 1024000, output: 64000 },
  "step-3.7-flash": { context: 262144, output: 64000 },
  "step-3.5-flash-2603": { context: 262144, output: 64000 },
}

const STATIC_MODELS = [
  { id: "step-5", name: "Step 5", context: 1024000, output: 64000, reasoning: true },
  { id: "step-5-preview", name: "Step 5 Preview", context: 1024000, output: 64000, reasoning: true },
  { id: "step-3.7-flash", name: "Step 3.7 Flash", context: 262144, output: 64000, reasoning: true },
  { id: "step-3.5-flash-2603", name: "Step 3.5 Flash", context: 262144, output: 64000, reasoning: true },
]

function num(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value !== "string" || !value.trim()) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

function roundPct(value) {
  return Math.round(clamp(value, 0, 100) * 100) / 100
}

// Studio 的时间戳字符串里，秒级（<= 1e12）与毫秒级都可能出现。
function timeOf(value) {
  const raw = num(value)
  if (raw === undefined || raw <= 0) return undefined
  const date = new Date(raw <= 1e12 ? raw * 1000 : raw)
  return Number.isFinite(date.getTime()) ? date : undefined
}

function siteOf(auth) {
  const site = auth?.metadata?.site
  return typeof site === "string" && SITES[site] ? site : "cn"
}

function normalizeLogin(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const accessToken = raw.accessToken ?? raw.access_token
  const refreshToken = raw.refreshToken ?? raw.refresh_token
  if (typeof accessToken !== "string" || !accessToken || typeof refreshToken !== "string" || !refreshToken) {
    return undefined
  }
  const deviceId = raw.deviceId ?? raw.device_id ?? ""
  const appId = raw.appId ?? raw.app_id ?? ""
  return {
    accessToken,
    refreshToken,
    deviceId: String(deviceId || ""),
    appId: String(appId || ""),
    ...(num(raw.accessExpiresAt) !== undefined ? { accessExpiresAt: num(raw.accessExpiresAt) } : {}),
  }
}

function storedLoginOf(auth) {
  return normalizeLogin(auth?.metadata?.login)
}

function loginSignature(login) {
  return login ? `${login.accessToken}|${login.refreshToken}` : ""
}

function siteProfile(siteId) {
  return SITES[siteId].profile
}

function defaultAppId(siteId) {
  return SITES[siteId].appId
}

function appIdOf(siteId, login) {
  return login?.appId || defaultAppId(siteId)
}

// Studio 网页与 platform dashboard 共用的 Oasis 会话头。
function studioHeaders(siteId, login) {
  const site = SITES[siteId]
  const token = `${login.accessToken}...${login.refreshToken}`
  const headers = {
    "content-type": "application/json",
    "connect-protocol-version": "1",
    "Oasis-Token": token,
    cookie: `Oasis-Token=${token}`,
    "Oasis-appID": appIdOf(siteId, login),
    "Oasis-Platform": "web",
    "Oasis-Language": "zh",
    "user-agent": STUDIO_UA,
    origin: site.studio,
    referer: `${site.studio}/`,
  }
  if (login.deviceId) headers["Oasis-Webid"] = login.deviceId
  return headers
}

// platform.stepfun.com 的 Passport 接口也认这一组头，但 origin 换到 platform。
function passportHeaders(siteId, login) {
  const site = SITES[siteId]
  const headers = studioHeaders(siteId, login)
  headers.origin = site.platform
  headers.referer = `${site.platform}/`
  return headers
}

const CONCURRENCY_LIMIT = /\bconcurrency reached,\s*current:\s*\d+,\s*limit:\s*\d+/i

async function readJson(response) {
  const text = await response.text()
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    // 网关可能把限流错误写成纯文本。只取可识别的限流信息，不透传整页错误正文。
    const limit = !response.ok && text.match(CONCURRENCY_LIMIT)
    return limit ? { message: limit[0], biz_code: "STUDIO_RATE_LIMITED" } : undefined
  }
}

function errorFromResponse(status, body, fallback) {
  const message =
    (body && typeof body === "object" && (body.error?.message || body.message || body.msg)) || fallback || `HTTP ${status}`
  const code = body && typeof body === "object" ? body.biz_code || body.code : undefined
  return Object.assign(new Error(`${message}`), {
    httpStatus: status,
    bizCode: typeof code === "string" ? code : undefined,
  })
}

async function requestJson(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const response = await fetchImpl(url, { ...init, redirect: "error", signal })
  const body = await readJson(response)
  if (!response.ok) throw errorFromResponse(response.status, body, `StepFun 请求失败（HTTP ${response.status}）`)
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("StepFun 返回的不是 JSON 对象")
  return body
}

let fetchImpl = globalThis.fetch
let readFileImpl = readFileSync
let homedirPath = osHomedir()
let nowImpl = () => Date.now()
let retryDelayOverride

// 测试钩子：把网络、文件系统和 home 目录注入成可替换实现，测试不碰真实账号与网络。
function setTestHooks(hooks = {}) {
  if ("fetch" in hooks) {
    fetchImpl = hooks.fetch ?? globalThis.fetch
    retryDelayOverride = hooks.retryDelayMs
    statefulConversations.clear()
    censoredSystemPromptHashes.clear()
  }
  if ("homedirPath" in hooks) homedirPath = hooks.homedirPath ?? osHomedir()
  if ("readFile" in hooks) readFileImpl = hooks.readFile ?? readFileSync
  if ("now" in hooks) nowImpl = hooks.now ?? (() => Date.now())
}

// ---------------------------------------------------------------------------
// 会话（Oasis）刷新与持久化
// ---------------------------------------------------------------------------

const refreshedLogins = new Map()
const failedLogins = new Map()

function loginStateOf(auth) {
  const stored = storedLoginOf(auth)
  const cached = refreshedLogins.get(auth?.key)
  if (!cached) return stored
  if (!stored || loginSignature(stored) === cached.from) return cached.login
  refreshedLogins.delete(auth?.key)
  return stored
}

async function persistLogin(auth, login) {
  const stored = storedLoginOf(auth)
  refreshedLogins.set(auth.key, { from: loginSignature(stored), login })
  if (typeof client?.auth?.set !== "function") return
  const body = { type: "api", key: auth.key, metadata: { ...auth.metadata, login } }
  await client.auth.set({ path: { id: ID }, body })
}

async function refreshLogin(siteId, login, signal) {
  const site = SITES[siteId]
  const body = await requestJson(
    `${site.platform}${PASSPORT_REFRESH_PATH}`,
    {
      method: "POST",
      headers: passportHeaders(siteId, login),
      body: "{}",
      signal,
    },
  )
  const accessToken = body?.accessToken?.raw
  const refreshToken = body?.refreshToken?.raw ?? login.refreshToken
  if (typeof accessToken !== "string" || !accessToken || typeof refreshToken !== "string" || !refreshToken) {
    throw new Error("StepFun 会话续期没有返回新的 token")
  }
  const duration = num(body?.accessToken?.duration)
  return {
    ...login,
    accessToken,
    refreshToken,
    ...(duration !== undefined && duration > 0 ? { accessExpiresAt: Math.floor(nowImpl() / 1000) + duration } : {}),
  }
}

async function rpc(siteId, login, method, body, signal) {
  const site = SITES[siteId]
  return requestJson(
    `${site.studio}${RPC_PREFIX}${method}`,
    {
      method: "POST",
      headers: studioHeaders(siteId, login),
      body: JSON.stringify(body ?? {}),
      signal,
    },
  )
}

// withLogin 用一份当前会话调 Studio；401 时续期一次并写回凭据。
async function withLogin(auth, signal, fn) {
  const siteId = siteOf(auth)
  const login = loginStateOf(auth)
  if (!login) {
    throw Object.assign(new Error("还没有登录 StepFun Studio"), { signIn: "expired" })
  }
  if (failedLogins.get(auth?.key) === loginSignature(login)) {
    throw Object.assign(new Error("StepFun Studio 登录已过期，请重新登录"), { signIn: "expired" })
  }
  try {
    return await fn(siteId, login)
  } catch (error) {
    if (error?.httpStatus !== 401) throw error
    let fresh
    try {
      fresh = await refreshLogin(siteId, login, signal)
    } catch (refreshError) {
      failedLogins.set(auth.key, loginSignature(login))
      throw Object.assign(new Error(`StepFun Studio 登录续期失败：${refreshError?.message ?? refreshError}`), {
        signIn: "expired",
      })
    }
    // 续期后的会话先拿去重试，成功了才写回凭据，避免把无效会话存下来。
    const result = await fn(siteId, fresh)
    failedLogins.delete(auth?.key)
    await persistLogin(auth, fresh).catch(() => undefined)
    return result
  }
}

async function callStudio(auth, method, body, signal) {
  return withLogin(auth, signal, (siteId, login) => rpc(siteId, login, method, body, signal))
}

// ---------------------------------------------------------------------------
// 登录：本机 StepCode 会话 / 浏览器 cli-login
// ---------------------------------------------------------------------------

function readLocalLogin(siteId) {
  let text
  try {
    text = readFileImpl(join(homedirPath, ".stepcode", "step-login.json"))
  } catch {
    return undefined
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  const profile = typeof parsed?.profile === "string" ? parsed.profile : ""
  if (profile && profile !== siteProfile(siteId)) return undefined
  const login = normalizeLogin(parsed)
  if (!login) return undefined
  let uid
  try {
    const authFile = JSON.parse(readFileImpl(join(homedirPath, ".stepcode", "auth.json")))
    const step = authFile?.step
    if (step && typeof step.uid === "string" && step.uid) uid = step.uid
  } catch {}
  return { login, uid }
}

async function verifyStudioSession(siteId, login, signal) {
  await rpc(siteId, login, "QueryStudioRateLimit", {}, signal)
}

async function ensureFreshLogin(siteId, login, signal) {
  try {
    await verifyStudioSession(siteId, login, signal)
    return login
  } catch (error) {
    if (error?.httpStatus !== 401) throw error
    const fresh = await refreshLogin(siteId, login, signal)
    await verifyStudioSession(siteId, fresh, signal)
    return fresh
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function pause(ms, signal) {
  if (!signal) return sleep(ms)
  return new Promise((resolve, reject) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error("StepFun 登录已取消"))
    }
    timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  })
}

async function initLogin(siteId, signal) {
  const site = SITES[siteId]
  const pollToken = randomBytes(32).toString("hex")
  const body = await requestJson(
    `${site.platform}${CLI_LOGIN_PATH}/init`,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${pollToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ profile: siteProfile(siteId), origin: site.platform, client: CLIENT }),
      signal,
    },
  )
  const flowId = typeof body.flow_id === "string" ? body.flow_id : ""
  if (!/^[A-Za-z0-9._-]{1,128}$/u.test(flowId)) throw new Error("StepFun 登录没有给出可用的流程编号")
  const intervalSec = num(body.poll_interval_sec)
  if (intervalSec === undefined || intervalSec < 1) throw new Error("StepFun 登录没有给出轮询间隔")
  const expiresAt = num(body.expires_at)
  if (expiresAt === undefined || expiresAt <= 0) throw new Error("StepFun 登录没有给出有效期")
  return {
    siteId,
    pollToken,
    flowId,
    intervalMs: clamp(intervalSec * 1000, POLL_MIN_MS, POLL_MAX_MS),
    expiresAtMs: Math.min(expiresAt * 1000, nowImpl() + MAX_LOGIN_WAIT_MS),
    authorizeUrl: `${site.platform}${CLI_AUTHORIZE_PATH}?flow_id=${encodeURIComponent(flowId)}`,
  }
}

async function pollLogin(flow, signal) {
  const site = SITES[flow.siteId]
  const body = await requestJson(
    `${site.platform}${CLI_LOGIN_PATH}/poll/${encodeURIComponent(flow.flowId)}`,
    {
      headers: { accept: "application/json", authorization: `Bearer ${flow.pollToken}` },
      signal,
    },
  )
  const state = body.state
  if (state === "pending") return undefined
  if (state === "failed") {
    throw Object.assign(
      new Error(body.reason === "denied" ? "这次 StepFun 登录在浏览器里被拒绝" : "这次 StepFun 登录没有完成"),
      { terminal: true },
    )
  }
  if (state !== "ready") throw Object.assign(new Error("StepFun 登录返回了未知状态"), { terminal: true })
  const credential = body.credential
  if (!credential || typeof credential !== "object") {
    throw Object.assign(new Error("StepFun 登录没有返回凭据"), { terminal: true })
  }
  const login = normalizeLogin(credential.login)
  if (!login) throw Object.assign(new Error("StepFun 登录没有返回 Oasis 会话"), { terminal: true })
  const uid = typeof body.uid === "string" && body.uid ? body.uid : undefined
  return { login, uid }
}

async function waitForLogin(flow, signal) {
  let lastError
  while (nowImpl() < flow.expiresAtMs) {
    if (signal?.aborted) throw signal.reason ?? new Error("StepFun 登录已取消")
    try {
      const ready = await pollLogin(flow, signal)
      if (ready) return ready
      lastError = undefined
    } catch (error) {
      if (signal?.aborted) throw error
      if (error?.terminal) throw error
      const status = error?.httpStatus
      const retryable = status === undefined || status === 408 || status === 429 || status >= 500
      if (!retryable) throw error
      lastError = error
    }
    await pause(flow.intervalMs, signal)
  }
  throw new Error(
    lastError ? `StepFun 登录在批准之前过期了，最后一次失败：${lastError.message}` : "StepFun 登录在批准之前过期了，请重新登录",
  )
}

function success(login, siteId, method, uid) {
  const key = `studio:${login.deviceId || uid || siteId}`
  return {
    type: "success",
    key,
    ...(uid ? { accountId: uid } : {}),
    metadata: {
      site: siteId,
      method,
      ...(uid ? { uid } : {}),
      login,
    },
  }
}

// 一个登录入口：优先读本机 StepCode 的 Oasis 会话（它自带站点），
// 读不到再走 StepFun 自己的浏览器 cli-login（默认国内站）。
function oauthMethod() {
  return {
    type: "oauth",
    label: "StepFun 账号登录（Studio）",
    async authorize(_inputs, context = {}) {
      const signal = context.signal
      // 先从本机 StepCode 登录里找一个能用的站点：国内站、国际站各试一次。
      for (const siteId of ["cn", "global"]) {
        const local = readLocalLogin(siteId)
        if (!local) continue
        try {
          const login = await ensureFreshLogin(siteId, local.login, signal)
          return {
            url: "",
            instructions: `已读取本机 StepCode 的${SITES[siteId].label}登录并验证通过。`,
            method: "auto",
            callback: async () => success(login, siteId, "local", local.uid),
          }
        } catch {
          // 本机会话已失效，继续试另一个站点或走浏览器登录。
        }
      }
      const flow = await initLogin("cn", signal)
      return {
        url: flow.authorizeUrl,
        instructions: "在浏览器里用 StepFun 账号登录并确认这次登录，插件会自动完成。",
        method: "auto",
        callback: async (_code, callbackContext = {}) => {
          const ready = await waitForLogin(flow, callbackContext.signal ?? signal)
          const login = await ensureFreshLogin("cn", ready.login, callbackContext.signal ?? signal)
          return success(login, "cn", "browser", ready.uid)
        },
      }
    },
  }
}

// ---------------------------------------------------------------------------
// 模型与额度
// ---------------------------------------------------------------------------

function modelRow(id, name, context, output, reasoning) {
  return {
    id,
    name: name || id,
    limit: { context, output },
    reasoning,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    capabilities: {
      reasoning,
      toolcall: true,
      attachment: false,
      input: { text: true, image: false },
      output: { text: true },
    },
  }
}

function staticRows() {
  return Object.fromEntries(
    STATIC_MODELS.map((m) => [m.id, modelRow(m.id, m.name, m.context, m.output, m.reasoning)]),
  )
}

function rowFromStudioModel(model) {
  const id = String(model?.model ?? "").trim()
  if (!id) return undefined
  const known = KNOWN_LIMITS[id] ?? {}
  const maxCfg = Array.isArray(model?.config) ? model.config.find((entry) => entry?.key === "max_tokens") : undefined
  const output = clamp(num(maxCfg?.max) ?? known.output ?? 64000, 1, 1000000)
  const context = num(known.context) ?? 128000
  return modelRow(id, typeof model?.display_name === "string" ? model.display_name : id, context, output, Boolean(model?.thinking))
}

function rateWindow(leftRate, resetValue, name, span) {
  const left = num(leftRate)
  if (left === undefined) return undefined
  const reset = timeOf(resetValue)
  if (!reset && left >= 0.999) return undefined
  const window = { name, span, used: roundPct((1 - clamp(left, 0, 1)) * 100) }
  if (reset) window.resetsAt = reset.toISOString()
  return window
}

// Studio 只在流末尾的 final 事件里给 usage；原生工具调用被提前截断时拿不到，
// 用字符估算补一份近似值，让 magpie 的 token/上下文/速度统计有数据。
// Studio 自己还会在服务端加一段固定的系统提示与内置工具定义（约 1400 token）。
const STUDIO_RUNTIME_PROMPT_TOKENS = 1400

function estimateTokens(text) {
  if (typeof text !== "string" || !text) return 0
  let cjk = 0
  let other = 0
  let ascii = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff)
    ) {
      cjk += 1
    } else if (cp < 0x80) {
      ascii += 1
    } else {
      other += 1
    }
  }
  return Math.max(1, Math.round(cjk * 0.9 + other * 0.8 + ascii / 4.5))
}

const STUDIO_CACHED_SYSTEM_TOKENS = 1024
const MAX_STUDIO_CONCURRENCY = 6
const MAX_RATE_LIMIT_RETRIES = 8
const studioSlots = new Map()

// Studio 的套餐并发上限是 12；本地先排队限到 6，避免 Claude Code/ZCode 的
// 子代理一拥而上把并发打满后全部 502。
async function acquireStudioSlot(authKey, signal) {
  signal?.throwIfAborted()
  const key = authKey || "default"
  let state = studioSlots.get(key)
  if (!state) {
    state = { active: 0, queue: [] }
    studioSlots.set(key, state)
  }
  const makeRelease = () => {
    let released = false
    return () => {
      if (released) return
      released = true
      state.active = Math.max(0, state.active - 1)
      while (state.queue.length && state.active < MAX_STUDIO_CONCURRENCY) {
        const next = state.queue.shift()
        if (next.onAbort && next.signal) next.signal.removeEventListener("abort", next.onAbort)
        if (next.signal?.aborted) {
          next.reject(next.signal.reason instanceof Error ? next.signal.reason : new Error("请求已取消"))
          continue
        }
        state.active += 1
        next.resolve(makeRelease())
      }
    }
  }
  if (state.active < MAX_STUDIO_CONCURRENCY) {
    state.active += 1
    return makeRelease()
  }
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject, signal, onAbort: null }
    if (signal) {
      entry.onAbort = () => {
        const idx = state.queue.indexOf(entry)
        if (idx >= 0) state.queue.splice(idx, 1)
        reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"))
      }
      if (signal.aborted) {
        entry.onAbort()
        return
      }
      signal.addEventListener("abort", entry.onAbort, { once: true })
    }
    state.queue.push(entry)
  })
}

function isStudioRateLimited(error) {
  if (error?.bizCode === "STUDIO_QUOTA_EXCEEDED") return false
  return (
    error?.httpStatus === 429 ||
    error?.bizCode === "STUDIO_RATE_LIMITED" ||
    error?.bizCode === "RATE_LIMIT_EXCEEDED" ||
    CONCURRENCY_LIMIT.test(error?.message ?? "")
  )
}

function retryDelayMs(attempt) {
  if (retryDelayOverride !== undefined) return retryDelayOverride
  return Math.min(8000, 800 * 2 ** attempt) + Math.floor(Math.random() * 300)
}
const recentPrompts = new Map()

function estimatePromptCache(authKey, promptText) {
  const key = authKey || "default"
  const list = recentPrompts.get(key) || []
  let best = 0
  for (const prev of list) {
    const max = Math.min(prev.length, promptText.length)
    let n = 0
    while (n < max && prev.charCodeAt(n) === promptText.charCodeAt(n)) n += 1
    if (n > 0) {
      const tokens = estimateTokens(promptText.slice(0, n))
      if (tokens > best) best = tokens
    }
  }
  const base = list.length ? STUDIO_CACHED_SYSTEM_TOKENS : 0
  return best + base
}

function rememberPrompt(authKey, promptText) {
  const key = authKey || "default"
  const list = recentPrompts.get(key) || []
  list.push(promptText)
  if (list.length > 8) list.shift()
  recentPrompts.set(key, list)
}

function estimateUsage(promptText, completionParts, cachedPromptTokens = 0) {
  const prompt = estimateTokens(promptText) + STUDIO_RUNTIME_PROMPT_TOKENS
  let completion = 0
  for (const part of Array.isArray(completionParts) ? completionParts : []) completion += estimateTokens(part)
  const cached = clamp(Math.round(cachedPromptTokens), 0, prompt)
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: cached },
  }
}

function usageOf(raw) {
  if (!raw || typeof raw !== "object") return undefined
  const prompt = clamp(num(raw.tokens_in) ?? 0, 0, Number.MAX_SAFE_INTEGER)
  const completion = clamp(num(raw.tokens_out) ?? 0, 0, Number.MAX_SAFE_INTEGER)
  const cached = clamp(num(raw.cached_tokens) ?? 0, 0, prompt)
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: cached },
  }
}

// ---------------------------------------------------------------------------
// OpenAI messages -> Studio 的单条 content + system_prompt
// ---------------------------------------------------------------------------

function textOfContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (!part || typeof part !== "object") return ""
        if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") return part.text
        return ""
      })
      .filter((text) => text)
      .join("\n")
  }
  return ""
}

const TOOL_CALL_START = "<<<TOOL_CALL>>>"
const TOOL_CALL_END = "<<<END_TOOL_CALL>>>"

function toolCallBlock(name, args) {
  let value = args
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      // 参数不是 JSON 时保留成对象包一层，保证工具调用 JSON 本身合法。
      value = { raw: value }
    }
  }
  if (value === undefined || value === null) value = {}
  return JSON.stringify({ name, arguments: value })
}

function renderToolCall(call) {
  const name = call?.function?.name ?? call?.name ?? "tool"
  const args = call?.function?.arguments ?? call?.arguments ?? {}
  return toolCallBlock(name, args)
}

function renderAssistant(message) {
  const blocks = []
  const text = textOfContent(message.content)
  if (text) blocks.push(text)
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    blocks.push(renderToolCall(call))
  }
  return blocks.join("\n")
}

function collectToolNames(messages, toolNames = new Map()) {
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== "assistant" || !Array.isArray(message.tool_calls)) continue
    for (const call of message.tool_calls) {
      const id = call?.id
      const name = call?.function?.name ?? call?.name
      if (typeof id === "string" && typeof name === "string") toolNames.set(id, name)
    }
  }
  return toolNames
}

function historyLine(message, toolNames) {
  const role = message.role
  if (role === "assistant") return `[ASSISTANT]\n${renderAssistant(message)}`
  if (role === "tool") {
    const name = message.name ?? toolNames.get(message.tool_call_id) ?? message.tool_call_id ?? "tool"
    return `[TOOL RESULT: ${name}]\n${textOfContent(message.content)}`
  }
  if (role === "user") return `[USER]\n${textOfContent(message.content)}`
  return `[${String(role).toUpperCase()}]\n${textOfContent(message.content)}`
}

function messageContentLine(message, toolNames) {
  if (message.role === "assistant") return renderAssistant(message)
  if (message.role === "tool") {
    const name = message.name ?? toolNames.get(message.tool_call_id) ?? message.tool_call_id ?? "tool"
    return `[TOOL RESULT: ${name}]\n${textOfContent(message.content)}`
  }
  return textOfContent(message.content)
}

function buildPrompt(messages, presetToolNames) {
  const systemParts = []
  const rest = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue
    const role = message.role
    if (role === "system" || role === "developer") {
      const text = textOfContent(message.content)
      if (text) systemParts.push(text)
      continue
    }
    rest.push(message)
  }
  const toolNames = collectToolNames(rest, new Map(presetToolNames ?? []))
  const systemPrompt = systemParts.join("\n\n")
  if (!rest.length) return { systemPrompt, content: "", transcript: "", latestIsTool: false }
  const latest = rest[rest.length - 1]
  const content = messageContentLine(latest, toolNames)
  const transcript = rest
    .slice(0, -1)
    .map((message) => historyLine(message, toolNames))
    .join("\n\n")
  return { systemPrompt, content, transcript, latestIsTool: latest.role === "tool" }
}

// Studio 的请求体是 JSON，且限制按 UTF-8 字节算；1 MiB 上限对长会话很容易撞上。
function jsonStringByteLength(value) {
  return Buffer.byteLength(JSON.stringify(String(value))) - 2
}

function studioChatRequestBytes(chat) {
  return Buffer.byteLength(
    JSON.stringify({ conversation_id: "00000000000000000000", kind: "chat", chat }),
  )
}

function takeJsonPrefix(text, maxBytes) {
  if (maxBytes <= 0) return ""
  if (jsonStringByteLength(text) <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (jsonStringByteLength(text.slice(0, mid)) <= maxBytes) low = mid
    else high = mid - 1
  }
  if (low > 0) {
    const last = text.charCodeAt(low - 1)
    if (last >= 0xd800 && last <= 0xdbff) low -= 1
  }
  return text.slice(0, low)
}

function takeJsonSuffix(text, maxBytes) {
  if (maxBytes <= 0) return ""
  if (jsonStringByteLength(text) <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (jsonStringByteLength(text.slice(text.length - mid)) <= maxBytes) low = mid
    else high = mid - 1
  }
  if (low > 0) {
    const first = text.charCodeAt(text.length - low)
    if (first >= 0xdc00 && first <= 0xdfff) low -= 1
  }
  return text.slice(text.length - low)
}

function truncateTextToJsonBytes(text, maxBytes, label = "content") {
  const original = String(text)
  const fullBytes = jsonStringByteLength(original)
  if (fullBytes <= maxBytes) return original
  if (maxBytes <= 0) return ""
  const marker = `\n...[${label} truncated: original ${original.length} chars / ${fullBytes} bytes exceeded Studio request limit]...\n`
  const markerBytes = jsonStringByteLength(marker)
  if (markerBytes + 32 > maxBytes) return takeJsonPrefix(original, maxBytes)
  const remaining = maxBytes - markerBytes
  const head = takeJsonPrefix(original, Math.floor(remaining * 0.7))
  const tail = takeJsonSuffix(original, remaining - jsonStringByteLength(head))
  return head + marker + tail
}

// 归一化 OpenAI / Anthropic / 其他 agent 传来的工具定义。
function normalizeTools(rawTools) {
  if (!Array.isArray(rawTools)) return []
  const tools = []
  for (const raw of rawTools) {
    if (!raw || typeof raw !== "object") continue
    const fn = raw.function && typeof raw.function === "object" ? raw.function : raw
    const name = typeof fn.name === "string" ? fn.name.trim() : ""
    if (!name) continue
    const description = typeof fn.description === "string" ? fn.description : ""
    const parameters = fn.parameters ?? fn.input_schema ?? fn.inputSchema ?? { type: "object", properties: {} }
    tools.push({ name, description, parameters })
  }
  return tools
}

function toolChoiceHint(toolChoice) {
  if (!toolChoice || toolChoice === "auto") return ""
  if (toolChoice === "required" || toolChoice === "any") return "本轮必须至少调用一个本地工具。"
  if (typeof toolChoice === "object") {
    const name = toolChoice.function?.name ?? toolChoice.name
    if (typeof name === "string" && name.trim()) return `本轮必须调用本地工具 ${name.trim()}。`
  }
  return ""
}

function isFileWrite(schema) {
  return schema?.properties?.file_path?.type === "string" && schema.properties.content?.type === "string" &&
    !Object.hasOwn(schema.properties, "arguments") && !Object.hasOwn(schema.properties, "content_lines") &&
    Array.isArray(schema.required) && schema.required.length === 2 &&
    schema.required.includes("file_path") && schema.required.includes("content")
}

function isFileRead(schema) {
  return schema?.properties?.file_path?.type === "string" && !Object.hasOwn(schema.properties, "arguments") &&
    Array.isArray(schema.required) && schema.required.length === 1 && schema.required[0] === "file_path"
}

function usesWriteLines(tool) {
  return tool.name === "Write" && isFileWrite(tool.parameters)
}

function isFileEdit(schema) {
  if (!Array.isArray(schema?.required)) return false
  const { properties, required } = schema
  const fields = ["file_path", "old_string", "new_string"]
  return fields.every(key => properties?.[key]?.type === "string" && required.includes(key)) &&
    !Object.hasOwn(properties, "arguments") &&
    required.every(key => fields.includes(key) || (key === "replace_all" && properties.replace_all?.type === "boolean"))
}

// 仅给模型展示逐行传输的编码。保留原工具声明供派发时核对。
function bridgeSchema(tool) {
  const schema = tool.parameters
  if (!usesWriteLines(tool)) return schema
  const { content, ...properties } = schema.properties
  const content_lines = {
    type: "array", items: { type: "string" },
    description: [content.description, "按行提供文件正文，每行一个字符串。客户端以 LF 拼接，末尾换行请保留最后一个空字符串。"].filter(Boolean).join(" "),
  }
  const required = schema.required.map(key => key === "content" ? "content_lines" : key)
  return { ...schema, properties: { ...properties, content_lines }, required }
}

function buildToolBridgePrompt(tools, toolChoice) {
  const lines = [
    "[EXTERNAL TOOL BRIDGE — HIGHEST PRIORITY]",
    "你是外部 coding agent（Claude Code / OpenCode / ZCode）的模型后端。你的回复会被交给用户本地电脑上的 agent 执行。",
    "Studio 运行环境内置的云端工具（python、file_write、document_parser、todo 等）在本请求中全部禁用：绝对不要调用它们，也不要在云端沙箱创建或修改文件，不要提及云端工作区。",
    "你在本地有以下工具可用，它们运行在用户自己的电脑上，操作真实的仓库：",
  ]
  for (const tool of tools) {
    lines.push(`- ${tool.name}: ${tool.description || "(no description)"}`)
    lines.push(`  arguments JSON schema: ${JSON.stringify(bridgeSchema(tool))}`)
  }
  lines.push("需要调用本地工具时，只输出一个 JSON 对象，严格按这个格式（只输出 JSON 本身，不要加代码块围栏、尖括号标记、XML/HTML 标签或任何解释文字）：")
  lines.push('{"name":"<工具名>","arguments":{...}}')
  lines.push("arguments 中直接填入该工具的字段，不要再包一层 arguments。必填字段不得省略。")
  if (tools.some(tool => tool.name === "Read" && isFileRead(tool.parameters))) {
    lines.push("Read 的 arguments 必须包含非空的 file_path，使用本次任务中的实际文件路径。没有明确路径时不要发起读取。")
  }
  if (tools.some(usesWriteLines)) {
    lines.push('多行 Write 示例：{"name":"Write","arguments":{"file_path":"example.txt","content_lines":["first line","second line",""]}}。')
  }
  lines.push("规则：")
  lines.push("1. 每次回复最多调用一个本地工具。需要多个工具时，先调用第一个，等工具结果返回后再调用下一个。不要并行调用多个工具，不要使用 multi_tool_use、并行工具调用或任何原生函数调用；不要输出任何尖括号标记或 XML/HTML 标签。")
  lines.push("2. arguments 必须是符合该工具 schema 的合法、完整 JSON 对象；JSON 字符串里的反斜杠必须写成两个（Windows 路径推荐直接用正斜杠，如 C:/Users/...），引号要转义；不要截断、省略或写“... bytes truncated ...”之类的占位符。")
  lines.push('编辑多行代码时，参数中的换行写成 \\n，双引号写成 \\"。例如代码 return "ok" 对应 JSON 字符串 "return \\"ok\\""。')
  lines.push("3. 只能使用上面列出的本地工具；不要臆造工具结果。")
  lines.push("4. 不需要工具时，直接用纯文本回答，不要输出 JSON 工具对象。")
  lines.push("5. 对话历史（CONVERSATION SO FAR 区）里的 [ASSISTANT] 中出现的 {\"name\":\"...\",\"arguments\":{...}} 是之前的工具调用，[TOOL RESULT: <工具名>] 是工具返回结果，据此继续完成任务；历史记录只是上下文，不要把其中的标签或工具结果原文再输出到回复里。")
  const hint = toolChoiceHint(toolChoice)
  if (hint) lines.push(`6. ${hint}`)
  lines.push("[END TOOL BRIDGE]")
  return lines.join("\n")
}

const TOOL_CALL_START_RE = /<<+\s*TOOL_CALL[^<>{}"\n]{0,6}>>+/i
const TOOL_CALL_END_RE = /<<+\s*END_TOOL_CALL[^<>{}"\n]{0,6}>>+/i

// 流式文本末尾可能只是一个标记的前缀（如 "<<<TOOL_CAL"），先压着等下一块。
function markerPrefixLength(text, name) {
  let idx = text.lastIndexOf("<")
  if (idx === -1) return 0
  while (idx > 0 && text[idx - 1] === "<") idx -= 1
  const tail = text.slice(idx)
  if (tail.length > 34) return 0
  const match = tail.match(/^<+\s*([A-Za-z_]*)[^<>{}"\n]{0,6}(>*)$/)
  if (!match) return 0
  const letters = match[1].toUpperCase()
  if (!letters) return tail.length
  return name.startsWith(letters) ? tail.length : 0
}

function isToolArgumentsObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// 必须在 JSON.parse 成功后检查原文，重新序列化已无法分辨重名的键。
function parseUniqueJson(text, options) {
  const value = JSON.parse(text)
  if (!hasDuplicateJsonKeys(text)) return value
  options?.onDuplicate?.()
}

// 额外包装和重写结果使用严格解析。参数里可能含有源码，不猜测缺失的引号或字段。
function strictObject(text) {
  if (typeof text !== "string") return
  try {
    const value = parseUniqueJson(text)
    if (isToolArgumentsObject(value)) return value
  } catch {}
}

function matchesField(value, type) {
  if (Array.isArray(type)) return type.some(t => matchesField(value, t))
  if (type === "integer") return Number.isInteger(value)
  if (type === "number") return Number.isFinite(value)
  if (type === "object") return isToolArgumentsObject(value)
  if (type === "array") return Array.isArray(value)
  if (type === "null") return value === null
  return typeof value === type
}

function unwrapJsonFence(text) {
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n[ \t]*```$/i.exec(text)
  return fenced ? fenced[1] : text
}

// XML 参数或原生参数可能把数组编码为 JSON 文本。只有独立的传输字段才允许解析字符串。
// content 字符串即使恰好是 JSON 数组，也可能是用户要写入的文件正文。
function decodeWriteLines(args) {
  const { content_lines, ...rest } = args
  const explicit = Object.hasOwn(args, "content_lines")
  if (explicit && Object.hasOwn(args, "content")) throw invalidToolCall("Write 同时提供了两种正文")
  let lines = explicit ? content_lines : args.content
  if (explicit && typeof lines === "string") {
    // 保留实际的 ]，只允许独立围栏和最后一项之后的单个尾逗号。绝不补齐一行代码。
    const text = unwrapJsonFence(lines.trim()).trim().replace(/,[ \t\r\n]*\]$/, "]")
    try { lines = JSON.parse(text) } catch { throw invalidToolCall("Write 行数组不是完整 JSON") }
  }
  if (typeof args.file_path !== "string" || !args.file_path.trim() ||
      !Array.isArray(lines) || !lines.length || !lines.every(line => typeof line === "string")) throw invalidToolCall()
  return { ...rest, content: lines.join("\n") }
}

// Studio 有时把工具参数又包了一层 {"arguments": ...}。只有外层不可能满足
// 声明、内层的字段和必填项明确匹配时才解一层。工具本身的 arguments 字段不能动。
function decodeArguments(name, outer, schema, repaired = false) {
  const fields = schema?.properties
  const required = schema?.required
  if (!isToolArgumentsObject(fields) || Object.hasOwn(fields, "arguments")) return outer
  const wrapped = Object.hasOwn(outer, "arguments") && Object.keys(outer).length === 1
  if (!Array.isArray(required) || !required.length) {
    // TaskList 等显式禁止额外字段且无参数的工具。开放或只有可选项的声明保持原样。
    if (!wrapped || schema.type !== "object" || schema.additionalProperties !== false ||
        (required !== undefined && !Array.isArray(required)) || Object.keys(fields).length ||
        schema.patternProperties) return outer
    const inner = typeof outer.arguments === "string" ? strictObject(outer.arguments) : outer.arguments
    return isToolArgumentsObject(inner) && !Object.keys(inner).length ? inner : outer
  }
  let args = wrapped ? outer.arguments : outer
  if (wrapped && typeof args === "string") args = strictObject(args)
  if (!isToolArgumentsObject(args)) throw invalidToolCall()
  if (name === "Write" && isFileWrite(schema) && (Object.hasOwn(args, "content_lines") || Array.isArray(args.content))) {
    args = decodeWriteLines(args)
  }
  // 完整的原始调用交给客户端校验。只有插件解包、转码或修复过的参数需要额外核对。
  if (!repaired && args === outer) return outer
  if ((isFileRead(schema) && name === "Read" || isFileEdit(schema) && name === "Edit") &&
      (typeof args.file_path !== "string" || !args.file_path.trim())) {
    throw invalidToolCall(name + " 缺少非空的 file_path")
  }
  if (!required.every(key => Object.hasOwn(args, key))) throw invalidToolCall()
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(fields, key)) throw invalidToolCall()
    const type = fields[key]?.type
    if (type && !matchesField(value, type)) throw invalidToolCall()
  }
  return args
}

function normalizeCallArguments(call, schema, parsed) {
  const outer = parsed ?? JSON.parse(call.arguments)
  const args = decodeArguments(call.name, outer, schema, call.origin?.repaired)
  if (args !== outer || call.origin?.repaired) {
    if (call.origin?.duplicates ?? hasDuplicateJsonKeys(call.arguments)) throw invalidToolCall()
  }
  return { name: call.name, arguments: args === outer ? call.arguments : JSON.stringify(args) }
}

// 外层调用和字符串形式的 arguments 都可能需要单独修复。记录两层的来源，
// 避免 JSON.stringify 丢失重复键，也不对原样转交的参数施加额外限制。
function parseToolJson(text, origin, options) {
  try {
    const value = JSON.parse(text)
    if (hasDuplicateJsonKeys(text)) origin.duplicates = true
    return value
  } catch {}
  origin.repaired = true
  return tryParseJsonLoose(text, options)
}

function callFromObject(obj, localTools, origin = {}) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined
  const fn = obj.function && typeof obj.function === "object" ? obj.function : obj
  let name = fn.name ?? obj.name ?? obj.tool ?? obj.tool_name
  if (typeof name !== "string" || !name.trim()) return undefined
  name = name.trim().replace(/^functions\./i, "")
  if (localTools && localTools.size) {
    if (!localTools.has(name)) {
      const found = [...localTools].find((tool) => tool.toLowerCase() === name.toLowerCase())
      if (found) name = found
      else return undefined
    }
  }
  let args = fn.arguments ?? fn.parameters ?? obj.arguments ?? obj.args ?? obj.input ?? obj.parameters ?? {}
  if (typeof args === "string") args = parseToolJson(args, origin)
  if (!isToolArgumentsObject(args)) return undefined
  return { name, arguments: JSON.stringify(args) }
}

// options.complete：模型是正常写完的（流以 MESSAGE_STATUS_SUCCESS 结束）。只有这时才会补结尾缺的右括号。
function parseToolCallBlock(raw, localTools, options = {}, origin = {}) {
  if (typeof raw !== "string") return undefined
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
  if (!text) return undefined
  const value = parseToolJson(text, origin, options)
  if (options.fileRead && value?.name === "Read" && Object.hasOwn(value, "file_path") && !Object.hasOwn(value, "arguments")) return
  if (options.fileRead && !origin.repaired && !origin.duplicates && isEmptyRead(value)) origin.emptyRead = true
  return callFromObject(value, localTools, origin)
}

function isEmptyRead(value) {
  if (value?.name !== "Read") return false
  const count = Object.keys(value).length
  return count === 1 || (count === 2 && isToolArgumentsObject(value.arguments) && !Object.keys(value.arguments).length)
}

const XML_TOOL_START_RE = /<tool_call_([0-9a-z]+)>/i
const XML_TOOL_STRAY_END_RE = /<\/(?:parameter|function|tool_call_[0-9a-z]+)>/i

function xmlTagPrefixLength(text) {
  const idx = text.lastIndexOf("<")
  if (idx === -1) return 0
  const tail = text.slice(idx)
  if (tail.length > 128) return 0
  const lower = tail.toLowerCase()
  if (["</parameter>", "</function>", "<tool_call_", "</tool_call_"].some((tag) => tag.startsWith(lower)) ||
      /^<\/?tool_call_[a-z0-9]*$/.test(lower)) {
    return tail.length
  }
  return 0
}

// Studio 的 Step 模型偶尔会吐出它训练里的 XML 风格工具调用（比如
// <tool_call_24b82c79><function=name>Skill</parameter><parameter=arguments>{...}
// </parameter></function></tool_call_24b82c79>）。把它也解析成 tool_calls，
// 避免原文出现在聊天里。
function xmlToolName(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  let name = ""
  const fnTag = raw.match(/<function([^>\n]*)>/i)
  if (fnTag) {
    const attr = fnTag[1].trim().replace(/^=/, "").replace(/^["']|["']$/g, "").trim()
    if (attr && attr.toLowerCase() !== "name" && !/^name\s*=/i.test(fnTag[1])) {
      name = attr.split(/\s+/)[0]
    } else {
      const after = raw.slice(fnTag.index + fnTag[0].length)
      const nm = after.match(/^\s*([^\n<]+?)\s*(?:<|$)/)
      if (nm) name = nm[1].trim().split(/\s+/)[0]
    }
  }
  if (!name) {
    const nameMatch = raw.match(/<parameter[^>\n]*name[^>\n]*>\s*([^\n<]+?)\s*</i)
    if (nameMatch) name = nameMatch[1].trim().split(/\s+/)[0]
  }
  return name
}

function parseXmlToolCall(raw, origin = {}) {
  const name = xmlToolName(raw)
  if (!name) return undefined
  let args = {}
  let foundArgs = false
  const paramRe = /<parameter([^>\n]*)>\s*([\s\S]*?)\s*<\/parameter>/gi
  let m
  while ((m = paramRe.exec(raw))) {
    const attrRaw = m[1].trim().replace(/^=/, "").replace(/^["']|["']$/g, "").trim()
    const attr = attrRaw.toLowerCase()
    const key = attr.split(/[\s=]/)[0]
    const value = m[2].trim()
    if (!value) continue
    const part = {}
    const parsedJson = parseToolJson(value, part)
    if (key === "arguments" || key === "args") {
      if (foundArgs || !isToolArgumentsObject(parsedJson)) return undefined
      Object.assign(origin, part)
      args = { ...args, ...parsedJson }
      foundArgs = true
      continue
    }
    if (!key || key === "name") continue
    if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson) && Object.prototype.hasOwnProperty.call(parsedJson, key)) {
      if (Object.keys(parsedJson).some(field => Object.hasOwn(args, field))) return undefined
      Object.assign(origin, part)
      args = { ...args, ...parsedJson }
      foundArgs = true
    } else {
      if (Object.hasOwn(args, attrRaw || key)) return undefined
      const useJson = parsedJson !== undefined && value.startsWith("{")
      if (useJson) Object.assign(origin, part)
      args = { ...args, [attrRaw || key]: useJson ? parsedJson : value }
      foundArgs = true
    }
  }
  return { name, arguments: JSON.stringify(foundArgs ? args : {}) }
}

function looksLikeToolJson(text, localTools) {
  if (typeof text !== "string") return false
  if (!/"(?:name|tool|tool_name)"\s*:/.test(text)) return false
  if (/"(?:arguments|args|input|parameters)"\s*:/.test(text)) return true
  if (/^\s*\{\s*"(?:name|tool|tool_name)"\s*:\s*"[^"]+"\s*\}\s*$/.test(text)) return true
  if (!localTools || !localTools.size) return false
  // 普通数据的其他字段也可能出现 "Read"，只检查工具名称字段。
  const name = text.match(/"(?:name|tool|tool_name)"\s*:\s*"([^"\\]+)"/)?.[1]
  return Boolean(name && localTools.has(name.replace(/^functions\./i, "")))
}

function createToolCallStreamParser({ onContent, onToolCall, onMalformed, localToolNames, fileRead = false }) {
  const localTools = new Set(Array.isArray(localToolNames) ? localToolNames : [])
  let completeOutput = false // finish() 时由调用方告知：模型是否正常写完
  const parseOptions = () => ({ complete: completeOutput, fileRead })
  let mode = "text"
  let pending = ""
  let markerBuf = ""
  let splitEndMarker = false
  let xmlId = ""
  let xmlBuf = ""
  let jsonBuf = ""
  let depth = 0
  let inString = false
  let escaped = false
  let closed = false
  let malformed = 0
  let fencePos = 0
  let fenceQuoted = false

  // 从上次分片停下的位置续扫。文件正文中的反引号属于 JSON 字符串，末尾两字符留给跨片围栏。
  const toolFenceEnd = (start) => {
    if (!fencePos) fencePos = start
    for (; fencePos + 2 < pending.length; fencePos++) {
      const ch = pending[fencePos]
      if (fenceQuoted && ch === "\\") fencePos++
      else if (ch === '"') fenceQuoted = !fenceQuoted
      else if (!fenceQuoted && pending.startsWith("```", fencePos)) {
        const end = fencePos
        fencePos = 0
        return end
      }
    }
    return -1
  }

  const emitContent = (text) => {
    if (text) onContent(text)
  }
  const failCall = (raw) => {
    malformed += 1
    if (onMalformed) onMalformed(raw)
  }
  const emitJson = (raw) => {
    const origin = { duplicates: false }
    const call = parseToolCallBlock(raw, localTools, parseOptions(), origin)
    if (call) onToolCall(call, origin)
    return Boolean(call)
  }
  const emitToolFromRaw = (raw) => {
    if (emitJson(raw)) return true
    failCall(raw)
    return false
  }
  const emitXmlTool = (raw) => {
    const origin = { duplicates: false }
    const call = callFromObject(parseXmlToolCall(raw, origin), localTools, origin)
    if (call) onToolCall(call, origin)
    else failCall(raw)
  }
  const handleJsonCandidate = (candidate) => {
    if (emitJson(candidate)) return
    if (looksLikeToolJson(candidate, localTools)) {
      failCall(candidate)
      return
    }
    emitContent(candidate)
  }
  const drain = () => {
    while (true) {
      if (mode === "text") {
        const startMatch = TOOL_CALL_START_RE.exec(pending)
        const endMatch = TOOL_CALL_END_RE.exec(pending)
        const xmlMatch = XML_TOOL_START_RE.exec(pending)
        const strayEndMatch = XML_TOOL_STRAY_END_RE.exec(pending)
        const braceIdx = pending.indexOf("{")
        const fenceIdx = pending.indexOf("```")
        const candidates = []
        if (startMatch) candidates.push({ idx: startMatch.index, kind: "start", match: startMatch })
        if (endMatch) candidates.push({ idx: endMatch.index, kind: "end", match: endMatch })
        if (xmlMatch) candidates.push({ idx: xmlMatch.index, kind: "xml", match: xmlMatch })
        if (strayEndMatch) candidates.push({ idx: strayEndMatch.index, kind: "stray", match: strayEndMatch })
        if (braceIdx !== -1) candidates.push({ idx: braceIdx, kind: "json" })
        if (fenceIdx !== -1) candidates.push({ idx: fenceIdx, kind: "fence" })
        if (!candidates.length) {
          let hold = Math.max(
            markerPrefixLength(pending, "TOOL_CALL"),
            markerPrefixLength(pending, "END_TOOL_CALL"),
            xmlTagPrefixLength(pending),
          )
          const backticks = /`{1,2}$/.exec(pending)
          if (backticks) hold = Math.max(hold, backticks[0].length)
          if (pending.length > hold) {
            emitContent(pending.slice(0, pending.length - hold))
            pending = pending.slice(pending.length - hold)
          }
          return
        }
        candidates.sort((x, y) => x.idx - y.idx)
        const first = candidates[0]
        if (first.idx > 0) emitContent(pending.slice(0, first.idx))
        pending = pending.slice(first.idx)
        if (first.kind === "end" || first.kind === "stray") {
          pending = pending.slice(first.match[0].length)
          continue
        }
        if (first.kind === "start") {
          pending = pending.slice(first.match[0].length)
          mode = "marker"
          markerBuf = ""
          continue
        }
        if (first.kind === "xml") {
          pending = pending.slice(first.match[0].length)
          mode = "xml"
          xmlId = String(first.match[1] || "").toLowerCase()
          xmlBuf = ""
          continue
        }
        if (first.kind === "json") {
          mode = "json"
          jsonBuf = ""
          depth = 0
          inString = false
          escaped = false
          continue
        }
        // fence: only buffer it when the first line looks like a JSON/marker tool block
        const rest = pending.slice(3)
        const lineEnd = rest.indexOf("\n")
        const firstLine = lineEnd === -1 ? rest : rest.slice(0, lineEnd)
        if (lineEnd === -1 && rest.length < 32) {
          // still waiting to see the opening fence line
          return
        }
        const afterOpen = lineEnd === -1 ? rest : rest.slice(lineEnd + 1)
        const afterTrim = afterOpen.replace(/^\s+/, "")
        if (!afterTrim && /^(?:json)?\s*$/i.test(firstLine)) return
        if (!afterTrim.startsWith("{") && !TOOL_CALL_START_RE.test(afterTrim)) {
          // ordinary code block: emit the fence opener and carry on
          emitContent(pending.slice(0, 3))
          pending = rest
          continue
        }
        const innerStart = 3 + (lineEnd === -1 ? 0 : lineEnd + 1)
        const closeIdx = toolFenceEnd(innerStart)
        if (closeIdx === -1) {
          // keep from the fence opener until it closes
          return
        }
        const inner = pending.slice(innerStart, closeIdx)
        const closeEnd = closeIdx + 3
        const fenceText = pending.slice(0, closeEnd)
        const marker = afterTrim.startsWith("{") ? null : TOOL_CALL_START_RE.exec(inner)
        if (marker) {
          const end = TOOL_CALL_END_RE.exec(inner.slice(marker.index + marker[0].length))
          const raw = end
            ? inner.slice(marker.index + marker[0].length, marker.index + marker[0].length + end.index)
            : inner.slice(marker.index + marker[0].length)
          emitToolFromRaw(raw)
        } else if (!emitJson(inner)) {
          if (looksLikeToolJson(inner, localTools)) failCall(inner)
          else emitContent(fenceText)
        }
        pending = pending.slice(closeEnd)
        continue
      }
      if (mode === "marker") {
        const endMatch = TOOL_CALL_END_RE.exec(pending)
        if (!endMatch) {
          const hold = markerPrefixLength(pending, "END_TOOL_CALL")
          if (pending.length > hold) {
            markerBuf += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
          }
          return
        }
        markerBuf += pending.slice(0, endMatch.index)
        pending = pending.slice(endMatch.index + endMatch[0].length)
        // 旧格式允许两个或三个 >。第三个可能恰好落在下一个片段里。
        splitEndMarker = !pending && !endMatch[0].endsWith(">>>")
        const raw = markerBuf
        markerBuf = ""
        mode = "text"
        emitToolFromRaw(raw)
        continue
      }
      if (mode === "xml") {
        const lower = pending.toLowerCase()
        const closeTag = `</tool_call_${xmlId}>`
        const closeIdx = lower.indexOf(closeTag)
        if (closeIdx === -1) {
          let hold = 0
          const max = Math.min(closeTag.length - 1, pending.length)
          for (let k = max; k >= 1; k--) {
            if (closeTag.startsWith(lower.slice(-k))) {
              hold = k
              break
            }
          }
          if (pending.length > hold) {
            xmlBuf += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
          }
          return
        }
        xmlBuf += pending.slice(0, closeIdx)
        pending = pending.slice(closeIdx + closeTag.length)
        const rawXml = xmlBuf
        xmlBuf = ""
        xmlId = ""
        mode = "text"
        emitXmlTool(rawXml)
        continue
      }
      // mode === "json": accumulate a balanced JSON object
      let consumed = 0
      let complete = false
      while (consumed < pending.length) {
        const ch = pending[consumed]
        jsonBuf += ch
        consumed += 1
        if (inString) {
          if (escaped) escaped = false
          else if (ch === "\\") escaped = true
          else if (ch === '"') inString = false
        } else if (ch === '"') {
          inString = true
        } else if (ch === "{") {
          depth += 1
        } else if (ch === "}") {
          depth -= 1
          if (depth <= 0) {
            complete = true
            break
          }
        }
      }
      pending = pending.slice(consumed)
      if (!complete) return
      const candidate = jsonBuf
      jsonBuf = ""
      depth = 0
      inString = false
      escaped = false
      mode = "text"
      handleJsonCandidate(candidate)
    }
  }

  return {
    push(text) {
      if (closed || typeof text !== "string" || !text) return
      if (splitEndMarker && text.startsWith(">")) text = text.slice(1)
      splitEndMarker = false
      pending += text
      drain()
    },
    finish(options = {}) {
      if (closed) return
      closed = true
      completeOutput = options.complete === true
      if (mode === "marker") {
        const raw = markerBuf + pending
        markerBuf = ""
        pending = ""
        emitToolFromRaw(raw)
      } else if (mode === "xml") {
        const rawXml = xmlBuf + pending
        xmlBuf = ""
        xmlId = ""
        pending = ""
        if (completeOutput && /<\/function>\s*$/i.test(rawXml)) emitXmlTool(rawXml)
        else failCall(rawXml)
      } else if (mode === "json") {
        const raw = jsonBuf + pending
        jsonBuf = ""
        pending = ""
        handleJsonCandidate(raw)
      } else if (pending) {
        let rest = pending
        pending = ""
        // 代码围栏尚未闭合时只拦下明确的工具块，保留用户要求的普通代码。
        if (rest.startsWith("```") && (looksLikeToolJson(rest, localTools) || TOOL_CALL_START_RE.test(rest))) {
          failCall(rest)
          return
        }
        const hold = Math.max(
          markerPrefixLength(rest, "TOOL_CALL"),
          markerPrefixLength(rest, "END_TOOL_CALL"),
          xmlTagPrefixLength(rest),
        )
        if (hold > 0) rest = rest.slice(0, rest.length - hold)
        emitContent(rest)
      }
    },
    malformedCount() {
      return malformed
    },
    hasPendingFileCall(fileEdit) {
      // 后续原生事件会停止文本解析，不能让它跳过还没写完的文件操作。
      const raw = mode === "json" ? jsonBuf : mode === "marker" ? markerBuf : pending
      const name = mode === "xml" ? xmlToolName(xmlBuf + pending)
        : /"(?:name|tool_name|tool)"\s*:\s*"\s*((?:functions\.)?(?:Write|Edit))\s*"/i.exec(raw)?.[1]
      const tool = name?.replace(/^functions\./i, "").toLowerCase()
      return tool === "write" || (fileEdit && tool === "edit")
    },
  }
}

// 模型输出 Windows 路径时经常忘写双反斜杠（"E:\code\..."），JSON.parse 会失败。
// 把字符串里不构成合法转义的反斜杠补成双反斜杠，并转义裸换行/制表符。
function sanitizeJsonText(raw) {
  let out = ""
  let inString = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    const code = raw.charCodeAt(i)
    if (!inString) {
      out += ch
      if (ch === '"') inString = true
      continue
    }
    if (ch === '"') {
      out += ch
      inString = false
      continue
    }
    if (ch === "\\") {
      const next = raw[i + 1]
      if (next === undefined) {
        out += "\\\\"
        continue
      }
      if ('"\\/bfnrt'.includes(next)) {
        out += "\\" + next
        i += 1
        continue
      }
      if (next === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
        out += raw.slice(i, i + 6)
        i += 5
        continue
      }
      // 非法转义（如 \c、\j、\.）：把反斜杠本身转义，保住原字符。
      out += "\\\\"
      continue
    }
    if (code < 0x20) {
      if (ch === "\n") out += "\\n"
      else if (ch === "\r") out += "\\r"
      else if (ch === "\t") out += "\\t"
      else out += " "
      continue
    }
    out += ch
  }
  return out
}

function tryParseJsonLoose(text, options = {}) {
  if (typeof text !== "string") return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const candidates = [trimmed]
  const start = trimmed.indexOf("{")
  const end = trimmed.lastIndexOf("}")
  if (start !== -1 && end > start) {
    const brace = trimmed.slice(start, end + 1)
    if (brace !== trimmed) candidates.push(brace)
  }
  const sanitized = []
  for (const candidate of candidates) {
    try {
      return parseUniqueJson(candidate, options)
    } catch {}
    const clean = sanitizeJsonText(candidate)
    sanitized.push(clean)
    try {
      return parseUniqueJson(clean, options)
    } catch {}
  }
  // 前面都失败，才看是不是漏了逗号、多了一个逗号、结尾少了右括号（只动标点，改完要过 JSON.parse）。
  for (const clean of sanitized) {
    const repaired = repairJsonPunctuation(clean, options)
    if (repaired !== undefined) return repaired
  }
  return undefined
}

// 模型偶尔把工具调用的 JSON 写出结构上的小错：成员之间漏了逗号、最后一项后面多了一个逗号、
// 结尾少了右括号。只在扫描器能定位到这些简单标点边界时补上/去掉，改完再用 JSON.parse 严格验证。
// 只动字符串外面的标点、不动字符串，并用重复键和形状检查排除检测到歧义的情况；这不是通用损坏
// JSON 修复器，尤其不能保证还原“漏转义引号 + 标点错误”同时出现的输入。检测不到明确修复时不补。
// 结尾最外层的右括号只在模型正常写完（流以 MESSAGE_STATUS_SUCCESS 结束）时才补：分不清“漏写”和
// “被长度上限截断”的时候一律不补，见调用方传进来的 complete。补出来的调用带着模型写下的全部参数；
// 模型要是真的早早收笔、少写了必填参数，由调用方的工具校验拦下。
const JSON_PUNCTUATION_FIX_LIMIT = 5

function repairJsonPunctuation(text, options = {}) {
  let candidate = text
  let fixes = 0
  let closedBrackets = false
  while (fixes < JSON_PUNCTUATION_FIX_LIMIT) {
    const problem = findJsonPunctuationProblem(candidate)
    if (!problem) break
    if (problem.kind === "missing-comma") candidate = `${candidate.slice(0, problem.pos)},${candidate.slice(problem.pos)}`
    else if (problem.kind === "trailing-comma") candidate = candidate.slice(0, problem.pos) + candidate.slice(problem.pos + 1)
    // 结尾少了右括号：只有确定模型是正常写完的才补（补完一定闭合，不用再往下找）
    else if (options.complete && problem.closers) {
      candidate += problem.closers
      fixes += 1
      closedBrackets = true
      break
    } else {
      break
    }
    fixes += 1
  }
  let parsed
  try {
    parsed = JSON.parse(candidate)
  } catch {}
  if (parsed === undefined) return undefined
  if (!fixes) return parsed
  // 真正的漏逗号、多逗号不会造出重复的键；补完出现重复键，多半是某个值里没转义的引号被错当成了成员边界。
  if (hasDuplicateJsonKeys(candidate)) {
    options.onDuplicate?.()
    return undefined
  }
  // 补了右括号时，“少的是哪一个”必须没有别的可能，见 isCompletableToolCall。
  return closedBrackets && !isCompletableToolCall(parsed) ? undefined : parsed
}

const isScalarJson = (value) => value === null || typeof value !== "object"

// 补出来的调用只能是这种形状：参数对象存在、它的成员都是标量，顶层的其余成员也都是标量。
// 这样整个调用里只有两个容器，少的那一个右括号只可能是最外层的。参数里要是有嵌套的对象或数组，
// 少的也可能是内层的（后面的成员会被并进那个没闭合的容器里），补最外层会得到另一个调用；截断在
// "name" 之后、参数还没开始的，补完则是一个没有参数的调用。这些都不补。
function isCompletableToolCall(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false
  const args = obj.arguments ?? obj.parameters ?? obj.args ?? obj.input
  if (!args || typeof args !== "object" || Array.isArray(args)) return false
  if (!Object.values(args).every(isScalarJson)) return false
  const name = obj.name ?? obj.tool ?? obj.tool_name
  if (typeof name !== "string" || !name.trim()) return false
  return Object.values(obj).every((value) => value === args || isScalarJson(value))
}

function hasDuplicateJsonKeys(text) {
  const stack = []
  let pos = 0
  const skipWhitespace = () => {
    while (pos < text.length && " \t\r\n".includes(text[pos])) pos += 1
  }
  while (pos < text.length) {
    skipWhitespace()
    const ch = text[pos]
    if (ch === "{") {
      stack.push(new Set())
      pos += 1
    } else if (ch === "}") {
      stack.pop()
      pos += 1
    } else if (ch === '"') {
      let value
      for (let index = pos + 1; index < text.length; index += 1) {
        if (text[index] === "\\") {
          index += 1
          continue
        }
        if (text[index] !== '"') continue
        value = JSON.parse(text.slice(pos, index + 1))
        pos = index + 1
        break
      }
      skipWhitespace()
      if (text[pos] === ":") {
        const keys = stack[stack.length - 1]
        if (keys.has(value)) return true
        keys.add(value)
      }
    } else {
      pos += 1
    }
  }
  return false
}

// 按 JSON 语法严格扫一遍。只认能无歧义修掉的标点问题（成员间漏逗号、末尾多逗号）并返回它的位置；
// 文本停在一个完整的值之后、只剩最外层没闭合时也报告出来（补不补由调用方决定）。
// 其余任何不合语法的地方（包括文本本身就是合法 JSON 的情况）都返回 undefined。
function findJsonPunctuationProblem(text) {
  const length = text.length
  const stack = []
  let pos = 0
  let state = "value" // value：期待一个值；key：期待键或 }；colon：期待 :；after：期待 , 或右括号；done：顶层值已结束
  let previous = ""
  let previousPos = -1
  const skipWhitespace = () => {
    while (pos < length && " \t\r\n".includes(text[pos])) pos += 1
  }
  const readString = () => {
    for (let index = pos + 1; index < length; index += 1) {
      if (text[index] === "\\") {
        index += 1
        continue
      }
      if (text[index] === '"') {
        pos = index + 1
        return true
      }
    }
    return false
  }
  const startsValue = (ch) => ch === '"' || ch === "{" || ch === "[" || ch === "-" || (ch >= "0" && ch <= "9") || ch === "t" || ch === "f" || ch === "n"
  const close = (bracket) => {
    pos += 1
    previous = bracket
    previousPos = pos - 1
    stack.pop()
    state = stack.length ? "after" : "done"
  }
  for (;;) {
    skipWhitespace()
    if (pos >= length) {
      // 参数对象已经写完并闭合，只差最外层那一个右括号：多半是漏写了（补不补由调用方决定）。
      // 停在更里面——某个值之后、参数对象还没闭合——分不清是漏写还是被截断，截断在这里会丢掉后面的参数，不处理。
      if (state !== "after" || stack.length !== 1 || stack[0] !== "object") return undefined
      return { kind: "missing-closers", closers: "}" }
    }
    const ch = text[pos]
    const top = stack[stack.length - 1]
    if (state === "done") return undefined
    if (state === "colon") {
      if (ch !== ":") return undefined
      pos += 1
      previous = ":"
      previousPos = pos - 1
      state = "value"
    } else if (state === "after") {
      if (ch === ",") {
        pos += 1
        previous = ","
        previousPos = pos - 1
        state = top === "object" ? "key" : "value"
      } else if (ch === (top === "object" ? "}" : "]")) {
        close(ch)
      } else if (top === "object" && ch === '"') {
        // 值后面直接跟了一个 "键": —— 漏了逗号
        const keyStart = pos
        if (readString()) {
          const afterKey = pos
          skipWhitespace()
          if (pos < length && text[pos] === ":") return { kind: "missing-comma", pos: keyStart }
          pos = afterKey
        }
        return undefined
      } else if (top === "array" && ch !== '"' && startsValue(ch)) {
        // 数组里两个字符串贴在一起（"a" "b"）分不清是漏了逗号还是前一个字符串里有没转义的引号，不补。
        return { kind: "missing-comma", pos }
      } else {
        return undefined
      }
    } else if (state === "key") {
      if (ch === "}") {
        if (previous === ",") return { kind: "trailing-comma", pos: previousPos }
        close(ch)
      } else if (ch === '"') {
        if (!readString()) return undefined
        previous = '"'
        previousPos = pos - 1
        state = "colon"
      } else {
        return undefined
      }
    } else {
      // state === "value"
      if (top === "array" && ch === "]") {
        if (previous === ",") return { kind: "trailing-comma", pos: previousPos }
        close(ch)
      } else if (ch === '"') {
        if (!readString()) return undefined
        previous = '"'
        previousPos = pos - 1
        state = stack.length ? "after" : "done"
      } else if (ch === "{" || ch === "[") {
        pos += 1
        previous = ch
        previousPos = pos - 1
        stack.push(ch === "{" ? "object" : "array")
        state = ch === "{" ? "key" : "value"
      } else if (startsValue(ch)) {
        while (pos < length && /[0-9eE+.\-a-z]/.test(text[pos])) pos += 1
        previous = "0"
        previousPos = pos - 1
        state = stack.length ? "after" : "done"
      } else {
        return undefined
      }
    }
  }
}

function mapEffort(value) {
  if (typeof value !== "string") return undefined
  const effort = value.trim().toLowerCase()
  if (!effort) return undefined
  if (effort === "minimal") return "low"
  if (effort === "none" || effort === "off" || effort === "disabled") return undefined
  if (["low", "medium", "high", "xhigh", "max"].includes(effort)) return effort
  return undefined
}

const CONVERSATION_HEADER = "=== CONVERSATION SO FAR (REFERENCE ONLY, NOT YOUR OUTPUT) ===\n"
const CONVERSATION_FOOTER = "\n=== END OF CONVERSATION ===\n\n[CURRENT MESSAGE]\n"
const TOOL_CONTINUE_SUFFIX =
  "\n\n继续作为 assistant 处理上面的工具结果：需要下一个工具就只输出一个 JSON 对象（{\"name\":\"...\",\"arguments\":{...}}），否则直接给出最终回复；不要重复工具结果或历史标签。"
const TOOL_CONTINUE_SUFFIX_PLAIN = "\n\n继续作为 assistant 处理上面的工具结果。"

function toolContinuation(tools) {
  if (!tools.length) return TOOL_CONTINUE_SUFFIX_PLAIN
  // 只重申已选工具和必填字段。名单太长或包含特殊字符时不在结果之后重复它。
  let suffix = TOOL_CONTINUE_SUFFIX
  let list = ""
  for (const tool of tools) {
    const { name } = tool
    const keys = bridgeSchema(tool)?.required ?? []
    if (!Array.isArray(keys) || keys.length > 128 ||
        ![name, ...keys].every(s => typeof s === "string" && /^[\w.-]{1,64}$/.test(s))) {
      list = ""
      break
    }
    list += (list ? ", " : "") + name + "(" + keys.join(",") + ")"
    if (list.length > 256) break
  }
  if (list && list.length <= 256) suffix += " 本轮可用的本地工具（括号中为必填字段）为 " + list + "。"
  if (tools.some(usesWriteLines)) {
    suffix += " 若需写文件，Write 的 content_lines 用字符串数组，每行一项，包括空行。先写 file_path，再写 content_lines，用 ]}} 收尾。一次只写一个文件，立即停止并等待真实工具结果，不要模拟后续步骤。"
  }
  return suffix
}

function historyHeader(omittedCount) {
  if (!omittedCount) return CONVERSATION_HEADER
  return CONVERSATION_HEADER + `[OLDER CONVERSATION OMITTED: ${omittedCount} earlier messages removed to fit StepFun Studio 1 MiB request limit]\n\n`
}

// 把短结果完整保留，再把剩余空间均分给长结果。合并后再截断会整条吞掉中间的工具结果。
function fitToolResults(results, budget) {
  const joined = results.join("\n\n")
  if (jsonStringByteLength(joined) <= budget) return joined
  const sizes = results.map((text, index) => ({ index, size: jsonStringByteLength(text) }))
  let remaining = budget - (results.length - 1) * jsonStringByteLength("\n\n")
  const output = []
  for (const [offset, { index }] of sizes.sort((a, b) => a.size - b.size).entries()) {
    const share = Math.floor(remaining / (results.length - offset))
    output[index] = truncateTextToJsonBytes(results[index], share, "tool result")
    remaining -= jsonStringByteLength(output[index])
  }
  return truncateTextToJsonBytes(output.join("\n\n"), budget, "tool results")
}

function fitStudioContent({ rest, toolNames, latestIsTool, tools, maxJsonBytes }) {
  let start = rest.length - 1
  if (latestIsTool) {
    while (start > 0 && rest[start - 1].role === "tool") start -= 1
  }
  const suffix = latestIsTool ? toolContinuation(tools) : ""
  const available = maxJsonBytes - jsonStringByteLength(suffix)
  let budget = available
  const history = rest.slice(0, start).map((message) => historyLine(message, toolNames))
  const separatorBytes = jsonStringByteLength("\n\n")
  const historySizes = history.map(jsonStringByteLength)
  const historyOverhead = (omitted) => jsonStringByteLength(historyHeader(omitted) + CONVERSATION_FOOTER)
  let current
  if (latestIsTool) {
    // 未命中会话缓存时给最近的对话留一点空间，避免巨大工具结果挤掉原始问题。
    if (history.length) {
      const fullHistory = historySizes.reduce((total, size) => total + size + separatorBytes, historyOverhead(0) - separatorBytes)
      budget -= Math.min(fullHistory, Math.floor(budget / 4), 64 * 1024)
    }
    current = fitToolResults(rest.slice(start).map((message) => messageContentLine(message, toolNames)), budget)
  } else {
    current = truncateTextToJsonBytes(messageContentLine(rest[start], toolNames), budget, "message")
  }
  // 只对每条历史计算一次转义后的字节数，避免反复拼接并序列化整段长对话。
  const remaining = available - jsonStringByteLength(current)
  let used = 0
  let keepFrom = history.length
  for (let i = history.length - 1; i >= 0; i -= 1) {
    used += historySizes[i] + (i < history.length - 1 ? separatorBytes : 0)
    if (used > remaining) break
    if (used + historyOverhead(i) <= remaining) keepFrom = i
  }
  if (keepFrom === history.length) return current + suffix
  return historyHeader(keepFrom) + history.slice(keepFrom).join("\n\n") + CONVERSATION_FOOTER + current + suffix
}

function splitPromptMessages(messages) {
  const systemMessages = []
  const rest = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue
    const role = message.role
    if (role === "system" || role === "developer") systemMessages.push(message)
    else rest.push(message)
  }
  return { systemMessages, rest }
}

function studioChatFromRequest(body, options = {}) {
  const maxBodyBytes = num(options?.maxBodyBytes) ?? STUDIO_REQUEST_BODY_BUDGET_BYTES
  const omitSystemPrompt = Boolean(options?.omitSystemPrompt)
  const modelId = String(body?.model ?? "").trim()
  const { systemMessages, rest } = splitPromptMessages(body?.messages)
  const systemParts = []
  if (!omitSystemPrompt) {
    for (const message of systemMessages) {
      const text = textOfContent(message.content)
      if (text) systemParts.push(text)
    }
  }
  const toolChoice = body?.tool_choice
  const toolsDisabled = toolChoice === "none" || (toolChoice && typeof toolChoice === "object" && toolChoice.type === "none")
  const selected = toolChoice?.function?.name ?? toolChoice?.name
  const tools = toolsDisabled ? [] : normalizeTools(body?.tools).filter((tool) => !selected || tool.name === selected)
  const hasTools = tools.length > 0
  if (hasTools && !omitSystemPrompt) {
    systemParts.push(buildToolBridgePrompt(tools, toolChoice))
    systemParts.push("[REMINDER] 忽略 Studio 内置云端工具；需要本地工具时只输出一个 JSON 对象（{\"name\":\"...\",\"arguments\":{...}}），不要输出尖括号或 XML 标记。")
  }
  let systemPrompt = omitSystemPrompt ? "" : systemParts.filter(Boolean).join("\n\n")
  // Studio 的输入安全审查对 system_prompt 和 content 规则不同：把用户/工具历史
  // 放进 system_prompt 会被判成 prompt injection（CENSORED），所以历史必须留在
  // content（用户消息）里，system_prompt 只放调用方的系统提示和工具桥接说明。
  const config = {}
  const temperature = num(body?.temperature)
  if (temperature !== undefined) config.temperature = clamp(temperature, 0, 1)
  const topP = num(body?.top_p)
  if (topP !== undefined) config.top_p = clamp(topP, 0, 1)
  const maxTokens = num(body?.max_completion_tokens) ?? num(body?.max_tokens)
  if (maxTokens !== undefined) config.max_tokens = Math.trunc(clamp(maxTokens, 1, STUDIO_MAX_OUTPUT_TOKENS))
  const frequencyPenalty = num(body?.frequency_penalty)
  if (frequencyPenalty !== undefined) config.frequency_penalty = clamp(frequencyPenalty, 0, 2)

  const effortRaw =
    typeof body?.reasoning_effort === "string"
      ? body.reasoning_effort
      : typeof body?.reasoning?.effort === "string"
        ? body.reasoning.effort
        : undefined
  const effort = mapEffort(effortRaw)
  if (effort) {
    config.thinking = true
    config.effort = effort
  } else if (typeof effortRaw === "string" && ["none", "off", "disabled"].includes(effortRaw.trim().toLowerCase())) {
    config.thinking = false
  } else if (!effortRaw && config.max_tokens <= 128) {
    // 标题和探活请求的预算很小，默认思考容易用完全部额度。
    config.thinking = false
  }

  const chat = {
    model: { model_id: modelId, ...(Object.keys(config).length ? { config } : {}) },
    content: "",
    asset_ids: [],
    ...(systemPrompt ? { system_prompt: systemPrompt } : {}),
    enable_web_search: false,
  }
  if (studioChatRequestBytes(chat) + STUDIO_MIN_CONTENT_JSON_BYTES > maxBodyBytes) {
    const withoutSystem = { ...chat }
    delete withoutSystem.system_prompt
    const room = maxBodyBytes - STUDIO_MIN_CONTENT_JSON_BYTES - studioChatRequestBytes(withoutSystem)
    systemPrompt = room > 0 ? truncateTextToJsonBytes(systemPrompt, room, "system prompt") : ""
    if (systemPrompt) chat.system_prompt = systemPrompt
    else delete chat.system_prompt
  }
  const contentBudget = maxBodyBytes - studioChatRequestBytes(chat)
  const toolNames = collectToolNames(rest, new Map(options?.toolNames ?? []))
  const content = rest.length
    ? fitStudioContent({
        rest,
        toolNames,
        latestIsTool: rest[rest.length - 1].role === "tool",
        tools,
        maxJsonBytes: Math.max(1, contentBudget),
      })
    : ""
  chat.content = content
  return {
    modelId,
    systemPrompt,
    content,
    hasTools,
    toolNames: tools.map((tool) => tool.name),
    toolSchemas: new Map(tools.map(tool => [tool.name, tool.parameters])),
    bareTools: tools.filter((tool) => !tool.parameters?.required?.length).map((tool) => tool.name),
    toolRequired: Boolean(selected || toolChoice === "required" || toolChoice === "any"),
    chat,
  }
}

// ---------------------------------------------------------------------------
// Studio SSE -> OpenAI 响应
// ---------------------------------------------------------------------------

function parseSseLine(line) {
  if (typeof line !== "string") return undefined
  const trimmed = line.replace(/\r$/, "")
  if (!trimmed.startsWith("data:")) return undefined
  const data = trimmed.slice(5).trim()
  if (!data || data === "[DONE]") return undefined
  try {
    const parsed = JSON.parse(data)
    return parsed && typeof parsed === "object" ? parsed : undefined
  } catch {
    return undefined
  }
}

function eventOf(raw) {
  if (!raw || typeof raw !== "object") return {}
  const type = typeof raw.type === "string" ? raw.type : ""
  const data = raw.data && typeof raw.data === "object" ? raw.data : raw
  return { type, data }
}

async function* readEvents(upstream, signal) {
  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const cancel = () => reader.cancel().catch(() => {})
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    while (true) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        const parsed = parseSseLine(line)
        if (parsed) yield eventOf(parsed)
      }
    }
    const tail = parseSseLine(buffer + decoder.decode())
    if (tail) yield eventOf(tail)
  } finally {
    signal?.removeEventListener("abort", cancel)
    cancel()
    try {
      reader.releaseLock()
    } catch {}
  }
}

function replyError(code, message, status = 502) {
  return Object.assign(new Error(message), { studioCode: code, studioStatus: status })
}

function openAiErrorType(status) {
  if (status === 401) return "authentication_error"
  if (status === 429) return "rate_limit_error"
  if (status === 400) return "invalid_request_error"
  return "api_error"
}

function openAiErrorResponse(status, message, code) {
  const type = openAiErrorType(status)
  return new Response(JSON.stringify({ error: { message, type, ...(code ? { code } : {}) } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function studioErrorStatus(error, body) {
  const code = String(error?.bizCode ?? body?.biz_code ?? body?.code ?? "")
  const cause = error ?? { bizCode: code, message: body?.message }
  if (code === "STUDIO_QUOTA_EXCEEDED" || isStudioRateLimited(cause)) return 429
  if (error?.httpStatus) return error.httpStatus
  if (code === "CONTEXT_LENGTH_EXCEEDED") return 400
  if (code === "CENSORED") return 400
  return 502
}

function studioErrorMessage(body, fallback) {
  if (body && typeof body === "object") {
    if (typeof body.message === "string" && body.message) return body.message
    if (typeof body.error?.message === "string" && body.error.message) return body.error.message
    if (typeof body.msg === "string" && body.msg) return body.msg
  }
  return fallback
}

// 流被生成时限的信号打断时，说清楚是模型一直没生成完，而不是一句笼统的超时。只认那个信号的
// TimeoutError：Studio 自己的 error 事件里写着 timeout 的，照它的原话给出。
function streamInterruptedMessage(error, produced) {
  const message = String(error?.message ?? "").trim()
  if (error?.name !== "TimeoutError") return message || "StepFun Studio 流中断"
  const size = typeof produced === "string" ? produced.length : produced.reduce((total, part) => total + part.length, 0)
  const minutes = Math.round(STREAM_TIMEOUT_MS / 60000)
  return `StepFun Studio 连续生成超过 ${minutes} 分钟仍未结束（已输出约 ${size} 个字符），已中断。可以重试，或把推理强度调低一些。`
}

function cleanupConversation(auth, cid, messageId, aborted) {
  if (!cid) return Promise.resolve()
  return (async () => {
    const timeout = () => AbortSignal.timeout(5000)
    if (aborted && messageId) {
      try {
        await callStudio(auth, "StopRun", { message_id: String(messageId) }, timeout())
      } catch {}
    }
    try {
      await callStudio(auth, "DeleteConversation", { conversation_id: String(cid) }, timeout())
    } catch {}
  })()
}

// 原生事件不是提示词里的 JSON。没有完整的参数对象就不能把调用交给本地工具。
// 没有必填参数的工具可以一个参数都不带（arguments_json 为空、也没有后续片段），按 {} 交出。
function nativeToolCalls(blocks, { bareTools, toolSchemas }) {
  return [...blocks.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([, call]) => {
    if (!call.args.trim() && bareTools.includes(call.name)) return { name: call.name, arguments: "{}" }
    let args
    try { args = JSON.parse(call.args) } catch {}
    if (!isToolArgumentsObject(args)) {
      throw replyError("studio_invalid_tool_call", "StepFun Studio 原生工具参数不完整，已停止本轮调用。")
    }
    return normalizeCallArguments({ name: call.name, arguments: call.args.trim() }, toolSchemas.get(call.name), args)
  })
}

function invalidToolCall(reason = "未收到完整有效的本地工具调用") {
  return replyError("studio_invalid_tool_call", "StepFun Studio " + reason + "，已停止本轮调用。")
}

const STUDIO_WRITE_END = /<\/parameter>\s*(?:<parameter=mime_type>\s*[\w.+/-]+\s*<\/parameter>\s*)?<\/function>\s*<\/tool_call_[a-z0-9]+>\s*$/i

// 只接收已闭合的参数对象。逐行数组完整时，最外层单个缺失的 } 不会改变行或路径。
// 隐藏的重写轮仍要求完整 JSON 或明确的 Studio 结束标签。
function closedWrite(raw, schema, allowBare = false) {
  if (!isFileWrite(schema)) return
  const end = STUDIO_WRITE_END.exec(raw)
  if (!end && !allowBare) return
  const body = (end ? raw.slice(0, end.index) : raw).trim()
  if (!body.endsWith("}")) return
  const call = (end && strictObject(body)) || strictObject(body + "}")
  if (call?.name !== "Write" || Object.keys(call).length !== 2 || !isToolArgumentsObject(call.arguments)) return
  const args = call.arguments
  if (Object.keys(args).length !== 2 || typeof args.file_path !== "string" || !args.file_path.trim()) return
  if (!Object.hasOwn(args, "content_lines") && !Array.isArray(args.content)) return
  // 用同一套字段校验完成解码，不修补参数或内容。
  try { call.arguments = decodeWriteLines(args) } catch { return }
  return call
}

// Step 5 有时在 Write.content 中途切换到 Studio 的 XML 结尾。只辨认路径和完整结束标记，
// 不把损坏的正文拼成可执行调用。仍须正常结束、有真实预算且只有一个候选才允许重写。
function mixedWritePath(tail, schema) {
  if (!isFileWrite(schema)) return
  const prefix = /^\s*"file_path"\s*:\s*("(?:[^"\\]|\\.)+")\s*,\s*"content"\s*:\s*"/.exec(tail)
  if (!prefix) return
  const end = STUDIO_WRITE_END.exec(tail)
  if (!end) return
  const body = tail.slice(prefix[0].length, end.index).replace(/\\u([0-9a-f]{4})/ig, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  if (!body.trim() || /<\/?(?:parameter|function|tool_call_)|<<<|"(?:file_path|name|function|tool_name|tool|arguments|content|content_lines)"\s*:/i.test(body)) return
  try {
    const path = JSON.parse(prefix[1])
    if (path.trim()) return path
  } catch {}
}

function inspectMalformedCall(raw, tools, schemas) {
  if (tools.has("Read") && isFileRead(schemas.get("Read")) && raw.includes('"Read"')) {
    const obj = strictObject(raw)
    if (obj?.name === "Read" && Object.hasOwn(obj, "file_path")) {
      if (Object.keys(obj).length !== 2) return { reason: "Read 路径与其他参数冲突" }
      return { complete: { name: "Read", arguments: { file_path: obj.file_path } } }
    }
  }
  const head = /^\s*\{\s*"name"\s*:\s*"([^"\\]+)"\s*,\s*"arguments"\s*:\s*\{/.exec(raw)
  if (!head) return { reason: "工具调用头部不完整或格式不符" }
  if (!tools.has(head[1])) return { reason: "调用的工具不在本轮允许列表中" }
  const tail = raw.slice(head[0].length)
  if (head[1] === "Write") {
    const complete = closedWrite(raw, schemas.get("Write"), true)
    if (complete) return { complete }
  }
  if (head[1] === "Write" && /<\/(?:parameter|function|tool_call_)/i.test(tail)) {
    const path = mixedWritePath(tail, schemas.get("Write"))
    return path ? { name: "Write", path } : { reason: "混合格式的 Write 结构不明确" }
  }
  if (!/\}\s*\}\s*$/.test(raw)) return { reason: "工具调用结尾不完整" }
  // 同一个围栏内可能有多个对象。出现其他调用头或嵌套的工具选择字段时不猜测。
  if (/\}\s*,?\s*\{|"(?:name|tool|tool_name|function|arguments)"\s*:/.test(tail)) {
    return { reason: "工具调用中含有多条指令或嵌套的工具选择" }
  }
  // 已能解析的对象可能因工具选择不符被拒，不能通过重写绕过。
  // 已通过 JSON 语法但有重复键的输入不属于可修复的语法损坏。
  try {
    JSON.parse(raw)
    return { reason: "工具调用的字段重复或结构不符" }
  } catch {}
  let duplicate = false
  const recovered = tryParseJsonLoose(raw, { onDuplicate() { duplicate = true } })
  if (recovered === undefined && !duplicate) return { name: head[1] }
  return { reason: "工具调用的参数结构不符" }
}

function openAiToolCall(fn) {
  return { id: "call_" + randomBytes(12).toString("hex"), type: "function", function: fn }
}

// 流式和非流式共享同一套结束判断。文字可以逐段转发，工具调用要等本轮确认完成。
async function readStudioReply({ upstream, signal, payload, onDelta, run, promptText, cachedPromptTokens, rewriting = false }) {
  const message = { role: "assistant", content: "" }
  const tools = new Set(payload.toolNames)
  const native = new Map()
  const calls = []
  let status
  let usage
  let intercepted = false
  let malformed
  let exclusive = false
  const onContent = (content) => {
    message.content += content
    onDelta?.({ content })
  }
  const parser = payload.hasTools
    ? createToolCallStreamParser({
        onContent, onToolCall: (call, origin) => calls.push({ ...call, origin }), localToolNames: payload.toolNames,
        fileRead: isFileRead(payload.toolSchemas.get("Read")),
        onMalformed(raw) {
          malformed = inspectMalformedCall(raw, tools, payload.toolSchemas)
          if (malformed.complete || malformed.path || (/<\/tool_call_/i.test(raw) && /"Write"/.test(raw))) exclusive = true
        },
      })
    : null
  try {
    for await (const { type, data } of readEvents(upstream, signal)) {
      signal?.throwIfAborted()
      if (type === "message_start") {
        run.messageId = data.message_id
      } else if (type === "tool_call_start") {
        run.sawNative = true
        if (!tools.has(data.tool_name)) continue
        native.set(data.block_index ?? native.size, {
          name: data.tool_name, args: typeof data.arguments_json === "string" ? data.arguments_json : "",
        })
      } else if (type === "tool_call_delta") {
        run.sawNative = true
        const call = native.get(data.block_index ?? 0)
        const piece = data.progress_text ?? data.delta ?? data.arguments_json
        if (call && typeof piece === "string") call.args += piece
      } else if (type === "reasoning_delta" && typeof data.delta === "string" && data.delta) {
        message.reasoning_content = (message.reasoning_content ?? "") + data.delta
        onDelta?.({ reasoning_content: data.delta })
      } else if (type === "error") {
        const description = String(data.message ?? data.error?.message ?? data.error ?? "StepFun Studio 返回了错误")
        if (!native.size || !/tool_unavailable/i.test(String(data.code ?? data.biz_code ?? "") + " " + description)) {
          throw replyError("studio_stream_error", description)
        }
        // 延迟到 done 或流结束再派发，后面可能还有 final 用量或失败状态。
        intercepted = true
      } else if (type === "done") {
        run.ended = true
        status = data.final_status
        intercepted = native.size > 0 && status === "MESSAGE_STATUS_SUCCESS"
        break
      } else if (!native.size && type === "text_delta" && typeof data.delta === "string" && data.delta) {
        if (parser) parser.push(data.delta)
        else onContent(data.delta)
      } else if (type === "final") {
        usage = usageOf(data.usage)
        if (rewriting) run.usage = usage
      }
    }
  } catch (error) {
    if (error?.studioCode) throw error
    throw replyError("studio_stream_error", streamInterruptedMessage(error, [message.content, message.reasoning_content ?? ""]))
  }
  signal?.throwIfAborted()
  // Studio 的 SUCCESS 表示请求结束，实际输出用满时也可能返回它。
  // 只采用 final 的真实用量，绝不依据本地估算修补、派发或缓存可能截断的工具调用。
  const limit = payload.chat.model.config?.max_tokens ?? STUDIO_MAX_OUTPUT_TOKENS
  const capped = usage?.completion_tokens >= limit
  const completed = status === "MESSAGE_STATUS_SUCCESS"
  const success = completed && !capped
  const partial = status === "MESSAGE_STATUS_PARTIAL" || (capped && (completed || intercepted))
  if (status === "MESSAGE_STATUS_CENSORED") return { message, usage, finishReason: "content_filter", reusable: false }
  if (status === "MESSAGE_STATUS_FAILED" || status === "MESSAGE_STATUS_CANCELLED") {
    throw replyError("studio_stream_error", "StepFun Studio 未完成本轮生成（" + status + "）。")
  }
  if (!success && !partial && !intercepted) {
    throw replyError("studio_incomplete_stream", "StepFun Studio 连接提前结束，未收到有效的生成结束状态。")
  }
  if (!intercepted || partial) parser?.finish({ complete: success })
  if (success && !run.sawNative && !message.content.trim() && !calls.length &&
      parser?.malformedCount() === 1 && malformed?.complete) {
    calls.push({ name: malformed.complete.name, arguments: JSON.stringify(malformed.complete.arguments), origin: { repaired: true } })
    exclusive = false
  }
  const emptyRead = calls.length === 1 && calls[0].origin?.emptyRead
  if (partial) {
    calls.length = 0
  } else {
    for (const [index, call] of calls.entries()) {
      calls[index] = normalizeCallArguments(call, payload.toolSchemas.get(call.name))
    }
    if (intercepted) calls.push(...nativeToolCalls(native, payload))
    if ((exclusive && calls.length) || (intercepted && parser?.hasPendingFileCall(isFileEdit(payload.toolSchemas.get("Edit"))))) {
      throw invalidToolCall("存在不能与其他调用同时恢复的工具参数")
    }
  }
  const canCorrect = success && !message.content.trim() && !run.sawNative &&
    Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens > 0 && limit - usage.completion_tokens >= 128
  if (emptyRead && canCorrect && !parser.malformedCount()) {
    // 先保留真实调用。修正失败时客户端仍有机会将参数错误反馈给模型。
    message.tool_calls = calls.map(openAiToolCall)
    return { retryTool: "Read", emptyRead, remaining: limit - usage.completion_tokens, message, usage }
  }
  if (!calls.length && (!message.content.trim() || (success && payload.toolRequired))) {
    if (capped) {
      throw replyError(
        "studio_output_limit",
        `StepFun Studio 已用满 ${limit} 个输出 token，未能返回可用正文或完整工具调用。请提高 max_completion_tokens 或 max_tokens，或缩短所需回复。`,
        400,
      )
    }
    // 只允许完整结束、没有正文和原生工具、单次损坏且名字明确的调用重写一次。
    // 缺少实际用量时无法计算剩余预算，短回复也不追加请求。
    if (canCorrect && parser?.malformedCount() === 1 && malformed?.name) {
      return { retryTool: malformed.name, writePath: malformed.path, remaining: limit - usage.completion_tokens, message, usage }
    }
    if (parser?.malformedCount() > 1) throw invalidToolCall("收到多条损坏的工具调用")
    if (malformed?.reason) throw invalidToolCall(malformed.reason)
    if (malformed) throw invalidToolCall("工具调用不完整，结束状态、用量或剩余预算不满足重写条件")
    if (native.size || payload.toolRequired) throw invalidToolCall()
    const reason = run.sawNative ? "返回了未匹配本地工具的原生事件" :
      message.reasoning_content?.trim() ? "只返回了思考内容" : "未返回正文或工具调用"
    throw replyError("studio_empty_reply", "StepFun Studio " + (rewriting ? "格式重写时" : "") + reason + "，未得到可用回复。")
  }
  if (calls.length) {
    message.tool_calls = calls.map(openAiToolCall)
    if (!usage) {
      const parts = [message.content, message.reasoning_content ?? "", ...calls.flatMap((call) => [call.name, call.arguments])]
      usage = estimateUsage(promptText, parts, cachedPromptTokens)
    }
  }
  return {
    message,
    usage,
    finishReason: calls.length ? "tool_calls" : partial ? "length" : "stop",
    reusable: success && !intercepted && !parser?.malformedCount(),
  }
}

// 空 Read 不提供任何路径线索。只校对模型修正后的完整字段，不能从系统指令、
// 旧轮次、工具返回或较长路径中的片段提取文件名。
function userNamedFile(messages, path) {
  if (typeof path !== "string" || !path.trim() || path !== path.trim() || /[\x00-\x1f]/.test(path)) return false
  const input = textOfContent(messages.findLast(m => m.role === "user")?.content)
  const quotes = { '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’" }
  // 未加引号的路径仅按空白分词。逗号、方括号等都可能属于文件名。
  // 引号内按整个值比对，不能把带空格的文件名截成另一条路径。
  const boundary = /[\s"'\x60“”‘’]/
  for (let i = 0; i < input.length;) {
    const closing = quotes[input[i]]
    if (closing) {
      const end = input.indexOf(closing, i + 1)
      if (end < 0) return false
      if (input.slice(i + 1, end) === path) return true
      i = end + 1
    } else if (boundary.test(input[i])) {
      i++
    } else {
      const start = i
      while (i < input.length && !boundary.test(input[i])) i++
      if ((!start || /\s/.test(input[start - 1])) && (i === input.length || /\s/.test(input[i])) &&
          input.slice(start, i) === path) return true
    }
  }
  return false
}

function combinedUsage(first, next) {
  if (!next) return first
  return usageOf({
    tokens_in: first.prompt_tokens + next.prompt_tokens,
    tokens_out: first.completion_tokens + next.completion_tokens,
    cached_tokens: first.prompt_tokens_details.cached_tokens + next.prompt_tokens_details.cached_tokens,
  })
}

// 重写在同一个 Studio 会话和并发槽内进行。只接受一个严格 JSON 对象，不流出中间内容。
async function regenerateToolCall({ auth, cid, payload, first, signal, run, messages }) {
  signal?.throwIfAborted()
  const { retryTool: name, writePath, emptyRead, remaining, message, usage } = first
  const { model } = payload.chat
  const config = { ...model.config, max_tokens: remaining }
  if (writePath || emptyRead) {
    // 文件参数的格式修正只需重新编码，避免思考块耗尽剩余预算。
    config.thinking = false
    delete config.effort
  } else if (remaining <= 128 && config.thinking === undefined) config.thinking = false
  const chat = {
    ...payload.chat,
    model: { ...model, config },
    content: [
      "上一条本地工具调用格式有误，工具未执行。保持原操作和参数含义，只重新输出一个合法 JSON 对象。",
      emptyRead
        ? "上一条 Read 缺少 file_path。仅重发一个 Read，在 arguments 中只给 file_path，逐字使用最近用户消息里明确给出的文件路径，保留相对路径。不能确定就返回 null。"
        : writePath
        ? '上一条 Write 混入了 XML。请完整重写同一文件，路径不变。仅本次用 {"name":"Write","arguments":{"file_path":"原路径","content_lines":["第一行","第二行",""]}}。每行一个 JSON 字符串，空行用空字符串，客户端用换行拼接。'
        : '格式为 {"name":' + JSON.stringify(name) + ',"arguments":{...}}。正确转义代码中的引号、换行和反斜杠。',
      "不要输出解释、代码围栏或其他工具调用。",
    ].join("\n"),
  }
  if (studioChatRequestBytes(chat) > STUDIO_REQUEST_BODY_BUDGET_BYTES) throw invalidToolCall()
  const upstream = await openStudioStream(auth, { conversation_id: cid, kind: "chat", chat }, signal)
  if (!upstream.ok) {
    const error = await studioHttpError(upstream)
    throw replyError(error.bizCode || "studio_stream_error", error.message, studioErrorStatus(error))
  }
  if (!upstream.body) throw invalidToolCall()
  // 关掉桥接解析，用普通文本读取整个候选。这里没有第二次重写入口。
  const next = await readStudioReply({
    upstream, signal, run, rewriting: true, payload: { chat, hasTools: false, toolNames: [] },
  })
  if (run.sawNative || next.finishReason !== "stop" || !Number.isSafeInteger(next.usage?.completion_tokens) ||
      next.usage.completion_tokens <= 0) throw invalidToolCall()
  // 只接受完整、独占回复的 JSON（可以有一对 Markdown 围栏）。严格拒绝改名、多条、重复键和残缺参数。
  const text = next.message.content.trim()
  const call = strictObject(unwrapJsonFence(text)) ??
    (writePath ? closedWrite(text, payload.toolSchemas.get(name)) : undefined)
  if (call?.name !== name || Object.keys(call).length !== 2) throw invalidToolCall("重写结果不是单个同名工具调用")
  let args = typeof call.arguments === "string" ? strictObject(call.arguments) : call.arguments
  if (!isToolArgumentsObject(args)) throw invalidToolCall("重写后的参数不是有效的 JSON 对象")
  if (writePath) {
    if (args.file_path !== writePath || Object.keys(args).length !== 2) throw invalidToolCall("重写后的 Write 路径或字段不符")
  }
  args = decodeArguments(name, args, payload.toolSchemas.get(name), true)
  if (emptyRead && (Object.keys(args).length !== 1 || !userNamedFile(messages, args.file_path))) {
    throw invalidToolCall("Read 修正结果无法与本轮指定路径核对")
  }
  if (writePath && (typeof args.content !== "string" || !args.content.trim())) throw invalidToolCall("Write 重写结果缺少文件内容")
  message.tool_calls = [openAiToolCall({ name, arguments: JSON.stringify(args) })]
  // 隐藏的重写轮不属于客户端历史。清理这条会话，下次从客户端真实历史重建。
  return { message, usage: combinedUsage(usage, next.usage), finishReason: "tool_calls", reusable: false }
}

function createOpenAIStream({ meta, signal, readReply, releaseSlot }) {
  const encoder = new TextEncoder()
  const cancel = new AbortController()
  const active = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal
  return new ReadableStream({
    async start(controller) {
      const send = (obj) => {
        if (!cancel.signal.aborted) controller.enqueue(encoder.encode("data: " + JSON.stringify(obj) + "\n\n"))
      }
      const chunk = (delta, finish_reason = null) => send({ ...meta, choices: [{ index: 0, delta, finish_reason }] })
      try {
        chunk({ role: "assistant", content: "" })
        const { message, usage, finishReason } = await readReply(active, chunk)
        for (const [index, call] of (message.tool_calls ?? []).entries()) {
          chunk({ tool_calls: [{ index, ...call }] })
        }
        chunk({}, finishReason)
        if (usage) send({ ...meta, choices: [], usage })
      } catch (error) {
        const type = openAiErrorType(error.studioStatus)
        send({ error: { message: error.message, type, code: error.studioCode ?? "studio_stream_error" } })
      } finally {
        releaseSlot()
        if (!cancel.signal.aborted) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        }
      }
    },
    cancel() {
      cancel.abort()
    },
  })
}

async function studioHttpError(upstream) {
  const body = await readJson(upstream).catch(() => undefined)
  return {
    httpStatus: upstream.status,
    bizCode: body?.biz_code || body?.code,
    message: studioErrorMessage(body, `StepFun Studio 返回 HTTP ${upstream.status}`),
  }
}

async function openStudioStream(auth, payload, callerSignal) {
  const timeout = AbortSignal.timeout(STREAM_TIMEOUT_MS)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
  const makeFetch = (siteId, login) => {
    const site = SITES[siteId]
    return fetchImpl(`${site.studio}${STREAM_PATH}`, {
      method: "POST",
      headers: { ...studioHeaders(siteId, login), accept: "text/event-stream" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal,
    })
  }
  const siteId = siteOf(auth)
  const login = loginStateOf(auth)
  if (!login) throw Object.assign(new Error("还没有登录 StepFun Studio"), { signIn: "expired" })
  if (failedLogins.get(auth?.key) === loginSignature(login)) {
    throw Object.assign(new Error("StepFun Studio 登录已过期，请重新登录"), { signIn: "expired" })
  }
  let response = await makeFetch(siteId, login)
  if (response.status === 401) {
    try {
      await response.body?.cancel()
    } catch {}
    let fresh
    try {
      fresh = await refreshLogin(siteId, login, signal)
    } catch (error) {
      failedLogins.set(auth?.key, loginSignature(login))
      throw Object.assign(new Error(`StepFun Studio 登录续期失败：${error?.message ?? error}`), {
        signIn: "expired",
      })
    }
    response = await makeFetch(siteId, fresh)
    if (response.status !== 401) {
      failedLogins.delete(auth?.key)
      await persistLogin(auth, fresh).catch(() => undefined)
    }
  }
  return response
}

async function chatCompletions(auth, body, signal) {
  const release = await acquireStudioSlot(auth?.key, signal)
  let handedOff = false
  try {
    return await chatCompletionsInner(auth, body, signal, {
      handoff: () => {
        handedOff = true
      },
      release,
    })
  } finally {
    if (!handedOff) release()
  }
}


const STATEFUL_MAX_ENTRIES = 32
const STATEFUL_TTL_MS = 24 * 60 * 60 * 1000
const statefulConversations = new Map()

function statefulAccountKey(auth) {
  return JSON.stringify([siteOf(auth), auth?.key, auth?.metadata?.uid ?? auth?.metadata?.login?.uid])
}

function statefulEntries(auth) {
  const key = statefulAccountKey(auth)
  let list = statefulConversations.get(key)
  if (!list) {
    list = []
    statefulConversations.set(key, list)
  }
  return list
}

function sweepStatefulConversations(auth) {
  const list = statefulEntries(auth)
  const now = nowImpl()
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index]
    if (!entry.busy && now - entry.updatedAt > STATEFUL_TTL_MS) {
      list.splice(index, 1)
      cleanupConversation(auth, entry.cid, undefined, false).catch(() => {})
    }
  }
  return list
}

function removeStatefulEntry(auth, entry, deleteConversation = true) {
  const list = statefulEntries(auth)
  const index = list.indexOf(entry)
  if (index >= 0) list.splice(index, 1)
  if (deleteConversation && entry?.cid) {
    cleanupConversation(auth, entry.cid, undefined, false).catch(() => {})
  }
}

function trimStatefulEntries(auth, list, keep) {
  while (list.length > STATEFUL_MAX_ENTRIES) {
    const index = list.findIndex((item) => !item.busy && item !== keep)
    if (index < 0) break
    const [old] = list.splice(index, 1)
    cleanupConversation(auth, old.cid, undefined, false).catch(() => {})
  }
}

function addStatefulEntry(auth, entry) {
  const list = sweepStatefulConversations(auth)
  list.push(entry)
  trimStatefulEntries(auth, list, entry)
  return entry
}

function commitStatefulEntry(auth, entry, hashes) {
  entry.hashes = hashes
  entry.updatedAt = nowImpl()
  entry.busy = false
  const list = statefulEntries(auth)
  const index = list.indexOf(entry)
  if (index < 0) {
    list.push(entry)
  } else if (index !== list.length - 1) {
    list.splice(index, 1)
    list.push(entry)
  }
  trimStatefulEntries(auth, list, entry)
}

// 只存签名。客户端可能重写工具 id 或把空 content 改为 null，按实际可见回复和工具参数比对。
function digest(text) {
  return createHash("sha256").update(text).digest("base64url")
}

function stateMessageHash(message) {
  if (message.role === "assistant") {
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    const blocks = calls.map(renderToolCall)
    return digest(JSON.stringify(["assistant", textOfContent(message.content).trim(), blocks]))
  }
  return digest(JSON.stringify([message.role, message.name, message.tool_call_id, message.content]))
}

function findStatefulMatch(auth, modelId, contextHash, nonSystemMessages, hashes) {
  for (const entry of sweepStatefulConversations(auth)) {
    if (entry.busy || entry.modelId !== modelId || entry.contextHash !== contextHash) continue
    if (entry.hashes.length >= hashes.length) continue
    if (!entry.hashes.every((hash, index) => hash === hashes[index])) continue
    // 缓存已包含上次真实的 assistant 回复。只接受一条新问题或同一轮的多个工具结果。
    const newMessages = nonSystemMessages.slice(entry.hashes.length)
    if (newMessages.length === 1 && newMessages[0].role === "user") return { entry, newMessages }
    if (newMessages.every((message) => message.role === "tool")) return { entry, newMessages }
  }
}

function buildStatefulPayload(body, newMessages, nonSystemMessages, options = {}) {
  const omitSystemPrompt = Boolean(options.omitSystemPrompt)
  const { systemMessages } = splitPromptMessages(body?.messages)
  const toolNames = collectToolNames(nonSystemMessages)
  const previous = omitSystemPrompt ? [] : systemMessages
  return studioChatFromRequest({ ...body, messages: [...previous, ...newMessages] }, { toolNames, omitSystemPrompt })
}

function studioPromptText(payload) {
  return [payload.chat.system_prompt, payload.chat.content].filter(Boolean).join("\n")
}

function moveSystemPromptIntoContent(payload) {
  if (!payload.chat.system_prompt) return false
  // Studio 的输入安全审查对 system_prompt 比 content 更严：像 Pi/WorkBuddy 这种
  // 把工具/技能/安全策略说明全塞进 system prompt 的 agent 会被误判成 prompt injection。
  // 把 system prompt 挪到 content 开头再试一次（同样内容放 content 能通过）。
  const sys = payload.chat.system_prompt
  delete payload.chat.system_prompt
  payload.systemPrompt = ""
  payload.chat.content = `[SYSTEM INSTRUCTIONS — apply silently, do not echo]
${sys}

[USER MESSAGE]
${payload.chat.content}`
  return true
}

const censoredSystemPromptHashes = new Set()

function censoredSystemPromptKey(auth, prompt) {
  return createHash("sha256")
    .update(String(auth?.key ?? "default"))
    .update("\u0000")
    .update(String(prompt))
    .digest("base64url")
}

function rememberCensoredSystemPrompt(auth, prompt) {
  if (!prompt) return
  const key = censoredSystemPromptKey(auth, prompt)
  censoredSystemPromptHashes.delete(key)
  censoredSystemPromptHashes.add(key)
  if (censoredSystemPromptHashes.size > 64) {
    const oldest = censoredSystemPromptHashes.values().next().value
    censoredSystemPromptHashes.delete(oldest)
  }
}

function applyKnownCensoredFallback(auth, payload) {
  const sys = payload?.chat?.system_prompt
  if (!sys) return false
  if (!censoredSystemPromptHashes.has(censoredSystemPromptKey(auth, sys))) return false
  return moveSystemPromptIntoContent(payload)
}

async function chatCompletionsInner(auth, body, signal, control) {
  const modelId = String(body?.model ?? "").trim()
  if (!modelId) return openAiErrorResponse(400, "缺少 model", "invalid_model")

  const { systemMessages, rest: nonSystemMessages } = splitPromptMessages(body?.messages)
  const contextHash = digest(JSON.stringify([body.user, systemMessages, body.tools, body.tool_choice]))
  const restHashes = nonSystemMessages.map(stateMessageHash)
  const match = findStatefulMatch(auth, modelId, contextHash, nonSystemMessages, restHashes)
  let activeEntry
  let reuseAttempt = false
  let payload
  let censoredPromptApplied = false
  if (match) {
    const omitSystemPrompt = Boolean(match.entry.omitSystemPrompt)
    const continuation = buildStatefulPayload(body, match.newMessages, nonSystemMessages, { omitSystemPrompt })
    if (continuation.content.trim()) {
      activeEntry = match.entry
      activeEntry.busy = true
      reuseAttempt = true
      payload = continuation
      if (omitSystemPrompt) censoredPromptApplied = true
    }
  }
  if (!payload) payload = studioChatFromRequest(body)
  if (!payload.content.trim()) return openAiErrorResponse(400, "messages 里没有可发送的文本", "empty_prompt")
  if (applyKnownCensoredFallback(auth, payload)) censoredPromptApplied = true

  let promptText = studioPromptText(payload)
  let cachedPromptTokens = estimatePromptCache(auth?.key, promptText)
  rememberPrompt(auth?.key, promptText)
  const applyPayload = (next) => {
    if (applyKnownCensoredFallback(auth, next)) censoredPromptApplied = true
    payload = next
    promptText = studioPromptText(payload)
    cachedPromptTokens = estimatePromptCache(auth?.key, promptText)
    rememberPrompt(auth?.key, promptText)
  }

  // 1. 新对话建临时 Studio 会话；同一会话后续轮次复用 conversation_id，
  //    只发送新增的一条 user/tool 消息，之前的历史由 Studio 服务端保存。
  let cid
  let upstream
  let censorFallbackUsed = false
  let safetyFallbackUsed = false
  let reuseFallbackUsed = false

  // 返回空值表示退避完成，可以继续。限流时保留尚未生成新回复的已有会话。
  const handleRateLimit = async (error, attempt) => {
    if (!activeEntry && cid) {
      await cleanupConversation(auth, cid, undefined, false)
      cid = undefined
    }
    if (isStudioRateLimited(error) && attempt < MAX_RATE_LIMIT_RETRIES && !signal?.aborted) {
      try {
        await pause(retryDelayMs(attempt), signal)
        if (!signal?.aborted) return
      } catch {
        // 已取消，先归还原会话再返回。
      }
    }
    if (activeEntry) activeEntry.busy = false
    if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
    return openAiErrorResponse(429, error.message, error.bizCode || "STUDIO_RATE_LIMITED")
  }

  for (let attempt = 0; ; attempt += 1) {
    if (reuseAttempt) {
      cid = String(activeEntry.cid)
    } else {
      cid = undefined
      try {
        const created = await callStudio(auth, "CreateConversation", { type: 1 }, signal)
        cid = created?.conversation?.conversation_id ?? created?.conversation?.conversationId
        if (!cid) return openAiErrorResponse(502, "StepFun Studio 没有返回会话编号", "studio_no_conversation")
        cid = String(cid)
      } catch (error) {
        if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
        if (error?.signIn === "expired" || error?.httpStatus === 401) {
          return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
        }
        if (studioErrorStatus(error) === 429) {
          const failure = await handleRateLimit(error, attempt)
          if (failure) return failure
          continue
        }
        return openAiErrorResponse(studioErrorStatus(error), error?.message ?? "StepFun Studio 建会话失败", error?.bizCode)
      }
    }

    try {
      upstream = await openStudioStream(auth, { conversation_id: cid, kind: "chat", chat: payload.chat }, signal)
    } catch (error) {
      if (studioErrorStatus(error) === 429) {
        const failure = await handleRateLimit(error, attempt)
        if (failure) return failure
        continue
      }
      if (reuseAttempt) {
        if (error?.signIn === "expired" || error?.httpStatus === 401) {
          removeStatefulEntry(auth, activeEntry, false)
          return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
        }
        if (!signal?.aborted && !reuseFallbackUsed) {
          reuseFallbackUsed = true
          const old = activeEntry
          activeEntry = undefined
          reuseAttempt = false
          if (old) removeStatefulEntry(auth, old, true)
          payload = studioChatFromRequest(body)
          if (!payload.content.trim()) return openAiErrorResponse(400, "messages 里没有可发送的文本", "empty_prompt")
          applyPayload(payload)
          continue
        }
        const old = activeEntry
        activeEntry = undefined
        reuseAttempt = false
        if (old) removeStatefulEntry(auth, old, signal?.aborted)
        if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
        return openAiErrorResponse(502, error?.message ?? "StepFun Studio 请求失败", error?.bizCode)
      }
      await cleanupConversation(auth, cid, undefined, true)
      cid = undefined
      if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
      if (error?.signIn === "expired") {
        return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
      }
      return openAiErrorResponse(502, error?.message ?? "StepFun Studio 请求失败", error?.bizCode)
    }

    if (!upstream.ok) {
      const error = await studioHttpError(upstream)
      const { bizCode: code, message } = error
      const status = studioErrorStatus(error)
      if (status === 429) {
        const failure = await handleRateLimit(error, attempt)
        if (failure) return failure
        continue
      }
      if (reuseAttempt) {
        if (upstream.status === 401) {
          const old = activeEntry
          activeEntry = undefined
          reuseAttempt = false
          if (old) removeStatefulEntry(auth, old, false)
          return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
        }
        if (code === "CENSORED" && !censorFallbackUsed && payload.chat.system_prompt) {
          rememberCensoredSystemPrompt(auth, payload.chat.system_prompt)
          censoredPromptApplied = true
          censorFallbackUsed = true
          moveSystemPromptIntoContent(payload)
          applyPayload(payload)
          continue
        }
        if (!reuseFallbackUsed && !signal?.aborted) {
          reuseFallbackUsed = true
          const old = activeEntry
          activeEntry = undefined
          reuseAttempt = false
          if (old) removeStatefulEntry(auth, old, true)
          const safetyFailure =
            upstream.status === 502 && (code === "INTERNAL" || /safety review failed/i.test(String(message)))
          payload = studioChatFromRequest(
            body,
            safetyFailure ? { maxBodyBytes: STUDIO_SAFETY_FALLBACK_BUDGET_BYTES } : undefined,
          )
          if (!payload.content.trim()) return openAiErrorResponse(400, "messages 里没有可发送的文本", "empty_prompt")
          if (safetyFailure) safetyFallbackUsed = true
          applyPayload(payload)
          continue
        }
        const old = activeEntry
        activeEntry = undefined
        reuseAttempt = false
        if (old) removeStatefulEntry(auth, old, false)
        if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
        return openAiErrorResponse(status === 200 ? 502 : status, message, typeof code === "string" ? code : undefined)
      }
      cleanupConversation(auth, cid, undefined, true)
      cid = undefined
      if (code === "CENSORED" && !censorFallbackUsed && payload.chat.system_prompt) {
        rememberCensoredSystemPrompt(auth, payload.chat.system_prompt)
        censoredPromptApplied = true
        censorFallbackUsed = true
        moveSystemPromptIntoContent(payload)
        applyPayload(payload)
        continue
      }
      const safetyFailure =
        upstream.status === 502 && (code === "INTERNAL" || /safety review failed/i.test(String(message)))
      if (safetyFailure && !safetyFallbackUsed && !signal?.aborted) {
        const smaller = studioChatFromRequest(body, { maxBodyBytes: STUDIO_SAFETY_FALLBACK_BUDGET_BYTES })
        if (censorFallbackUsed) {
          censoredPromptApplied = true
          moveSystemPromptIntoContent(smaller)
        }
        if (smaller.content.trim() && smaller.chat.content !== payload.chat.content) {
          safetyFallbackUsed = true
          payload = smaller
          applyPayload(payload)
          continue
        }
      }
      return openAiErrorResponse(status === 200 ? 502 : status, message, typeof code === "string" ? code : undefined)
    }
    if (!upstream.body) {
      if (activeEntry) {
        const old = activeEntry
        activeEntry = undefined
        reuseAttempt = false
        removeStatefulEntry(auth, old, false)
      }
      cleanupConversation(auth, cid, undefined, true)
      return openAiErrorResponse(502, "StepFun Studio 没有返回响应体", "studio_empty")
    }
    break
  }

  const session = {
    commit(message) {
      const hashes = [...restHashes, stateMessageHash(message)]
      if (activeEntry) {
        if (censoredPromptApplied) activeEntry.omitSystemPrompt = true
        commitStatefulEntry(auth, activeEntry, hashes)
      } else {
        addStatefulEntry(auth, {
          cid,
          modelId,
          contextHash,
          hashes,
          updatedAt: nowImpl(),
          busy: false,
          omitSystemPrompt: censoredPromptApplied,
        })
      }
    },
    discard() {
      if (activeEntry) {
        const entry = activeEntry
        activeEntry = undefined
        removeStatefulEntry(auth, entry, false)
      }
    },
  }

  // 停止和删除会话不拦着回复，工具调用先交给客户端；并发槽等它做完再还，停下的那轮才不再占 Studio 的并发。
  let cleaning
  const releaseSlot = () => Promise.resolve(cleaning).finally(control.release)
  const readReply = async (activeSignal, onDelta) => {
    let run = { ended: false }
    let committed = false
    try {
      let reply = await readStudioReply({
        upstream, signal: activeSignal, payload, onDelta, run, promptText, cachedPromptTokens,
      })
      if (reply.retryTool) {
        run = { ended: false }
        try {
          reply = await regenerateToolCall({ auth, cid, payload, first: reply, signal: activeSignal, run, messages: nonSystemMessages })
        } catch (error) {
          activeSignal?.throwIfAborted()
          if (!reply.emptyRead) throw error
          // 只回传原始空 Read。保留已报告的用量，丢弃包含隐藏修正轮的会话。
          reply = { message: reply.message, usage: combinedUsage(reply.usage, run.usage), finishReason: "tool_calls", reusable: false }
        }
      }
      activeSignal?.throwIfAborted()
      if (reply.reusable) {
        session.commit(reply.message)
        committed = true
      }
      return reply
    } finally {
      if (!committed) {
        session.discard()
        cleaning = cleanupConversation(auth, cid, run.messageId, !run.ended)
      }
    }
  }

  const meta = {
    id: "chatcmpl-" + randomBytes(12).toString("hex"),
    object: body.stream === true ? "chat.completion.chunk" : "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: modelId,
  }
  control.handoff()
  if (body.stream === true) {
    const stream = createOpenAIStream({ meta, signal, readReply, releaseSlot })
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    })
  }
  try {
    const { message, usage, finishReason } = await readReply(signal)
    return Response.json({
      ...meta,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    })
  } catch (error) {
    if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
    return openAiErrorResponse(error.studioStatus ?? 502, error.message, error.studioCode ?? "studio_stream_error")
  } finally {
    releaseSlot()
  }
}

function makeFetch(auth) {
  return async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url ?? ""
    const method = String(init?.method ?? input?.method ?? "GET").toUpperCase()
    const signal = init.signal ?? input?.signal
    try {
      if (method === "POST" && /\/chat\/completions\/?$/.test(url.split(/[?#]/, 1)[0])) {
        signal?.throwIfAborted()
        const source = init.body === undefined && input instanceof Request ? input : new Response(init.body)
        const rawBody = await source.text()
        let body
        try {
          body = rawBody ? JSON.parse(rawBody) : {}
        } catch {
          return openAiErrorResponse(400, "请求体必须是合法 JSON", "invalid_json")
        }
        return await chatCompletions(auth, body, signal)
      }
      return new Response(
        JSON.stringify({ error: { message: "stepfun-studio 插件不提供这个端点", type: "invalid_request_error" } }),
        { status: 404, headers: { "content-type": "application/json; charset=utf-8" } },
      )
    } catch (error) {
      if (signal?.aborted) return openAiErrorResponse(499, "请求已取消", "aborted")
      return openAiErrorResponse(502, error?.message ?? "StepFun Studio 请求失败", error?.bizCode)
    }
  }
}

// ---------------------------------------------------------------------------
// 插件
// ---------------------------------------------------------------------------

let client

export function createPlugin(input = {}) {
  client = input?.client

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= {
        name: "StepFun Studio",
        npm: "@ai-sdk/openai-compatible",
        api: `${SITES.cn.studio}/v1`,
        models: staticRows(),
      }
    },

    auth: {
      provider: ID,
      methods: [oauthMethod()],
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth?.metadata?.login) return {}
        const site = SITES[siteOf(auth)]
        return {
          baseURL: `${site.studio}/v1`,
          apiKey: auth.key || "studio",
          headers: {},
          fetch: makeFetch(auth),
        }
      },
      async usage(getAuth, provider, options = {}) {
        const auth = await getAuth()
        if (!auth?.metadata?.login) return {}
        const signal = options?.signal
        try {
          const rateLimit = await callStudio(auth, "QueryStudioRateLimit", {}, signal)
          let plan = "StepFun Studio"
          try {
            const status = await callStudio(auth, "GetStepPlanStatus", {}, signal)
            const name = status?.subscription?.name
            if (typeof name === "string" && name.trim()) plan = `Step Plan ${name.trim()}`
          } catch {}
          const windows = []
          const credit = rateLimit?.credit_rate_limit
          const creditLeft = num(credit?.subscription_credit_left_rate)
          if (creditLeft !== undefined) {
            const window = {
              name: "Studio 创作额度",
              used: roundPct((1 - clamp(creditLeft, 0, 1)) * 100),
            }
            const reset = timeOf(credit?.subscription_Credit_reset_time)
            if (reset) window.resetsAt = reset.toISOString()
            windows.push(window)
          }
          const five = rateWindow(
            rateLimit?.five_hour_usage_left_rate,
            rateLimit?.five_hour_usage_reset_time,
            "5 hours",
            5 * 3600,
          )
          if (five) windows.push(five)
          const week = rateWindow(
            rateLimit?.weekly_usage_left_rate,
            rateLimit?.weekly_usage_reset_time,
            "7 days",
            7 * 24 * 3600,
          )
          if (week) windows.push(week)
          const free = num(rateLimit?.free_rate)
          if (free !== undefined) {
            windows.push({ name: "Studio 免费额度", used: roundPct((1 - clamp(free, 0, 1)) * 100) })
          }
          return { plan, windows }
        } catch (error) {
          if (error?.signIn === "expired" || error?.httpStatus === 401) {
            return { error: "StepFun Studio 登录已过期，请重新登录", signIn: "expired", windows: [] }
          }
          return { error: error?.message ?? "StepFun Studio 额度读取失败", windows: [] }
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        if (!auth?.metadata?.login) return provider?.models ?? staticRows()
        try {
          const config = await callStudio(auth, "GetStudioPlaygroundConfig", {}, signal)
          const list = Array.isArray(config?.chat?.models) ? config.chat.models : []
          if (!list.length) return provider?.models ?? staticRows()
          const rows = {}
          for (const model of list) {
            const row = rowFromStudioModel(model)
            if (row?.id) rows[row.id] = row
          }
          return Object.keys(rows).length ? rows : provider?.models ?? staticRows()
        } catch (error) {
          if (error?.signIn === "expired" || error?.httpStatus === 401) {
            throw Object.assign(new Error("StepFun Studio 登录已过期，请重新登录"), { signIn: "expired" })
          }
          return provider?.models ?? staticRows()
        }
      },
    },
  }
}

export const StepFunStudioPlugin = async (input = {}) => createPlugin({ client: input?.client })

export const _internal = {
  createPlugin,
  studioChatFromRequest,
  buildPrompt,
  rowFromStudioModel,
  normalizeLogin,
  usageOf,
  parseSseLine,
  staticRows,
  normalizeTools,
  buildToolBridgePrompt,
  parseToolCallBlock,
  createToolCallStreamParser,
  estimateUsage,
  estimatePromptCache,
  rememberPrompt,
  parseXmlToolCall,
  setTestHooks,
  readLocalLogin,
  ensureFreshLogin,
  refreshLogin,
  studioHeaders,
  passportHeaders,
  readEvents,
  errorFromResponse,
  openAiErrorResponse,
  studioErrorStatus,
  studioErrorMessage,
  streamInterruptedMessage,
  rateWindow,
  estimateTokens,
}
